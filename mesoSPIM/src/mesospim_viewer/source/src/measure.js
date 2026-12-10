/**
 * Measuring how quickly the 3D view is drawn on this computer.
 *
 * The 3D view can be drawn in two ways: the standard way, and from blocks (see
 * engine/blocks.js), which is on trial. Which of the two is quicker depends on
 * the graphics card, on the size of the window and on the specimen, so it cannot
 * be known in advance. It has to be measured where the viewer is used, on a real
 * specimen. This file does that measurement.
 *
 * For each drawing it does what a person does with the mouse: it turns the
 * specimen for a few seconds and then lets go. Three things are written down.
 *
 * - How many pictures a second appear while the specimen turns. Fifteen or more
 *   feels smooth. Fewer than about eight feels like a slide show.
 * - How long one picture takes to draw. A screen shows at most 60 pictures a
 *   second (some show more), so on a quick graphics card the first number stops
 *   at the screen's rate. This second number keeps telling the two drawings
 *   apart even then.
 * - How long it takes after letting go until the picture is complete again,
 *   which means that everything the view asks for has been loaded and drawn.
 *
 * A graphics card works behind the browser's back: the browser hands it the work
 * and carries on, so a clock in the page would stop too early. To time a picture
 * honestly the page reads one pixel back after each picture. The answer can only
 * come when the card has really finished, and the clock is read after that. The
 * read makes the view a little slower than it is in daily use, by the same small
 * amount in both drawings, and it happens only while a measurement runs.
 */
import { layoutOf } from "./camera.js";
import { blocks } from "./engine/blocks.js";

// The specimen is turned at this pace: once around in so many seconds.
const SECONDS_FOR_A_TURN = 8;
// How long the measurement waits for a complete picture before it gives up.
const COMPLETE_LIMIT_MS = 60_000;
// How much longer than asked the specimen is turned at most, when pictures come very slowly.
const MOST_TURNING_MS = 30_000;
// The axis the specimen is turned around: the one that points up on the screen.
const UP = Float32Array.of(0, 1, 0);

