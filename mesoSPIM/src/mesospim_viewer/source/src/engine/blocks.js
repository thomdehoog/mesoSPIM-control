/**
 * The 3D view's own way of drawing a tile: near parts fine, far parts coarse.
 *
 * The engine (neuroglancer) draws a tile in 3D from one copy of its image
 * pyramid at a time: the whole tile fine, or the whole tile coarse. For a large
 * acquisition seen in perspective that is wasteful both ways. The part close to
 * the eye wants the fine copy, and the part far away would look the same from a
 * coarse one.
 *
 * Here a tile is drawn from many small pieces instead. Every copy of the tile
 * is thought of as a grid of blocks, 64 voxels along a side. For each part of
 * the tile a rule picks the copy whose voxels come out about as large as the
 * Detail setting asks for on the screen, and only those blocks are loaded.
 *
 * Three things work together:
 *
 * - The *block store* is one large piece of the graphics card's memory, of a
 *   fixed size, cut into slots of one block each. Every tile and channel shares
 *   it. When it is full, the block that has not been needed for the longest
 *   time makes room. When one view asks for more blocks than it has slots, the
 *   parts away from the middle of the picture are drawn from coarser copies,
 *   just as much coarser as it takes to fit (`limitFor`).
 * - Each tile has a small *lookup table* that says, for every part of the tile,
 *   which slot of the store to draw it from at the moment.
 * - The *walk*: for every pixel of the picture the graphics card walks along the
 *   line of sight through the tile, asks the table where the data for that part
 *   is, and takes steps as long as one voxel of the copy it finds there.
 *
 * Every tile also has one very small copy of itself that is always in the
 * store (made by coarse.py). Whatever has not arrived yet is drawn from that,
 * so the picture is blurry for a moment in such a place but never has a hole.
 *
 * This drawing is used only when it is switched on (`setEnabled`), and only for
 * tiles it understands. Everything else, and everything when it is switched
 * off, is drawn by the engine exactly as before. The sums live in
 * blocks_geometry.js; the part that runs beside the engine's loader lives in
 * worker_blocks.js.
 */
import { getChunkPositionFromCombinedGlobalLocalPositions } from "neuroglancer/unstable/render_coordinate_transform.js";
import { DataType } from "neuroglancer/unstable/util/data_type.js";
import { getFrustrumPlanes, getViewFrustrumDepthRange, isAABBVisible, mat4 } from "neuroglancer/unstable/util/geom.js";
import { getObjectId } from "neuroglancer/unstable/util/object_id.js";
import { VolumeRenderingModes, isProjectionMode } from "neuroglancer/unstable/volume_rendering/trackable_volume_rendering_mode.js";
import { drawBoxes, glsl_getBoxFaceVertexPosition } from "neuroglancer/unstable/webgl/bounding_box.js";
import { glsl_COLORMAPS } from "neuroglancer/unstable/webgl/colormaps.js";
import { parameterizedContextDependentShaderGetter, shaderCodeWithLineDirective } from "neuroglancer/unstable/webgl/dynamic_shader.js";
import { defineInvlerpShaderFunction, enableLerpShaderFunction } from "neuroglancer/unstable/webgl/lerp.js";
import { ShaderBuilder } from "neuroglancer/unstable/webgl/shader.js";
import { dataTypeShaderDefinition, getShaderType, glsl_simpleFloatHash } from "neuroglancer/unstable/webgl/shader_lib.js";
import { addControlsToBuilder, setControlsInShader } from "neuroglancer/unstable/webgl/shader_ui_controls.js";
import { defineVertexId } from "neuroglancer/unstable/webgl/vertex_id.js";
import { FAR_GIVES_WAY, MOST_COPIES, SIDE, blockAround, cellsOfBlock, chooseBlocks, describeTile, eyeOf, withSmallCopy } from "./blocks_geometry.js";

// The same names as in worker_blocks.js.
const WANT_RPC_ID = "mesospim.blocks.want";
const TAKE_RPC_ID = "mesospim.blocks.take";

const BLOCK_VOXELS = SIDE * SIDE * SIDE;
const BLOCK_BYTES = BLOCK_VOXELS * 2;
// A chunk whose data the page holds is in one of the engine's first two states.
const ON_THE_PAGE = 1;
// How many blocks are waited for at once, and how many are put on the graphics
// card between two pictures. Both keep the picture moving while blocks arrive.
const MOST_WAITED_FOR = 96;
const MOST_UPLOADS = 24;
// How many of the tiles' small copies are asked of Python at once. A browser
// opens only six connections to one address, and the image chunks need them too.
const MOST_SMALL_FETCHES = 3;
// A tile that Python cannot give a small copy of yet (it is still being written)
// is asked about again after this long.
const ASK_AGAIN_MS = 3000;
// The most steps along one line of sight through one tile. A step is as long as
// a voxel of the copy being walked through (half of that for a picture at rest),
// so this is reached only by a line of sight that runs through thousands of
// voxels of specimen at full detail. Beyond it the walk stops, and what lies
// further back along that line is not drawn.
const MOST_STEPS = 16384;
// A stretch of specimen this many screen pixels long, at the point the view turns
// about, hides as much in the Blend projection as one sample says it does.
const BLEND_REFERENCE_PIXELS = 2;
// Sixteen bits of block position per axis fit a number key; no tile has more blocks.
const KEY = 4096;
const NO_ROOM = "the store has no room left, not even for its small copy";
// The histogram of a tile is made from this many voxels, picked here and there in
// the blocks the tile is drawn from: 64 rounds of 256, as many as the engine takes.
const HISTOGRAM_PER_ROUND = 256;
const HISTOGRAM_ROUNDS = 64;
// No more blocks than this are looked into for one histogram.
const MOST_HISTOGRAM_BLOCKS = 32;

const depthUnit = Symbol("mesospimBlocks.depth");
const storeUnit = Symbol("mesospimBlocks.store");
const tableUnit = Symbol("mesospimBlocks.table");

const keyOf = (copy, x, y, z) => ((copy * KEY + z) * KEY + y) * KEY + x;

// The colour rule the viewer gives every channel (state.py): brightness is the
// voxel's value between the black and the white point. With that rule a block
// whose darkest and brightest voxel both come out black cannot show anything,
// and is stepped over. Any other rule is drawn without that shortcut.
const PLAIN_RULE = /^#uicontrol invlerp contrast\s+#uicontrol vec3 color color\(default="#ffffff"\)\s+void main\(\) \{\s+float value = contrast\(\);\s+emitRGBA\(vec4\(color \* value, (max\(value, 1\.0 \/ 255\.0\)|1\.0)\)\);\s+\}\s*$/;

// -- the block store ------------------------------------------------------------

/**
 * One large 3D picture on the graphics card, cut into slots of 64 x 64 x 64
 * voxels. A block of any tile and channel can live in any slot.
 */
class BlockStore {
  constructor(gl, megabytes) {
    this.gl = gl;
    const most = Math.max(1, Math.floor(gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) / SIDE));
    let wanted = Math.max(8, Math.floor((megabytes * 1024 * 1024) / BLOCK_BYTES));
    // The graphics card may not have as much room as was asked for. Then half is
    // tried, and half of that, until it fits.
    for (;;) {
      const across = Math.min(most, Math.ceil(Math.cbrt(wanted)));
      const down = Math.min(most, Math.ceil(Math.sqrt(wanted / across)));
      const deep = Math.min(most, Math.max(1, Math.floor(wanted / (across * down))));
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_3D, texture);
      while (gl.getError() !== gl.NO_ERROR);
      gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R16UI, across * SIDE, down * SIDE, deep * SIDE);
      const failed = gl.getError() !== gl.NO_ERROR;
      if (!failed || wanted <= 8) {
        for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, name, gl.NEAREST);
        for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, name, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_3D, null);
        this.texture = texture;
        this.grid = [across, down, deep];
        break;
      }
      gl.bindTexture(gl.TEXTURE_3D, null);
      gl.deleteTexture(texture);
      wanted = Math.floor(wanted / 2);
    }
    this.slots = this.grid[0] * this.grid[1] * this.grid[2];
    this.free = [];
    for (let slot = this.slots - 1; slot >= 0; --slot) this.free.push(slot);
    // The blocks that may make room, the one unused for the longest time first.
    this.idle = new Map();
    // How many tiles' small copies the store holds, and how many of those belong
    // to tiles that are not in the picture now and may make room.
    this.small = 0;
    this.smallIdle = 0;
    this.uploads = 0;
    this.evictions = 0;
  }

  get megabytes() {
    return (this.slots * BLOCK_BYTES) / (1024 * 1024);
  }

  /** How many blocks fit beside the small copies of the tiles in the picture. */
  get room() {
    return this.slots - (this.small - this.smallIdle);
  }

  /** Put a block's voxels on the graphics card. Returns false when no slot can be had. */
  put(block, voxels) {
    let slot = this.free.pop();
    if (slot === undefined) {
      const oldest = this.idle.values().next().value;
      if (oldest === undefined) return false;
      slot = oldest.slot;
      this.drop(oldest, false);
      this.evictions += 1;
      // A tile whose small copy has made room has nothing left to be drawn from,
      // and is told so. It asks for the copy again when it comes back into view.
      if (oldest.small) oldest.lost?.();
    }
    const { gl } = this;
    const [across, down] = this.grid;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage3D(
      gl.TEXTURE_3D, 0,
      (slot % across) * SIDE, (Math.floor(slot / across) % down) * SIDE, Math.floor(slot / (across * down)) * SIDE,
      SIDE, SIDE, SIDE, gl.RED_INTEGER, gl.UNSIGNED_SHORT, voxels,
    );
    gl.bindTexture(gl.TEXTURE_3D, null);
    block.slot = slot;
    this.uploads += 1;
    if (block.small) {
      // A small copy arrives because its tile is in the picture: it is held.
      this.small += 1;
      block.held = true;
    } else if (!block.held) this.idle.set(slot, block);
    return true;
  }

  /** A block the picture is drawn from is held: it may not make room for another. */
  hold(block) {
    if (block.held || block.slot < 0) return;
    block.held = true;
    this.idle.delete(block.slot);
    if (block.small) this.smallIdle -= 1;
  }

  /** A block no longer drawn from may make room, after all the others that wait. */
  release(block) {
    if (!block.held || block.slot < 0) return;
    block.held = false;
    this.idle.set(block.slot, block);
    if (block.small) this.smallIdle += 1;
  }

  /** Take a block out of the store, and tell the tile it belonged to. */
  drop(block, giveBack = true) {
    if (block.slot < 0) return;
    this.idle.delete(block.slot);
    if (block.small) {
      this.small -= 1;
      if (!block.held) this.smallIdle -= 1;
    }
    if (giveBack) this.free.push(block.slot);
    block.slot = -1;
    block.held = false;
    if (block.of?.blocks.get(block.key) === block) block.of.blocks.delete(block.key);
    // A tile may be drawing from a block that is not held (a finer one standing in
    // for a coarser one on its way, see choose): its table is made afresh.
    if (block.of) block.of.stale = true;
  }
}

