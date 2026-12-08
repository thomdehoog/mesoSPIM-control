# The Volume Viewer: a plan for a better 3D view

Written on 2026-12-08, against the Data viewer branch `data-viewer-py312` as it stood at commit
`105c4ac`. Nothing in this file is built. It is a plan to be argued with.

A few words that are used throughout:

- **The engine** is Neuroglancer, the program that draws the picture inside the Volume Viewer
  window.
- **A copy** is one of the versions of an image that an OME-Zarr store holds: the full image,
  and smaller and smaller versions of it. The small copies are quick to load and are meant for
  looking from far away.
- **A chunk** is a block of one copy, saved as one file. The viewer loads an image chunk by
  chunk.
- **A line of sight** is the straight line from the eye through one pixel of the screen into the
  specimen. A 3D picture is made by walking along every line of sight in small **steps** and
  combining the values that are met.

## 1. What this is about

The flat view of the Volume Viewer works well. The 3D view is the weak part. The complaint, in
one sentence: **the 3D view draws the whole specimen from one copy of the image, whatever is
near and whatever is far.**

When you look into a specimen in 3D, the part in front of you covers many pixels of the screen
and the part at the back covers few. A good 3D view would therefore draw the front from a fine
copy and the back from a coarse one. BigVolumeViewer in Fiji does this. Our view does not, and
this has two consequences that you see:

- **Zoomed in, the front is not as sharp as the data allows**, or the view tries to load the
  finest copy for everything in sight and runs out of memory.
- **The view feels "weird"**, because how sharp the picture is depends on settings about the
  box that is drawn and the number of steps, not simply on how close you are.

## 2. What the 3D view does today

This section is from reading the code: the viewer's own files, and the engine's files for
volume drawing in the version the viewer is built on (2.41.2).

**How the engine chooses the copy.** For each channel and tile it takes the depth of the box it
draws, divides it by the number of steps along a line of sight, and picks the finest copy whose
voxels are not smaller than one step. That one copy is used for every chunk in view
(`volume_rendering/base.js`, `forEachVisibleVolumeRenderingChunk`).

**How it draws.** Every chunk of that copy that is in view and loaded is drawn as a box. Inside
the box the engine walks along each line of sight in equal steps and keeps the brightest value
("Max"), the darkest ("Min"), or adds the values up ("Blend").

**A chunk that is not loaded yet is not drawn at all.** There is no coarser stand-in in 3D, so
the picture has holes until the chunks arrive.

**What the viewer has already repaired.** The engine's own box is fifty times deeper than the
zoom, mostly empty space, so it stayed on its coarsest copy. The viewer now fits the box around
the data and sets the number of steps from the zoom and the size of the panel
(`camera.js`, `volumeDrawing`). That is what the **Detail** slider in the 3D card controls:
how many pixels of the screen one voxel should cover, measured at the point the view turns
about. Zooming in therefore already moves to finer copies. The viewer also raises the engine's
memory limits on a computer with room, and for an acquisition of many tiles it shows one small
overview while zoomed out.

**What is left.** The choice is still one copy for the whole view, measured at one point:

- In front of the point the view turns about, the picture is coarser than the screen could show.
- Behind it, the picture is finer than the screen can show. This is the expensive part. A line
  of sight widens with distance, so the back of the view holds far more chunks than the front,
  and all of them are loaded at the fine copy. A note in `main.js` records a dataset that took
  15 GB this way and ended the page.

So the tuning that can be done from outside the engine has been done. What remains needs a
change in how the copy is chosen.

## 3. What we want

1. **Detail by distance.** Each part of the specimen is drawn from the copy that suits how
   large it appears on the screen. Close is sharp, far is coarse, and nobody has to set it.
2. **It stays within the memory it is given**, on the graphics card and in the computer. When
   there is not enough room, the far parts become coarser first.
3. **Never a hole.** While a fine chunk loads, the coarser one is shown in its place.
4. **It stays smooth while you turn the specimen**, as it does now.
5. **Everything else keeps working**: several tiles, several channels, contrast and colour,
   time points, a run that is being acquired, the overview for many tiles, and the double-click
   that tells mesoSPIM where to move.

And what this plan does not try to do:

