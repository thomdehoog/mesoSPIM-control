/**
 * A check of the sums in src/engine/blocks_geometry.js, run with plain Node:
 *
 *     node checks/blocks_geometry.mjs
 *
 * It needs no browser and no graphics card. It makes up tiles the way the
 * engine describes them, of the sizes the microscope's writer saves, and asks
 * three things of the sums:
 *
 * 1. Does every entry of a tile's lookup table belong to exactly one block of
 *    every copy, whichever copy the table is made for?
 * 2. Do the blocks the rule chooses cover the whole tile, each part once?
 * 3. Does the rule take finer copies near the eye than far from it, and does
 *    it leave alone a side of the voxels that is seen end-on?
 * 4. When the store is too small (a limit is given): are fewer blocks chosen the
 *    larger the limit, do they still cover the tile, and is the finest block
 *    chosen one on the line of sight through the middle of the picture?
 *
 * It prints one line per question and ends with an error when an answer is no.
 */
import { mat4 } from "neuroglancer/unstable/util/geom.js";
import { SIDE, blockAround, blockOfCell, boxOfBlock, cellsOfBlock, chooseBlocks, describeTile, eyeOf, withSmallCopy } from "../src/engine/blocks_geometry.js";

let failed = 0;
function check(what, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failed += 1;
}

/** A tile as the engine lists it: `sizes` are x, y, z voxels of each copy, finest first. */
function engineTile(sizes, voxel = [1, 1, 5]) {
  const [fx, fy, fz] = sizes[0];
  return sizes.map(([x, y, z]) => {
    // A copy's voxel is so many of the finest voxels; its corner sits half a
    // voxel before its first voxel's middle, as the engine places it.
    const f = [Math.round(fx / x), Math.round(fy / y), Math.round(fz / z)];
    const transform = mat4.create();
    for (let i = 0; i < 3; ++i) {
      transform[5 * i] = voxel[i] * f[i];
      transform[12 + i] = -0.5 * voxel[i] * f[i];
    }
    return {
      chunkLayout: { transform },
      chunkDisplayDimensionIndices: [0, 1, 2],
      chunkTransform: { channelToChunkDimensionIndices: [] },
      lowerClipDisplayBound: [0, 0, 0],
      upperClipDisplayBound: [x, y, z],
      source: { spec: { rank: 3, chunkDataSize: [64, 64, 64] } },
    };
  });
}

function withSmall(tile) {
  const last = tile.copies[tile.copies.length - 1];
  const factors = last.voxels.map((n) => Math.ceil(n / SIDE));
  tile.copies.push(withSmallCopy(tile, tile.copies.length - 1, factors, last.voxels.map((n, i) => Math.ceil(n / factors[i]))));
  return tile;
}

// The writer halves the two sides of the camera image first and the depth later.
const TILES = {
  "a small tile": [[160, 160, 24], [80, 80, 24], [40, 40, 24], [20, 20, 24]],
  "a tile of odd sizes": [[2048, 2048, 901], [1024, 1024, 901], [512, 512, 451], [256, 256, 226]],
  "a large tile": [[5056, 2960, 2000], [2528, 1480, 2000], [1264, 740, 1000], [632, 370, 500], [316, 185, 250]],
};

