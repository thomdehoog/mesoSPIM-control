/**
 * The sums behind the 3D view's block store: how a tile is cut into blocks, and
 * which copy of the image each part of the tile should be drawn from.
 *
 * Some words first. An OME-Zarr store holds an image several times over: once at
 * full size, and then in smaller and smaller *copies* (the "pyramid"). Here every
 * copy is thought of as a grid of *blocks*, each 64 voxels along a side. One block
 * is small enough to send to the graphics card quickly, and the same size for
 * every copy, so a block of a coarse copy covers more of the specimen than a block
 * of a fine one.
 *
 * Nothing in this file touches the graphics card or the network. It only does
 * arithmetic, so that it can be read and checked on its own.
 */
import { mat4 } from "neuroglancer/unstable/util/geom.js";

/** The side of a block, in voxels. */
export const SIDE = 64;
/** At most this many copies of one tile, the small extra copy included. */
export const MOST_COPIES = 12;
/**
 * When the store cannot hold everything the view asks for, the parts away from
 * the middle of the picture give way first. At the upper and lower edge of the
 * picture a voxel may come out this many times larger again than in the middle
 * (1 + 3 = 4 times: two copies coarser) before the middle gives way too.
 */
export const FAR_GIVES_WAY = 3;

const near = (a, b, tolerance = 1e-3) => Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * Describe one tile from the engine's list of its copies (finest first).
 *
 * Returns, for every copy, how its voxels lie in the finest copy's voxels (a
 * scale and a shift along x, y and z), how many voxels and blocks it has, and
 * how its chunks are cut. Returns null when the tile is of a kind the block
 * store does not handle, with the reason in `why.reason`; the engine's own 3D
 * drawing then shows that tile, as it always did.
 */
export function describeTile(scales, why = {}) {
  const refuse = (reason) => {
    why.reason = reason;
    return null;
  };
  if (!scales || scales.length === 0) return refuse("it has no copies");
  if (scales.length >= MOST_COPIES) return refuse("it has too many copies");
  const finest = scales[0];
  const toGlobal = finest.chunkLayout.transform;
  // How long one voxel of the finest copy is along each of its axes, in the units
  // the 3D view measures in. A tile that is sheared (its axes not at right angles)
  // is left to the engine.
  const voxel = [0, 1, 2].map((i) => Math.hypot(toGlobal[4 * i], toGlobal[4 * i + 1], toGlobal[4 * i + 2]));
  for (let i = 0; i < 3; ++i) {
    for (let j = i + 1; j < 3; ++j) {
      const dot = toGlobal[4 * i] * toGlobal[4 * j] + toGlobal[4 * i + 1] * toGlobal[4 * j + 1] + toGlobal[4 * i + 2] * toGlobal[4 * j + 2];
      if (Math.abs(dot) > 1e-4 * voxel[i] * voxel[j]) return refuse("its axes are not at right angles");
    }
  }
  const copies = [];
  const fromFinest = mat4.create();
  const inverse = mat4.create();
  for (const copy of scales) {
    const { source, chunkDisplayDimensionIndices: shown } = copy;
    const { rank, chunkDataSize } = source.spec;
    if (copy.chunkTransform.channelToChunkDimensionIndices.length !== 0) return refuse("it mixes several channels in one layer");
    if (shown.length < 3 || shown[0] >= rank || shown[1] >= rank || shown[2] >= rank || shown[0] < 0 || shown[1] < 0 || shown[2] < 0) {
      return refuse("it is not three-dimensional");
    }
    if (mat4.invert(inverse, copy.chunkLayout.transform) === null) return refuse("it cannot be placed");
    mat4.multiply(fromFinest, inverse, toGlobal);
    for (const [row, column] of [[0, 1], [0, 2], [1, 0], [1, 2], [2, 0], [2, 1]]) {
      if (Math.abs(fromFinest[4 * column + row]) > 1e-5) return refuse("its copies are turned against each other");
    }
    const measured = [fromFinest[0], fromFinest[5], fromFinest[10]];
    const factor = measured.map((s) => Math.round(1 / s));
    if (measured.some((s, i) => !(s > 0) || factor[i] < 1 || !near(1 / s, factor[i]))) {
      return refuse("its copies are not smaller by whole numbers");
    }
    // The engine keeps its numbers at single precision. The whole-number factor is
    // exact, and a shift of a few billionths of a voxel is rounding, not a shift.
    const scale = factor.map((f) => 1 / f);
    const shift = [fromFinest[12], fromFinest[13], fromFinest[14]].map((s) => (Math.abs(s) < 1e-5 ? 0 : s));
    const lower = Array.from(copy.lowerClipDisplayBound);
    const voxels = Array.from(copy.upperClipDisplayBound);
    if (lower.some((n) => n !== 0) || voxels.some((n) => !(n > 0) || n !== Math.round(n))) return refuse("it does not start at its first voxel");
    copies.push({
      source: copy,
      scale,
      shift,
      factor,
      voxels,
      grid: voxels.map((n) => Math.ceil(n / SIDE)),
      chunk: [0, 1, 2].map((i) => chunkDataSize[shown[i]]),
    });
  }
  for (let i = 1; i < copies.length; ++i) {
    if (copies[i].factor.some((f, axis) => f < copies[i - 1].factor[axis])) return refuse("its copies are not in order");
  }
  return {
    copies,
    voxel,
    toGlobal: Float32Array.from(toGlobal),
    lower: [0, 0, 0],
    upper: copies[0].voxels.slice(),
  };
}

