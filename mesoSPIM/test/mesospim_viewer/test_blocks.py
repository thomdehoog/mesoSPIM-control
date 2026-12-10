"""The 3D view's drawing from blocks: near parts fine, far parts coarse.

The page can draw a tile in 3D from many small blocks, each taken from the copy
of the image that suits its distance from the eye (``source/src/engine/blocks.js``).
These tests ask whether what it draws is *right*. They use a made-up tile whose
correct picture is known beforehand, so that the answer does not depend on
anybody's eye:

- The tile is dark everywhere except for one plane, and that plane holds a
  chequered pattern of squares of known brightness. Looking through the tile, the
  Max projection must show exactly that pattern, whichever copies of the image
  the blocks happen to come from, because the squares are large enough to look
  the same in every copy.

What cannot be asked here is how *fast* the drawing is. The tests run in a
browser without a graphics card, where everything is drawn slowly by the
processor. Speed is for the microscope's own computer to show.

The sums behind the drawing have a check of their own that needs no browser
(``source/checks/blocks_geometry.mjs``); it is run from here when Node is there.
"""

from __future__ import annotations

import re
import shutil
import struct
import subprocess
import threading
import time
from urllib.parse import urlsplit

import numpy as np
import pytest

from mesoSPIM.src.mesospim_viewer import PAGE_DIR, Library

from . import realistic, stores
from .test_panel import _in_3d, _set_detail, _set_slider, slow_without_a_graphics_card
from .tools import get, status, until

SOURCE = PAGE_DIR.parent / "source"

# One square of the pattern, in voxels. It is as large as a voxel of the coarsest
# copy times two, so every copy shows a square with the same brightness.
SQUARE = 32
ACROSS = 512  # the tile's width and height in voxels
PLANES = 96
LIT_PLANE = 70
WHITE = 1000  # the contrast's white point: the pattern's values lie below it


@pytest.fixture(scope="session")
def sheet(tmp_path_factory):
    """The made-up tile and its pattern: ``pattern[row, column]`` is a square's value."""
    path = tmp_path_factory.mktemp("sheet") / "sheet.ome.zarr"
    rng = np.random.default_rng(3)
    squares = ACROSS // SQUARE
    pattern = rng.integers(2, 10, size=(squares, squares)).astype(np.uint16) * 100
    volume = np.zeros((PLANES, ACROSS, ACROSS), dtype=np.uint16)
    volume[LIT_PLANE] = np.kron(pattern, np.ones((SQUARE, SQUARE), dtype=np.uint16))
    datasets = []
    for level, held in enumerate(stores.pyramid(volume)):
        # Chunks of another shape in every copy, as the microscope's writer saves
        # them: a block is then cut from several chunks, which is the hard case.
        chunks = (16, 128, 128) if level == 0 else (32, min(64, held.shape[1]), min(64, held.shape[2]))
        stores.write_array(path / str(level), held, chunks, "0.4", "zyx")
        datasets.append(stores.dataset_json(level, 0, (0.0, 0.0, 0.0)))
    multiscale = {"name": path.name, "axes": [stores.AXES[a] for a in "zyx"], "datasets": datasets}
    window = {"min": 0, "max": 65535, "start": 0, "end": WHITE}
    omero = {"channels": [{"label": "488", "color": "FFFFFF", "active": True, "window": window}]}
    stores.group_json(path, multiscale, "0.4", omero)
    return path, pattern


def _points(pattern):
    """One point inside every square of the pattern, in voxels (x, y, z), and its value.

    The point sits a quarter of the way into its square, not in the middle. The files
    say that every coarser copy starts at the same place as the full-detail one, which
    is how the microscope writes them too. A voxel of a copy that is 32 times coarser
    is therefore drawn about half a coarse voxel away from the voxels it was averaged
    from, and the middle of a square falls exactly on the border between two of those
    coarse voxels. A quarter of the way in, the point lies well inside one voxel of
    every copy, so the test reads the same square whichever copy is drawn.
    """
    squares = pattern.shape[0]
    points, values = [], []
    for row in range(squares):
        for column in range(squares):
            points.append([(column + 0.25) * SQUARE, (row + 0.25) * SQUARE, LIT_PLANE + 0.5])
            values.append(int(pattern[row, column]))
    return points, values


def _grey(value: float) -> int:
    """The grey a voxel of ``value`` is drawn with. The channel's colour rule makes
    both the colour and its opacity follow the brightness, so the Max projection
    shows the square of the brightness, in the engine's drawing as much as here."""
    return round(255 * min(1.0, value / WHITE) ** 2)


# The colour of the picture at given places of the first tile, named in voxels of
# its finest copy. Places that are not on screen come back as null.
PROBE = """(points) => {
  const v = window.viewer, display = v.display; display.draw();
  let panel = null; for (const p of display.panels) if ('sliceViews' in p) panel = p;
  let found = null;
  for (const m of v.layerManager.managedLayers) for (const rl of m.layer.renderLayers) {
    if (!('depthSamplesTarget' in rl)) continue;
    const a = panel.visibleLayerTracker.visibleLayers.get(rl); if (a && !found) found = a;
  }
  const T = found.state.sources.value[0][0].chunkLayout.transform;
  const M = panel.projectionParameters.value.viewProjectionMat;
  const gl = display.gl, canvas = display.canvas;
  const box = panel.element.getBoundingClientRect(), whole = canvas.getBoundingClientRect();
  const sx = canvas.width / whole.width, sy = canvas.height / whole.height;
  const out = [], px = new Uint8Array(4);
  for (const [x, y, z] of points) {
    const g = [0, 1, 2].map((i) => T[i] * x + T[4 + i] * y + T[8 + i] * z + T[12 + i]);
    const c = [0, 1, 2, 3].map((i) => M[i] * g[0] + M[4 + i] * g[1] + M[8 + i] * g[2] + M[12 + i]);
    const nx = c[0] / c[3], ny = c[1] / c[3];
    if (c[3] <= 0 || Math.abs(nx) > 0.96 || Math.abs(ny) > 0.96) { out.push(null); continue; }
    const cx = Math.floor(((box.left - whole.left) + (nx + 1) / 2 * box.width) * sx);
    const cy = Math.floor(canvas.height - ((box.top - whole.top) + (1 - ny) / 2 * box.height) * sy);
    gl.readPixels(cx, cy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    out.push(px[0]);
  }
  return out;
}"""

