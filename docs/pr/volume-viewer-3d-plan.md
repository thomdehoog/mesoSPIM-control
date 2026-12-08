# The Volume Viewer: a plan for a better 3D view

Written on 2026-12-08, against the Data viewer branch `data-viewer-py312` as it stood at commit
`105c4ac`. Nothing in this file is built. It is a plan to be argued with.

Changed on 2026-12-08: the viewer has to work properly with datasets of about one terabyte, as
BigVolumeViewer does. Section 4 is new and says what that asks for; the steps, the gate, the
risks and the questions were extended to match. Later the same day four of the questions were
answered; the answers are in section 10, "What is decided".

Changed again on 2026-12-08, after a critical review
([`volume-viewer-3d-plan-review.md`](volume-viewer-3d-plan-review.md)). The review found the
plan too sure of itself in four places. Its eight proposed changes were accepted and are worked
in here:

- two things now come before anything is built: a look at real data with your answer to "what
  bothers you most", and a measurement on the microscope computer (section 7);
- a quick trial comes before the cells are built (section 7);
- way A is described at its real size (section 6);
- the gate after stage 1 has numbers, and the ceiling for chunks has two values (section 7);
- "Blend" gets its own correction, and the rule says which side of a voxel it means
  (section 7);
- opening a large dataset, the flat view at one terabyte and runs of many time points moved to
  a plan of their own,
  [`volume-viewer-large-datasets-plan.md`](volume-viewer-large-datasets-plan.md);
- the source of BigVolumeViewer was read, so section 5 no longer rests on memory.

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

**This is a reading, not yet an observation.** It comes from the engine's code and from the
remark that the 3D view is the weak part. Nobody has yet sat down with a real dataset and said
what exactly feels wrong. A 3D view can also feel strange for reasons that have nothing to do
with detail, and two such reasons are in the viewer today:

- Everything nearer to the eye than a tenth of the distance to the point the view turns about
  is cut away. When you move into a specimen, the front disappears.
- The view always turns about one point. If that point is not where you are looking, the
  specimen swings away when you turn it.

This plan does nothing about either. That is why section 7 now begins with a look at real data,
before anything is built. If the look shows that these two are the trouble, the plan is aimed
at the wrong thing and is rewritten.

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
2. **The 3D view works with a dataset of about one terabyte**, as BigVolumeViewer does. For
   this the viewer has to stay within the memory it is given, on the graphics card and in the
   computer. When there is not enough room, the picture becomes coarser; it never stalls and
   the window never goes blank.
3. **Never a hole.** While a fine chunk loads, the coarser one is shown in its place.
4. **It stays smooth while you turn the specimen**, as it does now.
5. **Everything else keeps working**: several tiles, several channels, contrast and colour,
   time points, a run that is being acquired, the overview for many tiles, and the double-click
   that tells mesoSPIM where to move.

And what this plan does not try to do:

- Stitching tiles, or anything about the flat view.
- Opening a large dataset quickly, the flat view at one terabyte, and stepping through many
  time points. These matter just as much, but they are not about 3D drawing. They have a short
  plan of their own, [`volume-viewer-large-datasets-plan.md`](volume-viewer-large-datasets-plan.md).
- The cut at the front and the point the view turns about (section 1), unless the first look
  of section 7 shows that they are the real trouble.
- Surfaces, shading or lighting effects.
- A second viewer beside the first. One window, one set of controls.

## 4. Working with a dataset of one terabyte

**Why it can work at all.** BigVolumeViewer shows a terabyte for the same reason that our flat
view already can: what is loaded depends on the screen, not on the dataset. A screen has a few
million pixels, so only a small part of the data can ever be seen at once, provided each part
is taken from the copy that suits its distance. Detail by distance is therefore not an extra
for large data. It is the thing that makes large data possible in 3D.

**What one terabyte is, in the viewer's terms.** These are sums, not measurements.

- About 500 billion voxels of 16 bits.
- About 120,000 chunks at the full image, with the writer's chunks of 64 x 256 x 256 voxels,
  each about 8 MB once it is unpacked.
- The graphics card's share is at most 4,000 MB unless the configuration says otherwise
  (`memory.py`). That is 0.4 % of the dataset.

**What a 3D view needs.** In "Max" and "Blend" nothing hides anything else, so the whole depth
in view counts. With detail by distance, and a panel of 1000 x 1000 pixels:

| Detail | Needed for each doubling of the distance in view, per channel |
|---|---|
| 1 pixel per voxel | about 1.7 GB |
| 2 pixels per voxel | about 0.2 GB |
| 4 pixels per voxel | about 0.03 GB |

A view from close up easily spans three or four doublings, and copies come in steps of two and
chunks are loaded whole, so the real need is higher than the table. The conclusion holds
either way: **how sharp the 3D view can be is set by the graphics card's memory and the size of
the panel, not by the size of the dataset.** On a card that gives the viewer 4 GB, that is
somewhere between one and two pixels per voxel for one channel.

**What this adds to the plan.**

1. **Nothing may ever look at every chunk.** With 120,000 chunks, the rule that chooses what
   to draw has to walk from large cells to small ones and stop at whatever is out of view or
   far away. The cells of stage 1 do this. The engine's own way of going through one copy does
   it too.
2. **Two ceilings, not one.** Memory is one. The number of chunks drawn in a frame is the
   other, because the engine does a fixed amount of work for each. The writer saves its smaller
   copies in chunks of 64 x 64 x 64 voxels, half a megabyte each, so the count is high. By the
   table above, a view that reaches over four doublings of distance draws roughly 900 to 1,600
   chunks for one channel at 2 pixels per voxel, and several thousand at 1 pixel per voxel.
   Each further channel adds the same again. Whether the microscope computer can draw that
   many in a frame is not known, and it decides whether stage 1 can work at this size. Section
   7 measures it before stage 1 is started. The ceiling for chunks gets two values: a low one
   while the view is moving and a higher one when it stands still, because the viewer already
   draws more coarsely during a move and sharpens afterwards. When either ceiling is reached
   the view becomes coarser, and the 3D card says so.
3. **Many tiles at a middle distance.** Far out, the overview stands in for all tiles. Close
   up, few tiles are in view. In between, dozens of tiles are in view at once, each a source of
   its own. This is where a large acquisition is most likely to be slow. For the 3D view it is
   measured in step 0; for the flat view it is in the plan for large datasets.
4. **Opening must not cost minutes.** A terabyte is hundreds of tiles and, without shards,
   more than a hundred thousand files. This is not about 3D drawing, and it has moved to the
   plan for large datasets.
5. **The chunks have to be small enough.** Detail by distance can only load whole chunks. A
   note in `main.js` records a dataset with chunks of 240 MB; with such chunks no viewer can
   load "just the part in front". The promise of one terabyte is for data saved as the
   microscope's OME-Zarr writers save it. Runs saved as TIFF, raw or HDF5 open, but their
   smaller copies are made by reading the large one, which is slow at this size.
6. **A dataset to test with.** A terabyte cannot be kept in the test suite. The viewer's server
   can already hand out stores that exist only in memory, so a pretend dataset of one terabyte
   can be made that produces each chunk when it is asked for and costs no disk. The page tests
   then count what is loaded and drawn at full size. The pretend dataset is good for counting
   and for nothing else. Its chunks come from the viewer's own Python server, so loading times
   measured on it say nothing about a real disk. Its smaller copies must also really be
   averages of its full image, as the writer's are, or pictures made from it would mislead.
   One real dataset on the microscope computer is needed as well, and early.

**What it does to the choice between A and B.** It does not change the order. It does make
stage 2 more likely. Stage 1 draws chunk by chunk, so its cost grows with the number of chunks
in view, and at this size that number is large. BigVolumeViewer draws in one pass, whose cost
does not depend on the number of blocks.

Part of what stage 1 builds is needed for stage 2 as well: the cells, loading coarse copies
first, the two ceilings, and the test dataset. The changes to the engine's drawing, which are
most of stage 1's work, would be replaced. So if stage 2 turns out to be needed, a good part of
stage 1 was a detour. That is the reason for the gate before stage 1 in section 7: it is cheap,
and it tells us beforehand whether the detour is likely.

## 5. How others do it

**BigVolumeViewer** (Fiji, by Tobias Pietzsch) is the model. Its source was read for this plan
on 2026-12-08, at commit `ea965b8`. It works like this:

- It cuts every copy of the image into small blocks, 32 voxels along each side unless it is
  set otherwise.
- For each block in view it works out which copy the screen needs. It compares the width of
  one pixel of the screen at the block's distance with the size of a voxel in each copy, and
  takes the copy that comes closest. A voxel is measured by its largest side as seen from the
  eye. That is the detail by distance.