// -- the drawing program ----------------------------------------------------------

/**
 * The program the graphics card runs for every pixel a tile covers: the walk
 * along the line of sight. It is put together from the same parts as the
 * engine's own, so the channel's colour rule, contrast, Gain and the two
 * projections (Max and Blend) mean the same in both drawings.
 */
function defineBlockShader(builder, { emitter }, shaderBuilderState, parameters, dataType) {
  if (shaderBuilderState.parseResult.errors.length !== 0) throw new Error("Invalid UI control specification");
  defineVertexId(builder);
  builder.addFragmentCode("\n#define VOLUME_RENDERING true\n");
  emitter(builder);
  builder.addUniform("highp mat4", "uModelViewProjectionMatrix");
  builder.addUniform("highp mat4", "uInvModelViewProjectionMatrix");
  builder.addUniform("highp vec3", "uLowerClipBound");
  builder.addUniform("highp vec3", "uUpperClipBound");
  builder.addUniform("highp float", "uGain");
  builder.addUniform("highp uint", "uPickId");
  builder.addUniform("highp int", "uMaxSteps");
  builder.addUniform("highp vec3", "uCopyScale", MOST_COPIES);
  builder.addUniform("highp vec3", "uCopyShift", MOST_COPIES);
  builder.addUniform("highp vec3", "uCopyLast", MOST_COPIES);
  builder.addUniform("highp vec3", "uTableScale");
  builder.addUniform("highp vec3", "uTableShift");
  builder.addUniform("highp ivec3", "uTableCells");
  builder.addUniform("highp ivec2", "uStoreGrid");
  builder.addUniform("highp float", "uStride");
  builder.addUniform("highp vec3", "uVoxel");
  builder.addUniform("highp float", "uReference");
  builder.addUniform("highp int", "uSkipByRange");
  builder.addVarying("highp vec4", "vNormalizedPosition");
  builder.addTextureSampler("sampler2D", "uDepthSampler", depthUnit);
  builder.addTextureSampler("usampler3D", "uBlockStore", storeUnit);
  builder.addTextureSampler("usampler3D", "uBlockTable", tableUnit);
  builder.addVertexCode(glsl_getBoxFaceVertexPosition);
  // One box is drawn for the whole tile. The engine draws its back faces, so the
  // tile is still drawn when the eye is inside it.
  builder.setVertexMain(`
vec3 boxVertex = getBoxFaceVertexPosition(gl_VertexID);
vec3 position = mix(uLowerClipBound, uUpperClipBound, boxVertex);
vNormalizedPosition = gl_Position = uModelViewProjectionMatrix * vec4(position, 1.0);
gl_Position.z = 0.0;
`);
  const type = getShaderType(dataType);
  builder.addFragmentCode(dataTypeShaderDefinition[dataType]);
  builder.addFragmentCode(`
uint curBlockValue;
float depthAtRayPosition;
vec4 outputColor;
float revealage;
float sampleAmount;
void userMain();
${type} getDataValue(highp int ignoredChannelIndex) {
  ${type} result;
  result.value = curBlockValue;
  return result;
}
${type} getDataValue() { return getDataValue(0); }
`);
  const projection = isProjectionMode(parameters.mode);
  if (projection) {
    // The Max projection: of all the samples along the line of sight the brightest
    // is kept. A block whose brightest voxel is no brighter than what was already
    // found cannot change the answer, and is stepped over.
    builder.addFragmentCode(`
float savedDepth = 0.0;
float savedIntensity = 0.0;
vec4 newColor = vec4(0.0);
float userEmittedIntensity = -100.0;
void emitIntensity(float value) {
  userEmittedIntensity = value;
}
float takeIntensity() {
  float intensity = userEmittedIntensity > -100.0 ? userEmittedIntensity : defaultMaxProjectionIntensity;
  defaultMaxProjectionIntensity = 0.0;
  userEmittedIntensity = -100.0;
  return clamp(intensity, 0.0, 1.0);
}
void emitRGBA(vec4 rgba) {
  float alpha = clamp(rgba.a, 0.0, 1.0);
  newColor = vec4(rgba.rgb * alpha, alpha);
}
bool nothingToShow(uint low, uint high) {
  curBlockValue = high;
  userMain();
  float a = takeIntensity();
  curBlockValue = low;
  userMain();
  float b = takeIntensity();
  return max(a, b) <= savedIntensity;
}
void takeSample() {
  userMain();
  float intensity = takeIntensity();
  if (intensity > savedIntensity) {
    savedIntensity = intensity;
    savedDepth = depthAtRayPosition;
    outputColor = newColor;
  }
}
`);
  } else {
    // The Blend projection: every sample hides a little of what lies behind it.
    // How much it hides goes with the length of specimen the sample stands for,
    // so that the same stretch of specimen hides the same amount whether it is
    // drawn from a fine copy in many short steps or from a coarse one in a few
    // long ones. A sample that comes out black adds nothing and hides nothing;
    // a block that is black all through can therefore be stepped over.
    builder.addFragmentCode(`
bool probing = false;
vec4 probed = vec4(0.0);
void emitIntensity(float value) {
}
void emitRGBA(vec4 rgba) {
  if (probing) {
    probed = rgba;
    return;
  }
  if (rgba.rgb == vec3(0.0)) return;
  float alpha = clamp(rgba.a * uGain, 0.0, 1.0);
  float hidden = 1.0 - pow(1.0 - alpha, sampleAmount);
  float weight = computeOITWeight(alpha, depthAtRayPosition);
  outputColor += vec4(rgba.rgb, 1.0) * (hidden * weight);
  revealage *= 1.0 - hidden;
}
bool nothingToShow(uint low, uint high) {
  probing = true;
  probed = vec4(0.0);
  curBlockValue = high;
  userMain();
  vec3 a = probed.rgb;
  probed = vec4(0.0);
  curBlockValue = low;
  userMain();
  vec3 b = probed.rgb;
  probing = false;
  return a == vec3(0.0) && b == vec3(0.0);
}
void takeSample() {
  userMain();
}
`);
  }
  builder.addFragmentCode(`
void emitRGB(vec3 rgb) {
  emitRGBA(vec4(rgb, 1.0));
}
void emitGrayscale(float value) {
  emitRGBA(vec4(value, value, value, value));
}
void emitTransparent() {
  emitIntensity(0.0);
  emitRGBA(vec4(0.0, 0.0, 0.0, 0.0));
}
`);
  const finish = projection
    ? `
  emit(outputColor, savedDepth, savedIntensity, uPickId);
  gl_FragDepth = savedIntensity;`
    : `
  emitAccumAndRevealage(outputColor, 1.0 - revealage, 0u);`;
  // Positions are counted in voxels of the tile's finest copy. "along" is how far
  // the walk has come, counted so that one unit is one finest voxel along the
  // axis the line of sight runs along most.
  builder.setFragmentMainFunction(`
void main() {
  vec2 normalizedPosition = vNormalizedPosition.xy / vNormalizedPosition.w;
  vec4 nearPointH = uInvModelViewProjectionMatrix * vec4(normalizedPosition, -1.0, 1.0);
  vec4 farPointH = uInvModelViewProjectionMatrix * vec4(normalizedPosition, 1.0, 1.0);
  vec3 nearPoint = nearPointH.xyz / nearPointH.w;
  vec3 farPoint = farPointH.xyz / farPointH.w;
  vec3 ray = farPoint - nearPoint;
  // Where the line of sight enters and leaves the tile.
  float enter = 0.0;
  float leave = 1.0;
  for (int i = 0; i < 3; ++i) {
    float r = ray[i];
    if (abs(r) < 1e-12) {
      if (nearPoint[i] < uLowerClipBound[i] || nearPoint[i] > uUpperClipBound[i]) leave = -1.0;
    } else {
      float a = (uLowerClipBound[i] - nearPoint[i]) / r;
      float b = (uUpperClipBound[i] - nearPoint[i]) / r;
      enter = max(enter, min(a, b));
      leave = min(leave, max(a, b));
    }
  }
  outputColor = vec4(0.0);
  revealage = 1.0;
  if (leave > enter) {
    float most = max(abs(ray.x), max(abs(ray.y), abs(ray.z)));
    vec3 direction = ray / most;
    vec3 start = nearPoint + enter * ray;
    float reach = (leave - enter) * most;
    vec4 clipStart = uModelViewProjectionMatrix * vec4(start, 1.0);
    vec4 clipStep = uModelViewProjectionMatrix * vec4(direction, 0.0);
    // Anything solid already drawn (an annotation, say) hides what lies behind it.
    float solidAt = texture(uDepthSampler, (normalizedPosition + 1.0) * 0.5).r;
    float lengthOfUnit = length(direction * uVoxel);
    ivec3 cell = ivec3(-1);
    vec3 scale = vec3(1.0);
    vec3 shift = vec3(0.0);
    ivec3 last = ivec3(0);
    ivec3 blockLow = ivec3(0);
    ivec3 slotLow = ivec3(0);
    float stride = 1.0;
    float cellEnd = 0.0;
    bool skip = false;
    float along = 0.01;
    for (int i = 0; i < uMaxSteps; ++i) {
      if (along >= reach) break;
      vec3 p = start + along * direction;
      ivec3 here = clamp(ivec3(floor((p * uTableScale + uTableShift) / ${SIDE}.0)), ivec3(0), uTableCells - 1);
      if (here != cell) {
        // A new part of the tile: ask the table which block it is drawn from.
        cell = here;
        uvec4 entry = texelFetch(uBlockTable, cell, 0);
        int copy = int(entry.g);
        scale = uCopyScale[copy];
        shift = uCopyShift[copy];
        last = ivec3(uCopyLast[copy]);
        vec3 low = (vec3(cell) * ${SIDE}.0 - uTableShift) / uTableScale;
        vec3 high = low + ${SIDE}.0 / uTableScale;
        vec3 middle = (low + high) * 0.5;
        blockLow = clamp(ivec3(floor((middle * scale + shift) / ${SIDE}.0)), ivec3(0), last / ${SIDE}) * ${SIDE};
        int slot = int(entry.r);
        slotLow = ivec3(slot % uStoreGrid.x, (slot / uStoreGrid.x) % uStoreGrid.y, slot / (uStoreGrid.x * uStoreGrid.y)) * ${SIDE};
        // One step is one voxel of this block's copy.
        vec3 perUnit = abs(direction * scale);
        stride = uStride / max(perUnit.x, max(perUnit.y, perUnit.z));
        vec3 ends = (mix(low, high, step(0.0, direction)) - start) / direction;
        ends = mix(ends, vec3(1e30), lessThan(abs(direction), vec3(1e-9)));
        cellEnd = min(ends.x, min(ends.y, ends.z));
        skip = uSkipByRange != 0 && nothingToShow(entry.a, entry.b);
      }
      if (skip) {
        along = max(along, cellEnd) + 0.01;
        continue;
      }
      vec4 clip = clipStart + along * clipStep;
      depthAtRayPosition = (clip.z / clip.w + 1.0) * 0.5;
      if ((1.0 - depthAtRayPosition) < solidAt) break;
      ivec3 voxel = clamp(ivec3(floor(p * scale + shift)), ivec3(0), last);
      curBlockValue = texelFetch(uBlockStore, slotLow + clamp(voxel - blockLow, 0, ${SIDE - 1}), 0).r;
      sampleAmount = stride * lengthOfUnit / uReference;
      takeSample();
      along += stride;
    }
  }
  ${finish}
}
`);
  builder.addFragmentCode(glsl_COLORMAPS);
  addControlsToBuilder(shaderBuilderState, builder);
  builder.addFragmentCode("\n#define main userMain\n" + shaderCodeWithLineDirective(shaderBuilderState.parseResult.code) + "\n#undef main\n");
}