STATUS = "() => window.mesospim.blocks.status()"

# How many of the tiles shown the page draws from blocks, and how many there are.
TAKEN = """() => { let taken = 0, layers = 0;
  for (const m of window.viewer.layerManager.managedLayers) for (const rl of m.layer.renderLayers) {
    if (!('depthSamplesTarget' in rl)) continue; layers++; if (rl.mesospimTaken) taken++; }
  return { taken, layers }; }"""

# The pixels of the 3D picture itself. The engine paints the contrast panel's little
# histograms into the same canvas, so the readers below look only at the part of
# the canvas the picture is in.
_PICTURE_PIXELS = """
  const d = window.viewer.display; d.draw(); const gl = d.gl, canvas = d.canvas;
  const panel = document.querySelector('.neuroglancer-rendered-data-panel');
  const box = panel.getBoundingClientRect(), whole = canvas.getBoundingClientRect();
  const sx = canvas.width / whole.width, sy = canvas.height / whole.height;
  const x0 = Math.round((box.left - whole.left) * sx), w = Math.round(box.width * sx);
  const h = Math.round(box.height * sy), y0 = canvas.height - Math.round((box.top - whole.top) * sy) - h;
  const p = new Uint8Array(w * h * 4);
  gl.readPixels(x0, y0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, p);
"""

# How many pixels of the picture are lit, and the sum of their brightness.
LIT = "() => {" + _PICTURE_PIXELS + """
  let lit = 0, sum = 0; for (let i = 0; i < p.length; i += 4) { const m = Math.max(p[i], p[i + 1], p[i + 2]); sum += m; if (m > 24) lit++; }
  return { lit, sum }; }"""


def _coarse(view, query: str) -> str:
    """The address Python hands out the small block of the first store shown at."""
    address = urlsplit(view.start())
    key = view.scene["layers"][0]["source"][0]["url"].split("|")[0].rstrip("/").split("/")[-1]
    return f"{address.scheme}://{address.netloc}/coarse/{key}?{query}"


def _open(pages, view):
    view.fit()
    page, errors = pages.open(view.start(), width=1100, height=700)
    return page, errors


def _settled(page, timeout_s: float = 60.0) -> dict:
    """Wait until every block the view asks for is in the store; what the store holds then."""
    def steady(seen):
        return seen["tiles"] > 0 and seen["missing"] == 0
    first = until(lambda: page.evaluate(STATUS), steady, timeout_s=timeout_s)
    # Twice the same in a row: nothing is on its way any more.
    time.sleep(0.4)
    again = until(lambda: page.evaluate(STATUS), steady, timeout_s=timeout_s)
    return again if again["uploads"] == first["uploads"] else _settled(page, timeout_s)


def _matches(page, pattern, *, halved: bool = False, least: int = 20) -> None:
    """Every square of the pattern that is on screen shows its own brightness."""
    points, values = _points(pattern)
    seen = page.evaluate(PROBE, points)
    wrong = []
    checked = 0
    for value, grey in zip(values, seen):
        if grey is None:
            continue
        checked += 1
        expected = _grey(value / 2 if halved else value)
        if abs(grey - expected) > 2:
            wrong.append((value, expected, grey))
    assert checked >= least, f"only {checked} squares were on screen"
    assert not wrong, f"{len(wrong)} of {checked} squares are drawn wrongly (value, expected grey, drawn grey): {wrong[:8]}"


# -- the sums, without a browser ----------------------------------------------------