/**
 * Add the tile's small extra copy to its description: one block for the whole
 * tile, made by averaging `factors` voxels of copy number `from` along x, y, z.
 */
export function withSmallCopy(tile, from, factors, voxels) {
  const base = tile.copies[from];
  const small = {
    source: null,
    small: true,
    scale: base.scale.map((s, i) => s / factors[i]),
    shift: base.shift.map((s, i) => s / factors[i]),
    factor: base.factor.map((f, i) => f * factors[i]),
    voxels: voxels.slice(),
    grid: [1, 1, 1],
    chunk: voxels.slice(),
  };
  return small;
}

/**
 * The lookup table of a tile has one entry for every block of one of its copies,
 * the "table copy": the finest copy the view asks for at the moment. A tile seen
 * from far away therefore has a table of a few entries, and only a tile seen from
 * close by has a large one.
 *
 * This says which block of `copy` (the table copy or a coarser one) the entry at
 * `cell` belongs to, along one axis. The entry's middle decides, because the
 * copies can lie shifted against each other by part of a voxel.
 */
export function blockOfCell(table, copy, axis, cell) {
  const middle = ((cell + 0.5) * SIDE - table.shift[axis]) / table.scale[axis];
  const at = middle * copy.scale[axis] + copy.shift[axis];
  return Math.min(copy.grid[axis] - 1, Math.max(0, Math.floor(at / SIDE)));
}

/**
 * The table entries that a block of `copy` covers, along one axis: `[first, last]`.
 * It is the exact inverse of `blockOfCell`, so every entry belongs to one block.
 */
export function cellsOfBlock(table, copy, axis, block) {
  const cells = table.grid[axis];
  const ratio = copy.scale[axis] / table.scale[axis];
  const edge = (b) => Math.ceil(((b * SIDE - copy.shift[axis]) / ratio + table.shift[axis]) / SIDE - 0.5);
  const first = block <= 0 ? 0 : Math.min(cells, Math.max(0, edge(block)));
  const last = block >= copy.grid[axis] - 1 ? cells - 1 : Math.min(cells, Math.max(0, edge(block + 1))) - 1;
  return [first, last];
}

/**
 * The block of a coarser copy that a block of `copy` lies in. The middle of the
 * finer block decides, for the same reason as in `blockOfCell`.
 */
export function blockAround(tile, copy, block, coarser, out = [0, 0, 0]) {
  for (let axis = 0; axis < 3; ++axis) {
    const low = Math.max(tile.lower[axis], (block[axis] * SIDE - copy.shift[axis]) / copy.scale[axis]);
    const high = Math.min(tile.upper[axis], ((block[axis] + 1) * SIDE - copy.shift[axis]) / copy.scale[axis]);
    const at = ((low + high) / 2) * coarser.scale[axis] + coarser.shift[axis];
    out[axis] = Math.min(coarser.grid[axis] - 1, Math.max(0, Math.floor(at / SIDE)));
  }
  return out;
}

/** The box a block covers, in voxels of the finest copy: `[lowX, lowY, lowZ, highX, highY, highZ]`. */
export function boxOfBlock(tile, copy, block, out = new Float64Array(6)) {
  for (let axis = 0; axis < 3; ++axis) {
    const low = (block[axis] * SIDE - copy.shift[axis]) / copy.scale[axis];
    const high = ((block[axis] + 1) * SIDE - copy.shift[axis]) / copy.scale[axis];
    out[axis] = Math.max(tile.lower[axis], low);
    out[axis + 3] = Math.min(tile.upper[axis], high);
  }
  return out;
}