for (const [name, sizes] of Object.entries(TILES)) {
  const why = {};
  const tile = describeTile(engineTile(sizes), why);
  check(`${name} is understood`, tile !== null, why.reason);
  if (tile === null) continue;
  withSmall(tile);
  check(`${name}: its small copy is one block`, tile.copies[tile.copies.length - 1].voxels.every((n) => n <= SIDE));

  // 1. Every table entry belongs to exactly one block of every coarser copy.
  let entriesOk = true;
  for (let t = 0; t < tile.copies.length && entriesOk; ++t) {
    const table = tile.copies[t];
    for (let c = t; c < tile.copies.length && entriesOk; ++c) {
      const copy = tile.copies[c];
      for (let axis = 0; axis < 3 && entriesOk; ++axis) {
        const owner = new Int32Array(table.grid[axis]).fill(-1);
        for (let block = 0; block < copy.grid[axis]; ++block) {
          const [first, last] = cellsOfBlock(table, copy, axis, block);
          for (let cell = first; cell <= last; ++cell) {
            if (owner[cell] !== -1 || blockOfCell(table, copy, axis, cell) !== block) entriesOk = false;
            owner[cell] = block;
          }
        }
        if (owner.includes(-1)) entriesOk = false;
      }
    }
  }
  check(`${name}: every table entry has one block in every copy`, entriesOk);

  // A camera looking at the tile's middle, from `distance` tile widths away,
  // tilted so that no side of the voxels is seen exactly end-on.
  const view = (distance, pixelsHigh = 1000) => {
    const centre = [0, 1, 2].map((i) => (tile.upper[i] * tile.voxel[i]) / 2);
    const width = tile.upper[0] * tile.voxel[0];
    const eye = [centre[0] + 0.3 * distance * width, centre[1] + 0.2 * distance * width, centre[2] - distance * width];
    const viewMatrix = mat4.lookAt(mat4.create(), eye, centre, [0, -1, 0]);
    const projectionMat = mat4.perspective(mat4.create(), Math.PI / 4, 1.5, width * 1e-3, width * 1e3);
    const projection = { viewMatrix, projectionMat, invViewMatrix: mat4.invert(mat4.create(), viewMatrix) };
    return eyeOf(tile, projection, pixelsHigh);
  };
  const everything = () => true;
  const choose = (seen, pixels) => {
    const chosen = [];
    const complete = chooseBlocks(tile, seen, null, pixels, 1e7, everything, (copy, block, distance) => chosen.push({ copy, block: block.slice(), distance }));
    return complete ? chosen : null;
  };

  // 2. The chosen blocks cover the tile, each part once: their volumes add up to the tile's.
  for (const distance of [8, 1.5, 0.4]) {
    const chosen = choose(view(distance), 2);
    let volume = 0;
    const box = new Float64Array(6);
    for (const { copy, block } of chosen) {
      boxOfBlock(tile, tile.copies[copy], block, box);
      volume += (box[3] - box[0]) * (box[4] - box[1]) * (box[5] - box[2]);
    }
    const whole = tile.upper[0] * tile.upper[1] * tile.upper[2];
    // Copies lie shifted against each other by part of a voxel, so the edges of
    // blocks of different copies meet to within a voxel, not exactly.
    check(`${name}: from ${distance} widths away the ${chosen.length} chosen blocks cover the tile once`, Math.abs(volume / whole - 1) < 0.02, `${volume / whole}`);
    // Every chosen block has a block around it in each coarser copy.
    const around = chosen.every(({ copy, block }) => {
      for (let c = copy + 1; c < tile.copies.length; ++c) {
        const b = blockAround(tile, tile.copies[copy], block, tile.copies[c]);
        if (b.some((n, i) => n < 0 || n >= tile.copies[c].grid[i])) return false;
      }
      return true;
    });
    check(`${name}: every chosen block lies in a block of each coarser copy`, around);
  }

  // 3. Nearer means finer, and from very far away the small copy is enough.
  const far = choose(view(400), 2);
  check(`${name}: from very far away only the small copy is chosen`, far.length === 1 && far[0].copy === tile.copies.length - 1, JSON.stringify(far.slice(0, 3)));
  const close = choose(view(0.6), 2);
  const finestClose = Math.min(...close.map((entry) => entry.copy));
  const finestFar = Math.min(...choose(view(6), 2).map((entry) => entry.copy));
  check(`${name}: closer in, finer copies are chosen`, finestClose <= finestFar && close.length > 1);
  const nearest = close.reduce((a, b) => (a.distance < b.distance ? a : b));
  const farthest = close.reduce((a, b) => (a.distance > b.distance ? a : b));
  check(`${name}: within one view, the nearest block is no coarser than the farthest`, nearest.copy <= farthest.copy);
  const coarse = choose(view(1.5), 8).length;
  const fine = choose(view(1.5), 1).length;
  check(`${name}: a finer Detail setting chooses more blocks`, fine >= coarse);

  // 4. A store too small for the view: the limit.
  const limited = (seen, pixels, limit) => {
    const chosen = [];
    chooseBlocks(tile, seen, null, pixels, 1e7, everything, (copy, block) => chosen.push({ copy, block: block.slice() }), limit);
    return chosen;
  };
  const near = view(0.6);
  const asked = limited(near, 1, 0);
  check(`${name}: without a limit the choice is as before`, asked.length === choose(near, 1).length);
  check(`${name}: a limit below the Detail asked changes nothing`, limited(near, 1, 1 / 4).length === asked.length);
  const counts = [0.5, 1, 2, 4, 8, 16, 64, 4096].map((limit) => limited(near, 1, limit).length);
  check(`${name}: the larger the limit, the fewer blocks`, counts.every((n, i) => n <= (i === 0 ? asked.length : counts[i - 1])) && counts[counts.length - 1] < asked.length, `${asked.length} -> ${counts}`);
  if (asked.length > 8) {
    // Halfway: the limit at which about half of the blocks asked for are chosen.
    const some = limited(near, 1, [0.5, 1, 2, 4, 8, 16, 64][counts.findIndex((n) => n <= asked.length / 2)] ?? 64);
    let volume = 0;
    const box = new Float64Array(6);
    // Points along the line of sight through the middle of the picture, in voxels of the finest copy.
    const reach = Math.hypot(...tile.upper.map((n, i) => n * tile.voxel[i])) * 2;
    const line = [];
    for (let step = 0; step <= 2000; ++step) line.push([0, 1, 2].map((i) => (near.eye[i] + (near.axis[i] * reach * step) / 2000) / tile.voxel[i]));
    let finestMiddle = tile.copies.length;
    let finest = tile.copies.length;
    for (const { copy, block } of some) {
      boxOfBlock(tile, tile.copies[copy], block, box);
      volume += (box[3] - box[0]) * (box[4] - box[1]) * (box[5] - box[2]);
      finest = Math.min(finest, copy);
      if (line.some((point) => [0, 1, 2].every((i) => box[i] <= point[i] && point[i] <= box[i + 3]))) finestMiddle = Math.min(finestMiddle, copy);
    }
    const whole = tile.upper[0] * tile.upper[1] * tile.upper[2];
    check(`${name}: with a limit the ${some.length} chosen blocks still cover the tile once`, Math.abs(volume / whole - 1) < 0.02, `${volume / whole}`);
    check(`${name}: with a limit the finest copy chosen is on the line through the middle of the picture`, finestMiddle === finest, `on the line ${finestMiddle}, finest ${finest}`);
  }
}

// A side seen end-on is left coarse: looking straight down the depth axis, a
// copy that is finer only in depth is not worth taking.
{
  const tile = withSmall(describeTile(engineTile([[512, 512, 400], [512, 512, 200], [512, 512, 100]], [1, 1, 1])));
  const centre = [256, 256, 200];
  const eye = [256, 256, -2000];
  const viewMatrix = mat4.lookAt(mat4.create(), eye, centre, [0, -1, 0]);
  const projectionMat = mat4.perspective(mat4.create(), Math.PI / 4, 1.5, 1, 1e5);
  const seen = eyeOf(tile, { viewMatrix, projectionMat, invViewMatrix: mat4.invert(mat4.create(), viewMatrix) }, 4000);
  const chosen = [];
  chooseBlocks(tile, seen, null, 2, 1e7, () => true, (copy) => chosen.push(copy));
  check("a copy finer only along the line of sight is not taken", Math.min(...chosen) === 2, `finest chosen: ${Math.min(...chosen)}`);
}

if (failed > 0) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