def test_the_sums_behind_the_blocks_hold():
    node = shutil.which("node")
    if node is None or not (SOURCE / "node_modules" / "neuroglancer").is_dir():
        pytest.skip("Node or the page's packages are not installed: npm ci in mesospim_viewer/source")
    done = subprocess.run([node, "checks/blocks_geometry.mjs"], cwd=SOURCE, capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stdout + done.stderr
    assert "FAIL" not in done.stdout


# -- the tile's small copy, made by Python --------------------------------------------


def test_python_hands_out_one_small_block_of_a_tile(viewers, sheet):
    path, pattern = sheet
    view = viewers()
    view.add(path, layer="sheet")
    code, _headers, body = get(_coarse(view, "at=0,0,0"))
    assert code == 200 and body[:4] == b"MSB1"
    level, columns, rows, depth, fx, fy, fz = struct.unpack("<7I", body[4:32])
    # The coarsest saved copy is 16 x 16 x 96 voxels: it fits a block across, and
    # is averaged two planes at a time to fit in depth.
    assert (level, columns, rows, depth, fx, fy, fz) == (5, 16, 16, 48, 1, 1, 2)
    small = np.frombuffer(body[32:], dtype="<u2").reshape(depth, rows, columns)
    # The lit plane is averaged with a dark one: half its brightness, in one plane.
    lit = small[LIT_PLANE // 2]
    assert small.sum() == lit.sum()
    assert np.array_equal(lit, pattern // 2)


def test_python_has_no_small_block_where_there_is_no_tile(viewers, sheet, stacks):
    view = viewers()
    view.add(stacks[0], layer="stack")
    assert status(_coarse(view, "at=0,0,0,0,0")) == 200
    assert status(_coarse(view, "at=7,0,0,0,0")) == 404, "a time point the tile does not have"
    assert status(_coarse(view, "at=x")) == 404
    address = urlsplit(view.start())
    assert status(f"{address.scheme}://{address.netloc}/coarse/no-such-store?at=0,0,0") == 404


def test_python_keeps_back_the_small_block_of_a_stack_shown_from_the_camera(viewers, stacks):
    view = viewers()
    view.add(stacks[0], layer="stack")
    # While a stack is recorded it can be shown from the camera's frames, and its
    # files are then held back from the page. Here that is the stack of the second
    # time point (its files have a 1 right after the folder of the copy).
    held = []
    view.guard(stacks[0], lambda file: held.append(file) or file.split("/")[1] == "1")
    assert status(_coarse(view, "at=1,0,0,0,0")) == 404, "the stack that is held back"
    assert status(_coarse(view, "at=0,0,0,0,0")) == 200, "a finished stack of the same store"
    assert status(_coarse(view, "at=2,1,0,0,0")) == 200
    assert held[0] == "0/1/0/0/0/0", "the guard is asked about the first file of the stack"
    view.guard(stacks[0], None)
    assert status(_coarse(view, "at=1,0,0,0,0")) == 200, "handed out once the stack is whole"


# -- the picture ------------------------------------------------------------------------


@slow_without_a_graphics_card
def test_the_block_drawing_is_off_unless_asked_for(pages, viewers, sheet):
    view = viewers(ui="simple")
    view.add(sheet[0], layer="sheet")
    page, errors = _open(pages, view)
    _in_3d(page)
    pages.drawn(page, layers=1)
    assert page.evaluate(STATUS)["enabled"] is False
    assert page.evaluate(TAKEN) == {"taken": 0, "layers": 1}
    assert not errors, errors


@slow_without_a_graphics_card
def test_a_made_up_tile_is_drawn_as_it_is_known_to_look(pages, viewers, sheet):
    path, pattern = sheet
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=64)
    view.add(path, layer="sheet")
    page, errors = _open(pages, view)
    _in_3d(page)
    _set_detail(page, 2)
    held = _settled(page)
    assert page.evaluate(TAKEN) == {"taken": 1, "layers": 1}
    assert held["problem"] is None and held["blocks"] > 1 and held["coarser"] == 0
    _matches(page, pattern, least=200)
    assert not errors, errors


@slow_without_a_graphics_card
def test_there_is_never_a_hole_while_blocks_are_on_their_way(pages, viewers, sheet):
    path, pattern = sheet
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=64)
    view.add(path, layer="sheet")
    page, errors = _open(pages, view)
    # Nothing but each tile's small copy is let in: the picture a moment after
    # opening, held still.
    page.evaluate("() => { window.mesospim.blocks.loading = false; }")
    _in_3d(page)
    _set_detail(page, 2)
    until(lambda: page.evaluate(STATUS), lambda seen: seen["tiles"] == 1 and seen["missing"] > 0)
    assert page.evaluate(STATUS)["blocks"] == 0
    # The small copy averages the lit plane with a dark one, so every square is
    # there at half its brightness: blurred in depth, and nowhere missing.
    _matches(page, pattern, halved=True, least=200)
    page.evaluate("() => { window.mesospim.blocks.loading = true; window.mesospim.blocks.pumpSoon(); }")
    _settled(page)
    _matches(page, pattern, least=200)
    assert not errors, errors


@slow_without_a_graphics_card
def test_zooming_out_does_not_blur_what_was_sharp(pages, viewers, sheet):
    path, pattern = sheet
    # A store small enough to be full when zoomed in, so that the coarser blocks
    # the wider view asks for have made room and must be loaded again.
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=24)
    view.add(path, layer="sheet")
    page, errors = _open(pages, view)
    _in_3d(page)
    _set_detail(page, 3)
    _settled(page)
    zoom = "(by) => { const z = window.viewer.perspectiveNavigationState.zoomFactor; z.value = z.value / by; }"
    page.evaluate(zoom, 6)
    _settled(page)
    # Zoomed out again with nothing new let in: the picture a moment after the zoom.
    page.evaluate("() => { window.mesospim.blocks.loading = false; }")
    page.evaluate(zoom, 1 / 6)
    seen = until(lambda: page.evaluate(STATUS), lambda seen: seen["missing"] > 0 and seen["finer"] > 0)
    assert seen["missing"] > 0 and seen["finer"] > 0, seen
    # The blocks waited for are drawn from the finer ones the store still holds,
    # not from the tile's small copy: every square at its full brightness.
    _matches(page, pattern, least=200)
    page.evaluate("() => { window.mesospim.blocks.loading = true; window.mesospim.blocks.pumpSoon(); }")
    done = _settled(page)
    assert done["finer"] == 0, done
    _matches(page, pattern, least=200)
    assert not errors, errors


