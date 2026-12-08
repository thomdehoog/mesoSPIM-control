# The Volume Viewer: a plan for a better 3D view

Written on 2026-12-08, against the Data viewer branch `data-viewer-py312` as it stood at commit
`105c4ac`. Nothing in this file is built. It is a plan to be argued with.

**The route, as decided at the end of 2026-12-08: Neuroglancer stays, and only its 3D panel is
replaced, by Kiln, drawn with WebGPU.** You are happy with Neuroglancer in general and not
with its 3D part, and mesoSPIM will get a current browser under the viewer, by Qt6 or by
pywebview. Together these make it possible to give the 3D panel to a viewer that was built for
large volumes, and to leave everything else as it is.

This file went through three versions on that day, and the earlier ones are kept in the history
of this branch:

1. Detail by distance while the engine keeps drawing chunk by chunk (commit `56407b0`). Set
   aside after a critical review
   ([`volume-viewer-3d-plan-review.md`](volume-viewer-3d-plan-review.md)).
2. Our own block store inside the engine, written for the older graphics interface (commit
   `e431db1`). This is now the fallback, and section 9 keeps its design.
3. Kiln as the 3D panel. This file.

**Added last on 2026-12-08: the route is being weighed once more.** Four requirements were
named after this file was written: 16-bit values, more than four channels at once, quick
switching between the flat view and 3D, and a 3D view that is good during a run as well.
Section 6 has a table of how the two routes meet them. Taken together they speak more for
building inside the engine than this file assumes. Nothing below has been rewritten for that
yet, because the choice is yours.

**Added after a survey of how others do this**
([`volume-viewer-3d-prior-art.md`](volume-viewer-3d-prior-art.md)): the route stands, but there
is a second candidate for the 3D panel beside Kiln, the accelerated 3D view of the Vitessce
project. The first look of section 8 now shows both. Where this file says "Kiln", read it as
"the viewer in the 3D panel" until that look has been taken.

Opening a large dataset, the flat view at one terabyte and runs of many time points are not in
this file. They have a short plan of their own,
[`volume-viewer-large-datasets-plan.md`](volume-viewer-large-datasets-plan.md).

A few words that are used throughout:

- **The engine** is Neuroglancer, the program that draws the picture inside the Volume Viewer
  window.
- **Kiln** is another viewer for the web browser, made for large volumes in 3D. It is open
  source and can be built into another page.
- **WebGPU** is the newer way for a web page to use the graphics card. Kiln needs it. The
  engine uses the older way, WebGL 2. A current browser has both.
- **A copy** is one of the versions of an image that an OME-Zarr store holds: the full image,
  and smaller and smaller versions of it. The small copies are quick to load and are meant for
  looking from far away.
- **A chunk** is a piece of one copy, saved as one file.
- **A block** is a cube of 64 voxels along each side. Blocks are the unit Kiln works with.
- **The block store** is a large picture in three dimensions, kept on the graphics card, that
  holds the blocks needed for the present view. It has a fixed size.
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

Section 8 therefore begins with a look at real data. Of these two, the cut at the front is the
engine's and would go with its 3D drawing. How the view turns stays the engine's, because the
plan keeps one camera, the engine's, for both views.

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
5. **"Max" and "Blend" both work properly**, as decided on 2026-12-08. A minimum projection
   is not required; you are not sure it is needed.
6. **The values stay 16-bit**, so that the contrast range can be set freely in the viewer on
   the full range the camera gives.
7. **More than four channels can be shown at once.**
8. **Clicking between the flat view and 3D is quick.** The first 3D picture is there at once,
   coarse if need be, and it sharpens within seconds. Going back to the flat view is as quick
   as it is today.
9. **It is a live viewer as well.** During a run the 3D view shows the tiles that are finished
   with the same quality as afterwards, and the tile that is being acquired as it grows.
10. **Everything that works today keeps working, and stays the engine's**: the flat view,
    several tiles, several channels, contrast and colour, time points, a run that is being
    acquired, the overview for many tiles, and the double-click that tells mesoSPIM where to
    move.
11. **One window and one set of controls.** The 3D panel looks and behaves like a part of the
    Volume Viewer, whoever draws it.
12. **There is always a 3D view.** Where WebGPU is not available, the engine's own 3D drawing
    is shown, as today.

And what this plan does not try to do:

- Stitching tiles, or anything about the flat view.
- Opening a large dataset quickly, the flat view at one terabyte, and stepping through many
  time points; see [`volume-viewer-large-datasets-plan.md`](volume-viewer-large-datasets-plan.md).
- Replacing the engine. Kiln has a flat view of its own, and one day the whole viewer could
  rest on it. That is not intended: the flat view is not where the problem is.
- Surfaces, shading or lighting. Kiln has them, and they can be switched on later.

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
3. **The cost of a frame must not depend on the number of blocks.** The engine today does a
   fixed amount of work for every chunk it draws, and at this size it would draw thousands.
   One walk along each line of sight, as Kiln and BigVolumeViewer make it, costs the same
   whether it passes through ten blocks or a thousand.
