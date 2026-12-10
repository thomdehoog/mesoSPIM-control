"""A rehearsal of the 3D view's drawing from blocks, in the real window, for the microscope PC.

The 3D view of the Volume Viewer can be drawn in two ways. The standard way draws
each tile from one copy of its image. The newer way, which is on trial, draws near
parts of the specimen finely and far parts coarsely, from a store of fixed size on
the graphics card ("blocks"). The newer way was built and tested on a computer
without a graphics card, so two things are still unknown: whether it works on the
graphics card and in the window of the microscope PC, and whether it is quicker
there. This script finds out both.

It opens the Volume Viewer window itself, with the trial switched on, and goes
through what an operator would do in 3D: a tile written by the microscope's own
writer, both projections, zooming in, a click from the flat view to 3D, many tiles,
and a run that is followed while it is written. For each step it says whether the
block drawing did its work, and it measures how quickly each of the two drawings
turns the specimen.

Run it from the folder that holds ``mesoSPIM``, in the environment mesoSPIM runs in::

    python -m mesoSPIM.test.mesospim_viewer.blocks_rehearsal

To try one of your own acquisitions as well, name its folder. Nothing in it is
changed; it is only read. ``--data`` can be given several times, and with
``--only-data`` the made-up data is left out, which is quicker when you come back
to try another acquisition::

    python -m mesoSPIM.test.mesospim_viewer.blocks_rehearsal --data D:\\data\\brain_01.ome.zarr
    python -m mesoSPIM.test.mesospim_viewer.blocks_rehearsal --only-data --data D:\\data\\brain_02.ome.zarr

It needs no microscope and no laser, and it does not start mesoSPIM. It shows a
window while it works, which should be left alone, and writes what it found to
``volume_viewer_blocks.txt`` in the folder it was started from. The data it makes
goes into a temporary folder and is deleted at the end (``--keep`` leaves it).
"""

from __future__ import annotations

import argparse
import json
import platform
import shutil
import sys
import tempfile
import threading
import time
from pathlib import Path

import numpy as np

from mesoSPIM.src.mesospim_viewer import PAGE_DIR, Viewer

from .rehearsal import Rehearsal

# What the block drawing holds and whether the picture is complete. "ready" is the
# engine's own word for "everything the view asks for is loaded".
BLOCKS = """(() => {
  const v = window.viewer, m = window.mesospim; if (!v?.display || !m?.blocks) return null;
  return JSON.stringify({
    offered: m.blocks.offered,
    ready: v.isReady() && !v.display.isContinuousCameraMotionInProgress,
    layout: m.layout(),
    status: m.blocks.status(),
  });
})()"""

# The picture as a coarse grid: the mean brightness of every patch of 20 by 20 pixels.
# Two pictures are compared patch by patch, which forgives a pixel here and there and
# still notices a part that is missing, shifted or of another brightness.
PATCHES = """(() => {
  const v = window.viewer; if (!v?.display) return null;
  const d = v.display; d.draw();
  const gl = d.gl, canvas = d.canvas, panel = document.querySelector('.neuroglancer-rendered-data-panel');
  if (!panel) return null;
  const box = panel.getBoundingClientRect(), whole = canvas.getBoundingClientRect();
  const sx = canvas.width / whole.width, sy = canvas.height / whole.height;
  const x0 = Math.round((box.left - whole.left) * sx), w = Math.round(box.width * sx);
  const h = Math.round(box.height * sy), y0 = canvas.height - Math.round((box.top - whole.top) * sy) - h;
  const p = new Uint8Array(w * h * 4);
  gl.readPixels(x0, y0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, p);
  const side = 20, columns = Math.floor(w / side), rows = Math.floor(h / side), out = [];
  for (let r = 0; r < rows; ++r) for (let c = 0; c < columns; ++c) {
    let sum = 0;
    for (let y = r * side; y < (r + 1) * side; ++y) for (let x = c * side; x < (c + 1) * side; ++x) {
      const i = 4 * (y * w + x); sum += Math.max(p[i], p[i + 1], p[i + 2]);
    }
    out.push(Math.round(sum / (side * side) * 10) / 10);
  }
  return JSON.stringify(out);
})()"""