@slow_without_a_graphics_card
def test_a_store_too_small_for_the_view_draws_coarser_and_still_right(pages, viewers, sheet):
    path, pattern = sheet
    # Room for eight blocks besides the tile's small copy; the view asks for eighty.
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=8)
    view.add(path, layer="sheet")
    page, errors = _open(pages, view)
    _in_3d(page)
    _set_detail(page, 2)
    held = _settled(page)
    assert held["room"] <= 16 and held["coarser"] >= 1, held
    assert held["claimed"] <= held["room"]
    _matches(page, pattern, least=200)
    zoom = "(by) => { const z = window.viewer.perspectiveNavigationState.zoomFactor; z.value = z.value / by; }"
    page.evaluate(zoom, 3)
    later = _settled(page)
    assert later["claimed"] <= later["room"], later
    _matches(page, pattern, least=10)
    # Zooming in further asks for other blocks than the store holds: old ones make room.
    page.evaluate(zoom, 9)
    close = _settled(page)
    assert close["evictions"] > 0 and close["claimed"] <= close["room"], close
    # Back at the first view the picture is the first one again: what is drawn
    # depends on the view alone, not on what was looked at before.
    page.evaluate(zoom, 1 / 27)
    back = _settled(page)
    assert back["byCopy"] == held["byCopy"] and back["coarser"] == held["coarser"], (held, back)
    _matches(page, pattern, least=200)
    assert not errors, errors


@slow_without_a_graphics_card
def test_a_store_of_a_few_slots_never_gets_stuck(pages, viewers, sheet):
    path, pattern = sheet
    # Seven slots to choose blocks for, at the finest Detail, with the eye close to
    # the corner where four blocks meet. Those four are wanted at their finest
    # whatever the store holds; they must not take every slot, or the block still
    # missing could never arrive and the picture would never be complete.
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=8)
    view.add(path, layer="sheet")
    page, errors = _open(pages, view)
    _in_3d(page)
    _set_detail(page, 3)
    _settled(page)
    zoom = "(by) => { const z = window.viewer.perspectiveNavigationState.zoomFactor; z.value = z.value / by; }"
    for by in (6, 1 / 6, 3, 2, 1 / 6):
        page.evaluate(zoom, by)
        held = _settled(page, timeout_s=20)
        assert held["missing"] == 0 and held["claimed"] < held["room"], held
    _matches(page, pattern, least=200)
    assert not errors, errors


@slow_without_a_graphics_card
def test_near_parts_come_from_finer_copies_than_far_parts(pages, viewers, sheet):
    path, pattern = sheet
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=96)
    view.add(path, layer="sheet")
    page, errors = _open(pages, view)
    _in_3d(page)
    _set_detail(page, 2)
    _settled(page)
    # Tilt the view far over and go close to one edge: that edge is near the eye,
    # the opposite one several times further away.
    page.evaluate(
        """() => { const v = window.viewer;
          const o = v.projectionOrientation.orientation; const a = 1.15 / 2;
          o[0] = Math.sin(a); o[1] = 0; o[2] = 0; o[3] = Math.cos(a); v.projectionOrientation.changed.dispatch();
          const z = v.perspectiveNavigationState.zoomFactor; z.value = z.value / 2.5; }"""
    )
    held = _settled(page)
    copies = sorted(int(copy) for copy in held["byCopy"])
    assert len(copies) >= 2, f"the whole view is drawn from one copy: {held['byCopy']}"
    _matches(page, pattern, least=10)
    assert not errors, errors


@slow_without_a_graphics_card
def test_the_min_projection_stays_with_the_engine(pages, viewers, sheet):
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=64)
    view.add(sheet[0], layer="sheet")
    page, errors = _open(pages, view)
    _in_3d(page)
    _settled(page)
    assert page.evaluate(TAKEN)["taken"] == 1
    page.click('.card.volume button[data-mode="min"]')
    until(lambda: page.evaluate(TAKEN), lambda seen: seen["taken"] == 0)
    page.click('.card.volume button[data-mode="max"]')
    until(lambda: page.evaluate(TAKEN), lambda seen: seen["taken"] == 1)
    _settled(page)
    assert not errors, errors


@slow_without_a_graphics_card
def test_the_operator_can_switch_between_the_two_drawings_and_read_the_store(pages, viewers, sheet):
    path, pattern = sheet
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=64)
    view.add(path, layer="sheet")
    page, errors = _open(pages, view)
    _in_3d(page)
    # At the finest Detail both drawings take the full-detail copy of this tile, so
    # both must show every square at its own brightness. (At a lower Detail the two
    # choose differently: the standard drawing takes one copy for the whole tile.)
    _set_detail(page, 4)
    _settled(page)
    row = page.locator(".card.volume .row.drawing")
    assert row.is_visible()
    assert page.locator('.card.volume button[data-drawing="blocks"]').get_attribute("class").split().count("on") == 1
    # The line under the row says how full the store is, in megabytes.
    reading = page.locator(".card.volume .blocks-reading")
    until(lambda: reading.inner_text(), lambda text: "of 64 MB in use" in text, timeout_s=5)
    # Back to the standard drawing: the engine draws the tile, and the store is given up.
    page.click('.card.volume button[data-drawing="standard"]')
    until(lambda: page.evaluate(TAKEN), lambda seen: seen["taken"] == 0)
    assert not reading.is_visible()
    pages.drawn(page, layers=1, sources=1, timeout_s=60)
    _picture_at_rest(page)
    _matches(page, pattern, least=200)
    # And to the blocks again: the same picture.
    page.click('.card.volume button[data-drawing="blocks"]')
    until(lambda: page.evaluate(TAKEN), lambda seen: seen["taken"] == 1)
    _settled(page)
    _matches(page, pattern, least=200)
    assert not errors, errors