- It keeps one large texture on the graphics card as a **cache**: a store of the blocks that
  are needed now, with the least needed ones thrown out when it is full. The cache is 300 MB
  unless it is set otherwise.
- It keeps a small **lookup table** that says, for every region of the specimen, which block in
  the cache to read and from which copy that block is. If the wanted block is not there yet,
  the table points at the next coarser one that is, and the picture is drawn again until
  everything has arrived.
- It draws the whole picture in one pass: one walk along every line of sight, looking up the
  right block at every step. The steps grow longer with distance, so that a step is always
  about as long as one pixel of the screen is wide there.
- It keeps the number of pixels small. The picture is made at 512 x 512 pixels unless it is set
  otherwise, and it can draw only a part of those pixels in a frame and fill in the rest from
  their neighbours. I read the settings for this, not the rule by which it decides.

Two things in it matter for us.

- **It has only the "Max" projection.** Its drawing keeps the brightest value along each line
  of sight and nothing else. A "Blend" drawn in one pass would be ours to design.
- **It does not smooth the change from one copy to the next.** Where a fine block meets a
  coarse one, the picture simply changes. The step in brightness that section 9 worries about
  therefore exists there as well, and looking at our own data in BigVolumeViewer will show how
  much it disturbs.

**On the web**, a search found two things worth knowing about. Neither was run by us.

- **Kiln**, an open viewer for the web browser. Its source and documents were read on
  2026-12-08 (commit `03dc8d9`, version 0.6.1); it was not run. It does work with data larger
  than memory, by the same method as BigVolumeViewer:
  - It keeps a store of blocks on the graphics card whose size is set by a memory budget, about
    1.3 GB unless set otherwise, and not by the dataset. Its documents say that a volume of
    100 MB and one of 100 GB get the same store.
  - Starting from the coarsest copy, it splits a block into finer ones wherever a voxel would
    cover more than a set number of pixels of the screen. Blocks that are out of view, known to
    be empty, or not reached by any line of sight are left out, and the least recently used
    blocks are thrown out when the store is full.
  - It reads OME-Zarr of versions 0.4 and 0.5 with 16-bit data, and copies that halve only some
    of the directions, as our writer's first copies do.
  - It has a maximum projection, a view in which the front hides the back, and surfaces.

  What stands between it and us: it needs WebGPU, a newer way for a web page to use the
  graphics card, so it cannot run in the mesoSPIM window. It shows up to four channels and one
  time point at a time. I found no way in it to show many tiles side by side. It also makes no
  claim about a terabyte: its announcement speaks of datasets of several gigabytes, the
  largest example in its gallery is about 22 GB unpacked (four channels of 1920 x 1920 x 752
  voxels, which it calls "a heavy dataset"), and a web search on 2026-12-08 found no report of
  anyone using it on more. Its method does not depend on the size of the dataset, so it may
  well work; it has simply not been shown. An ordinary
  modern browser has WebGPU, so an hour with Kiln on one tile of our data is part of the first
  look in section 7. It would also tell us something about the later wish to look at data away
  from the microscope computer.
- **Residency Octree**, a research system from 2023 for many channels, also on WebGPU.

**Why none of them can be dropped into our window.** The Volume Viewer window shows its page in
Qt WebEngine, which is a copy of the Chromium browser packaged with PyQt5. On the Windows
microscope computer that is Chromium 83, from 2020, as `legacy_browser.js` in the viewer notes.
WebGPU arrived in Chromium 113. So inside the mesoSPIM window only WebGL 2 is available, the
older way, which the engine itself uses. WebGL 2 can do everything the method needs; it is
only less convenient.

## 6. Three ways to build it