/**
 * The program that makes a tile's histogram: how many of its voxels have which
 * brightness. The contrast panel draws that curve, so that the limits can be set
 * by eye. Every point it draws stands for one voxel, picked by chance inside one
 * block of the store, and lands in the column that belongs to the voxel's
 * brightness. The columns are laid out exactly as the engine lays out its own, so
 * the panel reads both in the same way.
 */
function histogramProgram(gl, dataType) {
  const builder = new ShaderBuilder(gl);
  const type = getShaderType(dataType);
  builder.addOutputBuffer("vec4", "outputValue", null);
  builder.addAttribute("float", "aInput1");
  builder.addUniform("highp ivec3", "uSlotLow");
  builder.addUniform("highp vec3", "uFilled");
  builder.addTextureSampler("usampler3D", "uBlockStore", storeUnit);
  builder.addVertexCode(defineInvlerpShaderFunction(builder, "invlerpForHistogram", dataType, false));
  builder.addVertexCode(glsl_simpleFloatHash);
  builder.setVertexMain(`
  float first = aInput1 + float(gl_VertexID);
  float second = float(gl_InstanceID);
  vec3 chance = vec3(
    simpleFloatHash(vec2(first, second)),
    simpleFloatHash(vec2(first + 10.0, 5.0 + second)),
    simpleFloatHash(vec2(first + 20.0, 15.0 + second)));
  ivec3 voxel = ivec3(min(floor(chance * uFilled), uFilled - 1.0));
  ${type} found;
  found.value = texelFetch(uBlockStore, uSlotLow + voxel, 0).r;
  float x = invlerpForHistogram(found);
  if (x < 0.0) x = 0.0;
  else if (x > 1.0) x = 1.0;
  else x = (1.0 + x * 253.0) / 255.0;
  gl_Position = vec4(2.0 * (x * 255.0 + 0.5) / 256.0 - 1.0, 0.0, 0.0, 1.0);
  gl_PointSize = 1.0;
`);
  builder.setFragmentMain(`
outputValue = vec4(1.0, 1.0, 1.0, 1.0);
`);
  return builder.build();
}

function shaderOf(layer) {
  if (layer.mesospimBlockShader === undefined) {
    const { dataType } = layer;
    layer.mesospimBlockShader = parameterizedContextDependentShaderGetter(layer, layer.gl, {
      memoizeKey: `mesospim.blocks:${dataType}`,
      parameters: layer.shaderControlState.builderState,
      getContextKey: ({ emitter }) => `${getObjectId(emitter)}`,
      // Why the program could not be made, if it could not: kept for status().
      shaderError: (layer.mesospimBlockProblem = { value: undefined }),
      extraParameters: layer.mesospimExtraParameters,
      defineShader: (builder, context, shaderBuilderState, parameters) => defineBlockShader(builder, context, shaderBuilderState, parameters, dataType),
    });
  }
  return layer.mesospimBlockShader;
}

// -- one tile ---------------------------------------------------------------------

/** Where a tile is looked at along the axes that are not drawn: time, and channel. */
function placeOf(copy, globalPosition, localPosition) {
  const { rank, chunkDataSize, lowerVoxelBound, upperVoxelBound } = copy.source.spec;
  const at = new Float32Array(rank);
  if (!getChunkPositionFromCombinedGlobalLocalPositions(at, globalPosition, localPosition, copy.layerRank, copy.fixedLayerToChunkTransform)) return null;
  const voxel = new Array(rank).fill(0);
  const chunk = new Float32Array(rank);
  const within = new Array(rank).fill(0);
  for (let d = 0; d < rank; ++d) {
    if (copy.chunkDisplayDimensionIndices.includes(d)) continue;
    if (at[d] < copy.nonDisplayLowerClipBound[d] - 1e-3 || at[d] > copy.nonDisplayUpperClipBound[d] + 1e-3) return null;
    voxel[d] = Math.min(upperVoxelBound[d] - 1, Math.max(lowerVoxelBound[d], Math.floor(at[d])));
    chunk[d] = Math.floor(voxel[d] / chunkDataSize[d]);
    within[d] = voxel[d] - chunk[d] * chunkDataSize[d];
  }
  return { voxel, chunk, within };
}

/** What a tile holds for one time point and channel: its blocks and its table. */
function makeContent(key) {
  return {
    key,
    small: null,
    blocks: new Map(),
    held: [],
    missing: [],
    leaves: 0,
    finer: 0,
    table: null,
    tableCopy: -1,
    texture: null,
    shown: "",
    stale: true,
    finest: null,
  };
}

/** The chunks of a copy that a block is cut from, as places in the copy's grid of chunks. */
function chunksOf(copy, block, place, visit) {
  const shown = copy.source.chunkDisplayDimensionIndices;
  const first = [0, 0, 0];
  const last = [0, 0, 0];
  for (let i = 0; i < 3; ++i) {
    first[i] = Math.floor((block[i] * SIDE) / copy.chunk[i]);
    last[i] = Math.floor((Math.min((block[i] + 1) * SIDE, copy.voxels[i]) - 1) / copy.chunk[i]);
  }
  for (let z = first[2]; z <= last[2]; ++z) {
    for (let y = first[1]; y <= last[1]; ++y) {
      for (let x = first[0]; x <= last[0]; ++x) {
        const position = Float32Array.from(place.chunk);
        position[shown[0]] = x;
        position[shown[1]] = y;
        position[shown[2]] = z;
        visit(position, x, y, z);
      }
    }
  }
}

/**
 * Cut one block out of the chunks the page holds. Returns the block's voxels,
 * its darkest and brightest value, and whether part of it was not on disk yet;
 * or null while a chunk it needs has not arrived.
 */