# Whether every channel shown has had its contrast set. The viewer measures the
# contrast on the flat view only, so a dataset is looked at flat first, as an
# operator would, and in 3D once its brightness is known.
CONTRAST_SET = """(() => { const layers = window.viewer?.layerManager?.managedLayers ?? [];
  return layers.length > 0 && layers.every((m) => {
    const range = m.layer?.shaderControlState?.value.get('contrast')?.trackable.value.range;
    return range !== undefined && range[1] < 65535; }); })()"""

# Start a measurement of both drawings (see source/src/measure.js). The answer comes
# later, so it is left where MEASURED finds it. A second call while one is running
# starts nothing.
MEASURE = """((seconds) => {
  if (window.__measuring) return true;
  window.__measuring = true; window.__measured = null;
  const done = (report) => { window.__measured = JSON.stringify(report); window.__measuring = false; };
  window.mesospim.measure({ seconds }).then(done, (error) => done({ problem: String(error) }));
  return true;
})"""
MEASURED = "(() => window.__measured)()"

# Zoom the 3D view in (a factor above 1) or out, around the middle of the picture.
ZOOM = "((factor) => { const z = window.viewer.perspectiveNavigationState.zoomFactor; z.value = z.value / factor; return true; })"

# The line under the Drawing row of the 3D card, as the operator reads it.
READING = "(() => document.querySelector('.card.volume .blocks-reading')?.textContent ?? '')()"


def store_said(status: dict) -> str:
    """The block store in a sentence: how full it is and what the picture is drawn from."""
    drawn = status.get("drawn", {})
    copies = status.get("byCopy") or {}
    by_copy = ", ".join(f"{count} from copy {copy}" for copy, count in sorted(copies.items(), key=lambda item: int(item[0])))
    parts = [
        f"{status.get('usedMegabytes', 0):.0f} of {status.get('megabytes', 0):.0f} MB in use",
        f"{drawn.get('blocks', 0)} tiles drawn from blocks",
    ]
    if drawn.get("engine"):
        parts.append(f"{drawn['engine']} left to the standard drawing")
    if drawn.get("away"):
        parts.append(f"{drawn['away']} out of view")
    if by_copy:
        parts.append(f"blocks: {by_copy} (copy 0 is the full image)")
    if status.get("coarser"):
        parts.append("the store is full, so parts away from the middle are drawn coarser "
                     f"(the middle {status['coarser']} notch(es) coarser than asked at most)")
    return "; ".join(parts)