| | A. Teach the engine detail by distance | B. Our own 3D drawing inside the engine | C. A separate 3D viewer |
|---|---|---|---|
| **What it is** | The engine keeps drawing chunk by chunk, but each region of the specimen gets its own copy, chosen by distance. | A new drawing routine of the BigVolumeViewer kind (cache, lookup table, one pass) that takes its chunks from the engine. | A second page or program with its own loading, its own cache and its own drawing. |
| **What it reuses** | Everything: loading, decoding, memory limits, tiles, channels, contrast, time, the live run, the panel, the tests. | Loading, decoding, the panel and the window. | Nothing but the files on disk. |
| **What must be written** | A new rule for choosing copies, used by the page and by its background worker alike, and changes in four more places of the engine's drawing, listed below the table. | The cache, the lookup table, the drawing, and how tiles, channels, contrast and the pointer work with them. | All of B, and also reading zarr in the old browser, the live run, files that land during a run, and the memory limits. |
| **How large** | Medium: probably several weeks with the tests. The build already makes about thirty edits to the engine, but most of them are smaller than these. | Large: a new renderer. | Largest, and the data would be held twice. |
| **What it gives** | Detail by distance, memory under control, no holes. | The same, and a picture drawn in one pass, which opens the door to hiding what lies behind bright structures and to skipping empty space. | The same as B. |
| **Main risk** | The cost of drawing grows with the number of chunks in view, and at one terabyte that number is in the thousands. It has to be measured before this way is built. | Deep changes inside the engine, which have to be carried along whenever the engine is updated. | Two viewers to keep in step. |

**What way A changes in the engine.** Five places, found by reading the drawing code again:

1. The rule that chooses what to draw, which the page and its background worker share.
2. The loop that draws the chunks. It must set the box a chunk is cut to, and the length of a
   step, anew for every chunk. Today both are set once for a whole tile.
3. The small program on the graphics card that walks along each line of sight. Today it takes
   the same steps for every chunk in view; it must learn to take larger steps in coarse
   regions, and "Blend" must correct its brightness for the length of the step.
4. The second pass that finds the value under the pointer, and the pass that makes the
   histogram for Auto contrast. Both go over the drawn chunks again.
5. The order in which the background worker loads, so that the coarse copy comes first and is
   kept.

Each of these also has to work in the old browser of the mesoSPIM window.

**The recommendation is A first, provided the two early checks of section 7 pass, and B only
if A is measured and found wanting.**

The reasons:

- **A answers the complaint as I read it.** If the complaint is the choice of the copy, A
  changes exactly that. Whether it is, the first look of section 7 has to show.
- **A is the viewer's own way of working.** The viewer is "the engine with a few hundred lines
  of glue", and what the engine lacks is changed in small, named edits while the page is built
  (`source/scripts/neuroglancer.mjs`). The overview for many tiles already works like this: a
  rule, carried by each source, that the page and the worker both obey.
- **The engine already has part of what A needs.** The rule for choosing a copy lives in one
  function that the page and the worker share. The routine that draws a chunk can cut the
  chunk to a box, so drawing only part of a chunk needs no new machinery; what is new is that
  the box and the step have to be set for each chunk.
- **B is months, and most of B's work is not about the picture.** It is about tiles, channels,
  time, the live run and the pointer, all of which work today. BigVolumeViewer also has no
  "Blend", so that projection would have to be designed by us.
- **A teaches us whether B is needed.** If detail by distance removes the complaint, B is not
  needed. If it does not, we will know exactly what is still missing, and B can be planned for
  that. This is not free: the drawing changes of A would not be reused by B.

C is not recommended at all.

## 7. Stage 1: detail by distance inside the engine

Each step ends in something that can be checked. The steps are small on purpose, in the way the
viewer was built so far: try it, measure it, and keep only what works.

Two things come before step 0, and neither needs anything to be built in the engine. A third,
a quick trial, comes before step 1. The microscope computer is part of all three, because
tests in a container without a graphics card can count chunks but cannot tell whether anything
is smooth.

### First: a look at real data, and your answer

Before anything in this plan is treated as settled:

- **Look side by side.** Open one of your own datasets in the 3D view of the Volume Viewer, and
  the same dataset in BigVolumeViewer. mesoSPIM can save a run as BigDataViewer HDF5, which
  Fiji opens directly. This shows what today's view does wrong on your data, and what "right"
  looks like, including how the change from one copy to the next looks in "Max".
- **Say what bothers you most.** This is question 1 of section 10: that close-ups are not
  sharp, that it is slow or runs out of memory, that parts are missing while it loads, the
  look of "Blend", or the way the view cuts and turns.
- **If there is an hour to spare, try Kiln** on an OME-Zarr dataset in an ordinary modern
  browser (section 5).

If the answer is about the cut at the front or about how the view turns, this plan is aimed at
the wrong thing, and it is rewritten before anything is built.

### The gate before stage 1: how long does a frame with thousands of chunks take?

Stage 1 keeps drawing chunk by chunk, and at one terabyte it would draw thousands of chunks in
a frame (section 4, point 2). Whether the microscope computer can do that is a single number,
and it can be measured with the viewer as it is today.