4. **Many tiles.** A terabyte is hundreds of tiles. Kiln shows one volume, so the tiles of an
   acquisition have to be handed to it as one (section 7). How well that works with hundreds of
   tiles has to be measured (step 2 of section 8).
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

**One limit in Kiln as it is published.** Its block store holds at most 1,000 blocks for each
channel, about half a gigabyte, however large the memory budget it is given (`GRID_SIZE` in its
`config.ts`). By the table above that is enough for about two pixels per voxel, and not for
one. The microscope computer's share of 4,000 MB would hold seven times as many. Using it
means raising that limit, which is a small change in Kiln's code; step 3 of section 8 takes it
up.

## 5. How others do it

Two viewers use the method of a block store and one walk along each line of sight. The source
of both was read on 2026-12-08.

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
browser that reads OME-Zarr. Its licence (Apache 2.0, the same as the engine's) allows it to be
used, changed and built into other programs with credit.

- **Blocks** of 64 voxels along each side, stored with one extra voxel all round so that the
  graphics card can smooth across the edge of a block.
- **A block store** of fixed size on the graphics card, and a lookup table that says, for every
  region, which block to read. A coarse block fills every entry it covers and a finer block
  later overwrites its own, so the drawing always finds the finest block that is loaded. An
  entry can also say "known to be empty", and such a region is skipped.
- **Choosing blocks.** Starting from the coarsest copy, a block is split into finer ones
  wherever one of its voxels would cover more than a set number of pixels. As published, that
  number is 8, which is coarse; it can be set. Close to the limit a block stays split only if
  its finer blocks are already loaded, which stops the picture from flickering between two
  copies while you move.
- **The coarsest copy is loaded first and never thrown out**, so the whole specimen is always
  visible at some sharpness. When the store is full, the block that has gone unused for
  longest makes room.
- **The walk** goes block by block along each line of sight, in steps that suit each block's
  copy.
- **Projections:** a maximum projection, a view in which the front hides the back, and
  surfaces. It has no minimum projection, and no view that simply adds everything up, which is
  what the engine's "Blend" does.
- **Fewer pixels while moving.** It draws the picture at half size, and at a quarter while the
  view moves, and enlarges it. Both can be set.
- **Several channels**, up to four at once, each with its own colour and contrast range.
- **Built to be built in.** A host page can give Kiln its own camera for every frame, and can
  give it its data through a supplier that the host writes, in place of Kiln's own reader.

**A first trial, on 2026-12-08.** Kiln 0.6.1 was given one tile of a small run that the
viewer's rehearsal writes with the microscope's own writer: two channels, 128 planes of
512 x 512 pixels. This container has no graphics card, so the browser drew in software.

- **Kiln read the file correctly.** It found the size, the voxel spacing of 1 x 1 x 5 µm, all
  four copies including the ones that halve only two directions, both channels with their
  names and colours, the 16-bit values and the compression, and it raised no complaint about
  the layout.
- **It loaded the coarsest copy of both channels**, in about a tenth of a second, in the runs
  that got that far.
- **No picture could be made here.** Without a graphics card the browser's WebGPU lost its
  connection to the page again and again, and some runs stalled. So how Kiln looks on mesoSPIM
  data, and how fast it is, are still unknown. They can only be seen on a computer with a
  graphics card.
- **One thing to watch.** Kiln reported that with our chunks every block needs eight chunks,
  because the extra voxel round a block comes from its neighbours. Kiln keeps chunks it has
  already read, so each is fetched about once, but loading may be slower than it need be with
  our layout. It has to be measured.

**What Kiln does not have, and we need:**

- many tiles side by side: it shows one volume;
- more than 1,000 blocks for a channel (section 4);
- a minimum projection, and a view that adds everything up;
- more than four channels at once;
- a run that is still being acquired: it has no way to be told that data has changed;
- the position in the specimen under the pointer, which the double-click needs.

It also makes no claim about a terabyte: its announcement speaks of datasets of several
gigabytes, the largest example in its gallery is about 22 GB unpacked, and a web search on
2026-12-08 found no report of anyone using it on more. Its own list of known problems includes
the visible change when a region switches from one copy to the next.

### A third: the accelerated 3D view of Vitessce

A wider survey, made after the first version of this plan, found a third viewer of the same
kind in the Vitessce project. It runs in the web browser on the older graphics interface,
WebGL 2, reads OME-Zarr, has a maximum projection, a minimum projection and a view in which
the front hides the back, shows up to seven channels, and its camera can be kept in step with
a Neuroglancer view beside it. Its main limit for us is that it keeps the data in 8 bits. The
survey describes it and compares it with Kiln point by point.

### What else the survey found

The survey ([`volume-viewer-3d-prior-art.md`](volume-viewer-3d-prior-art.md)) read about
twenty open-source viewers, the main research papers, and what commercial programs publish.
In short:

- The method of BigVolumeViewer and Kiln is the settled one in the field.
- It has been measured in a web browser on a graphics card like ours: 14 milliseconds for a
  frame of a 13 GB volume with one channel (the Residency Octree paper, 2023).
- Most viewers for microscopy that run in a browser, napari, Vol-E and Viv among them, do not
  do this at all. They show one copy that has to fit.
- Several known ideas are missing in Kiln and may matter on our data. They are taken up in the
  steps and in "what comes later".
- Because mesoSPIM writes its own files, some problems can be made easy on the writing side.

## 6. The route, and what was set aside

**The route: Neuroglancer keeps everything except the 3D panel. The 3D panel is drawn by
Kiln, with WebGPU, laid exactly over the place where the engine's 3D panel is.**

The reasons:

- **It keeps what you are happy with.** The flat view, the tiles, the channels, the live run
  and the controls stay the engine's and are not touched.
- **It replaces exactly the weak part**, with a viewer that was made for it.
- **The drawing already exists.** On the other routes we would write the block store and the
  walk ourselves. Kiln has them, and it also has a view in which the front hides the back and
  smoothing between voxels, which we had put off to "later".
- **A current browser is coming anyway**, by Qt6 or by pywebview, and with it WebGPU. Without
  that decision this route would not exist.
- **It is cheap to try.** The first trial needs no change to Kiln and very little code of ours
  (step 1 of section 8), and it tells us within days what months of our own work would
  otherwise have to show.
- **Loading is smoother with WebGPU.** Blocks are sent to the graphics card without holding
  up the page. With the older interface every upload briefly stops it.

**What it costs, said plainly:**

- **The 3D view will depend on a young project with one author.** Kiln is at version 0.6. We
  fix on one version, as the viewer does for the engine, and where Kiln lacks something we
  need, we first ask whether the change is welcome in Kiln itself before we carry it alone.
- **Two programs draw in one page.** The camera, contrast, colour, the time point and what is
  visible have to be passed from the engine to Kiln, and kept in step.
- **What both views show is loaded twice.** The flat view shows a few planes and the 3D view a
  volume, so the overlap is small, but the two do not share a store.
- **Six things are missing in Kiln** (section 5), and each needs an answer. Section 7 gives one
  for each. Vitessce's view lacks a different set: it has the minimum projection and seven
  channels, and it does not have 16-bit values.
- **The 3D view will need the newer browser.** In the Qt5 window of today, and wherever WebGPU
  is not available, the engine's own 3D drawing is shown.

### How the two routes meet what is now required

Added at the end of 2026-12-08. "Inside the engine" is the fallback of section 9: our own block
store as a part of Neuroglancer's 3D drawing.

| What is required | Kiln beside the engine | Our own block store inside the engine |
|---|---|---|
| 16-bit values | Yes. | Yes. It is the engine's own way of keeping them. |
| More than four channels | A change to Kiln's drawing code. | Yes. Every channel is a layer of the engine, and there is no fixed number. |
| Quick switching between flat and 3D | Two loaders and two stores. Both are kept loaded, and Kiln has to be filled in the background while you look at the flat view. | One loader. A chunk the flat view has unpacked is there for 3D as well. |
| Good during a run | Kiln cannot be told that data has changed. Either it is changed to allow that, or the engine draws 3D for as long as a run lasts. | The engine already follows a run. Blocks of a tile that grows are replaced as it grows. |
| Many tiles | A supplier of ours that presents them as one volume. | The engine places each tile, as today. |
| The pointer and the double-click | The engine draws an unseen picture to answer them. | The engine's, as today. |
| "Max" and "Blend" | "Max" yes. Its "Blend" is a different one. | Both as today, corrected for the length of a step. |
| A new browser | Needed, for WebGPU. | Not needed. |
| What we write | Little at first, then six pieces that join two programs, some of them inside Kiln. | The block store and the walk along the lines of sight, in WebGL 2. |
| A first result | In days. | In weeks. |
| What we depend on | A young project with one author. | The engine's inner workings, at the version we fix. |

Every row but the last three favours building inside the engine. The reason is simple: each of
the new requirements is something the engine already does, and Kiln would have to be taught it
or be joined to the engine for it. What speaks for Kiln is that its drawing exists today and
can be looked at within days.

The survey also makes the route inside the engine less daunting than it looked when it was
set aside: the method is the settled one, and the Vitessce project has it written for WebGL 2,
with a maximum projection and several channels, under a licence that allows reuse.

**What was set aside.**

- **Detail by distance while the engine keeps drawing chunk by chunk.** At one terabyte it
  would draw thousands of chunks in a frame, and it could never give more than "Max" and
  "Blend" as they are.
- **Our own block store inside the engine, in WebGL 2.** It needs no new browser and no other
  project, but we would write and maintain all of the drawing. It is the fallback if Kiln
  disappoints, and section 9 keeps its design.
- **Kiln for everything, without the engine.** It would trade a part that works and that you
  are happy with for one that is not proven.
- **Waiting for the engine.** Version 2.41.2 is still the newest published, and its development
  version still chooses one copy for the whole view.

## 7. The design: Kiln as the 3D panel

This section says how Kiln is fitted into the Volume Viewer. It rests on reading Kiln's code
and documents and on the small trial of section 5. Step 1 of section 8 is there to find out
whether it holds.

### What stays the engine's

Everything outside the 3D panel: the flat views, loading for them, the layer for each channel,
contrast and colour and their controls, the time point, the live run, the overview for many
tiles, the layout of the panels, and the camera. The engine's own 3D drawing also stays in the
page. It is switched off while Kiln draws, and it is what you see where Kiln cannot.

### What we write

**1. The panel.** A drawing surface for Kiln is laid exactly over the engine's 3D panel and
follows it when the layout or the window changes. It lets the mouse through, so every click,
drag and turn of the wheel still goes to the engine.

**2. One camera, the engine's.** For every frame the engine's position, direction and zoom in
the 3D panel are handed to Kiln, which can take a camera from its host. Turning, zooming, "Look
from", and the link between the 3D panel and the flat views therefore work as they do today,
and nothing about moving through the specimen has to be learnt again.

**3. The settings, passed across.** Whenever one of these changes in the engine, the same is
set in Kiln: the contrast range and the colour of each channel, which channels are shown, the
projection, the Gain, the Detail, and the time point. The controls in the panel stay the ones
you know.

**4. A supplier for tiled acquisitions.** Kiln reads a single OME-Zarr image by itself, and
the first trial uses that. For an acquisition of many tiles we write a supplier: a piece of
code that Kiln asks for blocks, and that presents the whole acquisition as one volume.

- It lays one grid of blocks over the whole specimen, for each copy, and knows where each tile
  sits in it from the tile's position.
- When Kiln asks for a block, the supplier reads the chunks of the tile or tiles that cover
  it, from the same local server the flat view reads from, and puts the block together.
- A tile sits at the nearest whole voxel of the grid. In the coarse copies that is up to half
  a coarse voxel off, which does not show from the distance at which those copies are used.
- Where two tiles overlap, the supplier takes one of them, by a fixed rule. This plan does not
  stitch.
- Regions that no tile covers are reported as empty, and Kiln skips them.
- The same supplier handles the time points of a time lapse, which the writer saves as
  separate stores.

**5. Memory.** The graphics card's share that the viewer works out (`memory.py`, or
`gpu_memory_MB` in the configuration) is divided: a part for the engine's flat view, and the
rest as Kiln's budget for its block store.

