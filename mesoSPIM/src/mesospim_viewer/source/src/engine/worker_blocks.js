/**
 * In the engine's chunk worker: fetch the chunks that the 3D view's blocks are
 * cut from.
 *
 * The page's block drawing (blocks.js) decides which blocks of which copies it
 * needs, and from that which chunks of the stores on disk. The fetching itself
 * stays with the engine's loader, which already knows how to read every kind of
 * store, how many requests to run at once and when to let old chunks go. This
 * file only tells that loader what is wanted.
 *
 * Two things differ from how the engine asks for chunks on its own account:
 *
 * - The chunks are wanted on the page, not on the graphics card. The page cuts
 *   the blocks out of them and puts only the blocks on the card.
 * - A tile that the page draws from blocks is not loaded a second time in the
 *   engine's own way. The page says which tiles those are.
 */
import { ChunkPriorityTier, ChunkState } from "neuroglancer/unstable/chunk_manager/base.js";
import { registerRPC } from "neuroglancer/unstable/worker_rpc.js";

export const WANT_RPC_ID = "mesospim.blocks.want";
export const TAKE_RPC_ID = "mesospim.blocks.take";

// What the page last asked for: by chunk source, the places and how urgent each is.
let wanted = [];
// The chunks asked for at the last count, to be handed to the page once read.
let asked = [];

/**
 * A chunk that was read earlier for the graphics card and then found no room
 * there waits in the worker. The engine hands such a chunk on only when the
 * graphics card has room again, which for a chunk wanted on the page would be
 * never. So it is handed to the page here.
 */
function handOver() {
  for (const chunk of asked) {
    if (chunk.state !== ChunkState.SYSTEM_MEMORY_WORKER || chunk.requestedState !== ChunkState.SYSTEM_MEMORY) continue;
    const queues = chunk.source.chunkManager.queueManager;
    queues.moveChunkToFrontend(chunk);
    queues.updateChunkState(chunk, ChunkState.SYSTEM_MEMORY);
  }
}

function listen(chunkManager) {
  if (chunkManager.mesospimBlocks) return;
  chunkManager.mesospimBlocks = true;
  // The engine counts afresh, many times a second, which chunks anything on
  // screen wants. Ours are added to the count each time.
  chunkManager.recomputeChunkPriorities.add(() => {
    asked = [];
    for (const { source, rank, positions, priorities } of wanted) {
      if (source.chunkManager !== chunkManager) continue;
      for (let n = 0; n < priorities.length; ++n) {
        const chunk = source.getChunk(positions.subarray(n * rank, (n + 1) * rank));
        chunkManager.requestChunk(chunk, ChunkPriorityTier.VISIBLE, priorities[n], ChunkState.SYSTEM_MEMORY);
        asked.push(chunk);
      }
    }
    // The count takes effect right after this; then the waiting chunks are handed over.
    if (asked.length > 0) Promise.resolve().then(handOver);
  });
}

/**
 * `{ manager, sources: [{ source, rank, positions, priorities }] }`: the chunks
 * the page's blocks are waiting for. Each list replaces the one before it; an
 * empty list lets everything go.
 */
registerRPC(WANT_RPC_ID, function want(x) {
  const chunkManager = this.get(x.manager);
  if (chunkManager === undefined) return;
  wanted = [];
  for (const entry of x.sources ?? []) {
    const source = this.get(entry.source);
    if (source === undefined || typeof source.getChunk !== "function") continue;
    wanted.push({
      source,
      rank: entry.rank,
      positions: Float32Array.from(entry.positions),
      priorities: Float32Array.from(entry.priorities),
    });
  }
  listen(chunkManager);
  chunkManager.scheduleUpdateChunkPriorities();
});

/** `{ layer, taken }`: whether the page draws this tile from blocks. The engine's own loading of it rests meanwhile. */
registerRPC(TAKE_RPC_ID, function take(x) {
  const layer = this.get(x.layer);
  if (layer === undefined) return;
  layer.mesospimTaken = Boolean(x.taken);
  layer.chunkManager?.scheduleUpdateChunkPriorities();
});