- **The scene.** The viewer's README records an acquisition of 36 tiles in two channels that
  needs 3,456 chunk draws for a frame of the 3D view when the overview is switched off. (The
  README counts draws; a chunk that is drawn in more than one pass counts more than once.) The
  overview can be switched off from Python (`Viewer.offer_overview`).
- **The measurement.** Show that scene in the mesoSPIM window on the microscope computer, and
  time a frame while the view turns and after it has come to rest. From this follows the cost
  of drawing one chunk on that computer.
- **What it decides.** If a frame of a few thousand chunks is quick enough, at least when the
  view stands still, stage 1 is worth building, and the measured cost per chunk sets the two
  values of the chunk ceiling. If it is not, the effort goes straight to the one-pass drawing
  of stage 2, or the goal for one terabyte is set lower.
- **What "quick enough" means** has to be agreed before the measurement, not after. A
  proposal: a still picture is drawn within a quarter of a second, and a moving one reaches at
  least 15 frames per second with the number of chunks its lower ceiling would allow.

### Step 0. Measure what we have

Before anything is changed, fix three or four views and write down the numbers for each. The
page tests already count such things for the many-tiles work.

- **The views:** a whole tile from outside; the same tile zoomed in to a small structure near
  the front; the view from inside a large specimen; an acquisition of many tiles, from far
  away, from a middle distance and close up.
- **The sizes:** a small dataset, and a pretend dataset of one terabyte shaped like one large
  specimen (section 4, point 6), which is built first.
- **The numbers that are counted here in the tests:** which copy is drawn; how many chunks are
  loaded and drawn; how much memory is used on the graphics card.
- **The numbers that are taken on the microscope computer**, on a real dataset: frames per
  second while turning, and seconds until the picture is sharp after a move. These are the
  figures the gate after stage 1 compares against.

### A trial before step 1: one tile from two copies

This is a rough trial that is thrown away afterwards. It draws the front half of one real tile
from one copy and the back half from the next smaller copy, in "Max" and in "Blend", and we
look at it on the microscope computer.

It is far less work than the cells, and it tests the two things we know least about:

- **How the change of copy looks on your data.** The writer makes each smaller copy by
  averaging, so a bright spot the size of one voxel keeps only a quarter or an eighth of its
  brightness in the next copy. "Max" is the projection that notices this (section 9).
- **Whether the engine can be made to cut and to step chunk by chunk** in the way section 6
  describes, also in the old browser of the window.

If the change of copy looks wrong to you in "Max", that is known before the cells are built,
and section 9 lists what could be tried.

### Step 1. Divide the specimen into cells, and give each cell a copy

A **cell** is a box-shaped region of a tile. The cells are made by starting from the whole tile
and halving a cell along each side as long as its near end needs a finer copy than its far end.
Far away, a cell is large; close to the eye, cells are small.

The rule for a cell is the one the Detail slider already uses, applied at the cell's own
distance and not at one point for the whole view: *one voxel of the copy should cover about so
many pixels of the screen at the place where the cell is nearest to the eye.* The cell gets the
finest copy whose voxels are not smaller than that.

The rule has to say which side of a voxel it means, because our voxels are not cubes: the
writer's first smaller copies halve only the two directions of the camera image and leave the
direction of the light sheet alone. The engine today takes an average of the three sides. The
plan takes the largest side as it is seen from the eye, which is what BigVolumeViewer does.
Looking down a stack, as the camera does, that is a side in the camera image; looking at a
stack from the side, it is usually the spacing between the planes. The trial above is the place
to see whether this choice looks right.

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

Three more things belong to this step (section 6 lists the places in the engine):

- **The box and the step are set for each chunk.** Today the engine sets them once for a whole
  tile.
- **"Blend" is corrected for each region.** "Blend" adds up what lies along a line of sight,
  and the engine corrects the brightness for the number of steps taken. Today that is one
  number for the whole view. Once coarse regions are walked in larger steps, the correction
  has to follow the region, or a coarse region would look thinner than a fine one beside it.
- **The pointer and the histogram follow.** The pass that finds the value under the pointer
  and the pass that makes the histogram for Auto contrast go over the same chunks, cut in the
  same way.

Check: with every cell forced to the same copy, the picture must be the same, pixel for pixel,
as today's picture of that copy. In "Blend", a test volume of even brightness must stay even
across a change of copy. Then, with the rule switched on, the views of step 0 are compared with
today's by the numbers here, and by eye and by frames per second on the microscope computer.