**6. Quick switching between the flat view and 3D.** Kiln and the engine each fetch and unpack
their own data, and nothing is shared between them. Switching stays quick because both stay
loaded: Kiln is started once and keeps its block store while its panel is hidden, and only
stops drawing. The two views also need mostly different data, thin slices at fine detail for
the flat view and whole volumes at coarser detail for 3D, so there is little that one could
hand to the other.

Letting the engine unpack the data for Kiln as well is possible, through the supplier of point
4. It would mean a new piece inside the engine that asks for chunks on Kiln's behalf, the data
would be held twice all the same, and Kiln's own loading order would be lost. It is therefore
not planned unless step 1 measures that going to 3D is too slow.

**7. Falling back.** When the page starts, it asks the browser for WebGPU. If there is none,
or if Kiln fails to start or stops, the engine's own 3D drawing is switched back on and the 3D
card says so in a sentence.

### What Kiln lacks, and what we do about each

| What is missing | What we do | Where |
|---|---|---|
| Many tiles | The supplier presents them as one volume. No change to Kiln. | Step 2 |
| More than 1,000 blocks for a channel | Raise the limit in Kiln. It is one number, but the lookup table and the store have to be checked at the larger size. | Step 3 |
| A minimum projection | Not required. If "Min" is chosen in the 3D card, the engine draws it, as today. | Step 4 |
| A view that adds everything up ("Blend" as it is today) | First see whether Kiln's view in which the front hides the back serves you better than today's "Blend". If you want both, the adding view is added to Kiln. | Step 4 |
| More than four channels at once | Required. Kiln keeps a block store for each channel and its drawing code has four places for them. The number of places is raised, which is a change in a handful of its files. | Step 5 |
| The position under the pointer | The engine keeps drawing its own 3D picture from a coarse copy, unseen, and answers the pointer and the double-click from it as today. | Step 6 |
| A run that is being acquired | During a run the engine's own 3D drawing is shown, as today. Kiln takes over when a stack is finished. A way to tell Kiln that data has changed can come later. | Step 7 |