- Stitching tiles, or anything about the flat view.
- Surfaces, shading or lighting effects.
- A second viewer beside the first. One window, one set of controls.

## 4. How others do it

**BigVolumeViewer** (Fiji, by Tobias Pietzsch) is the model. As far as I remember its source,
it works like this, and this should be read again before anything is built on it:

- It cuts every copy of the image into small blocks.
- For each block in view it works out which copy the screen needs, from how large a voxel of the
  block appears on the screen. That is the detail by distance.
- It keeps one large texture on the graphics card as a **cache**: a store of the blocks that
  are needed now, with the least needed ones thrown out when it is full.
- It keeps a small **lookup table** that says, for every region of the specimen, which block in
  the cache to read. If the wanted block is not there yet, the table points at a coarser one.
- It draws the whole picture in one pass: one walk along every line of sight, looking up the
  right block at every step.

**On the web**, a search found two things worth knowing about. Neither was tried by us.

- **Kiln**, an open viewer that streams OME-Zarr into a cache on the graphics card in the same
  spirit. It needs WebGPU, a newer way for a web page to use the graphics card.
- **Residency Octree**, a research system from 2023 for many channels, also on WebGPU.

**Why none of them can be dropped into our window.** The Volume Viewer window shows its page in
Qt WebEngine, which is a copy of the Chromium browser packaged with PyQt5. On the Windows
microscope computer that is Chromium 83, from 2020, as `legacy_browser.js` in the viewer notes.
WebGPU arrived in Chromium 113. So inside the mesoSPIM window only WebGL 2 is available, the
older way, which the engine itself uses. WebGL 2 can do everything the method needs; it is
only less convenient.

## 5. Three ways to build it

| | A. Teach the engine detail by distance | B. Our own 3D drawing inside the engine | C. A separate 3D viewer |
|---|---|---|---|
| **What it is** | The engine keeps drawing chunk by chunk, but each region of the specimen gets its own copy, chosen by distance. | A new drawing routine of the BigVolumeViewer kind (cache, lookup table, one pass) that takes its chunks from the engine. | A second page or program with its own loading, its own cache and its own drawing. |
| **What it reuses** | Everything: loading, decoding, memory limits, tiles, channels, contrast, time, the live run, the panel, the tests. | Loading, decoding, the panel and the window. | Nothing but the files on disk. |
| **What must be written** | A new rule for choosing copies, used by the page and by its background worker alike, and small changes to how a chunk is drawn. | The cache, the lookup table, the drawing, and how tiles, channels, contrast and the pointer work with them. | All of B, and also reading zarr in the old browser, the live run, files that land during a run, and the memory limits. |
| **How large** | Small. The build already makes about thirty edits of this kind to the engine. | Large: a new renderer. | Largest, and the data would be held twice. |
| **What it gives** | Detail by distance, memory under control, no holes. | The same, and a picture drawn in one pass, which opens the door to hiding what lies behind bright structures and to skipping empty space. | The same as B. |
| **Main risk** | The cost of drawing grows with the number of chunks in view. The rule keeps that number bounded, but it has to be measured. | Deep changes inside the engine, which have to be carried along whenever the engine is updated. | Two viewers to keep in step. |

**The recommendation is A first, and B only if A is measured and found wanting.**

The reasons:

- **A answers the complaint directly.** The complaint is the choice of the copy, and A changes
  exactly that.
- **A is the viewer's own way of working.** The viewer is "the engine with a few hundred lines
  of glue", and what the engine lacks is changed in small, named edits while the page is built
  (`source/scripts/neuroglancer.mjs`). The overview for many tiles already works like this: a
  rule, carried by each source, that the page and the worker both obey.
- **The engine already has the two hooks that A needs.** The rule for choosing a copy lives in
  one function that the page and the worker share. And the routine that draws a chunk already
  accepts a box to cut the chunk to, so drawing only part of a chunk needs no new machinery.
- **B is months, and most of B's work is not about the picture.** It is about tiles, channels,
  time, the live run and the pointer, all of which work today.
- **A teaches us whether B is needed.** If detail by distance removes the complaint, B is not
  needed. If it does not, we will know exactly what is still missing, and B can be planned for
  that.

C is not recommended at all.

