# The Volume Viewer: a plan for a better 3D view

Written on 2026-12-08, against the Data viewer branch `data-viewer-py312` as it stood at commit
`105c4ac`. Nothing in this file is built. It is a plan to be argued with.

**Rewritten on 2026-12-08 around a new route.** The first version of this plan recommended
teaching the engine "detail by distance" while it kept drawing chunk by chunk, and held the
method of BigVolumeViewer and Kiln back as a second stage. After a critical review
([`volume-viewer-3d-plan-review.md`](volume-viewer-3d-plan-review.md)) and a reading of the
source of both those viewers, it was decided to go to their method directly: **a store of
blocks on the graphics card, a lookup table, and one walk along each line of sight, built
inside the engine.** This file is now the plan for that. The earlier text is kept in the
history of this branch (commit `56407b0`), and section 6 says briefly why its route was set
aside.

**Where things stand at the end of 2026-12-08.** It was decided that mesoSPIM will get a
current browser under the viewer, by Qt6 or by pywebview. That removes the old browser as a
limit, and it makes WebGPU a real choice. The route in this file (our own block store inside
the engine, in WebGL 2) is therefore being weighed again against two others: Kiln as the 3D
panel beside the engine's flat view, and Kiln for 3D with a flat view of our own and without
the engine. No decision has been taken. Until one is, sections 6 to 8 describe the route as it
was decided earlier the same day, and section 6 ends with the route that is kept open.

Added on 2026-12-08: a move of mesoSPIM to Qt6 is being considered. Section 10 says what that
would change for this plan; in short, it removes the plan's largest unknown and does not
change the route.

Opening a large dataset, the flat view at one terabyte and runs of many time points are not in
this file. They have a short plan of their own,
[`volume-viewer-large-datasets-plan.md`](volume-viewer-large-datasets-plan.md).

A few words that are used throughout:

- **The engine** is Neuroglancer, the program that draws the picture inside the Volume Viewer
  window.
- **A copy** is one of the versions of an image that an OME-Zarr store holds: the full image,
  and smaller and smaller versions of it. The small copies are quick to load and are meant for
  looking from far away.
- **A chunk** is a piece of one copy, saved as one file. The viewer loads an image chunk by
  chunk.
- **A block** is a cube of 64 voxels along each side, cut from a chunk. Blocks are the unit the
  new 3D drawing works with.
- **The block store** is a large picture in three dimensions, kept on the graphics card, that
  holds the blocks needed for the present view. It has a fixed size. (Kiln calls it the atlas,
  BigVolumeViewer the cache.)
- **The lookup table** is a small table on the graphics card that says, for every region of a
  tile, where its block sits in the block store and from which copy that block is.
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

This plan does not change either of them. Section 8 therefore still begins with a look at real
data. If that look shows that these two are part of the trouble, they are added to the plan.

## 2. What the 3D view does today

This section is from reading the code: the viewer's own files, and the engine's files for
volume drawing in the version the viewer is built on (2.41.2).

**How the engine chooses the copy.** For each channel and tile it takes the depth of the box it
draws, divides it by the number of steps along a line of sight, and picks the finest copy whose
voxels are not smaller than one step. That one copy is used for every chunk in view
(`volume_rendering/base.js`, `forEachVisibleVolumeRenderingChunk`).

**How it draws.** Every chunk of that copy that is in view and loaded is drawn as a box of its
own, each with its own picture on the graphics card. Inside the box the engine walks along each
line of sight in equal steps and keeps the brightest value ("Max"), the darkest ("Min"), or
adds the values up ("Blend"). At every step it takes the value of the nearest voxel; it does
not smooth between voxels.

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
change in how the 3D picture is made.

## 3. What we want

1. **Detail by distance.** Each part of the specimen is drawn from the copy that suits how
   large it appears on the screen. Close is sharp, far is coarse, and nobody has to set it.
2. **The 3D view works with a dataset of about one terabyte**, as BigVolumeViewer does. For
   this the viewer has to stay within the memory it is given, on the graphics card and in the
   computer. When there is not enough room, the picture becomes coarser; it never stalls and
   the window never goes blank.
3. **Never a hole.** While a fine block loads, the coarser one is shown in its place.
4. **It stays smooth while you turn the specimen**, as it does now.
5. **"Max" and "Blend" both work properly**, as decided on 2026-12-08, and "Min" comes along.
6. **Everything else keeps working**: several tiles, several channels, contrast and colour,
   time points, a run that is being acquired, the overview for many tiles, and the double-click
   that tells mesoSPIM where to move.
7. **One window, one set of controls, and nothing held twice.** The 3D drawing stays inside
   the engine and uses the data the engine has already loaded.

And what this plan does not try to do:

- Stitching tiles, or anything about the flat view.
- Opening a large dataset quickly, the flat view at one terabyte, and stepping through many
  time points. These matter just as much, but they are not about 3D drawing; see
  [`volume-viewer-large-datasets-plan.md`](volume-viewer-large-datasets-plan.md).
- A view in which the front hides the back, smoothing between voxels, surfaces, shading or
  lighting. The new drawing makes each of these possible later, and section 9 lists them, but
  none is part of this plan.
- A second viewer beside the first.

## 4. Working with a dataset of one terabyte

**Why it can work at all.** BigVolumeViewer shows a terabyte for the same reason that our flat
view already can: what is loaded depends on the screen, not on the dataset. A screen has a few
million pixels, so only a small part of the data can ever be seen at once, provided each part
is taken from the copy that suits its distance. Detail by distance is therefore not an extra
for large data. It is the thing that makes large data possible in 3D.

**What one terabyte is, in the viewer's terms.** These are sums, not measurements.