Changes to Kiln are small pieces of its drawing code. For each one we first ask the author
whether it is welcome, because a change that lives in Kiln itself does not have to be carried
by us from version to version.

### What a frame costs

Kiln walks each line of sight once, whatever the number of blocks. By its documents it takes 64
steps across a block, more or fewer as the block's copy is coarse or fine. Whether that is fast
enough on the microscope computer at the sharpness you want is not known, and it is the first
thing step 1 measures. Kiln's own tools for keeping a frame cheap are a smaller picture while
the view moves, and leaving out blocks that are empty.

## 8. The steps

Each step ends in something that can be checked. The steps are small on purpose, in the way the
viewer was built so far: try it, measure it, and keep only what works.

Every step with a picture in it needs a computer with a graphics card. The tests in this
container can check that the right data is asked for and that the settings are passed across;
they cannot show a picture from Kiln (section 5).

### First: the window, WebGPU, and a look at real data

- **Which window.** Qt6 or pywebview: section 11 says what each means for the viewer. The steps
  below do not depend on the choice, because the same page runs in both, and in Edge or Chrome
  in the meantime.
- **Does WebGPU work there?** Open a one-line test page on the microscope computer, in Edge and
  in a Qt6 window. In Edge it should; in a Qt6 window on Windows it is unverified. This takes
  minutes and decides whether Qt6 needs a setting, or pywebview is the simpler way.