function cutBlock(copy, block, place) {
  const tsource = copy.source;
  const shown = tsource.chunkDisplayDimensionIndices;
  const { chunks } = tsource.source;
  const parts = [];
  let waiting = false;
  chunksOf(copy, block, place, (position, x, y, z) => {
    const chunk = chunks.get(position.join());
    if (chunk === undefined || chunk.state > ON_THE_PAGE) waiting = true;
    else parts.push(chunk, x, y, z);
  });
  if (waiting) return null;
  const voxels = new Uint16Array(BLOCK_VOXELS);
  let absent = false;
  const low = [block[0] * SIDE, block[1] * SIDE, block[2] * SIDE];
  for (let n = 0; n < parts.length; n += 4) {
    const chunk = parts[n];
    const { data } = chunk;
    if (data === null || data === undefined) {
      // The file is not on disk yet (a tile still being written): black for now.
      absent = true;
      continue;
    }
    const size = chunk.chunkDataSize;
    // A chunk's voxels lie in one long row, its first axis running fastest.
    const stride = new Array(size.length);
    let run = 1;
    for (let d = 0; d < size.length; ++d) {
      stride[d] = run;
      run *= size[d];
    }
    let base = 0;
    for (let d = 0; d < size.length; ++d) if (!shown.includes(d)) base += Math.min(place.within[d], size[d] - 1) * stride[d];
    const from = [0, 0, 0];
    const to = [0, 0, 0];
    const origin = [parts[n + 1] * copy.chunk[0], parts[n + 2] * copy.chunk[1], parts[n + 3] * copy.chunk[2]];
    for (let i = 0; i < 3; ++i) {
      from[i] = Math.max(low[i], origin[i]);
      to[i] = Math.min(low[i] + SIDE, origin[i] + size[shown[i]]);
    }
    if (to[0] <= from[0]) continue;
    const [sx, sy, sz] = [stride[shown[0]], stride[shown[1]], stride[shown[2]]];
    const count = to[0] - from[0];
    for (let z = from[2]; z < to[2]; ++z) {
      for (let y = from[1]; y < to[1]; ++y) {
        const source = base + (from[0] - origin[0]) * sx + (y - origin[1]) * sy + (z - origin[2]) * sz;
        const target = (from[0] - low[0]) + SIDE * ((y - low[1]) + SIDE * (z - low[2]));
        if (sx === 1) voxels.set(data.subarray(source, source + count), target);
        else for (let x = 0; x < count; ++x) voxels[target + x] = data[source + x * sx];
      }
    }
  }
  return { voxels, absent, ...rangeOf(voxels) };
}

function rangeOf(voxels) {
  let low = 65535;
  let high = 0;
  for (let i = 0; i < voxels.length; ++i) {
    const value = voxels[i];
    if (value < low) low = value;
    if (value > high) high = value;
  }
  return { low, high };
}

// -- the manager --------------------------------------------------------------------

class Blocks {
  constructor() {
    this.enabled = false;
    // Whether the operator is offered the choice between the two drawings.
    this.offered = false;
    this.megabytes = 1024;
    this.pixels = 2;
    // Set by the panel while the operator moves the view and for a moment after,
    // when the Detail is the coarse one for moving. Both drawings.
    this.moving = false;
    // How long a step along the line of sight is for a picture at rest, in voxels
    // of the copy being walked through. Half a voxel misses very little of the
    // brightest spots on slanted lines of sight; a whole voxel is twice as quick.
    this.stride = 0.5;
    // For tests and for looking into a problem: with loading off, nothing new is
    // fetched or put on the graphics card, and the picture stays as it is.
    this.loading = true;
    // The tiles that are left to the engine because the block drawing cannot
    // describe them, each with the reason. Kept for status().
    this.notUnderstood = new Map();
    // The histogram programs made so far, one for each kind of voxel value.
    this.histogramPrograms = new Map();
    this.store = null;
    this.tiles = new Set();
    // Above zero when the view asks for more blocks than the store holds: how many
    // pixels a voxel must cover in the middle of the picture before a finer copy is
    // taken (chooseBlocks). Found afresh from the view each time it changes, so the
    // same view always ends up drawn the same way.
    this.limit = 0;
    this.limitKey = "";
    // Counts the changes of the view, over all tiles.
    this.views = 0;
    this.claimed = 0;
    // The number of the picture being drawn, and of the one before it.
    this.frame = -1;
    this.before = -1;
    this.pumping = false;
    this.wantedSent = "";
    this.fetching = 0;
    this.fetchQueue = [];
    this.anyLayer = null;
    this.listening = false;
    this.again = null;
  }

  // ---- settings -------------------------------------------------------------------

  /** Switch the block drawing on or off. Off, the engine draws every tile as before. */
  setEnabled(on) {
    if (this.enabled === Boolean(on)) return;
    this.enabled = Boolean(on);
    if (!this.enabled) this.forgetEverything();
    this.redraw();
  }

  /** How large a voxel should come out on the screen, in pixels: the Detail setting. */
  setDetail(pixels) {
    if (!(pixels > 0) || pixels === this.pixels) return;
    this.pixels = pixels;
    this.redraw();
  }

  /** How much of the graphics card's memory the block store may take, in megabytes. */
  setMemory(megabytes) {
    if (!(megabytes > 0) || megabytes === this.megabytes) return;
    this.megabytes = megabytes;
    if (this.store !== null) {
      this.forgetEverything();
      this.redraw();
    }
  }

  redraw() {
    this.anyLayer?.redrawNeeded.dispatch();
  }

  forgetEverything() {
    for (const tile of this.tiles) {
      this.give(tile.layer);
      this.emptyTile(tile);
      tile.layer.mesospimBlockTile = undefined;
    }
    this.tiles.clear();
    if (this.store !== null) {
      this.store.gl.deleteTexture(this.store.texture);
      this.store = null;
    }
    this.limit = 0;
    this.limitKey = "";
    this.sendWanted([]);
  }

  // ---- the engine's two hooks -------------------------------------------------------

  /**
   * Called by the engine before it draws a tile in 3D. Returns true when the
   * tile has been drawn here (or is rightly not drawn at all), and false when the
   * engine should draw it in its own way.
   */
  draw(layer, renderContext, attachment) {
    if (!this.enabled || renderContext.wireFrame) return this.leave(layer);
    // Any tile that is on show will do for asking the engine to draw again.
    this.anyLayer = layer;
    const mode = layer.mode.value;
    if (mode !== VolumeRenderingModes.MAX && mode !== VolumeRenderingModes.ON) return this.leave(layer);
    const scales = attachment.state.sources.value[0];
    if (scales === undefined || scales.length === 0) return this.leave(layer);
    const tile = this.tileOf(layer, scales);
    if (tile === null) return this.leave(layer);
    // A colour rule the block drawing's program cannot be made for stays with the
    // engine, until the rule or the projection is changed.
    const made = `${mode}:${layer.shaderControlState.fragmentMain.value}`;
    if (layer.mesospimBlockBroken === made) return this.leave(layer);
    const frame = layer.chunkManager.chunkQueueManager.frameNumberCounter.frameNumber;
    if (frame !== this.frame) {
      this.before = this.frame;
      this.frame = frame;
      this.pumpSoon();
    }
    // A tile that is not part of this picture needs nothing, not even its small
    // copy. With hundreds of tiles this is most of them, most of the time.
    const where = this.inPicture(tile, renderContext);
    if (where === null) {
      this.letGo(tile);
      return true;
    }
    tile.wanted = frame;
    if (!this.ready(tile, renderContext)) return tile.state === "asking" ? true : this.leave(layer);
    this.take(layer);
    if (!renderContext.emitColor) return true;
    if (this.drawTile(tile, renderContext, where, frame) === false) {
      layer.mesospimBlockBroken = made;
      this.problem = String(layer.mesospimBlockProblem?.value ?? "the drawing program could not be made");
      console.warn("The 3D view's block drawing leaves a tile to the engine:", this.problem);
      return this.leave(layer);
    }
    return true;
  }

  /** Whether everything the view asks for of a tile is there. Undefined: ask the engine. */
  isReady(layer) {
    const tile = layer.mesospimBlockTile;
    if (!this.enabled || tile === undefined || tile === null || !layer.mesospimTaken) return undefined;
    // A tile that was not part of the last picture has nothing to wait for. It may
    // even have lost its small copy to make room, and gets it back when it is next in view.
    if (tile.wanted !== this.frame) return true;
    return tile.content !== null && tile.content.missing.length === 0 && tile.next === null;
  }

  leave(layer) {
    this.give(layer);
    return false;
  }

  // The engine's loader is told which tiles are drawn here, so that it does not
  // also load them in its own way.
  take(layer) {
    if (layer.mesospimTaken) return;
    layer.mesospimTaken = true;
    layer.backend.rpc.invoke(TAKE_RPC_ID, { layer: layer.backend.rpcId, taken: true });
  }

  give(layer) {
    if (!layer.mesospimTaken) return;
    layer.mesospimTaken = false;
    layer.backend.rpc.invoke(TAKE_RPC_ID, { layer: layer.backend.rpcId, taken: false });
    const tile = layer.mesospimBlockTile;
    if (tile) this.letGo(tile);
  }

  // ---- tiles ------------------------------------------------------------------------

  tileOf(layer, scales) {
    let tile = layer.mesospimBlockTile;
    if (tile !== undefined && (tile === null ? layer.mesospimBlockScales === scales : tile.scales === scales)) return tile;
    layer.mesospimBlockScales = scales;
    const why = {};
    const geometry = this.understand(layer, scales, why);
    if (geometry === null) {
      if (tile) {
        this.emptyTile(tile);
        this.tiles.delete(tile);
      }
      layer.mesospimBlockTile = null;
      layer.mesospimBlockWhy = why.reason;
      if (!why.expected) this.notUnderstood.set(layer, why.reason);
      return null;
    }
    const signature = geometry.copies.map((copy) => `${copy.source.source.rpcId}:${copy.scale}:${copy.shift}:${copy.voxels}`).join("|");
    if (tile && tile.signature === signature) {
      // The engine has made its list of the tile's copies anew, but nothing about
      // the tile itself has changed (it was moved, say). Its blocks stay.
      const small = tile.geometry.copies.find((copy) => copy.small);
      if (small) geometry.copies.push(small);
      tile.geometry = geometry;
      tile.scales = scales;
      if (tile.content) tile.content.stale = true;
      return tile;
    }
    if (tile) {
      this.emptyTile(tile);
      this.tiles.delete(tile);
    }
    tile = {
      layer,
      scales,
      signature,
      geometry,
      store: /\/data\/([^/.|]+)/.exec(scales[0].source.parameters.url)[1],
      state: "asking",
      askAt: 0,
      content: null,
      next: null,
      frame: -1,
      seen: new Float32Array(20),
      table: { scale: [1, 1, 1], shift: [0, 0, 0], grid: [1, 1, 1] },
    };
    layer.mesospimBlockTile = tile;
    this.notUnderstood.delete(layer);
    this.tiles.add(tile);
    if (!this.listening) {
      // Chunks arrive between pictures; each arrival may complete a block.
      this.listening = true;
      layer.chunkManager.chunkQueueManager.visibleChunksChanged.add(() => this.pumpSoon());
    }
    return tile;
  }