- About 500 billion voxels of 16 bits.
- About 120,000 chunks at the full image, with the writer's chunks of 64 x 256 x 256 voxels,
  each about 8 MB once it is unpacked. In blocks of 64 x 64 x 64 that is nearly two million.
- The graphics card's share is at most 4,000 MB unless the configuration says otherwise
  (`memory.py`). That is 0.4 % of the dataset, and room for about 7,600 blocks.

**What a 3D view needs.** In "Max" and "Blend" nothing hides anything else, so the whole depth
in view counts. With detail by distance, and a panel of 1000 x 1000 pixels:

| Detail | Needed for each doubling of the distance in view, per channel | In blocks |
|---|---|---|
| 1 pixel per voxel | about 1.7 GB | about 3,200 |
| 2 pixels per voxel | about 0.2 GB | about 400 |
| 4 pixels per voxel | about 0.03 GB | about 50 |

A view from close up easily spans three or four doublings, and copies come in steps of two, so
the real need is higher than the table. Regions that hold nothing but dark background need no
room at all, which works the other way. The conclusion holds either way: **how sharp the 3D
view can be is set by the graphics card's memory and the size of the panel, not by the size of
the dataset.** On a card that gives the viewer 4 GB, that is somewhere between one and two
pixels per voxel for one channel.

**What a terabyte asks of the design.**

1. **Nothing may ever look at every block.** With two million blocks, the rule that chooses
   what to show has to start from the coarsest copy and go finer only where the view needs it.
2. **The block store has a fixed size.** It is filled with what the view needs most, and what
   has not been used for longest is thrown out. Memory can then never run away, whatever the
   dataset.
3. **The cost of a frame must not depend on the number of blocks.** This is the reason for the
   new route. The engine today does a fixed amount of work for every chunk it draws, and at
   this size it would draw thousands. One walk along each line of sight costs the same
   whether it passes through ten blocks or a thousand.
4. **Many tiles.** A terabyte is hundreds of tiles. Far out, the overview stands in for all of
   them. Close up, few are in view. In between, dozens are in view at once, and each needs a
   lookup table and one draw. This has to be measured (step 5 of section 8).
5. **The chunks have to be small enough to cut blocks from.** A note in `main.js` records a
   dataset with chunks of 240 MB. Such a chunk still has to be loaded whole into the computer's
   memory before any block can be cut from it. The promise of one terabyte is for data saved as
   the microscope's OME-Zarr writers save it, whose chunks are a whole number of blocks at
   every copy.
6. **A dataset to test with.** A terabyte cannot be kept in the test suite. The viewer's server
   can already hand out stores that exist only in memory, so a pretend dataset of one terabyte
   can be made that produces each chunk when it is asked for and costs no disk. The page tests
   then count what is loaded and shown at full size. The pretend dataset is good for counting
   and for nothing else. Its chunks come from the viewer's own Python server, so loading times
   measured on it say nothing about a real disk. Its smaller copies must also really be
   averages of its full image, as the writer's are, or pictures made from it would mislead.
   One real dataset on the microscope computer is needed as well, and early.

## 5. How others do it

Two viewers use the method this plan takes. The source of both was read on 2026-12-08. Neither
was run.

### BigVolumeViewer

BigVolumeViewer (Fiji, by Tobias Pietzsch; commit `ea965b8`) is the viewer you know.

- It cuts every copy of the image into small blocks, 32 voxels along each side unless it is
  set otherwise.
- For each block in view it works out which copy the screen needs. It compares the width of
  one pixel of the screen at the block's distance with the size of a voxel in each copy, and
  takes the copy that comes closest. A voxel is measured by its largest side as seen from the
  eye.
- It keeps a block store on the graphics card, 300 MB unless it is set otherwise, and throws
  out the least needed blocks when it is full.
- It keeps a lookup table. If the wanted block is not there yet, the table points at the next
  coarser one that is, and the picture is drawn again until everything has arrived.
- It draws the whole picture in one walk along every line of sight. The steps grow longer with
  distance, so that a step is always about as long as one pixel of the screen is wide there.
- It keeps the number of pixels small. The picture is made at 512 x 512 pixels unless it is set
  otherwise, and it can draw only a part of those pixels in a frame and fill in the rest from
  their neighbours. I read the settings for this, not the rule by which it decides.
- **It has only the "Max" projection**, and **it does not smooth the change from one copy to
  the next**: where a fine block meets a coarse one, the picture simply changes.

### Kiln

Kiln (by Martin Panknin; commit `03dc8d9`, version 0.6.1) is a newer viewer for the web
browser that reads OME-Zarr. It is the closer model for us, because it is written for a web
page, reads our kind of file, and documents its design well.

- **Blocks** of 64 voxels along each side, stored with one extra voxel all round so that the
  graphics card can smooth across the edge of a block.
- **A block store** whose size is set by a memory budget, about 1.3 GB unless set otherwise,
  and not by the dataset. Its documents say that a volume of 100 MB and one of 100 GB get the
  same store.
- **A lookup table** with one entry for each block of the full image. A coarse block writes
  itself into every entry it covers, and a finer block later overwrites just its own. The
  drawing therefore always finds the finest block that is loaded, without choosing anything
  itself. An entry can also say "known to be empty", and such a region is skipped.
- **Choosing blocks.** Starting from the coarsest copy, a block is split into finer ones
  wherever one of its voxels would cover more than a set number of pixels. Close to that limit
  a block stays split only if its finer blocks are already loaded, which stops the picture
  from flickering between two copies while you move.
- **The coarsest copy is loaded first and never thrown out**, so the whole specimen is always
  visible at some sharpness.