@slow_without_a_graphics_card
def test_the_drawing_row_is_not_there_unless_the_trial_was_asked_for(pages, viewers, sheet):
    view = viewers(ui="simple")
    view.add(sheet[0], layer="sheet")
    page, errors = _open(pages, view)
    _in_3d(page)
    assert page.locator(".card.volume").is_visible()
    assert not page.locator(".card.volume .row.drawing").is_visible()
    assert not page.locator(".card.volume .blocks-reading").is_visible()
    assert not page.locator(".card.volume .row.speed").is_visible()
    assert not errors, errors


DIRECTION = "() => Array.from(window.viewer.perspectiveNavigationState.pose.orientation.orientation)"


@slow_without_a_graphics_card
def test_the_speed_of_both_drawings_can_be_measured(pages, viewers, sheet):
    """The measurement turns the specimen in each drawing, counts the pictures, and
    puts the view back as it was.

    The numbers themselves mean nothing on a computer without a graphics card. What
    is checked is that every number is there and makes sense, and that the view is
    left the way it was found."""
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=64)
    view.add(sheet[0], layer="sheet")
    page, errors = _open(pages, view)
    _in_3d(page)
    _settled(page)
    before = page.evaluate(DIRECTION)

    report = page.evaluate("() => window.mesospim.measure({ seconds: 1 })")
    assert list(report["drawings"]) == ["standard", "blocks"]
    assert report["screenPerSecond"] > 0 and report["largest3dTexture"] >= 256
    assert report["view"][0] > 0 and report["view"][1] > 0
    for name, result in report["drawings"].items():
        assert result["pictures"] >= 2, (name, result)
        assert 0 < result["perSecond"] <= report["screenPerSecond"] * 1.5, (name, result)
        assert result["pictureMs"] > 0 and result["longestWaitMs"] > 0, (name, result)
        assert result["completeMs"] is not None and result["afterSwitchMs"] is not None, (name, result)
    assert report["drawings"]["blocks"]["store"]["drawn"]["blocks"] == 1
    # The view is as it was: the same drawing, seen from the same direction.
    assert page.evaluate(STATUS)["enabled"] is True
    assert np.allclose(page.evaluate(DIRECTION), before, atol=1e-6)

    # The button in the 3D card does the same, and writes a line for each drawing.
    page.click('.card.volume button[data-action="measure"]')
    reading = page.locator(".card.volume .speed-reading")
    lines = until(lambda: reading.inner_text().splitlines(), lambda lines: len(lines) == 2 and lines[1].startswith("Blocks: "), timeout_s=120)
    for line, name in zip(lines, ("Standard", "Blocks")):
        assert re.fullmatch(
            name + r": [\d.]+ pictures? a second while turning( \(as many as the screen shows\))?, \d+ ms for one picture, "
            r"complete [\d.]+ s after letting go\.",
            line,
        ), line
    assert page.locator('.card.volume button[data-action="measure"]').is_enabled()
    assert np.allclose(page.evaluate(DIRECTION), before, atol=1e-6)
    # In the flat view there is nothing to turn, and the measurement says so.
    page.evaluate("() => window.viewer.layout.restoreState('xy')")
    told = page.evaluate("() => window.mesospim.measure({ seconds: 1 })")
    assert "3D" in told["problem"]
    assert not errors, errors


@slow_without_a_graphics_card
def test_an_acquisition_taken_off_the_view_gives_its_blocks_back(pages, viewers, sheet, tiles):
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=96)
    view.add(sheet[0], layer="sheet")
    view.add(tiles[0], layer="overview")
    page, errors = _open(pages, view)
    _in_3d(page)
    both = _settled(page)
    # The sheet has one channel and the other tile two: three small copies.
    assert both["small"] == 3 and both["drawn"] == {"blocks": 3, "waiting": 0, "engine": 0, "away": 0}, both
    view.remove("sheet")
    left = until(lambda: page.evaluate(STATUS), lambda seen: seen["small"] == 2 and seen["missing"] == 0, timeout_s=20)
    assert left["drawn"] == {"blocks": 2, "waiting": 0, "engine": 0, "away": 0}, left
    assert left["refused"] == {}
    assert not errors, errors