- **Look at one of your own tiles in Kiln and in Vitessce's accelerated 3D view**, in Edge on
  the microscope computer, next to the same data in today's 3D view and, if you like, in
  BigVolumeViewer. Look at "Max" and at the view in which the front hides the back.
- **Three things to watch for**, which the survey names as the known weak spots of this
  method: whether you see the change from one copy to the next; whether small bright
  structures grow dimmer with distance in "Max"; and whether the dark surroundings of the
  specimen are loaded although they are empty.
- **Say what bothers you most** in today's 3D view (question 1 of section 11).

This look decides which of the two viewers goes into the 3D panel. If neither convinces you
on your own data, the route changes before anything is built, and section 9 is the
alternative.

### Step 0. Today's numbers

Taken with the viewer as it is, on three or four fixed views: a whole tile from outside; the
same tile zoomed in to a small structure near the front; the view from inside a large specimen;
an acquisition of many tiles from far away, from a middle distance and close up. On the
microscope computer with a real dataset: frames per second while turning, and seconds until
the picture is sharp after a move. These are what the new panel is compared against.

The pretend dataset of one terabyte, shaped like one large specimen, is built here too
(section 4, point 6).

### Step 1. A trial: one tile in Kiln, in the Volume Viewer's 3D panel

The smallest thing that has the whole idea in it: Kiln's drawing surface over the engine's 3D
panel, the engine's camera handed to Kiln, and the contrast and colour of the channels passed
across, for a single tile that Kiln reads by itself. Kiln is used exactly as published.

Check, on the microscope computer in Edge:

- Turning and zooming with the mouse feel as they do today, and the 3D picture stays in step
  with the flat views.
- The picture in "Max" is right, compared with the engine's own.
- Frames per second while turning and seconds until sharp, beside the numbers of step 0, at
  Kiln's sharpness set to two pixels per voxel and to one.
- How long the first picture takes, and how many requests Kiln makes for it, given that every
  block needs eight chunks with our layout.
- Seconds from switching to 3D until the first picture, and until it is sharp, with the flat
  view already loaded.
- What happens when the block store is full: whether the picture settles, or keeps changing
  because blocks push each other out.

**This is the gate.** If the trial works, looks right to you, and is not slower than today's
view, the rest is built. If it does not, the reasons are written down here, and the fallback of
section 9 is weighed again.

### Step 2. The supplier: two tiles, then many

The supplier of section 7, first for two tiles that overlap, then for the pretend dataset of
one terabyte.

Check: in the tests, each block is put together from the right chunks of the right tiles, and
a region that no tile covers is reported as empty. On the microscope computer, a real tiled
acquisition in 3D, from far away, from a middle distance and close up, with the numbers of
step 0 beside it.

### Step 3. Sharpness and memory

The Detail slider sets Kiln's rule for choosing blocks and the size of its picture. Kiln's
budget comes from the graphics card's share. The limit of 1,000 blocks for a channel is raised.

If step 1 showed that a full store does not settle, the remedy the field uses is added: make
everything a notch coarser until the working blocks fit, with a margin so that it does not
flip back and forth. BigVolumeViewer does this.

Check: with the share at its default, the store holds what the budget allows, and the view
from inside a large specimen is as sharp as section 4 says the memory permits. On the pretend
terabyte the window stays alive however the view is moved.

### Step 4. The projections

"Max" is Kiln's maximum projection. For "Blend" you first look at Kiln's view in which the
front hides the back, on your own data, and decide whether it replaces today's "Blend" or
stands beside it. "Min" is not required and stays with the engine.

Check: each projection that the 3D card offers gives a picture from Kiln or, where it does
not yet, from the engine, and the card never offers one that shows nothing.

### Beside the steps: a small table from the writer

The survey's main advice is to use the fact that mesoSPIM writes its own files. The writer
can save, next to each image, a small table with the darkest and brightest value of every
block. A viewer that reads it knows which blocks are empty under the present contrast range
without loading them, and which blocks a "Max" line of sight can skip. The table is a few
megabytes for a terabyte, and a program that does not know it ignores it.

This does not depend on any other step and can be tried on its own. Whether it is worth it
is decided by the first look: if the dark surroundings are loaded although they are empty,
this is the cure.

### Step 5. Channels, contrast and colour

The contrast range, colour and visibility of every channel follow the engine's. Auto contrast
keeps working, from the engine's own histogram.

More than four channels at once. Kiln's limit of four is raised, first to eight. Two things
have to be watched. The memory is shared out among the channels that are shown: with the
default share of 4,000 MB and 16-bit values there is room for about 7,000 blocks in all, so
about 1,200 for each of six channels, which by the table of section 4 is enough for two
pixels per voxel and not for one. A channel that is hidden costs nothing. And every channel
adds to the work of each frame, so the frame rate with six or eight channels is measured.

Check: the existing page tests for contrast and colour pass, a test compares what was set
in the engine with what Kiln was told, and six channels are shown at once on the microscope
computer with the frame rate written down.