class BlocksRehearsal(Rehearsal):
    def __init__(self, folder: Path, *, megabytes: float | None, size: int, planes: int, tiles: int, seconds: float,
                 data: list[Path], only_data: bool = False) -> None:
        viewer = Viewer(ui="simple", gpu_memory_mb="auto", system_memory_mb="auto", block_drawing=True,
                        block_memory_mb=megabytes)
        super().__init__(folder, tiles, viewer=viewer)
        self.size, self.planes, self.seconds, self.own, self.only_own = size, planes, seconds, data, only_data
        self.measured: list[tuple[str, dict]] = []
        # The waits for a complete picture that ran out during the step at hand.
        self.waited: list[str] = []

    def check(self, name: str, work) -> None:
        """As the rehearsal's own, and says in the step's line how long it took and
        whether a wait ran out: a step that waited in vain must not pass in silence."""

        def told():
            self.waited = []
            began = time.monotonic()
            ok, detail = work()
            notes = "".join(f". NOTE: {note}" for note in dict.fromkeys(self.waited))
            return ok, f"{detail}{notes} [{time.monotonic() - began:.0f} s]"

        super().check(name, told)

    # -- looking at the block drawing ----------------------------------------------------

    def blocks(self) -> dict:
        raw = self.js(BLOCKS)
        return json.loads(raw) if raw else {}

    def drawing(self, name: str) -> None:
        """Choose the drawing with the buttons of the 3D card, as an operator does."""
        self.click(f'.card.volume button[data-drawing="{name}"]')
        self.until(self.blocks, lambda seen: seen.get("status", {}).get("enabled") == (name == "blocks"), 10)

    def in_3d(self) -> None:
        self.click('.segmented.view button[data-layout="3d"]')
        self.until(self.blocks, lambda seen: seen.get("layout") == "3d", 20)

    def flat(self) -> None:
        self.click('.segmented.view button[data-layout="xy"]')
        self.until(self.blocks, lambda seen: seen.get("layout") == "xy", 20)

    def complete(self, timeout_s: float = 120.0) -> dict:
        """Waits until the picture is complete, and gives back what the block drawing
        holds then. In the block drawing that means that no tile waits for its first
        small picture and no block is still on its way."""

        def done(seen: dict) -> bool:
            status = seen.get("status") or {}
            if not seen.get("ready"):
                return False
            return not status.get("enabled") or (status.get("missing") == 0 and status["drawn"]["waiting"] == 0)

        # Twice, with a pause between: right after a change the page can still describe
        # the picture from before it.
        self.until(self.blocks, done, timeout_s)
        self.spin(0.5)
        seen = self.until(self.blocks, done, timeout_s)
        if not done(seen):
            status = seen.get("status") or {}
            self.waited.append(f"the picture was still not complete after {timeout_s:.0f} s (the engine says ready: {bool(seen.get('ready'))}; "
                               f"blocks on the way: {status.get('missing')}; tiles still to come: {(status.get('drawn') or {}).get('waiting')})")
        return seen

    def picture(self) -> np.ndarray:
        """The picture in patches, once it has stopped changing."""
        before = np.array(json.loads(self.js(PATCHES) or "[]"))
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            self.spin(1.0)
            now = np.array(json.loads(self.js(PATCHES) or "[]"))
            if now.size and now.size == before.size and now.mean() > 0 and np.abs(now - before).mean() < 0.01 * now.mean():
                return now
            before = now
        return before

    def apart(self) -> tuple[float, int]:
        """How far the two drawings' pictures are apart, as a share of their brightness,
        and how many patches of the picture are lit. Leaves the block drawing on."""
        self.drawing("standard")
        self.complete()
        standard = self.picture()
        self.drawing("blocks")
        self.complete()
        blocks = self.picture()
        if standard.size == 0 or standard.size != blocks.size or standard.mean() <= 0:
            return float("inf"), 0
        return float(np.abs(blocks - standard).mean() / standard.mean()), int((standard > 8).sum())

    def compared(self, where: str) -> str:
        """The two drawings' pictures compared on the view as it stands, in a few words."""
        apart, patches = self.apart()
        if patches < 4:
            # The middle of a specimen can be empty, and two dark pictures say nothing.
            return f"{where} the picture is dark, so there is nothing to compare"
        return f"{where} they are {apart:.0%} apart over {patches} lit patches"

    def measure(self, said: str) -> dict:
        """Measures both drawings on the view as it stands, and keeps the report."""
        self.js(f"{MEASURE}({json.dumps(self.seconds)})")
        # On a computer without a graphics card one picture can take half a minute, and
        # the measurement waits for several. It is given ten minutes, because going on
        # while it still turns the specimen would spoil the steps that follow.
        raw = self.until(lambda: self.js(MEASURED, timeout_s=2.0), bool, timeout_s=600 + 20 * self.seconds)
        report = json.loads(raw) if raw else {"problem": "the measurement did not finish in ten minutes"}
        self.measured.append((said, report))
        return report

    @staticmethod
    def measured_said(report: dict) -> str:
        if report.get("problem"):
            return report["problem"]
        told = []
        for name, result in report.get("drawings", {}).items():
            picture = f"{result['pictureMs']:.0f} ms for one picture" if result.get("pictureMs") is not None else "no picture drawn"
            told.append(f"{name}: {result['perSecond']:.1f} pictures a second while turning, {picture}")
        return "; ".join(told)

    def look_at(self, name: str) -> bool:
        """Show one acquisition alone, flat first so that its contrast is measured."""
        self.flat()
        self.until(self.state, lambda s: name in s.get("listed", []), 120)
        self.show_only(name)
        self.until(self.lit, lambda n: n > 200, 120)
        return bool(self.until(lambda: self.js(CONTRAST_SET, timeout_s=2.0), bool, 60))

    # -- the checks ----------------------------------------------------------------------

    def both_drawings_are_offered(self):
        seen = self.until(self.blocks, lambda s: s.get("offered") is not None, 30)
        if not seen.get("offered") or not seen.get("status", {}).get("enabled"):
            return False, f"the page did not start with the block drawing switched on: {seen}"
        status = seen["status"]
        return True, (f"the 3D card has the row Drawing; the store may fill {status['megabytes']:.0f} MB of the graphics card "
                      f"(the largest 3D picture this card takes is {self.about.get('texture')} voxels along a side)")

    def a_tile_from_the_writer(self):
        from . import realistic

        why = realistic.writer_available()
        if why:
            return False, why
        realistic.acquire(self.data, "tile", tiles=1, channels=("488", "561"), planes=self.planes, size=self.size, fps=1e9)
        if not self.look_at("tile"):
            return False, "the contrast of the tile was not set in the flat view"
        self.in_3d()
        seen = self.complete(240)
        status = seen.get("status") or {}
        if status.get("problem"):
            return False, f"the graphics card did not take the block drawing's program: {status['problem']}"
        refused = status.get("refused") or {}
        if status.get("drawn", {}).get("blocks") != 2:
            return False, f"the two channels of the tile were not drawn from blocks: {status.get('drawn')}, {refused}"
        lit = self.until(self.lit, lambda n: n > 200, 60)
        self.tile = status
        return lit > 200, f"{self.size} x {self.size} x {self.planes} voxels in two channels; {store_said(status)}"

    def both_drawings_show_the_same(self):
        told, ok = [], True
        for mode, said, limit in (("max", "Max", 0.25), ("on", "Blend", 0.5)):
            self.click(f'.card.volume button[data-mode="{mode}"]')
            self.spin(0.5)
            apart, lit = self.apart()
            told.append(f"{said}: {apart:.0%} apart over {lit} lit patches")
            ok = ok and lit >= 4 and apart < limit
        self.click('.card.volume button[data-mode="max"]')
        return ok, ("; ".join(told) + ". A few per cent is expected: the two drawings choose the copy of a part in "
                    "different ways. Tens of per cent would mean a part is missing or misplaced.")

    def near_parts_are_drawn_finely(self):
        self.show_only("tile")
        far = (self.complete().get("status") or {}).get("byCopy") or {}
        factor = 6
        self.js(f"{ZOOM}({factor})")
        near = (self.complete(240).get("status") or {}).get("byCopy") or {}
        lit = self.until(self.lit, lambda n: n > 200, 60)
        self.near = self.measure(f"one tile of {self.size} x {self.size} x {self.planes} voxels, zoomed in {factor} times")
        self.js(f"{ZOOM}({1 / factor})")
        finest_far = min((int(copy) for copy in far), default=None)
        finest_near = min((int(copy) for copy in near), default=None)
        ok = lit > 200 and finest_near is not None and (finest_far is None or finest_near <= finest_far)
        return ok, (f"seen whole, the finest copy in use is {finest_far if finest_far is not None else 'the small picture only'}; "
                    f"zoomed in {factor} times it is copy {finest_near} (0 is the full image). {self.measured_said(self.near)}")

    def from_the_flat_view_to_3d(self):
        self.show_only("tile")
        told = []
        for name in ("standard", "blocks"):
            self.drawing(name)
            self.flat()
            self.until(self.lit, lambda n: n > 200, 60)
            began = time.monotonic()
            self.click('.segmented.view button[data-layout="3d"]')
            lit = self.until(self.lit, lambda n: n > 200, 120)
            first = time.monotonic() - began
            self.complete(240)
            whole = time.monotonic() - began
            if lit <= 200:
                return False, f"with the {name} drawing the volume was not drawn"
            told.append(f"{name}: a picture after {first:.1f} s, complete after {whole:.1f} s")
        return True, "; ".join(told)

    def many_tiles(self):
        count = self.many
        across = self.write_large(count)
        if not self.look_at("large"):
            return False, "the contrast of the large acquisition was not set in the flat view"
        self.until(self.state, lambda s: s.get("loaded") and min(s.get("sources") or [0]) >= count, 240)
        self.in_3d()
        whole = self.complete(300).get("status") or {}
        lit_whole = self.until(self.lit, lambda n: n > 50, 60)
        self.measure(f"{count} tiles in two channels, seen whole")
        self.js(f"{ZOOM}({across * 2})")
        near = self.complete(300).get("status") or {}
        lit_near = self.until(self.lit, lambda n: n > 200, 60)
        self.measure(f"{count} tiles in two channels, zoomed in on one of them")
        self.js(f"{ZOOM}({1 / (across * 2)})")
        drawn = near.get("drawn") or {}
        ok = lit_whole > 50 and lit_near > 200 and drawn.get("blocks", 0) >= 2 and drawn.get("waiting") == 0 and near.get("coarser", 99) <= 12
        return ok, (f"seen whole: {store_said(whole)}. Zoomed in: {store_said(near)}. "
                    "Seen whole, the overview picture may stand in for the tiles, and then nothing needs to be drawn from blocks.")

    def a_run_followed_in_3d(self):
        from . import realistic

        seen = {"first": None, "lit": None}
        camera = self.camera(seen)
        problems: list[str] = []

        def acquire() -> None:
            try:
                realistic.acquire(self.data, "followed", tiles=2, channels=("488", "561"), planes=96, size=256, fps=24.0, camera=camera)
            except Exception as error:  # noqa: BLE001 -- the check says what the writer said
                problems.append(repr(error))

        self.flat()
        writer = threading.Thread(target=acquire, daemon=True)
        writer.start()
        in_3d = False
        while writer.is_alive():
            self.spin(0.3)
            # Flat until the first tile is on the screen and its contrast is known, then
            # 3D for the rest of the run, as an operator curious about the specimen would.
            if not in_3d and seen["first"] and self.lit() > 200 and self.js(CONTRAST_SET, timeout_s=1.0):
                self.in_3d()
                in_3d = True
            elif in_3d and seen["lit"] is None and self.lit() > 200:
                seen["lit"] = time.time()
        if problems:
            return False, f"the writer failed: {problems[0]}"
        self.until(self.state, lambda s: self.sources_of("followed", s) == [2, 2] and s.get("loaded"), 90)
        self.show_only("followed")
        if not in_3d:
            self.in_3d()
        status = self.complete(240).get("status") or {}
        lit = self.until(self.lit, lambda n: n > 200, 60)
        ok = lit > 200 and status.get("drawn", {}).get("blocks") == 4
        during = "the 3D picture was lit during the run" if seen["lit"] else "the run was over before the 3D picture was looked at"
        return ok, f"{during}; afterwards {store_said(status)}"

    def your_own_acquisition(self, path: Path):
        self.flat()
        try:
            names = self.window.library.open(path)
        except Exception as why:  # noqa: BLE001 -- the check says why the folder was not opened
            return False, f"{path} was not opened: {why}"
        # A folder of several acquisitions lists them all and shows the newest.
        shown = [name for name in self.window.library.shown if name in names]
        name = (shown or names)[0]
        listed = self.until(self.state, lambda s: name in s.get("listed", []), 300)
        if name not in listed.get("listed", []):
            return False, f"{path} was not opened: the window lists {listed.get('listed')}"
        if not self.look_at(name):
            return False, "its contrast was not set in the flat view"
        self.in_3d()
        whole = self.complete(600).get("status") or {}
        if whole.get("problem"):
            return False, f"the graphics card did not take the block drawing's program: {whole['problem']}"
        lit = self.until(self.lit, lambda n: n > 200, 120)
        reading = self.js(READING) or ""
        compared = [self.compared("seen whole")]
        self.measure(f"{path.name}, seen whole")
        self.js(f"{ZOOM}(8)")
        near = self.complete(600).get("status") or {}
        compared.append(self.compared("zoomed in"))
        self.measure(f"{path.name}, zoomed in 8 times")
        self.js(f"{ZOOM}({1 / 8})")
        refused = "; ".join(f"{count} tiles: {why}" for why, count in (near.get("refused") or {}).items())
        ok = lit > 200 and (whole.get("drawn", {}).get("blocks", 0) > 0 or near.get("drawn", {}).get("blocks", 0) > 0)
        return ok, (f"seen whole: {store_said(whole)} (the card reads: {reading!r}). Zoomed in 8 times: {store_said(near)}. "
                    f"The two drawings compared: {'; '.join(compared)}."
                    + (f" Left to the standard drawing: {refused}." if refused else ""))

    def closing(self):
        began = time.monotonic()
        self.window.close()
        self.spin(0.5)
        took = time.monotonic() - began
        return took < 10, f"the window closed in {took:.1f} s"

    def run(self) -> int:
        steps = [
            ("The window opens and the page starts", self.the_window),
            ("Both drawings of the 3D view are offered", self.both_drawings_are_offered),
        ]
        if not self.only_own:
            steps += [
                ("A tile from the microscope's own writer is drawn from blocks", self.a_tile_from_the_writer),
                ("Both drawings show the same picture, in Max and in Blend", self.both_drawings_show_the_same),
                ("Zoomed in, near parts are drawn from finer copies", self.near_parts_are_drawn_finely),
                ("From the flat view to 3D, in both drawings", self.from_the_flat_view_to_3d),
                (f"{self.many} tiles in two channels", self.many_tiles),
                ("A run is followed in 3D and ends up drawn from blocks", self.a_run_followed_in_3d),
            ]
        for path in self.own:
            steps.append((f"Your own acquisition, {path.name}", lambda path=path: self.your_own_acquisition(path)))
        steps.append(("Closing the window", self.closing))
        for name, work in steps:
            self.check(name, work)
            if self.results[-1][0] == "FAIL" and work in (self.the_window, self.both_drawings_are_offered):
                break
        return sum(1 for verdict, _, _ in self.results if verdict == "FAIL")