/**
 * Where the eye is and how large things appear, for one tile.
 *
 * `eye` is the eye in the tile's own frame, measured in the 3D view's units of
 * length (so a sphere round it is a sphere, whatever the shape of a voxel).
 * `pixelsPerLength` says how many pixels of the screen one unit of length covers
 * at distance one from the eye; with a view that has no perspective it is the
 * same at every distance, and `flat` is true.
 */
export function eyeOf(tile, projection, height) {
  const { invViewMatrix, projectionMat, viewMatrix } = projection;
  const flat = projectionMat[11] === 0;
  const fromGlobal = mat4.invert(mat4.create(), tile.toGlobal);
  // The eye sits at the origin of the view's own frame.
  const eyeGlobal = [invViewMatrix[12], invViewMatrix[13], invViewMatrix[14]];
  const local = (point) => [0, 1, 2].map(
    (i) => (fromGlobal[i] * point[0] + fromGlobal[4 + i] * point[1] + fromGlobal[8 + i] * point[2] + fromGlobal[12 + i]) * tile.voxel[i],
  );
  // One unit of length in the picture's space is this many units in the view's frame.
  const zoom = Math.cbrt(Math.abs(
    viewMatrix[0] * (viewMatrix[5] * viewMatrix[10] - viewMatrix[6] * viewMatrix[9])
    - viewMatrix[4] * (viewMatrix[1] * viewMatrix[10] - viewMatrix[2] * viewMatrix[9])
    + viewMatrix[8] * (viewMatrix[1] * viewMatrix[6] - viewMatrix[2] * viewMatrix[5]),
  ));
  const half = (Math.abs(projectionMat[5]) * height) / 2;
  let forward = null;
  if (flat) {
    // Without perspective every line of sight runs the same way: along the view's depth.
    const ahead = local([eyeGlobal[0] - invViewMatrix[8], eyeGlobal[1] - invViewMatrix[9], eyeGlobal[2] - invViewMatrix[10]]);
    const eye = local(eyeGlobal);
    const length = Math.hypot(ahead[0] - eye[0], ahead[1] - eye[1], ahead[2] - eye[2]) || 1;
    forward = [0, 1, 2].map((i) => (ahead[i] - eye[i]) / length);
  }
  // The line through the middle of the picture, and how far the picture reaches
  // above and below it: at any distance without perspective, and at distance one
  // from the eye with it. Used only when the store is too small (`limit`).
  const eye = local(eyeGlobal);
  const ahead = local([eyeGlobal[0] - invViewMatrix[8], eyeGlobal[1] - invViewMatrix[9], eyeGlobal[2] - invViewMatrix[10]]);
  const length = Math.hypot(ahead[0] - eye[0], ahead[1] - eye[1], ahead[2] - eye[2]) || 1;
  const axis = [0, 1, 2].map((i) => (ahead[i] - eye[i]) / length);
  const pixelsPerLength = flat ? half * zoom : half;
  return { eye, flat, forward, pixelsPerLength, axis, reach: height / 2 / pixelsPerLength };
}

/**
 * Choose, for one tile, the blocks the view needs.
 *
 * The rule starts from the tile's small copy, which is always there, and asks of
 * each block in view: would a finer copy still be coarse enough to be worth its
 * memory? A voxel of a finer copy is measured on the screen along each of its
 * three sides separately, because our voxels are not cubes and the writer's first
 * smaller copies halve only the two sides of the camera image. Only the sides
 * that really get finer are looked at. If the larger of them still covers at
 * least `pixels` pixels of the screen, the block is replaced by the blocks of the
 * next finer copy that lie in it, and the same question is asked of each of them.
 *
 * `visit(copyNumber, block, distance)` is called for every block chosen. The
 * function stops early, and returns false, once it has chosen more than `most`.
 *
 * `limit` is for a store that cannot hold all of that. Above zero, a finer copy
 * is taken only where its voxels cover at least `limit` pixels in the middle of
 * the picture, and up to `1 + FAR_GIVES_WAY` times as many towards its edges. So
 * the larger `limit` is, the fewer blocks are chosen, and the parts away from
 * the middle give way first. It never makes a part finer than `pixels` asks.
 */