### Step 6. The pointer and the double-click

The engine's own 3D picture, drawn unseen from a coarse copy, answers the value under the
pointer and the double-click that gives mesoSPIM a position.

Check: the existing tests for these pass with Kiln in the panel.

### Step 7. Time, and a run that is being acquired

Changing the time point tells Kiln to load the other one. During a run the engine's own 3D
drawing is shown, and Kiln takes over when the stack is finished.

Check: the rehearsal (`demo --live`), and the existing tests for a growing run and for a time
lapse.

### Step 8. The controls and what they say

- **Detail** keeps its meaning: pixels of the screen per voxel. It now holds everywhere in the
  view, not only at one point.
- The reading beside it shows how full the block store is and whether a full store made the
  picture coarser.
- The 3D card says in a sentence when the engine's own drawing is shown and why: no WebGPU, a
  run in progress, or a projection Kiln does not have.
- No other new control, unless the steps before show that one is needed.

### Step 9. The whole thing on the microscope computer

The rehearsal (`demo --live --window`) and a real large dataset, in the mesoSPIM window as it
will be, with Qt6 or with pywebview.

### When it is good enough

Kiln becomes the 3D panel by default if, on the views of step 0, measured on the microscope
computer:

- the front is drawn from the finest copy when zoomed in, within the store, on a real large
  dataset as on a small one;
- turning the specimen gives at least as many frames per second as step 0 measured for
  today's view, and never fewer than 15;
- after a move, the picture is sharp within 2 seconds when the data lies on a local disk;
- the picture is never empty while it loads;
- the change from one copy to the next does not disturb you in "Max";
- and you look at it and the complaint you named in the first look is gone.

The figures of 15 frames and 2 seconds are proposals. They are fixed, by you, when step 0 has
shown what today's view reaches.

## 9. The fallback: our own block store inside the engine

If both candidates disappoint in the first look or at the gate of step 1, this is the route to
weigh again. It would no longer start from nothing: Vitessce's accelerated 3D view is this
method written for WebGL 2 under a licence that allows reuse, and its code would be the place
to begin. It was the plan before Kiln became possible (commit `e431db1` holds it in full, with
its steps). It needs no new browser and no other project. Its price is that we write and
maintain the block store and the walk ourselves, in WebGL 2, as a part of the engine's own 3D
drawing; I guessed that at two to three months.

Its design is kept here because part of it rests on reading the engine's code, and that
reading stays true whichever route is taken.

### What would stay the engine's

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

### What would be new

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

### What a frame would cost

The number of steps is about the same as today's view takes at the same Detail: roughly 800
steps for each doubling of distance at one pixel per voxel in a panel 1000 pixels high, half of
that at two pixels per voxel. What is new for each step is one look into the lookup table
whenever a new block is entered. What is saved is every empty block, and the fixed work for
every chunk. Whether this comes out faster or slower than today on the microscope computer is
not known.

### What it would take from Kiln, and what it would do differently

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

## 10. Risks, and what comes later

### Risks

- **Kiln on our data is unseen.** Nobody has seen a picture of mesoSPIM data from Kiln, and
  nobody has reported using it at this size. The first look and step 1 are there for this, and
  nothing is built before them.
- **A young project with one author.** Kiln may change quickly, or stop. We fix on one version.
  Its licence lets us keep and change that version for as long as we need. Vitessce's view is
  a second candidate with other people behind it, and the fallback of section 9 remains.
- **WebGPU in the window.** It should work in pywebview, which uses Edge. In a Qt6 window on
  Windows it is unverified. The first look settles it in minutes.
- **Fine bright structures grow dimmer with distance in "Max".** The writer makes each smaller
  copy by averaging (`ds2_mean_uint16` in its code), so a bright spot the size of one voxel
  keeps a quarter or an eighth of its brightness in the next copy. "Max" shows the brightest
  voxel along each line of sight, so it notices. Every doubling of distance brings another
  change of copy, so thin fibres or small nuclei would dim in steps from front to back.
  Today's view does not have this, because it draws everything from one copy. Kiln and
  BigVolumeViewer both have it. The first look shows how much it disturbs on our data. If it
  does, the two things to try are a sharper setting, which moves the change of copy further
  back and costs room in the store, and extra smaller copies from the writer that keep the
  brightest voxel and not the average.
- **Loading with our chunks.** Every block needs eight chunks because of the extra voxel round
  it. If step 1 shows that this makes loading slow, the supplier of step 2 can put blocks
  together more cleverly than Kiln's own reader does, since it is ours.
- **Many channels and 16 bits together cost sharpness.** Both are required, and both take
  memory from the same share. With six channels the 3D view will be about half as sharp, in
  each direction, as with one. The remedies are a larger share for the viewer, or hiding the
  channels that are not being looked at.
- **Sixteen-bit values.** Where the graphics card cannot keep whole 16-bit numbers in a form
  it can smooth, Kiln keeps them in a form that is exact up to 4,096 and slightly rounded
  above. That does not show in a picture. The value under the pointer does not come from Kiln,
  so it stays exact.
- **Two programs in one page.** A setting that is changed in the engine and not passed to Kiln
  gives a 3D picture that disagrees with the flat view. Step 5 has a test for exactly this.