@slow_without_a_graphics_card
def test_more_tiles_than_the_store_has_room_for(pages, viewers, tmp_path):
    """Sixteen tiles in two channels, and a store with room for eight blocks.

    With every tile in view there is no room even for all the small copies. The
    tiles that get none are drawn the standard way, so the picture is complete all
    the same. Zoomed in on one tile, the small copies of the tiles that left the
    view make room, and what is in view is drawn from blocks."""
    from .test_many_tiles import _grid

    grid = _grid(tmp_path, 4, 4)
    seen = {}
    for drawing in ("engine", "blocks"):
        view = viewers(ui="simple", block_drawing=drawing == "blocks", block_memory_mb=4)
        for tile in grid:
            view.add(tile, layer="run")
        page, errors = _open(pages, view)
        _in_3d(page)
        if drawing == "engine":
            pages.drawn(page, layers=2, sources=16, timeout_s=90)
        else:
            def nobody_waits(status):
                return status["slots"] == 8 and status["drawn"]["waiting"] == 0 and status["missing"] == 0
            crowded = until(lambda: page.evaluate(STATUS), nobody_waits, timeout_s=90)
            assert crowded["drawn"]["blocks"] == 8 and crowded["drawn"]["engine"] == 24, crowded
            assert list(crowded["refused"].values()) == [24], crowded["refused"]
            assert crowded["coarser"] <= 12, "the count of coarser notches ran away"
        seen[drawing] = _picture_at_rest(page)
        assert not errors, errors
    blocks, engine = seen["blocks"], seen["engine"]
    apart = np.abs(blocks - engine).mean() / engine.mean()
    assert apart < 0.2, f"with the store full the picture is {apart:.0%} from the engine's"

    # Zoom in until one tile fills the view (the page still shows the block drawing).
    page.evaluate(
        """() => { const v = window.viewer, n = v.navigationState, space = n.position.coordinateSpace.value;
          const at = Float32Array.from(n.position.value);
          for (const name of ['x', 'y']) at[space.names.indexOf(name)] = 80e-6 / space.scales[space.names.indexOf(name)];
          n.position.value = at;
          const z = v.perspectiveNavigationState.zoomFactor; z.value = z.value / 5; }"""
    )

    def in_view_from_blocks(status):
        drawn = status["drawn"]
        return drawn["blocks"] >= 2 and drawn["waiting"] == 0 and drawn["engine"] == 0 and status["missing"] == 0
    near = until(lambda: page.evaluate(STATUS), in_view_from_blocks, timeout_s=90)
    assert near["drawn"]["away"] >= 20, near
    assert near["coarser"] <= 12
    assert page.evaluate(LIT)["lit"] > 1000
    assert not errors, errors


@slow_without_a_graphics_card
def test_the_blend_projection_looks_alike_from_fine_and_from_coarse_copies(pages, viewers, tiles):
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=96)
    view.add(tiles[0], layer="overview")
    page, errors = _open(pages, view)
    # First nothing but the tile's small copy is let in, then everything the view
    # asks for: the coarsest and the finest picture this tile can give.
    page.evaluate("() => { window.mesospim.blocks.loading = false; }")
    _in_3d(page)
    page.click('.card.volume button[data-mode="on"]')
    _set_detail(page, 3)
    coarse_held = until(lambda: page.evaluate(STATUS), lambda seen: seen["tiles"] == 2 and seen["missing"] > 0)
    coarse = page.evaluate(LIT)
    page.evaluate("() => { window.mesospim.blocks.loading = true; window.mesospim.blocks.pumpSoon(); }")
    fine_held = _settled(page)
    fine = page.evaluate(LIT)
    assert coarse["lit"] > 100 and fine["lit"] > 100, (coarse, fine)
    assert coarse_held["blocks"] == 0 and fine_held["blocks"] > 0, (coarse_held, fine_held)
    # The same specimen hides and glows as much whichever copy it is drawn from:
    # the picture as a whole keeps its brightness to within a quarter.
    assert 0.75 < fine["sum"] / coarse["sum"] < 1.33, (coarse, fine)
    assert not errors, errors


@slow_without_a_graphics_card
def test_another_time_point_replaces_the_picture_without_a_dark_moment(pages, viewers, stacks):
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=96)
    view.add(stacks[0], layer="overview")
    page, errors = _open(pages, view)
    _in_3d(page)
    first = _settled(page)
    assert page.evaluate(TAKEN) == {"taken": 2, "layers": 2}
    assert first["small"] == 2, "one small copy for each of the two channels"
    assert page.evaluate(LIT)["lit"] > 100
    # The time is stepped and the picture is read several times straight away,
    # while the blocks of the new time point are still on their way. The picture
    # of the time point shown until now must stay until they have arrived.
    _set_slider(page, "#slider-t", 2)
    darkest = min(page.evaluate(LIT)["lit"] for _ in range(4))
    assert darkest > 100, "the picture went dark while the next time point loaded"
    later = _settled(page)
    assert later["small"] == 2, "the earlier time point's small copies have made room"
    assert later["uploads"] > first["uploads"]
    assert page.evaluate(LIT)["lit"] > 100
    assert not errors, errors


# The histogram the contrast panel draws for the first tile: the span of brightness
# it covers and how many voxels were counted in each of its 256 columns.
HISTOGRAM = """() => { const v = window.viewer, d = v.display; d.draw(); const gl = d.gl;
  for (const m of v.layerManager.managedLayers) for (const rl of m.layer.renderLayers) {
    if (!('depthSamplesTarget' in rl)) continue;
    const spec = rl.dataHistogramSpecifications;
    if (spec.visibleHistograms === 0) return null;
    spec.getFramebuffers(gl)[0].bind(256, 1);
    const p = new Float32Array(256 * 4); gl.readPixels(0, 0, 256, 1, gl.RGBA, gl.FLOAT, p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { window: Array.from(spec.bounds.value[0]), counts: Array.from({length: 256}, (_, i) => p[i * 4]) };
  } return null; }"""