export function chooseBlocks(tile, view, planes, pixels, most, visible, visit, limit = 0) {
  const { eye, flat, forward, pixelsPerLength, axis, reach } = view;
  const { copies, voxel } = tile;
  const box = new Float64Array(6);
  let chosen = 0;
  // The blocks still to look at, as copy number and block position.
  const stack = [];
  const top = copies.length - 1;
  for (let z = 0; z < copies[top].grid[2]; ++z) {
    for (let y = 0; y < copies[top].grid[1]; ++y) {
      for (let x = 0; x < copies[top].grid[0]; ++x) stack.push(top, x, y, z);
    }
  }
  const block = [0, 0, 0];
  while (stack.length > 0) {
    block[2] = stack.pop();
    block[1] = stack.pop();
    block[0] = stack.pop();
    const number = stack.pop();
    const copy = copies[number];
    boxOfBlock(tile, copy, block, box);
    if (box[3] <= box[0] || box[4] <= box[1] || box[5] <= box[2]) continue;
    if (!visible(box[0], box[1], box[2], box[3], box[4], box[5], planes)) continue;
    // The nearest point of the block to the eye, and the direction it is seen from.
    let squared = 0;
    let radius = 0;
    const toward = [0, 0, 0];
    for (let i = 0; i < 3; ++i) {
      const low = box[i] * voxel[i];
      const high = box[i + 3] * voxel[i];
      const nearest = Math.min(high, Math.max(low, eye[i]));
      squared += (nearest - eye[i]) ** 2;
      radius += ((high - low) / 2) ** 2;
      toward[i] = (low + high) / 2 - eye[i];
    }
    const distance = Math.sqrt(squared);
    // How many pixels a voxel of a finer copy must cover here to be worth taking.
    let worth = pixels;
    if (limit > 0) {
      // How far the block lies from the line through the middle of the picture: 0
      // when a ball round the block touches that line, 1 from the picture's upper
      // or lower edge outwards. A block always counts as at least as near the
      // middle as the finer blocks inside it, so the middle is never cut off.
      radius = Math.sqrt(radius);
      const along = toward[0] * axis[0] + toward[1] * axis[1] + toward[2] * axis[2];
      const fromEye = toward[0] * toward[0] + toward[1] * toward[1] + toward[2] * toward[2];
      const aside = Math.max(0, Math.sqrt(Math.max(0, fromEye - along * along)) - radius);
      const edge = reach * (flat ? 1 : Math.abs(along) + radius);
      worth = Math.max(pixels, limit * (1 + FAR_GIVES_WAY * Math.min(1, aside / Math.max(edge, 1e-9))));
    }
    let sight = forward;
    if (!flat) {
      const length = Math.hypot(toward[0], toward[1], toward[2]) || 1;
      sight = [toward[0] / length, toward[1] / length, toward[2] / length];
    }
    // Would a finer copy still be coarse enough to be worth having? Every finer copy
    // is asked in turn, not only the next one. The next one may be finer only along
    // a side that is seen end-on from here (the writer's copies halve the sides of
    // the camera image first, and a tile's small copy may differ from the coarsest
    // saved copy only in depth), while the one after it is finer along a side that
    // is seen in full.
    let finer = false;
    for (let j = number; j > 0 && !finer; --j) {
      const next = copies[j - 1];
      // The size on the screen of a voxel of that finer copy, along each side that
      // gets finer. A side seen end-on covers nothing, however long it is.
      let across = 0;
      for (let i = 0; i < 3; ++i) {
        if (next.factor[i] >= copies[j].factor[i]) continue;
        const length = voxel[i] * next.factor[i] * Math.sqrt(Math.max(0, 1 - sight[i] * sight[i]));
        across = Math.max(across, length);
      }
      // Never closer than a hair, so that a block the eye sits inside is drawn at its finest.
      const onScreen = flat ? across * pixelsPerLength : (across * pixelsPerLength) / Math.max(distance, 1e-6 * across);
      finer = across > 0 && onScreen >= worth;
    }
    if (!finer) {
      visit(number, block, distance);
      if (++chosen > most) return false;
      continue;
    }
    const next = copies[number - 1];
    const first = [0, 0, 0];
    const last = [0, 0, 0];
    for (let i = 0; i < 3; ++i) {
      // The finer blocks that lie inside this one. The copies can be shifted against
      // each other by part of a voxel, so the edges are found from the box itself.
      const low = box[i] * next.scale[i] + next.shift[i];
      const high = box[i + 3] * next.scale[i] + next.shift[i];
      // (The hair's breadth keeps an edge that falls exactly between two blocks
      // from landing on the wrong side through rounding.)
      first[i] = Math.min(next.grid[i] - 1, Math.max(0, Math.floor((low + 0.5) / SIDE + 1e-4)));
      last[i] = Math.min(next.grid[i] - 1, Math.max(first[i], Math.ceil((high - 0.5) / SIDE - 1e-4) - 1));
    }
    for (let z = first[2]; z <= last[2]; ++z) {
      for (let y = first[1]; y <= last[1]; ++y) {
        for (let x = first[0]; x <= last[0]; ++x) stack.push(number - 1, x, y, z);
      }
    }
  }
  return true;
}