- **Throwing out.** When the store is full, the block that has gone unused for longest makes
  room, and its region falls back to the coarser block behind it. Blocks used in the last
  moments are protected, so that a burst of new blocks cannot push each other out.
- **The walk** goes block by block along each line of sight: look up the block, walk through
  it in steps that suit its copy, go on to the next. It has a maximum projection, a view in
  which the front hides the back, and surfaces.
- **Brightness that does not depend on the step.** Where values are added up, each step
  counts in proportion to its length, so a coarse block walked in long steps looks the same as
  a fine one walked in short steps.
- **Fewer pixels while moving.** It draws the picture at half size, and at a quarter while the
  view moves, and enlarges it.
- **Several channels**, up to four, each with its own block store and one shared lookup table.

What Kiln does not do, and we need: many tiles side by side, a run that is still being
acquired, and the old browser of the mesoSPIM window. It needs WebGPU, a newer way for a web
page to use the graphics card, which that browser does not have. It also makes no claim about
a terabyte: its announcement speaks of datasets of several gigabytes, the largest example in
its gallery is about 22 GB unpacked, and a web search on 2026-12-08 found no report of anyone
using it on more. Its own list of known problems includes the visible change when a region
switches from one copy to the next.

Kiln is still worth an hour in an ordinary modern browser on one of our tiles: it shows what
this method makes of mesoSPIM data before we build anything, and it may serve the later wish to
look at data away from the microscope computer as it is.

### Why neither can be dropped into our window

The Volume Viewer window shows its page in Qt WebEngine, which is a copy of the Chromium browser
packaged with PyQt5. On the Windows microscope computer that is Chromium 83, from 2020, as
`legacy_browser.js` in the viewer notes. WebGPU arrived in Chromium 113. So inside the mesoSPIM
window only WebGL 2 is available, the older way, which the engine itself uses. BigVolumeViewer
is a Java program and cannot run in a web page at all.