### Step 3. Never a hole

While a chunk of a cell's copy is not loaded, the cell is drawn from the next coarser copy that
is. For this the coarsest copy of everything shown is loaded first and kept, and fine chunks
are asked for nearest first.

Check: a page test that slows the loading down and asserts that no cell in view is ever empty,
in the way the existing tests assert that no plane is ever blank.

### Step 4. Stay within the two ceilings

The page adds up what the chosen cells would need: the memory, against the graphics card's
share (the limit that `memory.py` suggests or the configuration sets), and the number of chunks
that would be drawn in a frame. If either is over its ceiling, the rule is relaxed for the
whole view until both fit, and the 3D card says so.

The ceiling for chunks has two values, both taken from the measurement of the gate before
stage 1: a low one while the view is moving, so that turning stays smooth, and a higher one
once it has come to rest, so that the still picture is as sharp as the computer allows. The
viewer already switches between a coarser and a finer picture in this way.

Check: on the pretend dataset of one terabyte, the zoomed-in and the from-inside views stay
under both ceilings, and the window stays alive however the view is moved.

### Step 5. The controls and what they say

- **Detail** keeps its meaning: pixels of the screen per voxel. It now holds everywhere in the
  view, not only at one point.
- The reading beside it shows the range that is drawn, for example "0.8 µm in front, 13 µm at
  the back", and whether the memory limit made it coarser.
- No new control, unless step 0 shows that one is needed.

### Step 6. Everything else still works

The existing page tests are run unchanged, and tests are added for the cases that this change
touches:

- "Max" and "Blend", each on every view of step 0;
- several tiles and several channels, and where two tiles overlap;
- the overview for many tiles, which must hand over to the tiles as before;
- a run that is being acquired, and a time lapse;
- Auto contrast, which reads a histogram of what is drawn;
- the value under the pointer and the double-click that gives mesoSPIM a position;
- the page as built for the old browser of the window.

### Step 7. The last check on the microscope computer

The microscope computer has by now been used several times: for the first look, for the gate
before stage 1, for the numbers of step 0, for the trial and after step 2. This last visit is
the whole thing together:
the rehearsal (`demo --live --window`) and a real dataset, in the mesoSPIM window, on the
Windows computer with its own graphics card. Headless tests here cannot stand in for that.

### The gate after stage 1

Stage 1 is good enough, and stage 2 is not started, if on the views of step 0, measured on the
microscope computer:

- the front is drawn from the finest copy when zoomed in, within the memory limit, on a real
  large dataset as on a small one;
- turning the specimen gives at least as many frames per second as step 0 measured for
  today's view, and never fewer than 15;
- after a move, the picture is sharp within 2 seconds when the data lies on a local disk;
- the picture is never empty while it loads;
- the change from one copy to the next does not disturb you in "Max", and "Blend" is even
  across it;
- and you look at it and the complaint you named in the first look is gone.

The figures of 15 frames and 2 seconds are proposals. They are fixed, by you, when step 0 has
shown what today's view reaches, and before stage 1 is built. If one of the points fails, the
numbers say which, and that decides what stage 2 is for.

## 8. Stage 2, only if needed: our own drawing in one pass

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

Two things that reading BigVolumeViewer's source added (section 5):

- **"Blend" would be ours to design.** BigVolumeViewer draws only "Max" in its one pass. Since
  "Max" and "Blend" both have to work, stage 2 includes working out a "Blend" that adds up
  correctly while the steps grow with distance.
- **Fewer pixels is a tool as well.** BigVolumeViewer stays smooth partly by drawing a small
  picture and only a part of its pixels in a frame. The same idea would be available to us for
  the moving view.

What would have to be found out first:

- Whether the old browser can smooth between 16-bit voxels on the graphics card by itself, or
  whether the drawing has to do that arithmetic. This decides how fast the pass can be.
- How large the cache can be on the microscope computer's card next to the camera's work.
- How contrast and colour, which today are part of the engine's drawing, are carried over.

It should be planned in detail only when the gate says it is needed.

## 9. Risks