def report_lines(rehearsal: BlocksRehearsal, failed: int, took_s: float) -> list[str]:
    lines = [f"Volume Viewer, the 3D view drawn from blocks: rehearsal of {time.strftime('%Y-%m-%d %H:%M')}, {platform.platform()}", ""]
    for verdict, name, detail in rehearsal.results:
        lines.append(f"{verdict}  {name}")
        lines.append(f"      {detail}")
    lines.append("")
    about = getattr(rehearsal, "about", {})
    if about:
        lines.append(f"Graphics card: {about.get('card')}. Browser inside the window: {about.get('browser')}.")
        lines.append("")
    if rehearsal.measured:
        lines.append("How quickly each drawing turns the specimen on this PC. Fifteen pictures a second or more feels smooth;")
        lines.append("fewer than about eight feels like a slide show. \"Complete\" is how long after letting go the picture")
        lines.append("needs until everything the view asks for is loaded and drawn.")
        for said, report in rehearsal.measured:
            lines.append(f"  {said}:")
            if report.get("problem"):
                lines.append(f"      {report['problem']}")
                continue
            lines.append(f"      the 3D picture is {report['view'][0]} x {report['view'][1]} pixels; the screen shows {report['screenPerSecond']} pictures a second")
            for name, result in report["drawings"].items():
                complete = "not complete after a minute" if result.get("completeMs") is None else f"complete after {result['completeMs'] / 1000:.1f} s"
                picture = "" if result.get("pictureMs") is None else f", {result['pictureMs']:.0f} ms for one picture"
                wait = "" if result.get("longestWaitMs") is None else f", the longest wait between two pictures {result['longestWaitMs']:.0f} ms"
                lines.append(f"      {name + ':':10} {result['perSecond']:.1f} pictures a second{picture}{wait}, {complete}")
        lines.append("")
    passed = len(rehearsal.results) - failed
    lines.append(f"{passed} of {len(rehearsal.results)} checks passed, in {took_s:.0f} s."
                 + ("" if not failed else " Send this file along when you report what failed."))
    lines.append("Still to look at with your own eyes: mesoSPIM/test/mesospim_viewer/BLOCKS_CHECK.md says what, and how.")
    return lines


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="A rehearsal of the 3D view's drawing from blocks, in the real window.")
    parser.add_argument("--data", type=Path, action="append", default=[],
                        help="one of your own acquisitions (a .ome.zarr folder) to try as well; it is only read. "
                             "Give it once for each acquisition.")
    parser.add_argument("--only-data", action="store_true",
                        help="leave out the made-up data and try only the acquisitions named with --data")
    parser.add_argument("--megabytes", type=float, help="how much of the graphics card the block store may fill (default 1024)")
    parser.add_argument("--size", type=int, default=1024, help="the width and height of the made-up tile, in voxels (default 1024)")
    parser.add_argument("--planes", type=int, default=256, help="how many planes the made-up tile has (default 256)")
    parser.add_argument("--tiles", type=int, default=100, help="how many tiles the large acquisition has (default 100)")
    parser.add_argument("--seconds", type=float, default=4.0, help="how long the specimen is turned for each measurement (default 4)")
    parser.add_argument("--keep", action="store_true", help="leave the data the rehearsal made on disk")
    parser.add_argument("--report", default="volume_viewer_blocks.txt", help="where to write what was found")
    args = parser.parse_args(argv)
    if not (PAGE_DIR / "index.html").is_file():
        print("The viewer's page is not built (mesoSPIM/src/mesospim_viewer/build is missing).")
        return 2
    for path in args.data:
        if not path.exists():
            print(f"{path} does not exist.")
            return 2
    if args.only_data and not args.data:
        print("--only-data needs at least one acquisition named with --data.")
        return 2
    folder = Path(tempfile.mkdtemp(prefix="volume_viewer_blocks_"))
    print(f"Rehearsing the 3D view's drawing from blocks; its data goes to {folder}\n")
    began = time.time()
    rehearsal = BlocksRehearsal(
        folder, megabytes=args.megabytes, size=max(128, args.size), planes=max(64, args.planes), tiles=max(12, args.tiles),
        seconds=max(1.0, args.seconds), data=args.data, only_data=args.only_data,
    )
    failed = rehearsal.run()
    text = "\n".join(report_lines(rehearsal, failed, time.time() - began))
    print("\n" + text)
    try:
        Path(args.report).write_text(text + "\n", encoding="utf-8")
        print(f"\nWritten to {Path(args.report).resolve()}")
    except OSError as error:
        print(f"\nThe report could not be written ({error}).")
    if not args.keep:
        shutil.rmtree(folder, ignore_errors=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