- **Memory is divided.** The graphics card's share is split between the engine's flat view and
  Kiln's block store, and during a run the engine's 3D drawing needs room as well. How to
  divide it is settled in step 3.
- **Hundreds of tiles as one volume.** The supplier has to find the tiles for a block quickly
  and must not open every tile to do so. This is measured on the pretend terabyte in step 2.
- **A run that is being acquired** is not shown by Kiln at first. If that turns out to matter,
  Kiln needs a way to be told that data has changed.
- **The estimates are rough.** Step 1 looks like a few days. The whole plan looks like one to
  two months of work with its tests, less than our own block store because the drawing
  exists. Both are guesses, and step 1 will tell more.

### What comes later, and is not part of this plan

- **Smoothing between voxels and a calmer picture.** Kiln has both and they can be switched
  on once the basics are right.
- **Ideas from the survey that neither candidate has**, to be taken up only if the first look
  or the steps show the need: mixing two copies so that the change between them does not show;
  a fixed time for each frame, as BigVolumeViewer has; loading the middle of the screen first;
  and a full-sharpness still picture in "Max" for a figure, built up over many passes.
- **Smaller copies that keep the brightest voxel**, written by the writer beside the averaged
  ones, if small bright structures dim too much with distance in "Max".
- **Surfaces and shading**, which Kiln also has.
- **Telling Kiln about data that changes**, so that it can show a run while it is acquired.
- **Looking at data away from the microscope computer.** For a single finished tile, Kiln in
  an ordinary browser may already serve that wish as it is.

## 11. What is decided, and what is still open

### What is decided (2026-12-08)

- **Neuroglancer stays.** You are happy with it in general, and not with its 3D part.
- **The 3D panel is given to an existing viewer made for large volumes**, with the engine's
  own 3D drawing kept for the cases it cannot serve (section 6). Kiln, drawn with WebGPU, was
  the first candidate. The survey added Vitessce's accelerated 3D view as a second, and which
  of the two it will be is open until you have seen both on your own data.
- **mesoSPIM will get a current browser under the viewer**, by a move to Qt6 or by pywebview.
  Which of the two is not settled.
- **Both kinds of terabyte have to work**: one large specimen without time points, and a run
  of many time points. The large specimen is the hard case for 3D and sets the design. A run of
  many time points is shown one time point at a time; what it needs is in the plan for large
  datasets.
- **The format is OME-Zarr.** The promise of one terabyte is made for OME-Zarr as the
  microscope's writers save it, with its smaller copies. A plain Zarr array without smaller
  copies cannot be shown at this size by any viewer, because there is nothing coarse to draw
  from far away; it would first have to be given its copies.
- **The microscope computer is the place where data is looked at**, for now. A viewer for
  other computers would be welcome later.
- **The values stay 16-bit, and more than four channels can be shown at once.** This decides
  between the two candidates for the 3D panel as they stand: Vitessce's view keeps its data in
  8 bits, so Kiln is the one to try first, with its limit of four channels raised. Vitessce's
  view stays worth a look, and its code stays the starting point for the fallback.
- **Clicking between the flat view and 3D has to be quick**, and **the 3D view has to be good
  during a run as well**, not only afterwards.
- **A minimum projection is not required.** You are not sure it is needed. Where the 3D card
  offers "Min", the engine draws it.
- **"Max" and "Blend" both have to work properly.** With Kiln, what "Blend" should be is a
  question again, and step 4 puts it to you with a picture.
- **A graphics card is required for a smooth 3D view.** The viewer will say so plainly when it
  finds none, and will not try to draw a large volume without one.

### What follows for the graphics card

The microscope computer has a GeForce GTX 1080 Ti with 11 GB, as noted in the assistant's plan
files. Two things follow.

- **The viewer's share stays at its default**: half of the card's memory and at most 4,000 MB.
  It can be raised by hand whenever that is wanted, with `gpu_memory_MB` in the `volume_viewer`
  section of the microscope's configuration file. Kiln's block store gets its budget from this
  share, so more memory is directly more sharpness, once Kiln's limit of 1,000 blocks for a
  channel is raised (section 4).
- **The card is the viewer's, as things stand.** A local model for the AI Assistant would take
  between 6 and 10 GB of the 11, and the two could not both have what they want. The intention
  on 2026-12-08 is not to run a local model, so the question does not arise. It comes back if
  that changes.

### Qt6 or pywebview

Both give the viewer a current browser. This is what each means for the viewer; the rest of
mesoSPIM is not weighed here.

**Qt6.** Qt is the toolkit the mesoSPIM windows are built with, and the browser inside the
Volume Viewer window comes with it. I installed today's Qt6 web view (PyQt6-WebEngine 6.140)
in a test folder and asked it what it carries.

- The browser would be Chromium 140, from 2025, where the window has Chromium 83, from 2020,
  today.
- It offers WebGPU when a switch of the browser is set. Whether it works in a Qt6 window on
  Windows with a graphics card is unverified.
- The viewer itself is ready: its own code already works with Qt5 and Qt6 alike (`viewer.py`
  tries PyQt5, PyQt6, PySide6 and PySide2). Only the small file that puts it into the mesoSPIM
  menu names Qt5 directly. The work of the move is in the rest of mesoSPIM, where about sixty
  files do.