- **Fine bright structures grow dimmer with distance in "Max".** The writer makes each smaller
  copy by averaging (`ds2_mean_uint16` in its code), so a bright spot the size of one voxel
  keeps a quarter or an eighth of its brightness in the next copy. "Max" shows the brightest
  voxel along each line of sight, so it notices. This is not one edge: every doubling of
  distance brings another change of copy, so thin fibres or small nuclei would dim in steps
  from front to back, and a structure would change brightness as it crosses a boundary while
  you turn the specimen. Today's view does not have this, because it draws everything from one
  copy. BigVolumeViewer does have it, and does not smooth it. The first look and the trial show
  how much it disturbs on our data. If it does, there are three things to try, none of them
  free:
  - Move the change of copy further back. This does not remove the step; it puts it where it
    shows less, and it costs memory.
  - Let the writer save smaller copies that keep the brightest voxel and not the average, for
    use in "Max". This costs disk space and a change to the writer, and such copies would look
    wrong in the flat view, so they would have to be extra.
  - Smooth between two copies across a boundary. This is only practical when the picture is
    drawn in one pass, so it would point towards stage 2.
- **"Blend" can show a step of another kind**, if the correction for the length of a step is
  not made for each region (step 2). This one is ours to get right, and a test checks it.
- **The cost of drawing many chunks.** The engine does a fixed amount of work per chunk drawn,
  and at one terabyte the count is in the thousands. This is the risk most likely to end stage
  1, which is why it is measured in the gate before stage 1 and not after.
- **The complaint may be something else.** If what feels wrong is the cut at the front or the
  way the view turns (section 1), detail by distance does not help. The first look is there to
  find this out.
- **Many tiles at a middle distance** may be slow whatever is done inside one tile (section 4,
  point 3). If so, a second overview at a middle size, or one picture per group of tiles, would
  be the next thing to try.
- **Datasets with very large chunks** cannot be shown in fine detail in 3D by any rule. The
  viewer should say so on the picture and stay on a coarser copy.
- **Edits to the engine have to be carried along.** Each edit is tied to a piece of the
  engine's text and fails loudly when the engine changes, as the existing ones do. More edits
  mean more to carry when the engine is updated.
- **Two rules about detail.** The overview for many tiles is also a rule about which source is
  drawn when. The two must not fight; step 6 tests this.
- **The estimates are rough.** Stage 1 looks like several weeks of work with its tests, and
  stage 2 like months. Both are guesses. The trial before step 1 will tell more, because it
  touches the same places in the engine.
- **Part of stage 1 may be a detour.** If stage 2 is needed in the end, the changes to the
  engine's drawing made in stage 1 are replaced (section 4). The gate before stage 1 is there
  to make this unlikely, not impossible.

## 10. What is decided, and what is still open

### What is decided (2026-12-08)

- **Both kinds of terabyte have to work**: one large specimen without time points, and a run
  of many time points. The large specimen is the hard case and sets the design. A run of many
  time points is shown one time point at a time, which the viewer already does, so there the
  work is probably in opening it and in stepping through time. That is a guess and has not
  been measured; it is taken up in the plan for large datasets
  ([`volume-viewer-large-datasets-plan.md`](volume-viewer-large-datasets-plan.md)). The tests
  get one pretend dataset of each kind.
- **The format is OME-Zarr.** The promise of one terabyte is made for OME-Zarr as the
  microscope's writers save it, with its smaller copies. A plain Zarr array without smaller
  copies cannot be shown at this size by any viewer, because there is nothing coarse to draw
  from far away; it would first have to be given its copies.
- **The microscope computer is the place where data is looked at**, for now. A viewer for
  other computers would be welcome later. Nothing is built for that now, but nothing may stand
  in its way: the 3D work stays inside the page, and the page keeps running in an ordinary
  browser as it does today (`Viewer.open_in_browser`). What "later" would add is serving the
  page and the data to another computer, which is a question of the network and of who may
  read the data, not of the drawing.
- **"Max" and "Blend" both have to work properly**, at every step of the plan. Both exist
  today and both stay; "Min" comes along at no cost. Every check of stage 1 is therefore made
  in "Max" and in "Blend". The seam between a fine and a coarse cell is the thing to watch in
  "Max", and that each part of the specimen is added up exactly once is the thing to watch in
  "Blend".
- **A graphics card is required for a smooth 3D view.** The viewer will say so plainly when it
  finds none, and will not try to draw a large volume without one.

### What follows for the graphics card

The microscope computer has a GeForce GTX 1080 Ti with 11 GB, as noted in the assistant's plan
files. Two things follow.