@slow_without_a_graphics_card
def test_the_contrast_panel_gets_its_histogram_from_the_blocks(pages, viewers, sheet):
    seen = {}
    for drawing in ("blocks", "engine"):
        view = viewers(ui="simple", block_drawing=drawing == "blocks", block_memory_mb=96)
        view.add(sheet[0], layer="sheet")
        page, errors = _open(pages, view)
        _in_3d(page)
        if drawing == "blocks":
            _settled(page)
        found = until(lambda: page.evaluate(HISTOGRAM), lambda h: h is not None and sum(h["counts"]) > 0)
        seen[drawing] = found
        assert not errors, errors
    blocks, engine = seen["blocks"], seen["engine"]
    assert blocks["window"] == engine["window"]
    # The same columns are filled: one for the dark ground and one for each of the
    # brightnesses the lit squares have.
    filled = {name: {column for column, count in enumerate(found["counts"]) if count > 0} for name, found in seen.items()}
    assert filled["blocks"] == filled["engine"], filled
    assert len(filled["blocks"]) > 4, "only the dark ground was counted"
    # About one voxel in a hundred of this tile is lit, in both drawings' count.
    for name, found in seen.items():
        lit = sum(found["counts"][2:]) / sum(found["counts"])
        assert 0.003 < lit < 0.05, (name, lit)


# The picture as a coarse grid: the mean brightness of every patch of 20 by 20 pixels.
PATCHES = "() => {" + _PICTURE_PIXELS + """
  const side = 20, columns = Math.floor(w / side), rows = Math.floor(h / side), out = [];
  for (let r = 0; r < rows; ++r) for (let c = 0; c < columns; ++c) {
    let sum = 0;
    for (let y = r * side; y < (r + 1) * side; ++y) for (let x = c * side; x < (c + 1) * side; ++x) {
      const i = 4 * (y * w + x); sum += Math.max(p[i], p[i + 1], p[i + 2]);
    }
    out.push(sum / (side * side));
  }
  return out; }"""


def _picture_at_rest(page) -> np.ndarray:
    """The picture in patches, once it has stopped changing: either drawing
    sharpens its picture for a moment after the last data has arrived."""
    before = np.array(page.evaluate(PATCHES))
    deadline = time.time() + 60
    while time.time() < deadline:
        time.sleep(1.0)
        now = np.array(page.evaluate(PATCHES))
        if now.mean() > 0 and np.abs(now - before).mean() < 0.002 * now.mean():
            return now
        before = now
    raise AssertionError("the picture kept changing for a minute")


@slow_without_a_graphics_card
@pytest.mark.parametrize("mode", ["max", "on"])
def test_four_tiles_in_two_channels_look_as_the_engine_draws_them(pages, viewers, tiles, mode):
    seen = {}
    for drawing in ("blocks", "engine"):
        view = viewers(ui="simple", block_drawing=drawing == "blocks", block_memory_mb=96)
        for tile in tiles:
            view.add(tile, layer="overview")
        page, errors = _open(pages, view)
        _in_3d(page)
        page.click(f'.card.volume button[data-mode="{mode}"]')
        _set_detail(page, 3)
        if drawing == "blocks":
            _settled(page)
            assert page.evaluate(TAKEN) == {"taken": 8, "layers": 8}
        else:
            pages.drawn(page, layers=2, sources=4, timeout_s=60)
        seen[drawing] = _picture_at_rest(page)
        assert not errors, errors
    blocks, engine = seen["blocks"], seen["engine"]
    assert engine.mean() > 2, "the engine's picture is dark: nothing to compare with"
    # Patch by patch the two pictures differ by a small part of their brightness.
    # They cannot be equal: the two drawings step along the line of sight at
    # different places, which matters most in the Blend projection.
    apart = np.abs(blocks - engine).mean() / engine.mean()
    assert apart < (0.08 if mode == "max" else 0.25), f"the pictures are {apart:.0%} apart"
    assert 0.8 < blocks.sum() / engine.sum() < 1.25


# Where on the page a place of the first tile is drawn (named in voxels of its
# finest copy), and which voxel of that tile the engine says lies under the pointer.
ON_PAGE = """([x, y, z]) => {
  const v = window.viewer, display = v.display;
  let panel = null; for (const p of display.panels) if ('sliceViews' in p) panel = p;
  let found = null;
  for (const m of v.layerManager.managedLayers) for (const rl of m.layer.renderLayers) {
    if (!('depthSamplesTarget' in rl)) continue;
    const a = panel.visibleLayerTracker.visibleLayers.get(rl); if (a && !found) found = a;
  }
  const T = found.state.sources.value[0][0].chunkLayout.transform;
  const M = panel.projectionParameters.value.viewProjectionMat;
  const g = [0, 1, 2].map((i) => T[i] * x + T[4 + i] * y + T[8 + i] * z + T[12 + i]);
  const c = [0, 1, 2, 3].map((i) => M[i] * g[0] + M[4 + i] * g[1] + M[8 + i] * g[2] + M[12 + i]);
  const box = panel.element.getBoundingClientRect();
  return [box.left + (c[0] / c[3] + 1) / 2 * box.width, box.top + (1 - c[1] / c[3]) / 2 * box.height];
}"""

UNDER_POINTER = """() => {
  const v = window.viewer, mouse = v.mouseState;
  if (!mouse.active || mouse.pickedRenderLayer === null) return null;
  let panel = null; for (const p of v.display.panels) if ('sliceViews' in p) panel = p;
  let found = null;
  for (const m of v.layerManager.managedLayers) for (const rl of m.layer.renderLayers) {
    if (!('depthSamplesTarget' in rl)) continue;
    const a = panel.visibleLayerTracker.visibleLayers.get(rl); if (a && !found) found = a;
  }
  const T = found.state.sources.value[0][0].chunkLayout.transform;
  const shown = panel.navigationState.pose.displayDimensions.value.displayDimensionIndices;
  // The made-up tile is not turned, so each side can be worked back on its own.
  return [0, 1, 2].map((i) => (mouse.position[shown[i]] - T[12 + i]) / T[5 * i]);
}"""