**pywebview** is a small Python library that shows a web page in a plain window, using the
browser that comes with the operating system. On Windows that is Microsoft's WebView2, which is
the current Edge and is kept up to date by Windows. I read its documents and did not run it.

- It gives a current browser, with WebGPU, without moving mesoSPIM to Qt6.
- It works with the viewer because the viewer's page talks to Python through the viewer's own
  small local server, not through Qt (`server.py`).
- It has to run in a program of its own, because it needs to be the main thread of its
  program and mesoSPIM's Qt already is. The Volume Viewer is a window of its own today, so on
  screen little would change, but mesoSPIM would start and stop a second program.
- The Qt parts of the Volume Viewer window (`window.py`) would need a new home.
- The browser's version is whatever Windows has installed, so it can change between two
  sessions without anyone deciding it.

**In the meantime** the same page opens in Edge or Chrome with `Viewer.open_in_browser`, which
is enough for the first look and for step 1.

### What is still open

0. **Which route?** With the requirements of the table in section 6, do we build inside the
   engine, with Kiln kept as a quick look at what such a picture can be, or do we stay with
   Kiln in the 3D panel?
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

   Kiln brings a fourth: a view in which the front hides the back, like a solid object. It
   has no view that adds everything up. Step 4 shows you both kinds on your own data before
   anything is decided.
3. **How large is a tile, how many tiles, and how many channels at once?** The pretend dataset
   should be shaped like a real one. For channels the plan assumes up to eight at once; say if
   it should be more, because the memory for each channel shrinks as their number grows.
4. **Does such data lie on a local disk or on a network drive** when it is looked at?
5. **Which figures should "good enough" use?** Section 8 proposes 15 frames per second while
   turning and 2 seconds until sharp. They are yours to set.
6. **Qt6 or pywebview**, and roughly when?
7. **May I write to Kiln's author** when the time comes, to ask whether the changes we need
   are welcome? Nothing is sent to anyone without your word.

Questions 1 and 6 are part of the first look. The others do not hold up step 1.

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
- Kiln: its source and documents at commit `03dc8d9` (<https://github.com/mpanknin/kiln-render>),
  read for the blocks, the store and the lookup table (`docs/architecture/virtual-texturing.md`),
  the choice, loading and throwing out of blocks (`docs/architecture/streaming.md`), the memory
  budget (`docs/architecture/memory-budget.md`) and its limit (`src/core/config.ts`), the walk
  and the projections (`docs/rendering/raymarching.md`, `docs/rendering/compositing.md`,
  `src/core/renderer.ts`), fewer pixels (`docs/rendering/resolution-taa.md`), what it reads
  (`docs/data/ome-zarr.md`), the camera and the supplier a host can give it
  (`src/core/view.ts`, `src/data/data-provider.ts`), and its known problems
  (`docs/reference/issues.md`). The announcement and the note that lists it among OME-Zarr
  tools:
  <https://dev.to/mpanknin/kiln-webgpu-native-out-of-core-volume-rendering-for-multi-gb-datasets-2alb>,
  <https://github.com/ome/ngff/pull/498>.
- The trial of Kiln: the package `kiln-render` 0.6.1 from npm, in Chromium 157 without a
  graphics card, on `Mag1_Tile0_Sh0_Rot0.ome.zarr` of a run written by `demo.acquire` of the
  viewer, which uses the microscope's `Live3DPyramidWriterTCZYX`.
- Qt6: PyQt6 6.12.1 with PyQt6-WebEngine 6.140.1, installed in a test folder on 2026-12-08
  and asked from a small page. It reports Chromium 140.0.7339.264, WebGL 2 with the extension
  `EXT_texture_norm16`, and a `navigator.gpu` object (with the browser's switch for WebGPU
  set), but no WebGPU adapter on a computer without a graphics card.
- pywebview: its documents for version 6.1, found by a search and not run
  (<https://sources.debian.org/src/python-pywebview/6.1%2Bdfsg-1/docs/guide/web_engine.md>),
  and Microsoft's notes on WebView2 (<https://learn.microsoft.com/en-US/microsoft-edge/webview2>).
- The survey of other viewers, the research literature and commercial programs, with its own
  list of sources: [`volume-viewer-3d-prior-art.md`](volume-viewer-3d-prior-art.md).
- BigVolumeViewer: its source at commit `ea965b8`
  (<https://github.com/bigdataviewer/bigvolumeviewer-core>), read for how a copy is chosen for
  a block (`blockmath/MipmapSizes.java`), the lookup table (`render/VolumeBlocks.java`), the
  drawing (`multi_volume.frag`, `sample_volume_blocks.frag`, `accumulate_mip_blocks.frag`) and
  the default settings (`VolumeViewerOptions.java`). The program was not run.
  The BigDataViewer paper describes the loading of coarse copies first and the stand-ins
  (<https://arxiv.org/pdf/1412.0488>).
- Residency Octree, found by a search and not read or tried
  (<https://vcg.seas.harvard.edu/publications/20231023-residency-octree>).