  /** The tile's description, or null when the engine should go on drawing it. */
  understand(layer, scales, why) {
    const refuse = (reason) => {
      why.reason = reason;
      return null;
    };
    const { dataType } = layer;
    if (dataType !== DataType.UINT8 && dataType !== DataType.UINT16) return refuse("its values are not whole numbers of 8 or 16 bits");
    const url = scales[0].source?.parameters?.url;
    // Previews of the tile being recorded and the overview picture stay with the engine.
    if (typeof url !== "string" || !/\/data\/[^/.|]+/.test(url)) {
      // Nothing the operator needs to hear about: these are always the engine's.
      why.expected = true;
      return refuse("it is not a saved tile");
    }
    return describeTile(scales, why);
  }

  emptyTile(tile) {
    for (const content of [tile.content, tile.next]) {
      if (!content) continue;
      this.emptyContent(content);
    }
    tile.content = null;
    tile.next = null;
  }

  emptyContent(content) {
    if (this.store !== null) {
      for (const block of Array.from(content.blocks.values())) this.store.drop(block);
      if (content.small) this.store.drop(content.small);
      if (content.texture) this.store.gl.deleteTexture(content.texture);
    }
    content.blocks.clear();
    content.small = null;
    content.texture = null;
    content.held = [];
    content.missing = [];
    content.cancelled = true;
  }

  /** A tile that is no longer drawn lets its blocks make room for others. */
  letGo(tile) {
    const content = tile.content;
    if (!content || this.store === null) return;
    for (const block of content.held) this.store.release(block);
    // Its small copy may make room too, after everything else that waits.
    if (content.small) this.store.release(content.small);
    content.held = [];
    content.missing = [];
    content.leaves = 0;
    content.claim = 0;
    content.stale = true;
  }

  /**
   * See to it that the tile has its small copy for the time point and channel
   * the view is at. Returns true when the tile can be drawn.
   */
  ready(tile, renderContext) {
    const { projectionParameters } = renderContext;
    const places = [];
    for (const copy of tile.geometry.copies) {
      if (copy.small) continue;
      const place = placeOf(copy.source, projectionParameters.globalPosition, tile.layer.localPosition.value);
      if (place === null) {
        // The view is at a time point or channel this tile has nothing at.
        tile.state = "asking";
        return false;
      }
      places.push(place);
    }
    const key = places[0].voxel.join();
    if (tile.content !== null && tile.content.key === key) {
      tile.next = tile.next && this.cancel(tile.next);
      return true;
    }
    if (tile.content !== null && tile.frame !== this.frame && tile.frame !== this.before) {
      // The tile was not in the last picture and holds another time point than
      // the one shown now. Drawing that for a moment would be a wrong picture,
      // so it is let go at once and the tile appears when its new copy is here.
      this.emptyContent(tile.content);
      tile.content = null;
      tile.state = "asking";
    }
    if (tile.next === null || tile.next.key !== key) {
      if (tile.next) this.cancel(tile.next);
      const { store } = this;
      if (tile.content === null && store !== null && store.free.length === 0 && store.idle.size === 0) {
        // Every slot holds something the picture is being drawn from. Python is
        // not asked for a copy there is no place for; the engine draws this tile
        // until a slot comes free, which is looked for at every picture.
        tile.state = "refused";
        tile.why = NO_ROOM;
        tile.noRoom = true;
        tile.refusedKey = key;
        return false;
      }
      if (tile.state === "refused" && tile.refusedKey === key && !tile.noRoom && Date.now() < tile.askAt) return false;
      tile.noRoom = false;
      tile.next = makeContent(key);
      tile.next.places = places;
      this.askSmall(tile, tile.next);
    }
    // Until the new time point's small copy is here, the picture of the old one stays.
    if (tile.content !== null) return true;
    return false;
  }

  cancel(content) {
    content.cancelled = true;
    return null;
  }

  askSmall(tile, content, fresh = false) {
    this.fetchQueue.push({ tile, content, fresh });
    this.fetchNext();
  }

  fetchNext() {
    while (this.fetching < MOST_SMALL_FETCHES && this.fetchQueue.length > 0) {
      const { tile, content, fresh } = this.fetchQueue.shift();
      if (content.cancelled) continue;
      this.fetching += 1;
      // Python is told the place in the store's own order of axes, which is the
      // engine's order turned round.
      const at = content.places[0].voxel.slice().reverse().join(",");
      fetch(`/coarse/${tile.store}?at=${at}${fresh ? "&fresh=1" : ""}`)
        .then((response) => (response.ok ? response.arrayBuffer() : null))
        .catch(() => null)
        .then((answer) => {
          this.fetching -= 1;
          if (!content.cancelled) this.smallArrived(tile, content, answer);
          this.fetchNext();
        });
    }
  }

  smallArrived(tile, content, answer) {
    const head = answer !== null && answer.byteLength >= 32 ? new Uint32Array(answer.slice(0, 32)) : null;
    const said = head !== null && head[0] === 0x3142534d; // the letters "MSB1"
    const [level, columns, rows, depth] = said ? [head[1], head[2], head[3], head[4]] : [0, 0, 0, 0];
    const real = tile.geometry.copies.filter((copy) => !copy.small);
    if (!said || level >= real.length || columns > SIDE || rows > SIDE || depth > SIDE || answer.byteLength < 32 + 2 * columns * rows * depth) {
      // Nothing to show there yet, or the tile is still being written: the engine
      // draws it in its own way, and the question is asked again a little later.
      if (content === tile.next) tile.next = null;
      if (content === tile.content) return;
      tile.state = "refused";
      tile.why = "Python has no small copy of it yet (it is being recorded, or has nothing at this time point)";
      tile.refusedKey = content.key;
      tile.askAt = Date.now() + ASK_AGAIN_MS;
      clearTimeout(this.again);
      this.again = setTimeout(() => this.redraw(), ASK_AGAIN_MS + 50);
      this.redraw();
      return;
    }
    if (!this.haveStore(tile.layer.gl)) return;
    const small = withSmallCopy(tile.geometry, level, [head[5], head[6], head[7]], [columns, rows, depth]);
    const copies = real.concat([small]);
    const given = new Uint16Array(answer, 32, columns * rows * depth);
    const voxels = new Uint16Array(BLOCK_VOXELS);
    for (let z = 0; z < depth; ++z) {
      for (let y = 0; y < rows; ++y) {
        const from = columns * (y + rows * z);
        voxels.set(given.subarray(from, from + columns), SIDE * (y + SIDE * z));
      }
    }
    const block = { of: null, key: -1, small: true, held: false, slot: -1, copy: copies.length - 1, at: [0, 0, 0], ...rangeOf(given) };
    block.lost = () => this.smallLost(tile, content);
    if (content === tile.content) {
      // The small copy made afresh, for a tile that has grown.
      const old = content.small;
      if (!this.store.put(block, voxels)) return;
      if (old) this.store.drop(old);
      content.small = block;
      content.stale = true;
      this.redraw();
      return;
    }
    let put = this.store.put(block, voxels);
    if (!put && tile.content) {
      // No slot is free for the new time point's copy while the old time point is
      // still held. The old one is let go first: the tile is dark for a moment,
      // which is better than showing a time point the operator has left.
      this.emptyContent(tile.content);
      tile.content = null;
      put = this.store.put(block, voxels);
    }
    if (!put) {
      // Not even room for a tile's small copy: the engine draws the tile instead.
      tile.next = null;
      tile.state = "refused";
      tile.why = NO_ROOM;
      tile.noRoom = true;
      tile.refusedKey = content.key;
      return;
    }
    content.small = block;
    // The picture of the time point shown until now makes way for the new one.
    if (tile.content) this.emptyContent(tile.content);
    tile.geometry.copies = copies;
    tile.content = content;
    tile.next = null;
    tile.state = "ready";
    this.redraw();
  }

  /** A tile's small copy has made room for others: the tile starts afresh when it is next in view. */
  smallLost(tile, content) {
    content.small = null;
    this.emptyContent(content);
    if (tile.content === content) {
      tile.content = null;
      tile.state = "asking";
    }
    if (tile.next === content) tile.next = null;
  }

  haveStore(gl) {
    if (this.store === null) this.store = new BlockStore(gl, this.megabytes);
    return true;
  }

  // ---- choosing and drawing ---------------------------------------------------------

  /**
   * Whether a tile is part of the picture being drawn, and if so how it lies in
   * it. Null for a tile that is outside the view, and for one the overview
   * picture stands in for.
   */
  inPicture(tile, renderContext) {
    const { layer, geometry } = tile;
    const { projectionParameters } = renderContext;
    // The engine's stand-in for many tiles seen from far away: while the overview
    // picture is as sharp as the screen, it is drawn and the tiles are not.
    const rule = tile.scales[0].mesospim;
    if (rule !== undefined && rule.volume !== undefined) {
      const { viewMatrix: v, projectionMat } = projectionParameters;
      const turn = Math.abs(v[0] * (v[5] * v[10] - v[6] * v[9]) - v[4] * (v[1] * v[10] - v[2] * v[9]) + v[8] * (v[1] * v[6] - v[2] * v[5]));
      const asked = (getViewFrustrumDepthRange(projectionMat) / layer.depthSamplesTarget.value) ** 3;
      const finest = Math.abs(tile.scales[0].chunkLayout.detTransform * turn);
      if (asked >= finest * rule.volume * 1.06) return null;
    }
    const modelViewProjection = mat4.multiply(mat4.create(), projectionParameters.viewProjectionMat, geometry.toGlobal);
    const planes = getFrustrumPlanes(new Float32Array(24), modelViewProjection);
    const [ux, uy, uz] = geometry.upper;
    if (!isAABBVisible(0, 0, 0, ux, uy, uz, planes)) return null;
    return { modelViewProjection, planes };
  }