## 6. Stage 1: detail by distance inside the engine

Each step ends in something that can be checked. The steps are small on purpose, in the way the
viewer was built so far: try it, measure it, and keep only what works.

### Step 0. Measure what we have

Before anything is changed, fix three or four views and write down the numbers for each. The
page tests already count such things for the many-tiles work.

- **The views:** a whole tile from outside; the same tile zoomed in to a small structure near
  the front; the view from inside a large specimen; an acquisition of many tiles.
- **The numbers:** which copy is drawn; how many chunks are loaded and drawn; how much memory
  is used on the graphics card; how long a frame takes while turning; how long until the picture
  is sharp after a move.
- **A reference picture.** Look at one of our own datasets in BigVolumeViewer. mesoSPIM can
  save a run as BigDataViewer HDF5, which Fiji opens directly. This settles what "right" looks
  like on our data, and it costs an hour.

Step 0 also needs your eyes: section 9 lists the questions.

### Step 1. Divide the specimen into cells, and give each cell a copy

A **cell** is a box-shaped region of a tile. The cells are made by starting from the whole tile
and halving a cell along each side as long as its near end needs a finer copy than its far end.
Far away, a cell is large; close to the eye, cells are small.

The rule for a cell is the one the Detail slider already uses, applied at the cell's own
distance and not at one point for the whole view: *one voxel of the copy should cover about so
many pixels of the screen at the place where the cell is nearest to the eye.* The cell gets the
finest copy whose voxels are not smaller than that.

Check: a picture in which every cell is tinted by its copy, for the views of step 0. The fine
cells must sit in front and the coarse ones behind, and the number of cells must stay small.

### Step 2. Draw each cell from its copy

For each cell, the chunks of its copy that touch the cell are drawn, each cut to the cell, so
that no part of the specimen is drawn twice. The number of steps along a line of sight follows
the copy: a coarse cell is walked through in larger steps, so the far parts cost little.

One thing has to be handled with care. The microscope's writer makes its copies with chunks of
different shapes (from 64 x 256 x 256 voxels at the full image to 64 x 64 x 64 at the smallest),
and its first smaller copies halve only x and y. So the chunks of one copy do not fit neatly
inside the chunks of the next. The cells are therefore laid out on their own grid, and every
chunk is cut to its cell. That is why the cut-to-a-box that the engine already has matters.

Check: with every cell forced to the same copy, the picture must be the same, pixel for pixel,
as today's picture of that copy. Then, with the rule switched on, the views of step 0 are
compared with today's by eye and by the numbers.

### Step 3. Never a hole

While a chunk of a cell's copy is not loaded, the cell is drawn from the next coarser copy that
is. For this the coarsest copy of everything shown is loaded first and kept, and fine chunks
are asked for nearest first.

Check: a page test that slows the loading down and asserts that no cell in view is ever empty,
in the way the existing tests assert that no plane is ever blank.

### Step 4. Stay within the memory

The page adds up what the chosen cells would need. If that is more than the graphics card's
share (the limit that `memory.py` suggests or the configuration sets), the rule is relaxed for
the whole view until it fits, and the 3D card says so.

Check: the zoomed-in and the from-inside views of step 0 stay under the limit, on a dataset
large enough to break today's view.

### Step 5. The controls and what they say

- **Detail** keeps its meaning: pixels of the screen per voxel. It now holds everywhere in the
  view, not only at one point.
- The reading beside it shows the range that is drawn, for example "0.8 µm in front, 13 µm at
  the back", and whether the memory limit made it coarser.
- No new control, unless step 0 shows that one is needed.

### Step 6. Everything else still works

The existing page tests are run unchanged, and tests are added for the cases that this change
touches:

- several tiles and several channels, and where two tiles overlap;
- the overview for many tiles, which must hand over to the tiles as before;
- a run that is being acquired, and a time lapse;
- Auto contrast, which reads a histogram of what is drawn;
- the value under the pointer and the double-click that gives mesoSPIM a position;
- the page as built for the old browser of the window.

### Step 7. On the microscope computer

The rehearsal (`demo --live --window`) and a real dataset, in the mesoSPIM window, on the
Windows computer with its own graphics card. Headless tests here cannot stand in for that.

### The gate after stage 1

