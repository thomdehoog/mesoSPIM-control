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

import shutil
import struct
import subprocess
import time
from urllib.parse import urlsplit

import numpy as np
import pytest

from mesoSPIM.src.mesospim_viewer import PAGE_DIR

from . import stores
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

LIT = """() => { const d = window.viewer.display; d.draw(); const gl = d.gl;
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, p = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, p);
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
    # Zooming in asks for other blocks than the store holds: old ones make room.
    page.evaluate("() => { const z = window.viewer.perspectiveNavigationState.zoomFactor; z.value = z.value / 3; }")
    later = _settled(page)
    assert later["evictions"] > 0 and later["claimed"] <= later["room"], later
    _matches(page, pattern, least=10)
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