@slow_without_a_graphics_card
def test_pointing_at_the_picture_names_the_place_in_the_specimen(pages, viewers, sheet):
    path, pattern = sheet
    column, row = 9, 6
    seen = {}
    for drawing in ("blocks", "engine"):
        view = viewers(ui="simple", block_drawing=drawing == "blocks", block_memory_mb=96)
        view.add(path, layer="sheet")
        page, errors = _open(pages, view)
        _in_3d(page)
        _set_detail(page, 3)
        if drawing == "blocks":
            _settled(page)
        else:
            pages.drawn(page, layers=1, sources=1, timeout_s=60)
        x, y = page.evaluate(ON_PAGE, [(column + 0.5) * SQUARE, (row + 0.5) * SQUARE, LIT_PLANE + 0.5])
        page.mouse.move(x - 3, y - 3)
        page.mouse.move(x, y)
        seen[drawing] = until(lambda: page.evaluate(UNDER_POINTER), lambda at: at is not None, timeout_s=15)
        assert not errors, errors
    for drawing, at in seen.items():
        # The brightest thing along this line of sight is the lit plane, in the
        # square pointed at.
        assert abs(at[0] - (column + 0.5) * SQUARE) < SQUARE / 2, (drawing, at)
        assert abs(at[1] - (row + 0.5) * SQUARE) < SQUARE / 2, (drawing, at)
        assert abs(at[2] - (LIT_PLANE + 0.5)) < 4, (drawing, at)
    assert abs(seen["blocks"][2] - seen["engine"][2]) < 4, seen


# Whether every channel shown has had its contrast set. The viewer measures the
# contrast on the flat view only, so a run is looked at flat first, as an operator
# would, and in 3D once its brightness is known.
CONTRAST_SET = """() => { const layers = window.viewer.layerManager.managedLayers;
  return layers.length > 0 && layers.every((m) => {
    const range = m.layer.shaderControlState?.value.get('contrast')?.trackable.value.range;
    return range !== undefined && range[1] < 65535; }); }"""


@slow_without_a_graphics_card
@pytest.mark.parametrize("mode", ["disk", "feed"])
def test_a_run_being_recorded_is_shown_in_3d_and_ends_up_drawn_from_blocks(pages, viewers, tmp_path, mode):
    """A run written by the microscope's own writer, looked at in 3D while it lands.
    Once the viewer only watches the folder ("disk"), and once it is also handed the
    camera's frames as mesoSPIM-control hands them over ("feed")."""
    unavailable = realistic.writer_available()
    if unavailable:
        pytest.skip(unavailable)
    tiles, channels = 2, ("488", "561")
    view = viewers(ui="simple", block_drawing=True, block_memory_mb=96)
    library = Library(view)
    library.watch(tmp_path)
    page, errors = pages.open(view.start(), width=1100, height=700)
    mishaps: list[str] = []
    over = threading.Event()

    def look_once_a_second() -> None:  # the window's timer
        while not over.is_set():
            try:
                library.poll()
            except Exception as mishap:  # noqa: BLE001 -- told to the test below
                mishaps.append(f"poll: {mishap!r}")
            over.wait(1.0)

    def camera(what: str, *said) -> None:  # mesoSPIM_VolumeViewer.Feed, without Qt
        try:
            if what == "begin":
                library.begin_stack(said[0])
            elif what == "plane":
                library.add_plane(*said)
            elif what == "end":
                library.end_stack()
            elif what == "finished":
                library.end_run()
        except Exception as mishap:  # noqa: BLE001
            mishaps.append(f"{what}: {mishap!r}")

    def acquire() -> None:
        try:
            realistic.acquire(
                tmp_path, tiles=tiles, channels=channels, planes=128, size=256, fps=24.0,
                camera=camera if mode == "feed" else None,
            )
        except Exception as mishap:  # noqa: BLE001
            mishaps.append(f"writer: {mishap!r}")

    threading.Thread(target=look_once_a_second, daemon=True).start()
    writer = threading.Thread(target=acquire, daemon=True)
    began = time.time()
    writer.start()
    in_3d = False
    taken_meanwhile, lit_meanwhile = [], []
    try:
        while writer.is_alive() and time.time() - began < 180:
            if not in_3d and page.evaluate(CONTRAST_SET):
                _in_3d(page)
                in_3d = True
            if in_3d:
                taken_meanwhile.append(page.evaluate(TAKEN))
                lit_meanwhile.append(page.evaluate(LIT)["lit"])
            time.sleep(0.5)
        assert not writer.is_alive(), "the writer did not finish"
        assert in_3d, "the run never appeared in the page"
        # In the end every tile and channel is drawn from blocks, and completely.
        until(lambda: page.evaluate(TAKEN), lambda seen: seen == {"taken": tiles * len(channels), "layers": tiles * len(channels)}, timeout_s=90)
        # With the finest Detail the view asks for more than the small copies.
        _set_detail(page, 3)
        held = _settled(page, timeout_s=90)
    finally:
        over.set()
    assert not mishaps, mishaps
    assert not errors, errors
    assert held["small"] == tiles * len(channels) and held["blocks"] > 0, held
    assert page.evaluate(LIT)["lit"] > 3000
    # While it ran the picture was there and grew, as the planes landed on disk.
    assert max(lit_meanwhile) > 3000, lit_meanwhile
    assert any(seen["taken"] > 0 for seen in taken_meanwhile), "no tile was drawn from blocks before the run was over"