- **The viewer's share stays at its default**: half of the card's memory and at most 4,000 MB.
  It can be raised by hand whenever that is wanted, with `gpu_memory_MB` in the `volume_viewer`
  section of the microscope's configuration file. Section 4 shows that more memory is directly
  more sharpness.
- **The card is the viewer's, as things stand.** A local model for the AI Assistant would take
  between 6 and 10 GB of the 11, and the two could not both have what they want. The intention
  on 2026-12-08 is not to run a local model, so the question does not arise. It comes back if
  that changes.

### What is still open

1. **What bothers you most** in the 3D view today: that close-ups are not sharp, that it is
   slow or runs out of memory, that parts are missing while it loads, the look of "Blend", or
   the way the view cuts away the front and turns about one point? This question now comes
   before everything else (section 7, "First").
2. **Should "Blend" one day hide what lies behind?** Today, and after stage 1, the front does
   not hide the back in either projection. For reference, what the three projections show:
   - *Max* shows, for every pixel, the brightest voxel that lies behind it. Fine bright
     structures stand out and nothing is ever hidden, but there is little sense of what is in
     front and what is behind. It is the maximum projection a microscopist knows.
   - *Blend* adds up every voxel behind a pixel, as strongly as the Gain slider says. Thick or
     dense regions then look heavier than thin ones, which gives more sense of a body, and a
     dim haze can wash the picture out.
   - *Min* shows the darkest voxel, for specimens that are dark on a bright ground.

   A wish for a view in which the front hides the back, like a solid object, would point
   towards stage 2.
3. **How large is a tile, and how many tiles and channels** does a large specimen have? The
   pretend dataset should be shaped like a real one.
4. **Does such data lie on a local disk or on a network drive** when it is looked at?
5. **Which figures should the two gates use?** Section 7 proposes a still picture within a
   quarter of a second and 15 frames per second while moving for the gate before stage 1, and
   15 frames per second and 2 seconds until sharp for the gate after it. They are yours to
   set.
6. **Is a newer Qt for the mesoSPIM window a realistic option one day?** It would bring a
   newer browser into the window, and with it the newer way of using the graphics card that
   viewers such as Kiln need. It is a change to all of mesoSPIM and not to the viewer alone,
   and nobody has looked into it. It is noted here so that it is not forgotten.

Question 1 comes first. Questions 3 and 4 are needed for the pretend dataset and for the plan
for large datasets. The others do not hold anything up.

## Sources

- The viewer's own code and README on `data-viewer-py312`, read in full for the parts named
  above.
- Neuroglancer 2.41.2, `volume_rendering/base.js`, `volume_rendering/backend.js`,
  `volume_rendering/volume_render_layer.js`, read from the installed package. On 2026-12-08
  this was still the newest published version, and the development version's
  `src/volume_rendering/base.ts` still chose one copy for the whole view.
- The writer's code for its smaller copies and their chunks:
  `mesoSPIM/src/plugins/support_files/ImageWriters/OmeZarrWriterMP/omezarr_writer.py`.
- The Chromium version of the window: `legacy_browser.js` in the viewer for Windows (83), and
  the pinned PyQtWebEngine installed on Linux, which reports Chromium 87.
- BigVolumeViewer: its source at commit `ea965b8`
  (<https://github.com/bigdataviewer/bigvolumeviewer-core>), read for how a copy is chosen for
  a block (`blockmath/MipmapSizes.java`), the lookup table (`render/VolumeBlocks.java`), the
  drawing (`multi_volume.frag`, `sample_volume_blocks.frag`, `accumulate_mip_blocks.frag`) and
  the default settings (`VolumeViewerOptions.java`). The program was not run.
  The BigDataViewer paper describes the loading of coarse copies first and the stand-ins
  (<https://arxiv.org/pdf/1412.0488>).
- Kiln: its source and documents at commit `03dc8d9` (<https://github.com/mpanknin/kiln-render>),
  read for the memory budget (`docs/architecture/memory-budget.md`), the choice of blocks
  (`docs/architecture/streaming.md`) and what it reads (`docs/data/ome-zarr.md`). It was not
  run. The announcement and the note that lists it among OME-Zarr tools:
  <https://dev.to/mpanknin/kiln-webgpu-native-out-of-core-volume-rendering-for-multi-gb-datasets-2alb>,
  <https://github.com/ome/ngff/pull/498>.
- Residency Octree, found by a search and not tried
  (<https://vcg.seas.harvard.edu/publications/20231023-residency-octree>).