const now = () => performance.now();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function median(numbers) {
  if (numbers.length === 0) return null;
  const sorted = Float64Array.from(numbers).sort();
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The name of the graphics card the page draws on, or "" when the browser does not tell. */
export function graphicsCard(viewer) {
  try {
    const gl = viewer.display.gl;
    const names = gl.getExtension("WEBGL_debug_renderer_info");
    return names ? String(gl.getParameter(names.UNMASKED_RENDERER_WEBGL) ?? "") : "";
  } catch {
    return "";
  }
}

/**
 * Waits for the next picture the engine draws from start to finish, or for
 * `limitMs` when none comes. Says whether a picture was drawn.
 */
function nextPicture(display, limitMs) {
  return new Promise((resolve) => {
    let timer = 0;
    let begun = false;
    const stopStarted = display.updateStarted.add(() => {
      begun = true;
    });
    const stopFinished = display.updateFinished.add(() => {
      if (begun) done(true);
    });
    const done = (drawn) => {
      clearTimeout(timer);
      stopStarted();
      stopFinished();
      resolve(drawn);
    };
    timer = setTimeout(() => done(false), limitMs);
  });
}

/** Whether the picture on the screen is complete: nothing is still loading or to be drawn finer. */
function complete(viewer) {
  if (viewer.display.isContinuousCameraMotionInProgress) return false;
  // For a moment after a move the page still draws coarsely (panel.js). That
  // picture is complete at once, and is not the one the operator waits for.
  if (blocks.moving) return false;
  if (!viewer.isReady()) return false;
  if (!blocks.enabled) return true;
  const status = blocks.status();
  return status.missing === 0 && status.drawn.waiting === 0;
}

/**
 * Waits until the picture is complete, and says how long that took in
 * milliseconds. The answer is `null` when the picture was still not complete
 * after `limitMs`.
 *
 * The picture counts as complete only when it was found complete twice, with a
 * new picture drawn in between. Right after a change the engine can still
 * describe the picture from before the change, and one look could be fooled.
 */
async function whenComplete(viewer, limitMs = COMPLETE_LIMIT_MS) {
  const { display } = viewer;
  const begin = now();
  let since = null;
  while (now() - begin < limitMs) {
    display.scheduleRedraw();
    // Without a new picture there is nothing to judge: on a slow graphics card one
    // picture can take seconds, and the engine would still describe the one before.
    const drawn = await nextPicture(display, Math.max(100, limitMs - (now() - begin)));
    if (!drawn || !complete(viewer)) {
      since = null;
      await sleep(30);
      continue;
    }
    if (since !== null) return since - begin;
    // The browser hands a picture to the graphics card and carries on. Reading a
    // pixel back waits until the card has really drawn it (see the top of this file),
    // so the time that is written down is the time the picture was on the screen.
    display.gl.readPixels(0, 0, 1, 1, display.gl.RGBA, display.gl.UNSIGNED_BYTE, new Uint8Array(4));
    since = now();
  }
  return null;
}

/** How many pictures a second the screen can show, found by counting for half a second. */
function screenRate() {
  return new Promise((resolve) => {
    let count = 0;
    let begin = 0;
    const tick = (at) => {
      if (begin === 0) begin = at;
      else count += 1;
      if (at - begin >= 500) resolve(Math.round((count * 1000) / (at - begin)));
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/**
 * Turns the specimen for `seconds` and counts the pictures. Comes back with the
 * pictures a second, the time one picture takes, and the longest wait between
 * two pictures, which is what a person notices as a stutter.
 *
 * On a very slow graphics card a single picture can take longer than `seconds`.
 * The turning then goes on until three pictures have been drawn, so that there is
 * something to count, but never longer than `MOST_TURNING_MS`.
 */
async function turn(viewer, seconds) {
  const { display } = viewer;
  const { gl } = display;
  const { pose } = viewer.perspectiveNavigationState;
  const pixel = new Uint8Array(4);
  const finished = [];
  const took = [];
  let started = null;
  const stopStarted = display.updateStarted.add(() => {
    started = now();
  });
  const stopFinished = display.updateFinished.add(() => {
    // Only a picture that was seen to start is counted.
    if (started === null) return;
    // Reading a pixel back makes the browser wait for the graphics card (see the top of this file).
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    const at = now();
    finished.push(at);
    took.push(at - started);
    started = null;
  });
  const begin = now();
  let last = begin;
  await new Promise((resolve) => {
    const step = () => {
      const at = now();
      const long = at - begin >= seconds * 1000;
      if ((long && finished.length >= 3) || at - begin >= seconds * 1000 + MOST_TURNING_MS) {
        resolve();
        return;
      }
      // The engine is told that the view is in motion, as it is told during a drag
      // with the mouse. Both drawings then draw a little more coarsely to keep up.
      display.flagContinuousCameraMotion();
      pose.rotateRelative(UP, (2 * Math.PI * (at - last)) / (SECONDS_FOR_A_TURN * 1000));
      last = at;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  stopStarted();
  stopFinished();
  const turned = now() - begin;
  const waits = finished.slice(1).map((at, index) => at - finished[index]);
  return {
    pictures: finished.length,
    // With two pictures or more, the pace from the first to the last. With fewer,
    // what little was drawn in the time it took.
    perSecond:
      finished.length > 1
        ? ((finished.length - 1) * 1000) / (finished[finished.length - 1] - finished[0])
        : (finished.length * 1000) / turned,
    pictureMs: median(took),
    longestWaitMs: waits.length ? Math.max(...waits) : null,
  };
}

let running = false;

/**
 * Measures the 3D view in each drawing and comes back with a report.
 *
 * `seconds` is how long the specimen is turned in each drawing. `drawings` names
 * the drawings to measure, "standard" and "blocks"; when it is left out, both are
 * measured if the block drawing is offered, and otherwise the standard one alone.
 * `say` is called with a short sentence whenever the measurement moves on, so
 * that the page can show what is happening.
 *
 * The view is put back as it was: the same drawing and the same direction of
 * view. The report has a `problem` sentence instead of numbers when nothing
 * could be measured, for example because the 3D view is not showing.
 */
export async function measure(viewer, { seconds = 4, drawings, say = () => undefined } = {}) {
  if (running) return { problem: "A measurement is already running." };
  if (layoutOf(viewer) !== "3d") return { problem: "The speed is measured in the 3D view. Switch to 3D first." };
  running = true;
  const orientation = viewer.perspectiveNavigationState.pose.orientation;
  const direction = Float32Array.from(orientation.orientation);
  const lookAsBefore = () => {
    orientation.orientation.set(direction);
    orientation.changed.dispatch();
  };
  const was = blocks.enabled;
  const { gl } = viewer.display;
  // The size of the 3D picture in the pixels that are really drawn. The more pixels,
  // the more work for the graphics card, so the size belongs in the report.
  const panel = document.querySelector(".neuroglancer-rendered-data-panel");
  const { canvas } = viewer.display;
  const drawnPerCssPixel = canvas.clientWidth > 0 ? canvas.width / canvas.clientWidth : 1;
  const report = {
    when: new Date().toISOString(),
    card: graphicsCard(viewer),
    // The largest 3D texture the card takes, along one side: it limits the block store.
    largest3dTexture: gl.getParameter(gl.MAX_3D_TEXTURE_SIZE),
    screenPerSecond: 0,
    view: [Math.round((panel?.clientWidth ?? 0) * drawnPerCssPixel), Math.round((panel?.clientHeight ?? 0) * drawnPerCssPixel)],
    seconds,
    drawings: {},
  };
  try {
    report.screenPerSecond = await screenRate();
    for (const name of drawings ?? (blocks.offered ? ["standard", "blocks"] : ["standard"])) {
      say(name === "blocks" ? "Measuring the drawing from blocks…" : "Measuring the standard drawing…");
      blocks.setEnabled(name === "blocks");
      const afterSwitchMs = await whenComplete(viewer);
      const turned = await turn(viewer, seconds);
      lookAsBefore();
      const completeMs = await whenComplete(viewer);
      const result = { ...turned, completeMs, afterSwitchMs };
      if (name === "blocks") {
        const { megabytes, usedMegabytes, slots, tiles, coarser, drawn, byCopy } = blocks.status();
        result.store = { megabytes, usedMegabytes, slots, tiles, coarser, drawn, byCopy };
      }
      report.drawings[name] = result;
    }
  } finally {
    blocks.setEnabled(was);
    lookAsBefore();
    running = false;
  }
  console.info("The 3D view was measured:", JSON.stringify(report));
  return report;
}

/**
 * What the page says about a report, one line for each drawing, for example
 * "Standard: 14 pictures a second while turning, 68 ms for one picture, complete
 * 0.9 s after letting go."
 */
export function measuredSaid(report) {
  if (!report) return [];
  if (report.problem) return [report.problem];
  const lines = [];
  for (const [name, result] of Object.entries(report.drawings)) {
    const rate = result.perSecond >= 10 ? Math.round(result.perSecond) : Math.round(result.perSecond * 10) / 10;
    const parts = [`${rate} ${rate === 1 ? "picture" : "pictures"} a second while turning`];
    // Within a tenth of the screen's own rate the screen is what holds the count back.
    if (report.screenPerSecond > 0 && result.perSecond >= report.screenPerSecond * 0.9) parts[0] += " (as many as the screen shows)";
    if (result.pictureMs !== null) parts.push(`${Math.round(result.pictureMs)} ms for one picture`);
    parts.push(
      result.completeMs === null
        ? "not complete a minute after letting go"
        : `complete ${(result.completeMs / 1000).toFixed(1)} s after letting go`,
    );
    lines.push(`${name === "blocks" ? "Blocks" : "Standard"}: ${parts.join(", ")}.`);
  }
  return lines;
}