Stage 1 is good enough, and stage 2 is not started, if on the views of step 0:

- the front is drawn from the finest copy when zoomed in, within the memory limit;
- turning the specimen is as smooth as today, or smoother;
- the picture is never empty while it loads;
- and you look at it and the complaint is gone.

If one of these fails, the numbers say which, and that decides what stage 2 is for.

## 7. Stage 2, only if needed: our own drawing in one pass

This is way B. It is sketched here so that the choice at the gate is an informed one, not as a
commitment.

- **A cache on the graphics card:** one large 3D texture that holds blocks of any copy, with
  the least needed blocks replaced when it is full.
- **A lookup table per tile and channel:** a small 3D texture that says, for each region, where
  its block sits in the cache and from which copy it is.
- **One pass:** a single walk along every line of sight for all tiles and channels, reading
  through the lookup table. This is what makes it possible to stop a line of sight once it is
  opaque, and to jump over regions that are known to be empty.
- **Loading stays the engine's:** its chunks, its decoding, its memory accounting. Only the
  drawing is replaced.

What would have to be found out first:

- Whether the old browser can smooth between 16-bit voxels on the graphics card by itself, or
  whether the drawing has to do that arithmetic. This decides how fast the pass can be.
- How large the cache can be on the microscope computer's card next to the camera's work.
- How contrast and colour, which today are part of the engine's drawing, are carried over.

It should be planned in detail only when the gate says it is needed.

## 8. Risks

- **A visible seam where a fine cell meets a coarse one.** A smaller copy is an average, so a
  small bright spot is dimmer in it. In "Max" this can show as a step in brightness at a cell's
  edge. BigVolumeViewer has the same property. Step 2's comparison will show how visible it is
  on our data. If it disturbs, the change-over can be moved further back.
- **The cost of drawing many chunks.** The engine does a fixed amount of work per chunk drawn.
  The rule keeps the count bounded, because far cells are few and large, but step 0 and step 2
  must show the numbers.
- **Edits to the engine have to be carried along.** Each edit is tied to a piece of the
  engine's text and fails loudly when the engine changes, as the existing ones do. More edits
  mean more to carry when the engine is updated.
- **Two rules about detail.** The overview for many tiles is also a rule about which source is
  drawn when. The two must not fight; step 6 tests this.
- **The estimates are rough.** Stage 1 looks like a matter of days to a couple of weeks of
  work with its tests, and stage 2 like months. Step 0 and step 1 will tell more.

## 9. What I need from you

1. **What bothers you most** in the 3D view today: that close-ups are not sharp, that it is
   slow or runs out of memory, that parts are missing while it loads, or the look of "Blend"?
2. **Which projection do you use**, mostly "Max" or mostly "Blend"? Stage 1 serves both. A
   wish for "Blend" in which the front hides the back would point towards stage 2.
3. **What is a typical dataset**: how many tiles and channels, and how large is a tile?
4. **Which graphics card is in the microscope computer**, and how much of it may the viewer
   use while the camera runs?
5. **Where should this file live?** It was written beside the assistant's plan files because
   that is where plan files have gone so far, but it belongs to the Data viewer.

## Sources

- The viewer's own code and README on `data-viewer-py312`, read in full for the parts named
  above.
- Neuroglancer 2.41.2, `volume_rendering/base.js`, `volume_rendering/backend.js`,
  `volume_rendering/volume_render_layer.js`, read from the installed package.
- The Chromium version of the window: `legacy_browser.js` in the viewer for Windows (83), and
  the pinned PyQtWebEngine installed on Linux, which reports Chromium 87.
- BigVolumeViewer: from memory of its source (<https://github.com/bigdataviewer/bigvolumeviewer-core>).
  The BigDataViewer paper describes the loading of coarse copies first and the stand-ins
  (<https://arxiv.org/pdf/1412.0488>).
- Kiln, found by a search and not tried
  (<https://dev.to/mpanknin/kiln-webgpu-native-out-of-core-volume-rendering-for-multi-gb-datasets-2alb>,
  <https://github.com/ome/ngff/pull/498>).
- Residency Octree, found by a search and not tried
  (<https://vcg.seas.harvard.edu/publications/20231023-residency-octree>).
