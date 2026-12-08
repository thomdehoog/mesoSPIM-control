"""One small block of each tile, for the 3D view: the tile from far away.

The 3D view draws near parts of the specimen from fine copies of the image and
far parts from coarse ones. While a finer piece is still loading, or when the
graphics card has no room for it, something coarser must already be there, or
the picture would have holes. So the page keeps, for every tile and channel it
shows, one very small copy of the whole tile: at most 64 voxels along each
side, about half a megabyte. This module makes that copy.

It is made here, in Python, and not by the page, for a practical reason. The
smallest copy that a store holds can still be much larger than one block and
is cut into many chunks: a deep stack keeps hundreds of planes in its smallest
copy, and stores from other programs, or from earlier versions of the
microscope's writer, stop at a copy a few hundred voxels across. The page would
have to ask for each chunk on its own, and with hundreds of tiles that is many
thousands of requests before the first complete picture. Here the smallest
copy is read in one go from the disk, averaged down where it is too large, and
handed over in one answer.

The microscope's present writer goes on making copies until the camera image
is about 16 pixels across. The small block of such a tile is therefore only
that large across, which is very coarse. It is on the screen only until finer
blocks have arrived.

Averaging is used because the writer's own smaller copies are averages too, so
the small block looks like one more step of the same pyramid.
"""

from __future__ import annotations

import logging
import struct
import threading
from collections import OrderedDict
from pathlib import Path

from .omezarr import read_levels, read_store

logger = logging.getLogger(__name__)

# The side of a block in the page's block store, in voxels.
SIDE = 64
# The first four bytes of an answer, so the page can tell it is what it asked for.
MAGIC = b"MSB1"
# The blocks made last are kept, up to this many bytes, so that switching between
# time points and back does not read the disk again.
KEEP_BYTES = 256 * 1024 * 1024

_kept: OrderedDict[tuple, bytes] = OrderedDict()
_kept_bytes = 0
_lock = threading.Lock()


def _average(data, factors):
    """``data`` averaged over boxes of ``factors`` voxels along its three axes.

    The last box along an axis may be smaller than the others when the size is
    not a multiple of the factor; it is averaged over the voxels it has.
    """
    import numpy as np

    out = np.asarray(data, dtype=np.float64)
    for axis, factor in enumerate(factors):
        if factor <= 1:
            continue
        size = out.shape[axis]
        starts = np.arange(0, size, factor)
        counts = np.minimum(starts + factor, size) - starts
        shape = [1, 1, 1]
        shape[axis] = len(starts)
        out = np.add.reduceat(out, starts, axis=axis) / counts.reshape(shape)
    return out


def _read_smallest(root: Path, position: list[int]):
    """The smallest copy of the store at ``root``, at one time point and channel.

    ``position`` gives the place along every axis of the store, in the store's own
    order; only the places along time and channel are used. Returns the copy's number
    in the pyramid (0 is the finest) and its voxels as planes, rows and columns, or
    None when there is nothing to read there yet.
    """
    import numpy as np

    from . import filestack

    in_a_file = filestack.virtual(root)
    if in_a_file is not None:
        level = len(in_a_file.shapes) - 1
        depth, rows, columns = in_a_file.shapes[level]
        return level, np.asarray(in_a_file._cut(level, slice(0, depth), slice(0, rows), slice(0, columns)))  # noqa: SLF001
    store = read_store(root)
    levels = read_levels(store)
    if not levels:
        return None
    level = len(levels) - 1
    import zarr

    array = zarr.open_array(store=str(store.path / levels[level].path), mode="r")
    picked = []
    for index, (axis, size) in enumerate(zip(store.axes, array.shape)):
        if axis.name in ("z", "y", "x"):
            picked.append(slice(None))
            continue
        at = int(position[index]) if index < len(position) else 0
        if at < 0 or at >= size:
            return None
        picked.append(at)
    return level, np.asarray(array[tuple(picked)])


def coarse_block(root: Path, position: list[int], *, fresh: bool = False) -> bytes | None:
    """The small block of one tile at one time point and channel, ready to send.

    The answer starts with a header of eight numbers (32 bytes): the four letters
    ``MSB1``, the number of the copy the block was made from, the block's size along
    x, y and z, and by how much that copy was averaged along x, y and z. The voxels
    follow as 16-bit numbers, x running fastest, then y, then z.

    Returns None when the tile has no data there yet, or holds something other than
    whole numbers of 8 or 16 bits. ``fresh`` reads the disk again even if the block
    was made before, for a tile that has grown since.
    """
    global _kept_bytes
    import numpy as np

    try:
        stamp = (root / "zarr.json").stat().st_mtime_ns if (root / "zarr.json").exists() else 0
    except OSError:
        stamp = 0
    key = (str(root), stamp, tuple(int(n) for n in position))
    if not fresh:
        with _lock:
            held = _kept.get(key)
            if held is not None:
                _kept.move_to_end(key)
                return held
    try:
        found = _read_smallest(root, position)
    except Exception as why:  # noqa: BLE001 -- half-written, or gone: the page asks again later
        logger.debug("no small block of %s yet: %s", root, why)
        return None
    if found is None:
        return None
    level, data = found
    if data.ndim != 3 or data.dtype.kind != "u" or data.dtype.itemsize > 2 or 0 in data.shape:
        return None
    factors = tuple(-(-size // SIDE) for size in data.shape)  # z, y, x
    small = np.clip(np.rint(_average(data, factors)), 0, 65535).astype("<u2")
    depth, rows, columns = small.shape
    header = MAGIC + struct.pack("<7I", level, columns, rows, depth, factors[2], factors[1], factors[0])
    body = header + small.tobytes()
    with _lock:
        _kept[key] = body
        _kept_bytes += len(body)
        while _kept_bytes > KEEP_BYTES and len(_kept) > 1:
            _, dropped = _kept.popitem(last=False)
            _kept_bytes -= len(dropped)
    return body