Kiln's own documents say that the heart of its drawing would work the same way in WebGL 2. The
method carries over; the drawing code has to be written again in the older language. Its
licence (Apache 2.0, the same as the engine's) allows its code to be studied and reused with
credit.

A search also found **Residency Octree**, a research system from 2023 for many channels, on
WebGPU as well. It was not read or tried.

## 6. The route, and what was set aside

**The route (decided 2026-12-08): the method of Kiln and BigVolumeViewer, built inside the
engine.** The engine keeps loading and unpacking the data, and keeps everything around the
picture: tiles, channels, contrast, colour, time, the live run, the flat view and the panel.
Only the way the 3D picture is made is replaced.

The reasons:

- **Both viewers that manage large data in 3D work this way.** Neither draws chunk by chunk.
- **The cost of a frame no longer depends on how many blocks are in view**, which is what a
  terabyte asks for (section 4).
- **Nothing is held twice.** A second viewer beside the engine would load and keep its own
  copy of everything, and every setting would have to be passed back and forth.
- **It opens doors.** A view in which the front hides the back, smoothing between voxels, and
  skipping empty space all need a single walk along each line of sight. None can be added to
  drawing chunk by chunk.
- **Less of the engine has to be replaced than "a new renderer" suggests.** Section 7 shows
  that the engine's own 3D drawing can be kept as the frame, with three parts exchanged.

**What was set aside.**

- **Detail by distance while still drawing chunk by chunk** (the first version of this plan).
  It is smaller, but the review showed three things against it. At one terabyte it would draw
  thousands of chunks in a frame, and the engine does a fixed amount of work for each. Its
  changes to the engine's drawing would be thrown away if the block store were needed in the
  end. And it could never give more than "Max" and "Blend" as they are. Its rule for choosing
  copies by distance is not lost: the new route needs the same rule.
- **A separate 3D viewer**, such as Kiln opened beside the engine. It cannot run in the
  mesoSPIM window, it shows one image and not a tiled acquisition, and the data would be held
  twice.
- **Waiting for the engine.** Version 2.41.2 is still the newest published, and its development
  version still chooses one copy for the whole view.

**What is kept open: Kiln's own drawing as the 3D panel, through WebGPU.** Asked on
2026-12-08: why not use WebGPU? There are two reasons, and one of them may go away.

- The window's browser does not have WebGPU. A move to Qt6, or pywebview, would change that
  (section 10).
- The engine is written for WebGL 2 from end to end, and a picture drawn with WebGPU cannot
  share anything on the graphics card with it.

With a current browser there would be a real second route. Kiln can be built into another
page, and it accepts the data from a supplier that the host page writes (its `DataProvider`).
So the 3D panel could be Kiln itself, drawn with WebGPU over the engine's panel, and fed with
blocks by a supplier of ours that presents a whole tiled acquisition as one volume.

- **What it would save:** writing the block store and the walk ourselves. Kiln's drawing
  exists, and it already has the view in which the front hides the back, and smoothing between
  voxels.
- **What it would cost:** the 3D view would then need the newer browser, with no way back to
  the Qt5 window. We would depend on a young project with one author. Two ways of drawing
  would live in one page, with contrast, colour, time and the position of the view passed from
  one to the other. Kiln shows at most four channels, and has nothing for a run that is still
  being acquired. And whatever the flat view and the 3D view both show would be loaded twice.
- **What nobody knows:** how Kiln looks and runs on mesoSPIM data. The first look of section 8
  includes it for that reason.

The plan stays with WebGL 2 inside the engine, because that works in every window mesoSPIM
might have. If the browser question is settled in favour of a current one, and Kiln convinces
you on real data, this second route deserves a trial before step 2 is built.

## 7. The design

This section says how the method fits into the engine. It rests on reading the engine's code,
and step 1 of section 8 is a trial whose purpose is to find out whether it holds.

### What stays the engine's

- **Loading and unpacking.** The engine's background worker fetches and unpacks chunks as it
  does now. A chunk that has arrived stays in the computer's memory on the page, and the engine
  keeps it there after it has sent it to the graphics card. So blocks can be cut from chunks
  the engine already holds, and nothing about loading has to be written again.
- **Contrast and colour.** In the engine's 3D drawing, the part that turns a voxel's value into
  a colour is a small piece of its own, written by the viewer for each channel. It is called
  once for every step. The new drawing calls the same piece, so contrast, colour and the
  controls in the panel work as before.
- **Putting tiles and channels together.** The engine already combines many separate draws
  into one picture in a way that does not depend on their order: for "Max" it keeps the
  brightest, for "Blend" it adds up with weights. Today each draw is one chunk. In the new
  drawing each draw is one whole tile of one channel, and they are combined in the same way.
- **The value under the pointer and the histogram for Auto contrast** keep their place in the
  engine and read through the new lookup.

### What is new

**1. Blocks.** Every copy is thought of as a grid of blocks of 64 x 64 x 64 voxels. The
writer's chunks are a whole number of blocks at every copy: 16 blocks in a chunk of the full
image, 4 in the next copy, and exactly one from there on. So a block is always cut from a
single chunk.

**2. The block store.** A fixed number of pictures in three dimensions on the graphics card,
each divided into slots of one block. Its size is the graphics card's share that the viewer
already works out (`memory.py`, or `gpu_memory_MB` in the configuration), less what the flat
view needs. Each channel has its own store. The values are kept as the whole 16-bit numbers
they are, and read as the nearest voxel, which is exactly what the engine's 3D drawing does
today. The first version therefore looks the same as today's view wherever both show the same
copy, and blocks need no extra voxels round their edges.

**3. The lookup table.** One small table for each tile and channel, with one entry for every
block of the tile's full image. For a camera frame of 5056 x 2960 pixels that is 79 x 47
entries for each 64 planes, well under a megabyte for a tile. Following Kiln, a coarse block
writes itself into every entry it covers and a finer block overwrites its own, so the drawing
always finds the finest block that is loaded. An entry can also say "nothing loaded" or "known
to be empty".

**4. The rule that chooses blocks.** For each tile in view, start from the coarsest copy and
split a block into the finer blocks beneath it as long as one of its voxels would cover more
pixels of the screen than the **Detail** slider asks for. This is the slider's present rule,
applied at each block's own distance and not at one point for the whole view.

- The writer's first smaller copies halve only the two directions of the camera image and leave
  the direction of the light sheet alone, so a block has two or four or eight finer blocks
  beneath it, and a voxel is not a cube. The rule measures a voxel by its largest side as seen
  from the eye, as BigVolumeViewer does.
- Close to the limit a block stays split only if its finer blocks are already loaded, as in
  Kiln, so that the picture does not flicker while you move.
- The same rule runs on the page and in the engine's background worker, so that the worker
  loads exactly the chunks whose blocks are wanted, nearest first. The viewer's overview for
  many tiles already works this way: a rule that both sides obey.

**5. Coarsest first, and kept.** The coarsest copy of every tile in view is loaded before
anything finer and is never thrown out of the store. That is what makes "never a hole" true:
there is always something to fall back to.

**6. Filling and throwing out.** When a wanted chunk has arrived, its wanted blocks are copied
into free slots of the store and written into the lookup table. When the store is full, the
block that has gone unused for longest makes room, and its entries fall back to the coarser
block behind it. Blocks used in the last moments are protected.

**7. Empty blocks.** While a block is copied, its brightest value is noted. A block whose
brightest value lies below the start of the contrast range shows nothing in "Max" or "Blend".
It is marked as empty, takes no room in the store, and is skipped in one stride. The brightest
value is remembered, so the marks are worked out again when the contrast range is changed. In
"Min", where the darkest voxel is the one that shows, this shortcut is switched off.
Light-sheet data has a great deal of dark background, so this should save both memory and
time. How much has to be measured.

**8. The walk.** For each tile and channel, the tile's box is drawn once. Along each line of
sight the drawing goes block by block: it looks up the block, walks through it in steps as
long as that block's voxels, hands each value to the engine's piece for contrast and colour,
and goes on to the next block. An empty or missing block is crossed in one stride.

**9. "Blend" that does not depend on the step.** In "Blend" each step counts in proportion to
its length, so a coarse block walked in long steps looks the same as a fine one beside it. The
engine today corrects for the number of steps with one number for the whole view; this becomes
part of the walk. "Max" and "Min" need no such correction.

**10. Moving and still.** While the view moves, the Detail rule is relaxed, as the viewer
already does, and no new blocks are asked for until the move ends, as in Kiln. If that is not
enough to stay smooth, the picture can be drawn with fewer pixels during a move and enlarged.
That needs more change in the engine and is taken up only if the measurements ask for it.

### What a frame costs

The number of steps is about the same as today's view takes at the same Detail: roughly 800
steps for each doubling of distance at one pixel per voxel in a panel 1000 pixels high, half of
that at two pixels per voxel. What is new for each step is one look into the lookup table
whenever a new block is entered. What is saved is every empty block, and the fixed work for
every chunk. Whether this comes out faster or slower than today on the microscope computer is
not known, and step 0 measures the part that can be measured beforehand.

### What we take from Kiln, and what we do differently

Taken: the lookup table that coarse blocks fill and fine blocks overwrite; the mark for empty
regions; the rule that splits by size on the screen, with its guard against flicker; the
coarsest copy loaded first and kept; throwing out the longest unused with protection for the
newest; no new requests during a move; "Blend" that scales with the step.

Different, because of where we run:

- **The drawing is written for WebGL 2**, as a part of the engine's own 3D drawing, and not as
  a separate program for WebGPU.
- **Many tiles.** One lookup table and one draw for each tile and channel, combined by the
  engine. Kiln shows one image.
- **Loading is the engine's.** Blocks are cut on the page from chunks the engine holds. Kiln
  cuts them in its own background workers.
- **Nearest voxel first, smoothing later.** Kiln smooths between voxels and pays for it with
  extra voxels round every block. We start with what the engine does today.
- **A run that is being acquired.** When a chunk changes on disk during a run, its blocks in
  the store have to be replaced. Kiln has nothing for this.

## 8. The steps

Each step ends in something that can be checked. The steps are small on purpose, in the way the
viewer was built so far: try it, measure it, and keep only what works.

**The engine's own 3D drawing stays in the viewer, behind a setting, until the new one has
passed the last step.** Every step below can then be compared with it side by side, and a
dataset that the new drawing handles badly can still be looked at.

The microscope computer comes into several steps. Tests in a container without a graphics card
can count blocks and compare pictures, but cannot tell whether anything is smooth.

### First: a look at real data, and your answer

- **Look side by side.** Open one of your own datasets in the 3D view of the Volume Viewer, and
  the same dataset in BigVolumeViewer. mesoSPIM can save a run as BigDataViewer HDF5, which
  Fiji opens directly. If there is an hour to spare, open one tile in Kiln in an ordinary
  modern browser as well. Both show what this method makes of your data, including how the
  change from one copy to the next looks in "Max".
- **Say what bothers you most** in today's view. This is question 1 of section 10.

The route is decided, so this look no longer holds anything up. It matters for two things: it
tells us what to check first when the new drawing shows its first picture, and it tells us
whether the cut at the front and the way the view turns (section 1) have to be added.

### Step 0. A probe on the microscope computer, and today's numbers

**The probe** is a small test page, opened in the mesoSPIM window on the microscope computer.
It touches nothing in the viewer, and it answers the questions the design cannot answer from
here:

- How large may one picture in three dimensions be on this card and in this browser, and how
  many of them can be held? Windows is known to limit the size of a single picture on the
  graphics card, so the store will probably be several pictures, and the probe says how large
  each may be.
- Does a walk of the kind section 7 describes run in the old browser at all? Its program has a
  loop inside a loop, and the old browser on Windows is known to be fussy about such programs.
- How long does a full panel take for a given number of steps, with a look into a table at
  each block? This gives the number of steps per second the card can afford, and so what
  Detail is within reach while moving and when still.

**Today's numbers**, taken with the viewer as it is, on three or four fixed views: a whole tile
from outside; the same tile zoomed in to a small structure near the front; the view from inside
a large specimen; an acquisition of many tiles from far away, from a middle distance and close
up. Counted in the tests: which copy is drawn, how many chunks are loaded and drawn, how much
memory is used. Taken on the microscope computer with a real dataset: frames per second while
turning, and seconds until the picture is sharp after a move.

**The pretend dataset** of one terabyte, shaped like one large specimen, is built here too
(section 4, point 6).

If the move to Qt6 (section 10) is likely, the probe is also opened once in a Qt6 window on
the same computer. It takes minutes, and it shows how much the newer browser gains.

Check: the probe's three answers are written into this plan. If the walk does not run in the
old browser, or is far too slow, the route is in question before anything has been built, and
we talk.

### Step 1. A trial: one tile, one channel, one copy, "Max"

The smallest thing that has every part in it: a block store, a lookup table, and the walk, for
a single tile of a single channel, with every block taken from the same copy. No choosing, no
throwing out.

This is the step that shows whether the design of section 7 fits the engine: whether blocks
can be cut from the chunks the engine holds without those chunks also getting pictures of
their own on the graphics card, and whether the engine's piece for contrast and colour can be
called from the new walk unchanged.

Check: the picture is the same, pixel for pixel, as the engine's own drawing of that copy. This
is possible because both read the nearest voxel. Then the same on the microscope computer, with
frames per second beside those of step 0.

**This is the gate.** If the trial works and is not slower than today's drawing of the same
copy, the rest is built. If it does not, the reasons are written down here and the route is
reconsidered.

### Step 2. Detail by distance, and never a hole

The rule that chooses blocks is switched on, on the page and in the worker. The coarsest copy
is loaded first and kept. Finer blocks overwrite coarser ones in the lookup table as they
arrive.

Check: a picture in which every block is tinted by its copy, for the views of step 0. The fine
blocks must sit in front and the coarse ones behind. A page test slows the loading down and
asserts that no region in view is ever empty, in the way the existing tests assert that no
plane is ever blank. On the microscope computer: you look at the change from one copy to the
next in "Max" on your own data (section 9, first risk).

### Step 3. A store of fixed size

The store gets its fixed size from the graphics card's share. The longest unused block is
thrown out when it is full, and empty blocks are marked and skipped. When the view needs more
than the store holds, the Detail rule is relaxed for the whole view until it fits, and the 3D
card says so.

Check: on the pretend dataset of one terabyte, the zoomed-in view and the view from inside
stay within the store, the window stays alive however the view is moved, and the count of
blocks marked empty is written down.

### Step 4. "Blend" and "Min"

"Blend" with each step counted by its length, and "Min".

Check: in "Blend", a test volume of even brightness looks even across a change of copy. With
every block forced to one copy, "Blend" matches the engine's own drawing closely; it need not
match pixel for pixel, because the correction is made differently.

### Step 5. Several tiles and several channels

One lookup table and one draw for each tile and channel, combined by the engine. Tiles that
overlap. The overview for many tiles, which must hand over to the tiles as before.

Check: the existing page tests for tiles, channels and the overview pass with the new drawing.
On the pretend dataset, the view of many tiles from a middle distance is counted here and timed
on the microscope computer.

### Step 6. The pointer, the double-click and Auto contrast

The value under the pointer, the double-click that gives mesoSPIM a position, and the histogram
that Auto contrast reads, all through the new lookup.

Check: the existing tests for these pass with the new drawing.

### Step 7. Time, and a run that is being acquired

Changing the time point empties and refills the store. During a run, a chunk that lands or
changes on disk replaces its blocks.

Check: the rehearsal (`demo --live`) with the new drawing; the existing tests for a growing run
and for a time lapse.

### Step 8. The controls and what they say

- **Detail** keeps its meaning: pixels of the screen per voxel. It now holds everywhere in the
  view, not only at one point.
- The reading beside it shows the range that is drawn, for example "0.8 µm in front, 13 µm at
  the back", how full the store is, and whether a full store made the picture coarser.
- The setting that brings back the engine's own drawing.
- No other new control, unless the steps before show that one is needed.

### Step 9. The whole thing on the microscope computer

The rehearsal (`demo --live --window`) and a real large dataset, in the mesoSPIM window, on the
Windows computer with its own graphics card, in the page as it is built for the old browser.

### When it is good enough

The new drawing becomes the default, and the engine's own is retired, if on the views of step
0, measured on the microscope computer:

- the front is drawn from the finest copy when zoomed in, within the store, on a real large
  dataset as on a small one;
- turning the specimen gives at least as many frames per second as step 0 measured for
  today's view, and never fewer than 15;
- after a move, the picture is sharp within 2 seconds when the data lies on a local disk;
- the picture is never empty while it loads;
- the change from one copy to the next does not disturb you in "Max", and "Blend" is even
  across it;
- and you look at it and the complaint you named in the first look is gone.

The figures of 15 frames and 2 seconds are proposals. They are fixed, by you, when step 0 has
shown what today's view reaches.

## 9. Risks, and what comes later

### Risks

- **Fine bright structures grow dimmer with distance in "Max".** The writer makes each smaller
  copy by averaging (`ds2_mean_uint16` in its code), so a bright spot the size of one voxel
  keeps a quarter or an eighth of its brightness in the next copy. "Max" shows the brightest
  voxel along each line of sight, so it notices. Every doubling of distance brings another
  change of copy, so thin fibres or small nuclei would dim in steps from front to back, and a
  structure would change brightness as it crosses a boundary while you turn the specimen.
  Today's view does not have this, because it draws everything from one copy. BigVolumeViewer
  and Kiln both have it, and neither smooths it. The first look and step 2 show how much it
  disturbs on our data. If it does, there are three things to try:
  - Move the change of copy further back. This does not remove the step; it puts it where it
    shows less, and it costs room in the store.
  - Let the writer save smaller copies that keep the brightest voxel and not the average, for
    use in "Max". This costs disk space and a change to the writer, and such copies would look
    wrong in the flat view, so they would have to be extra.
  - Mix two copies across a boundary. With one walk along each line of sight this is now
    possible, at the price of two lookups for each step near a boundary.
- **The old browser.** The walk is a longer program than anything the viewer runs on the
  graphics card today. Whether Chromium 83 on Windows accepts it and runs it quickly is not
  known. The probe of step 0 is there to find out before anything is built. A move to Qt6
  would replace that browser with a current one and take this risk away (section 10).
- **The speed of the walk.** One walk for a whole tile takes about as many steps as today's
  drawing, with a lookup added. If that is too slow while moving, the answers are a coarser
  Detail during a move, which the viewer already has, and fewer pixels during a move, which
  needs more change in the engine.
- **Memory in the computer, not on the card.** Blocks are cut from chunks that the engine holds
  in the computer's memory. Close up, a chunk of the full image is 8 MB for 16 blocks, and all
  of it is held even if two blocks are wanted. The engine's limit for the computer's memory
  (an eighth of it, at most 8,000 MB) therefore still matters, and has to be watched in step 3.
- **Chunks that are held twice on the card.** A chunk that the flat view shows has its own
  picture on the graphics card, and its blocks may be in the store as well. The share has to
  be divided between the two, and how is settled in step 3.
- **Many tiles at a middle distance** mean dozens of lookup tables and draws. If that is slow,
  a second overview at a middle size is the next thing to try.
- **A run that is being acquired** changes data under the store. Blocks have to follow, or the
  3D view shows stale data during a run. Step 7 is for this, and until it is done the engine's
  own drawing is used during a run.
- **Edits to the engine have to be carried along.** Each edit is tied to a piece of the
  engine's text and fails loudly when the engine changes, as the existing ones do. This route
  adds more of them than anything before it, and more to carry when the engine is updated.
- **The complaint may be something else.** If what feels wrong is the cut at the front or the
  way the view turns (section 1), none of this helps with it, and it has to be added.
- **The estimates are rough.** Steps 0 and 1 look like one to two weeks. The whole plan looks
  like two to three months of work with its tests. Both are guesses, and step 1 will tell more,
  because it touches every part once.

### What comes later, and is not part of this plan

The new drawing makes these possible. Each would be a plan of its own.

- **A view in which the front hides the back**, like a solid object. Kiln has it. It needs the
  tiles of a channel to be walked in order along each line of sight, which the first version
  does not do.
- **Smoothing between voxels.** It needs either extra voxels round every block, as Kiln has,
  or more work at every step.
- **Fewer pixels, sharpened over several frames**, as Kiln does, for a calmer picture.
- **Asking only for blocks that a line of sight really reaches**, which matters once the front
  can hide the back.

## 10. What is decided, and what is still open

### What is decided (2026-12-08)

- **mesoSPIM will get a current browser under the viewer**, by a move to Qt6 or by pywebview.
  Which of the two is not settled. Decided after the route below; see the note at the top of
  this file.
- **The route is the method of Kiln and BigVolumeViewer, built inside the engine**, taken
  directly and not as a second stage (section 6).
- **Both kinds of terabyte have to work**: one large specimen without time points, and a run
  of many time points. The large specimen is the hard case for 3D and sets the design. A run of
  many time points is shown one time point at a time; what it needs is in the plan for large
  datasets.
- **The format is OME-Zarr.** The promise of one terabyte is made for OME-Zarr as the
  microscope's writers save it, with its smaller copies. A plain Zarr array without smaller
  copies cannot be shown at this size by any viewer, because there is nothing coarse to draw
  from far away; it would first have to be given its copies.
- **The microscope computer is the place where data is looked at**, for now. A viewer for
  other computers would be welcome later. Nothing is built for that now, but nothing may stand
  in its way: the 3D work stays inside the page, and the page keeps running in an ordinary
  browser as it does today (`Viewer.open_in_browser`). For a single finished tile, Kiln may
  already serve that wish.
- **"Max" and "Blend" both have to work properly.** "Max" comes first (step 1) and "Blend"
  follows (step 4); the new drawing does not become the default before both pass.
- **A graphics card is required for a smooth 3D view.** The viewer will say so plainly when it
  finds none, and will not try to draw a large volume without one.

### What follows for the graphics card

The microscope computer has a GeForce GTX 1080 Ti with 11 GB, as noted in the assistant's plan
files. Two things follow.

- **The viewer's share stays at its default**: half of the card's memory and at most 4,000 MB.
  It can be raised by hand whenever that is wanted, with `gpu_memory_MB` in the `volume_viewer`
  section of the microscope's configuration file. The block store is sized from this share, so
  more memory is directly more sharpness.
- **The card is the viewer's, as things stand.** A local model for the AI Assistant would take
  between 6 and 10 GB of the 11, and the two could not both have what they want. The intention
  on 2026-12-08 is not to run a local model, so the question does not arise. It comes back if
  that changes.

### What is being considered: a move to Qt6

On 2026-12-08 you said that a move of mesoSPIM from Qt5 to Qt6 is being thought about. Qt is
the toolkit the mesoSPIM windows are built with, and the browser inside the Volume Viewer
window comes with it. I installed today's Qt6 web view (PyQt6-WebEngine 6.140) in a test
folder and asked it what it carries. This computer has no graphics card, so what follows says
what the browser offers, not how fast it is.

- **The browser would be Chromium 140, from 2025**, where the window has Chromium 83, from
  2020, today.
- **The plan's largest unknown goes away.** Whether the old browser accepts and runs the new
  drawing program is the first risk in section 9. A current browser runs programs of this kind
  every day.
- **Smoothing between voxels becomes cheap.** The newer browser can keep 16-bit values on the
  graphics card in a form the card smooths by itself. The old one cannot, which is why
  smoothing is under "what comes later".
- **WebGPU is offered by the browser**, the newer way of using the graphics card that Kiln
  needs. Whether it really works in the mesoSPIM window has to be tried on the microscope
  computer with its graphics card; here it could not be.
- **The viewer itself is ready.** Its own code already works with Qt5 and Qt6 alike
  (`viewer.py` tries PyQt5, PyQt6, PySide6 and PySide2). Only the small file that puts it into
  the mesoSPIM menu names Qt5 directly. The work of the move is in the rest of mesoSPIM, where
  about sixty files do.

**What it does not change is the route.** The engine draws with WebGL 2, the older way, in
every browser, and a picture made with WebGPU cannot share a block store with it. So even in a
Qt6 window the new 3D drawing is built inside the engine, in WebGL 2, exactly as section 7
describes. With Qt6, Kiln could be shown inside the mesoSPIM window, but everything that made
it "not seamless" stays: one image and no tiles, the data held twice, and no run that is being
acquired.

**What it changes is the order of care.** The new drawing is written so that it runs in both
browsers, which costs nothing extra, because WebGL 2 is the same in both. If Qt6 arrives before
the 3D work is finished, no time is spent on working round the old browser's limits, and
smoothing between voxels can move from "later" into the plan. If Qt6 arrives later or not at
all, the plan stands as written. Either way the 3D work does not wait for it.

### Other ways to a current browser: pywebview, or the computer's own browser

Asked on 2026-12-08. Qt6 is not the only way to get a current browser under the viewer.

**pywebview** is a small Python library that shows a web page in a plain window, using the
browser that comes with the operating system. On Windows that is Microsoft's WebView2, which is
the current Edge browser and is kept up to date by Windows. I read its documents; I did not run
it, and on this Linux computer it would use a different browser anyway.

- **What it would give:** a current browser, with WebGPU, without moving mesoSPIM to Qt6.
- **Why it would work with the viewer:** the viewer's page talks to Python through the viewer's
  own small local server, not through Qt (`server.py`). The page does not care which window
  shows it.
- **What it costs:**
  - pywebview has to run in a program of its own, because it needs to be the main thread of
    its program and mesoSPIM's Qt already is. The Volume Viewer is a window of its own today,
    so on screen little would change, but mesoSPIM would start and stop a second program.
  - The Qt parts of the Volume Viewer window (`window.py`) would need a new home.
  - One more package for mesoSPIM to depend on, and the WebView2 runtime on the computer
    (part of Windows 11, and normally present on Windows 10).
  - The browser's version is whatever Windows has installed, so it can change between two
    sessions without anyone deciding it.

**The computer's own browser** needs nothing new: `Viewer.open_in_browser` already opens the
same page in Edge or Chrome. It has a browser's frame round it and is not started from the
mesoSPIM menu, but it is a current browser today.

**What follows for this plan** is the same as for Qt6: the route does not change, because the
engine draws with WebGL 2 everywhere. Two practical things do follow.

- The probe of step 0 is also opened in Edge on the microscope computer. That costs minutes
  and shows, on the real graphics card, how much a current browser gains over the window's old
  one.
- If Qt6 is far away and the old browser turns out to be in the way, pywebview is the smaller
  step. If Qt6 is coming soon, pywebview would be a detour.

### What is still open

1. **What bothers you most** in the 3D view today: that close-ups are not sharp, that it is
   slow or runs out of memory, that parts are missing while it loads, the look of "Blend", or
   the way the view cuts away the front and turns about one point?
2. **Should "Blend" one day hide what lies behind?** Today, and after this plan, the front does
   not hide the back in either projection. For reference, what the three projections show:
   - *Max* shows, for every pixel, the brightest voxel that lies behind it. Fine bright
     structures stand out and nothing is ever hidden, but there is little sense of what is in
     front and what is behind. It is the maximum projection a microscopist knows.
   - *Blend* adds up every voxel behind a pixel, as strongly as the Gain slider says. Thick or
     dense regions then look heavier than thin ones, which gives more sense of a body, and a
     dim haze can wash the picture out.
   - *Min* shows the darkest voxel, for specimens that are dark on a bright ground.

   A view in which the front hides the back is the first item of "what comes later" in
   section 9.
3. **How large is a tile, and how many tiles and channels** does a large specimen have? The
   pretend dataset should be shaped like a real one.
4. **Does such data lie on a local disk or on a network drive** when it is looked at?
5. **Which figures should "good enough" use?** Section 8 proposes 15 frames per second while
   turning and 2 seconds until sharp. They are yours to set.

6. **Is the move to Qt6 likely to happen before the 3D work is finished**, which I guess at
   two to three months? The answer decides how much care the old browser gets.

None of these holds up step 0. Questions 3 and 4 are needed for the pretend dataset and for the
plan for large datasets.

## Sources

- The viewer's own code and README on `data-viewer-py312`, read in full for the parts named
  above.
- Neuroglancer 2.41.2, read from the installed package: `volume_rendering/base.js`,
  `volume_rendering/backend.js` and `volume_rendering/volume_render_layer.js` for the 3D
  drawing; `sliceview/uncompressed_chunk_format.js`, `sliceview/single_texture_chunk_format.js`
  and `webgl/texture_access.js` for how a chunk is kept and sent to the graphics card;
  `chunk_manager/base.js` and `chunk_manager/backend.js` for where a chunk may be held. On
  2026-12-08 version 2.41.2 was still the newest published, and the development version's
  `src/volume_rendering/base.ts` still chose one copy for the whole view.
- The writer's code for its smaller copies and their chunks:
  `mesoSPIM/src/plugins/support_files/ImageWriters/OmeZarrWriterMP/omezarr_writer.py`.
- The Chromium version of the window: `legacy_browser.js` in the viewer for Windows (83), and
  the pinned PyQtWebEngine installed on Linux, which reports Chromium 87.
- Qt6: PyQt6 6.12.1 with PyQt6-WebEngine 6.140.1, installed in a test folder on 2026-12-08
  and asked from a small page. It reports Chromium 140.0.7339.264, WebGL 2 with the extension
  `EXT_texture_norm16`, and a `navigator.gpu` object (with the browser's switch for WebGPU
  set), but no WebGPU adapter on a computer without a graphics card.
- pywebview: its documents for version 6.1, found by a search and not run
  (<https://sources.debian.org/src/python-pywebview/6.1%2Bdfsg-1/docs/guide/web_engine.md>),
  and Microsoft's notes on WebView2 (<https://learn.microsoft.com/en-US/microsoft-edge/webview2>).
- BigVolumeViewer: its source at commit `ea965b8`
  (<https://github.com/bigdataviewer/bigvolumeviewer-core>), read for how a copy is chosen for
  a block (`blockmath/MipmapSizes.java`), the lookup table (`render/VolumeBlocks.java`), the
  drawing (`multi_volume.frag`, `sample_volume_blocks.frag`, `accumulate_mip_blocks.frag`) and
  the default settings (`VolumeViewerOptions.java`). The program was not run.
  The BigDataViewer paper describes the loading of coarse copies first and the stand-ins
  (<https://arxiv.org/pdf/1412.0488>).
- Kiln: its source and documents at commit `03dc8d9` (<https://github.com/mpanknin/kiln-render>),
  read for the blocks, the store and the lookup table (`docs/architecture/virtual-texturing.md`),
  the choice, loading and throwing out of blocks (`docs/architecture/streaming.md`), the memory
  budget (`docs/architecture/memory-budget.md`), the walk (`docs/rendering/raymarching.md`,
  `docs/rendering/compositing.md`), fewer pixels (`docs/rendering/resolution-taa.md`), what it
  reads (`docs/data/ome-zarr.md`), its known problems (`docs/reference/issues.md`) and its
  notes on WebGL 2 (`docs/reference/webgpu.md`). It was not run. The announcement and the note
  that lists it among OME-Zarr tools:
  <https://dev.to/mpanknin/kiln-webgpu-native-out-of-core-volume-rendering-for-multi-gb-datasets-2alb>,
  <https://github.com/ome/ngff/pull/498>.
- Residency Octree, found by a search and not read or tried
  (<https://vcg.seas.harvard.edu/publications/20231023-residency-octree>).