  drawTile(tile, renderContext, where, frame) {
    const { layer } = tile;
    const content = tile.content;
    const { gl } = layer;
    const { projectionParameters } = renderContext;
    const { modelViewProjection, planes } = where;
    tile.frame = frame;
    this.store.hold(content.small);
    // The blocks are chosen again only when the view, or what is in the store, has changed.
    const { pixels, limit } = this;
    const { seen } = tile;
    let same = seen[16] === pixels && seen[17] === projectionParameters.width && seen[18] === projectionParameters.height;
    for (let i = 0; same && i < 16; ++i) same = seen[i] === modelViewProjection[i];
    if (!same) {
      seen.set(modelViewProjection);
      seen[16] = pixels;
      seen[17] = projectionParameters.width;
      seen[18] = projectionParameters.height;
      // A new view: what fits the store is worked out again after this picture (pump).
      this.views += 1;
    }
    if (!same || content.stale || seen[19] !== limit) {
      seen[19] = limit;
      this.choose(tile, content, projectionParameters, planes, pixels, limit);
    }
    if (content.texture === null) return;

    const mode = layer.mode.value;
    const moving = renderContext.isContinuousCameraMotionInProgress;
    // In the Blend projection the engine draws a resting picture a second time, as
    // a Max projection that nobody sees, to learn what lies under the pointer.
    const secondPass = !isProjectionMode(mode) && !moving;
    const pickId = isProjectionMode(mode) || secondPass ? renderContext.pickIDs.register(layer) : 0;
    const inverse = mat4.invert(mat4.create(), modelViewProjection);
    if (inverse === null) return;
    layer.vertexIdHelper.enable();
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.FRONT);
    const pass = () => {
      const found = shaderOf(layer)({ emitter: renderContext.emitter });
      const { shader } = found;
      if (shader === null) return false;
      shader.bind();
      setControlsInShader(gl, shader, layer.shaderControlState, found.parameters.parseResult.controls);
      this.setUniforms(tile, content, shader, renderContext, modelViewProjection, inverse, pickId);
      drawBoxes(gl, 1, 1);
      shader.unbindTransferFunctionTextures();
      for (const [unit, kind] of [[depthUnit, gl.TEXTURE_2D], [storeUnit, gl.TEXTURE_3D], [tableUnit, gl.TEXTURE_3D]]) {
        gl.activeTexture(gl.TEXTURE0 + shader.textureUnit(unit));
        gl.bindTexture(kind, null);
      }
      return true;
    };
    layer.modeOverride.value = VolumeRenderingModes.OFF;
    const drawn = pass();
    if (drawn && secondPass) {
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.depthFunc(gl.GREATER);
      renderContext.emitter = renderContext.maxProjectionEmit;
      renderContext.bindMaxProjectionBuffer();
      layer.modeOverride.value = VolumeRenderingModes.MAX;
      pass();
      layer.modeOverride.value = VolumeRenderingModes.OFF;
    }
    layer.vertexIdHelper.disable();
    gl.disable(gl.CULL_FACE);
    layer.highestResolutionLoadedVoxelSize = content.finest;
    // The histogram is made under the same conditions as the engine makes its own:
    // only when the contrast panel shows it, and only for a picture at rest.
    const histograms = layer.getDataHistogramCount();
    if (drawn && histograms > 0 && !renderContext.sliceViewsPresent && (!moving || renderContext.force3DHistogramForAutoRange)) {
      this.drawHistograms(tile, content, histograms, frame);
      // The engine leaves the graphics card set up like this after its histograms,
      // and the panel that called counts on it.
      if (isProjectionMode(mode) || secondPass) {
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.depthFunc(gl.GREATER);
      } else {
        gl.depthMask(false);
        gl.enable(gl.BLEND);
        gl.depthFunc(gl.LESS);
        renderContext.bindVolumeRenderingBuffer();
      }
    }
    return drawn;
  }

  /**
   * Make the histograms of a tile from the blocks it is drawn from.
   *
   * The tiles of one channel share their histogram. The first tile drawn in a
   * picture wipes it and every tile adds its voxels, so the curve in the panel is
   * that of the whole channel as it is on screen. A tile drawn from coarse blocks
   * adds averaged voxels: its curve is a little narrower than that of the full
   * detail, which is also what the picture shows.
   */
  drawHistograms(tile, content, count, frame) {
    const { layer } = tile;
    const { gl, dataType } = layer;
    let shader = this.histogramPrograms.get(dataType);
    if (shader === undefined) {
      shader = histogramProgram(gl, dataType);
      this.histogramPrograms.set(dataType, shader);
    }
    const specifications = layer.dataHistogramSpecifications;
    const framebuffers = specifications.getFramebuffers(gl);
    const bounds = specifications.bounds.value;
    if (specifications.mesospimBlockFrame !== frame) {
      specifications.mesospimBlockFrame = frame;
      for (let i = 0; i < count; ++i) {
        framebuffers[i].bind(HISTOGRAM_PER_ROUND, 1);
        gl.clearColor(0, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }
    gl.enable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    let from = content.held.filter((block) => block.slot >= 0);
    if (from.length === 0) from = [content.small];
    const step = Math.max(1, from.length / MOST_HISTOGRAM_BLOCKS);
    const looked = Math.min(from.length, MOST_HISTOGRAM_BLOCKS);
    const rounds = Math.max(1, Math.round(HISTOGRAM_ROUNDS / looked));
    const [across, down] = this.store.grid;
    shader.bind();
    gl.activeTexture(gl.TEXTURE0 + shader.textureUnit(storeUnit));
    gl.bindTexture(gl.TEXTURE_3D, this.store.texture);
    const input = shader.attribute("aInput1");
    layer.histogramIndexBuffer.value.bindToVertexAttrib(input, 1, gl.UNSIGNED_BYTE, /*normalized=*/ true);
    for (let n = 0; n < looked; ++n) {
      const block = from[Math.floor(n * step)];
      const { slot } = block;
      const { voxels } = tile.geometry.copies[block.copy];
      gl.uniform3i(
        shader.uniform("uSlotLow"),
        (slot % across) * SIDE, (Math.floor(slot / across) % down) * SIDE, Math.floor(slot / (across * down)) * SIDE,
      );
      // A block at the far edge of a tile is filled only in part.
      gl.uniform3f(
        shader.uniform("uFilled"),
        Math.min(SIDE, voxels[0] - block.at[0] * SIDE), Math.min(SIDE, voxels[1] - block.at[1] * SIDE), Math.min(SIDE, voxels[2] - block.at[2] * SIDE),
      );
      for (let i = 0; i < count; ++i) {
        framebuffers[i].bind(HISTOGRAM_PER_ROUND, 1);
        enableLerpShaderFunction(shader, "invlerpForHistogram", dataType, bounds[i]);
        gl.drawArraysInstanced(gl.POINTS, 0, HISTOGRAM_PER_ROUND, rounds);
      }
    }
    gl.disableVertexAttribArray(input);
    gl.bindTexture(gl.TEXTURE_3D, null);
  }

  setUniforms(tile, content, shader, renderContext, modelViewProjection, inverse, pickId) {
    const { layer, geometry } = tile;
    const { gl } = layer;
    const { store } = this;
    const { projectionParameters } = renderContext;
    gl.uniformMatrix4fv(shader.uniform("uModelViewProjectionMatrix"), false, modelViewProjection);
    gl.uniformMatrix4fv(shader.uniform("uInvModelViewProjectionMatrix"), false, inverse);
    gl.uniform3f(shader.uniform("uLowerClipBound"), 0, 0, 0);
    gl.uniform3fv(shader.uniform("uUpperClipBound"), geometry.upper);
    gl.uniform1f(shader.uniform("uGain"), Math.exp(layer.gain.value));
    gl.uniform1ui(shader.uniform("uPickId"), pickId);
    gl.uniform1i(shader.uniform("uMaxSteps"), MOST_STEPS);
    const scale = new Float32Array(3 * MOST_COPIES);
    const shift = new Float32Array(3 * MOST_COPIES);
    const last = new Float32Array(3 * MOST_COPIES);
    geometry.copies.forEach((copy, n) => {
      scale.set(copy.scale, 3 * n);
      shift.set(copy.shift, 3 * n);
      last.set(copy.voxels.map((count) => count - 1), 3 * n);
    });
    gl.uniform3fv(shader.uniform("uCopyScale"), scale);
    gl.uniform3fv(shader.uniform("uCopyShift"), shift);
    gl.uniform3fv(shader.uniform("uCopyLast"), last);
    gl.uniform3fv(shader.uniform("uTableScale"), tile.table.scale);
    gl.uniform3fv(shader.uniform("uTableShift"), tile.table.shift);
    gl.uniform3iv(shader.uniform("uTableCells"), tile.table.grid);
    gl.uniform2i(shader.uniform("uStoreGrid"), store.grid[0], store.grid[1]);
    // A picture at rest is walked in the fine steps asked for. While the view is
    // being moved the steps are twice as long, which halves the work for each
    // picture and costs a few percent of brightness on slanted lines of sight.
    const stride = renderContext.isContinuousCameraMotionInProgress ? Math.min(1, this.stride * 2) : this.stride;
    gl.uniform1f(shader.uniform("uStride"), stride);
    gl.uniform3fv(shader.uniform("uVoxel"), geometry.voxel);
    gl.uniform1f(shader.uniform("uReference"), this.blendReference(projectionParameters));
    const rule = layer.shaderControlState.fragmentMain.value;
    if (layer.mesospimPlainRule?.[0] !== rule) layer.mesospimPlainRule = [rule, PLAIN_RULE.test(rule)];
    gl.uniform1i(shader.uniform("uSkipByRange"), layer.mesospimPlainRule[1] ? 1 : 0);
    if (renderContext.depthBufferTexture === undefined || renderContext.depthBufferTexture === null) {
      throw new Error("Depth buffer texture ID for volume rendering is undefined or null");
    }
    gl.activeTexture(gl.TEXTURE0 + shader.textureUnit(depthUnit));
    gl.bindTexture(gl.TEXTURE_2D, renderContext.depthBufferTexture);
    gl.activeTexture(gl.TEXTURE0 + shader.textureUnit(storeUnit));
    gl.bindTexture(gl.TEXTURE_3D, store.texture);
    gl.activeTexture(gl.TEXTURE0 + shader.textureUnit(tableUnit));
    gl.bindTexture(gl.TEXTURE_3D, content.texture);
  }

  /** The length of specimen, in the view's units, that the Blend projection measures by. */
  blendReference(projectionParameters) {
    const { viewMatrix: v, projectionMat, viewProjectionMat: m, globalPosition, displayDimensionRenderInfo, height } = projectionParameters;
    const zoom = Math.cbrt(Math.abs(v[0] * (v[5] * v[10] - v[6] * v[9]) - v[4] * (v[1] * v[10] - v[2] * v[9]) + v[8] * (v[1] * v[6] - v[2] * v[5])));
    const half = (Math.abs(projectionMat[5]) * height) / 2;
    let far = 1;
    if (projectionMat[11] !== 0) {
      // With perspective, things further from the eye come out smaller: measure at
      // the point the view turns about.
      const centre = [0, 1, 2].map((i) => {
        const d = displayDimensionRenderInfo.displayDimensionIndices[i];
        return d === -1 ? 0 : globalPosition[d];
      });
      far = Math.abs(m[3] * centre[0] + m[7] * centre[1] + m[11] * centre[2] + m[15]) || 1;
    }
    return (BLEND_REFERENCE_PIXELS * far) / (zoom * half);
  }

  /** Choose the tile's blocks for this view, and bring its table into line. */
  choose(tile, content, projectionParameters, planes, pixels, limit) {
    const { store } = this;
    const { geometry } = tile;
    const { copies } = geometry;
    const view = eyeOf(geometry, projectionParameters, projectionParameters.height);
    // Kept for limitFor(), which tries the same choice with other limits.
    tile.view = view;
    tile.planes = planes;
    const leaves = [];
    // Never fewer than one: a tile drawn from its small copy alone always fits.
    const complete = chooseBlocks(geometry, view, planes, pixels, Math.max(1, store.room), isAABBVisible, (copy, block, distance) => {
      leaves.push(copy, block[0], block[1], block[2], distance);
    }, limit);
    if (!complete) {
      // More blocks than the whole store holds: the picture stays as it is until
      // the limit for this view has been found, which is right after this picture.
      content.claim = store.room + 1;
      content.stale = true;
      return;
    }
    const small = copies.length - 1;
    let finest = small;
    for (let n = 0; n < leaves.length; n += 5) finest = Math.min(finest, leaves[n]);
    // For every block chosen: the block it is drawn from now. That is the block
    // itself when it is in the store, and otherwise the nearest coarser one that
    // is, down to the tile's small copy.
    const shown = [];
    const missing = [];
    const held = [];
    const mark = (this.mark = (this.mark ?? 0) + 1);
    const around = [0, 0, 0];
    let signature = "";
    let claim = 0;
    for (let n = 0; n < leaves.length; n += 5) {
      const number = leaves[n];
      const at = [leaves[n + 1], leaves[n + 2], leaves[n + 3]];
      let from = number === small ? content.small : content.blocks.get(keyOf(number, at[0], at[1], at[2]));
      if (number !== small) claim += 1;
      if (from === undefined) {
        missing.push({ copy: number, at, distance: leaves[n + 4] });
        for (let coarser = number + 1; coarser < small && from === undefined; ++coarser) {
          blockAround(geometry, copies[number], at, copies[coarser], around);
          from = content.blocks.get(keyOf(coarser, around[0], around[1], around[2]));
        }
        if (from === undefined) from = content.small;
        else if (from.mark !== mark) claim += 1;
      }
      if (from.mark !== mark) {
        from.mark = mark;
        if (!from.small) held.push(from);
      }
      shown.push(from);
      signature += `,${number}.${at}:${from.copy}@${from.slot}`;
    }
    // After zooming out, the blocks wanted are coarser than the ones the store
    // holds of the same place. Until a wanted block has arrived, the finer blocks
    // that lie in it go on being drawn, so what was sharp does not turn blurry
    // and sharp again. They are not held: they make room like any block that is
    // no longer asked for, and the table is then made afresh (BlockStore.drop).
    const finer = [];
    if (missing.length > 0) {
      const waited = new Set();
      for (const block of missing) waited.add(keyOf(block.copy, block.at[0], block.at[1], block.at[2]));
      for (const block of content.blocks.values()) {
        if (block.mark === mark) continue;
        for (let coarser = block.copy + 1; coarser < small; ++coarser) {
          blockAround(geometry, copies[block.copy], block.at, copies[coarser], around);
          if (!waited.has(keyOf(coarser, around[0], around[1], around[2]))) continue;
          finer.push(block);
          finest = Math.min(finest, block.copy);
          signature += `,f${block.copy}.${block.at}@${block.slot}`;
          break;
        }
      }
    }
    content.finer = finer.length;
    for (const block of held) store.hold(block);
    for (const block of content.held) if (block.mark !== mark) store.release(block);
    content.held = held;
    content.missing = missing;
    content.leaves = leaves.length / 5;
    content.claim = claim;
    content.stale = false;
    const progress = tile.layer.layerChunkProgressInfo;
    progress.numVisibleChunksNeeded = Math.max(1, content.leaves);
    progress.numVisibleChunksAvailable = Math.max(1, content.leaves) - missing.length;
    signature = `${finest}${signature}`;
    if (signature === content.shown && content.texture !== null) return;
    content.shown = signature;

    // The table: one entry for every block of the finest copy chosen.
    const table = copies[finest];
    tile.table = { scale: table.scale, shift: table.shift, grid: table.grid };
    const [cx, cy, cz] = table.grid;
    const entries = new Uint16Array(cx * cy * cz * 4);
    const write = (entry, block) => {
      entries[entry] = block.slot;
      entries[entry + 1] = block.copy;
      entries[entry + 2] = block.high;
      entries[entry + 3] = block.low;
    };
    // What is out of view is never walked through; it gets the small copy all the same.
    for (let entry = 0; entry < entries.length; entry += 4) write(entry, content.small);
    let finestShown = small;
    for (let n = 0, i = 0; n < leaves.length; n += 5, ++i) {
      const block = shown[i];
      finestShown = Math.min(finestShown, block.copy);
      if (block.small) continue;
      const copy = copies[leaves[n]];
      const [x0, x1] = cellsOfBlock(tile.table, copy, 0, leaves[n + 1]);
      const [y0, y1] = cellsOfBlock(tile.table, copy, 1, leaves[n + 2]);
      const [z0, z1] = cellsOfBlock(tile.table, copy, 2, leaves[n + 3]);
      for (let z = z0; z <= z1; ++z) {
        for (let y = y0; y <= y1; ++y) {
          for (let x = x0; x <= x1; ++x) write(4 * (x + cx * (y + cy * z)), block);
        }
      }
    }
    for (const block of finer) {
      finestShown = Math.min(finestShown, block.copy);
      const copy = copies[block.copy];
      const [x0, x1] = cellsOfBlock(tile.table, copy, 0, block.at[0]);
      const [y0, y1] = cellsOfBlock(tile.table, copy, 1, block.at[1]);
      const [z0, z1] = cellsOfBlock(tile.table, copy, 2, block.at[2]);
      for (let z = z0; z <= z1; ++z) {
        for (let y = y0; y <= y1; ++y) {
          for (let x = x0; x <= x1; ++x) write(4 * (x + cx * (y + cy * z)), block);
        }
      }
    }
    const { gl } = store;
    if (content.texture === null) {
      content.texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_3D, content.texture);
      for (const name of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, name, gl.NEAREST);
      for (const name of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, name, gl.CLAMP_TO_EDGE);
    } else {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_3D, content.texture);
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16UI, cx, cy, cz, 0, gl.RGBA_INTEGER, gl.UNSIGNED_SHORT, entries);
    gl.bindTexture(gl.TEXTURE_3D, null);
    const real = copies[Math.min(finestShown, small - 1)];
    content.finest = real.source.effectiveVoxelSize;
  }

  // ---- loading ------------------------------------------------------------------------

  /** After every picture, and whenever chunks arrive: see what can be done next. */
  pumpSoon() {
    if (this.pumping) return;
    this.pumping = true;
    Promise.resolve().then(() => {
      this.pumping = false;
      this.pump();
    });
  }

  pump() {
    const { store } = this;
    if (store === null || !this.enabled || this.anyLayer === null || !this.loading) return;
    // Which picture was drawn last. A tile that was not part of it is out of view
    // or hidden, or the 2D view is up: its blocks may make room for others.
    const frame = this.anyLayer.chunkManager.chunkQueueManager.frameNumberCounter.frameNumber;
    let claim = 0;
    let active = false;
    const waiting = [];
    const drawn = [];
    for (const tile of this.tiles) {
      if (tile.layer.wasDisposed) {
        // The acquisition was taken off the view: its blocks and its small copy
        // make room for others.
        this.emptyTile(tile);
        this.tiles.delete(tile);
        continue;
      }
      const content = tile.content;
      if (content === null) continue;
      if (tile.frame < frame) {
        if (content.held.length > 0 || content.missing.length > 0 || content.small?.held) this.letGo(tile);
        continue;
      }
      active = true;
      claim += content.claim ?? 0;
      if (tile.view !== undefined) drawn.push(tile);
      for (const block of content.missing) waiting.push({ tile, content, block });
    }
    this.claimed = claim;
    // While tiles are drawn here, look again twice a second even if no picture is
    // drawn: that is how a switch to the 2D view is noticed.
    clearTimeout(this.beat);
    if (active) this.beat = setTimeout(() => this.pumpSoon(), 500);
    // When the view asks for more than the store holds, the parts away from the
    // middle of the picture are chosen coarser, as much as it takes to fit. That
    // is worked out from the view alone, and only when the view, the room in the
    // store or the Detail has changed.
    const key = `${this.views},${store.room},${this.pixels},${drawn.length}`;
    if (key !== this.limitKey) {
      this.limitKey = key;
      const limit = this.limitFor(drawn);
      if (limit !== this.limit) {
        // A small change (the view is turning) is taken along, and blocks go on
        // arriving. After a large one the blocks waited for are no longer the
        // ones wanted: they are chosen again first.
        const large = limit === 0 || this.limit === 0 || Math.abs(Math.log2(limit / this.limit)) > 0.3;
        this.limit = limit;
        this.redraw();
        if (large) return;
      }
    }
    // Coarse blocks first, because one of them sharpens a large part of the
    // picture; among equals the nearest first.
    const coarseness = (entry) => {
      const { factor } = entry.tile.geometry.copies[entry.block.copy];
      return factor[0] * factor[1] * factor[2];
    };
    waiting.sort((a, b) => coarseness(b) - coarseness(a) || a.block.distance - b.block.distance);
    const wanted = new Map();
    let uploads = 0;
    let changed = false;
    let left = false;
    for (let n = 0; n < waiting.length; ++n) {
      if (n >= MOST_WAITED_FOR) break;
      const { tile, content, block } = waiting[n];
      // Already cut since the tile's blocks were last chosen: nothing to do.
      const key = keyOf(block.copy, block.at[0], block.at[1], block.at[2]);
      if (content.blocks.has(key)) continue;
      const copy = tile.geometry.copies[block.copy];
      const place = content.places[block.copy];
      const cut = uploads < MOST_UPLOADS ? cutBlock(copy, block.at, place) : undefined;
      if (cut === undefined) left = true;
      if (cut) {
        const made = {
          of: content, key, small: false, held: false, slot: -1,
          copy: block.copy, at: block.at, low: cut.low, high: cut.high, absent: cut.absent,
        };
        if (store.put(made, cut.voxels)) {
          content.blocks.set(made.key, made);
          // Held at once, so that another block arriving now does not push it out
          // before the picture has been drawn from it.
          store.hold(made);
          content.held.push(made);
          content.stale = true;
          uploads += 1;
          changed = true;
          continue;
        }
      }
      // Not all of its chunks are here: ask the engine's loader for them.
      const source = copy.source.source;
      let entry = wanted.get(source.rpcId);
      if (entry === undefined) wanted.set(source.rpcId, (entry = { source: source.rpcId, rank: source.spec.rank, positions: [], priorities: [], seen: new Set() }));
      chunksOf(copy, block.at, place, (position) => {
        const where = position.join();
        if (entry.seen.has(where)) return;
        entry.seen.add(where);
        entry.positions.push(...position);
        entry.priorities.push(-n);
      });
    }
    this.sendWanted(Array.from(wanted.values()).map(({ source, rank, positions, priorities }) => ({ source, rank, positions, priorities })));
    if (changed) this.redraw();
    if (left) setTimeout(() => this.pumpSoon(), 0);
  }

  /**
   * The limit (see chooseBlocks) at which the blocks of the tiles in the picture
   * fit the store: 0 when they fit as the Detail asks, and otherwise the smallest
   * limit that fits, so that the store is as full as it can be.
   *
   * A few slots are kept free. A block that is still on its way is drawn from a
   * coarser one, which holds a slot of its own until then; with every slot held
   * nothing new could arrive.
   */
  limitFor(tiles) {
    const { store, pixels } = this;
    const budget = store.room - Math.max(1, Math.min(MOST_UPLOADS, store.room >> 3));
    const fits = (limit) => {
      let blocks = 0;
      for (const tile of tiles) {
        const small = tile.geometry.copies.length - 1;
        const whole = chooseBlocks(tile.geometry, tile.view, tile.planes, pixels, budget - blocks + 1, isAABBVisible, (copy) => {
          if (copy !== small) blocks += 1;
        }, limit);
        if (!whole || blocks > budget) return false;
      }
      return true;
    };
    if (fits(0)) return 0;
    // Below `low` the limit changes nothing; at `high` every part is drawn from
    // its coarsest copy. Halving the stretch between them twelve times finds the
    // limit to a quarter of a per cent.
    let low = pixels / (1 + FAR_GIVES_WAY);
    let high = pixels * 2 ** MOST_COPIES;
    // A block the eye sits in, or on the corner of, looks as large as can be, and
    // is taken at its finest until the limit is larger still. In a store of a few
    // slots those blocks alone can be too many. The limit must always end up at
    // one that fits: with more blocks chosen than the budget every slot can be
    // held at once, and then the block still missing can never arrive.
    while (!fits(high) && high < 1e30) {
      low = high;
      high *= 2 ** MOST_COPIES;
    }
    for (let i = 0; i < 12; ++i) {
      const middle = Math.sqrt(low * high);
      if (fits(middle)) high = middle;
      else low = middle;
    }
    // (As a number of single precision, which is how a tile remembers it.)
    return Math.fround(high);
  }

  sendWanted(sources) {
    const said = JSON.stringify(sources);
    if (said === this.wantedSent) return;
    this.wantedSent = said;
    const manager = this.anyLayer?.chunkManager;
    if (manager === undefined) return;
    manager.rpc.invoke(WANT_RPC_ID, { manager: manager.rpcId, sources });
  }

  // ---- what Python tells the page ------------------------------------------------------

  /**
   * Files of a store have landed on disk (a tile is being written). Its small
   * copy is made afresh, and every block that was cut while part of it was still
   * missing is cut again.
   */
  landed(store) {
    const name = String(store).replace(/^data\//, "").split(".")[0];
    for (const tile of this.tiles) {
      if (tile.store !== name) continue;
      tile.askAt = 0;
      const content = tile.content;
      if (content === null) continue;
      if (this.store === null) continue;
      for (const block of Array.from(content.blocks.values())) if (block.absent) this.store.drop(block);
      content.held = content.held.filter((block) => block.slot >= 0);
      content.stale = true;
      this.askSmall(tile, content, true);
    }
    this.redraw();
  }

  /** Figures for the panel and for tests: what the store holds and what the view asks for. */
  status() {
    const { store } = this;
    let tiles = 0;
    let missing = 0;
    let finer = 0;
    let blocks = 0;
    let tableBytes = 0;
    // Of the tiles in the picture (counted once for each channel): how many are
    // drawn from blocks, how many still wait for their small copy, and how many
    // are left to the engine. `away` counts the tiles that are not in the picture:
    // out of view, or stood in for by the overview picture.
    const drawn = { blocks: 0, waiting: 0, engine: 0, away: 0 };
    // Why tiles are left to the engine: each reason with the number of tiles.
    const refused = {};
    const count = (reason) => {
      drawn.engine += 1;
      refused[reason] = (refused[reason] ?? 0) + 1;
    };
    for (const [layer, reason] of this.notUnderstood) {
      if (layer.wasDisposed) this.notUnderstood.delete(layer);
      else count(reason);
    }
    // How many of the blocks the picture is drawn from come from each copy: 0 is
    // the finest. The tiles' small copies are not counted.
    const byCopy = {};
    for (const tile of this.tiles) {
      if (tile.wanted !== this.frame) drawn.away += 1;
      else if (tile.content !== null) drawn.blocks += 1;
      else if (tile.state === "refused") count(tile.why);
      else drawn.waiting += 1;
      if (tile.content === null) continue;
      tiles += 1;
      missing += tile.content.missing.length;
      // Counted only for tiles in the picture: elsewhere the count is from when they last were.
      if (tile.wanted === this.frame) finer += tile.content.finer;
      blocks += tile.content.blocks.size;
      for (const block of tile.content.held) byCopy[block.copy] = (byCopy[block.copy] ?? 0) + 1;
      tableBytes += tile.table.grid[0] * tile.table.grid[1] * tile.table.grid[2] * 8;
    }
    return {
      enabled: this.enabled,
      // Before the first block is drawn there is no store yet; then this is what was asked for.
      megabytes: store ? store.megabytes : this.megabytes,
      usedMegabytes: store ? ((store.slots - store.free.length) * BLOCK_BYTES) / (1024 * 1024) : 0,
      slots: store ? store.slots : 0,
      room: store ? store.room : 0,
      grid: store ? store.grid.slice() : [0, 0, 0],
      blocks,
      small: store ? store.small : 0,
      uploads: store ? store.uploads : 0,
      evictions: store ? store.evictions : 0,
      claimed: this.claimed,
      // Whether the store limits the detail, as a count: how many copies coarser
      // than the Detail asks the middle of the picture is drawn, and 1 when only
      // the parts away from the middle have given way.
      coarser: this.limit > 0 ? Math.min(MOST_COPIES, Math.max(1, Math.round(Math.log2(Math.max(2, this.limit / this.pixels))))) : 0,
      limit: this.limit,
      pixels: this.pixels,
      tiles,
      missing,
      // How many finer blocks stand in for coarser ones that are on their way.
      finer,
      tableBytes,
      byCopy,
      problem: this.problem ?? null,
      drawn,
      refused,
    };
  }
}

export const blocks = new Blocks();
// The engine's two hooks look for it here (see scripts/neuroglancer.mjs).
globalThis.mesospimBlocks = blocks;
