# The Volume Viewer: a plan for a better 3D view

Written on 2026-12-08, against the Data viewer branch `data-viewer-py312` as it stood at commit
`105c4ac`. Nothing in this file is built. It is a plan to be argued with.

**The route, as it stands at the end of 2026-12-08: the 3D picture is made in a new way, inside
Neuroglancer.** Neuroglancer keeps everything it does today: loading the data, the flat view,
tiles, channels, contrast and colour, time, the live run and the controls. Only the way the 3D
picture is drawn is replaced, by the method that the viewers for very large volumes use: a
block store of fixed size on the graphics card, and one walk along each line of sight.

The route changed several times on that day, as the requirements became clear. The earlier
versions are kept in the history of this branch:

1. Detail by distance while the engine keeps drawing chunk by chunk (commit `56407b0`). Set
   aside after a critical review
   ([`volume-viewer-3d-plan-review.md`](volume-viewer-3d-plan-review.md)).
2. Our own block store inside the engine (commit `e431db1`). This is the route of this file
   again.
3. Another viewer, Kiln, as the 3D panel beside the engine (commit `f267343`). Set aside when
   four requirements were named that the engine already meets and Kiln does not: 16-bit
   values, more than four channels at once, quick switching between the flat view and 3D, and
   a 3D view that is good during a run. Section 9 keeps it as the alternative.

A survey of how other viewers, the research literature and commercial programs handle volumes
larger than memory is in [`volume-viewer-3d-prior-art.md`](volume-viewer-3d-prior-art.md).
Opening a large dataset, the flat view at one terabyte and runs of many time points have a
short plan of their own,
[`volume-viewer-large-datasets-plan.md`](volume-viewer-large-datasets-plan.md).

A few words that are used throughout:

- **The engine** is Neuroglancer, the program that draws the picture inside the Volume Viewer
  window.
- **A copy** is one of the versions of an image that an OME-Zarr store holds: the full image,
  and smaller and smaller versions of it. The small copies are quick to load and are meant for
  looking from far away.
- **A chunk** is a piece of one copy, saved as one file.
- **A block** is a cube of 64 voxels along each side. Blocks are the unit the new drawing
  works with. The writer's chunks are made of whole blocks.
- **The block store** is a large picture in three dimensions, kept on the graphics card, that
  holds the blocks needed for the present view. It has a fixed size.
- **The lookup table** says, for every region of a tile, which block in the store to read.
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

This plan does not change either of them. Section 8 therefore begins with a look at real data.
If that look shows that these two are part of the trouble, they are added to the plan.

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
10. **Everything that works today keeps working**: the flat view, several tiles, several
    channels, contrast and colour, time points, the overview for many tiles, and the
    double-click that tells mesoSPIM where to move.
11. **It works in the mesoSPIM window as it is today**, and in the newer window mesoSPIM will
    get.

And what this plan does not try to do:

- Stitching tiles, or anything about the flat view.
- Opening a large dataset quickly, the flat view at one terabyte, and stepping through many
  time points; see [`volume-viewer-large-datasets-plan.md`](volume-viewer-large-datasets-plan.md).
- A view in which the front hides the back, smoothing between voxels, surfaces or shading.
  The new drawing makes them possible, and section 10 lists them under "what comes later".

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

**Channels share this memory.** More than four channels at once are wanted, and the values
stay 16-bit. With the default share of 4,000 MB there is room for about 7,600 blocks in all,
so about 1,200 for each of six channels. By the table that is enough for about two pixels per
voxel, where one channel alone could have nearly one. A channel that is hidden costs nothing,
and a larger share for the viewer buys the sharpness back.

**What a terabyte asks of the design.**

1. **Nothing may ever look at every block.** With two million blocks, the rule that chooses
   what to show has to start from the coarsest copy and go finer only where the view needs it.
2. **The block store has a fixed size.** It is filled with what the view needs most, and what
   has not been used for longest is thrown out. Memory can then never run away, whatever the
   dataset.
3. **The cost of a frame must not depend on the number of blocks.** This is the reason for
   drawing in a new way. The engine today does a fixed amount of work for every chunk it
   draws, and at this size it would draw thousands. One walk along each line of sight costs
   the same whether it passes through ten blocks or a thousand.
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
- more than 1,000 blocks for a channel: its store holds at most that many, about half a
  gigabyte, however much memory it is given, which by the table of section 4 is enough for
  about two pixels per voxel and not for one;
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
a Neuroglancer view beside it. Its main limit for us is that it keeps the data in 8 bits. It
matters to this plan because it is the same method written for the same graphics interface
the engine uses, under a licence that allows reuse, so it is something to read and to borrow
from while we write our own.

### What else the survey found

The survey ([`volume-viewer-3d-prior-art.md`](volume-viewer-3d-prior-art.md)) read about
twenty open-source viewers, the main research papers, and what commercial programs publish.
In short:

- The method of BigVolumeViewer and Kiln is the settled one in the field.
- It has been measured in a web browser on a graphics card like ours: 14 milliseconds for a
  frame of a 13 GB volume with one channel (the Residency Octree paper, 2023).
- Most viewers for microscopy that run in a browser, napari, Vol-E and Viv among them, do not
  do this at all. They show one copy that has to fit.
- Several known ideas go beyond what BigVolumeViewer and Kiln do. The ones that suit us are
  taken up in the design of section 7 and in "what comes later".
- Because mesoSPIM writes its own files, some problems can be made easy on the writing side.

## 6. The route, and what was set aside

**The route: the method of BigVolumeViewer and Kiln, built inside the engine.** The engine
keeps loading and unpacking the data, and keeps everything around the picture: tiles,
channels, contrast, colour, time, the live run, the flat view and the panel. Only the way the
3D picture is made is replaced.

The reasons:

- **It is the settled method.** The survey found that every viewer that manages large data in
  3D works this way, and that it has been measured in a web browser on a graphics card like
  ours.
- **The cost of a frame no longer depends on how many blocks are in view**, which is what a
  terabyte asks for (section 4).
- **Everything that is now required is something the engine already does.** 16-bit values,
  any number of channels, many tiles, a run that is being acquired, the pointer and the
  double-click: none of these has to be built again or passed between two programs.
- **Nothing is held twice, and nothing is unpacked twice.** A chunk that the flat view has
  loaded is there for the 3D view as well, which is what makes switching between them quick.
- **It needs no new browser.** It works in the mesoSPIM window as it is, and gains from the
  newer one when that comes.
- **Less of the engine has to be replaced than "a new renderer" suggests.** Section 7 shows
  that the engine's own 3D drawing can be kept as the frame, with three parts exchanged.

**What it costs, said plainly:**

- **We write the drawing ourselves and keep it working.** The block store, the lookup table
  and the walk are ours, and they are tied to the inner workings of the engine at the version
  the viewer fixes.
- **The first picture takes weeks, not days.** I guess two to three months for the whole plan.
- **The view in which the front hides the back, and smoothing between voxels, come later**,
  where Kiln has them today.

### How the two routes meet what is required

"Kiln beside the engine" is the alternative of section 9.

| What is required | Kiln beside the engine | Our own block store inside the engine |
|---|---|---|
| 16-bit values | Yes. | Yes. It is the engine's own way of keeping them. |
| More than four channels | A change to Kiln's drawing code. | Yes. Every channel is a layer of the engine, and there is no fixed number. |
| Quick switching between flat and 3D | Two loaders and two stores. Both are kept loaded, and Kiln has to be filled in the background while you look at the flat view. | One loader. A chunk the flat view has unpacked is there for 3D as well. |
| Good during a run | Kiln cannot be told that data has changed. Either it is changed to allow that, or the engine draws 3D for as long as a run lasts. | The engine already follows a run. Finished tiles join the block store as they are handed over, and the tile that is growing is drawn as today, in the same picture. |
| Many tiles | A supplier of ours that presents them as one volume. | The engine places each tile, as today. |
| The pointer and the double-click | The engine draws an unseen picture to answer them. | The engine's, as today. |
| "Max" and "Blend" | "Max" yes. Its "Blend" is a different one. | Both as today, corrected for the length of a step. |
| A new browser | Needed, for WebGPU. | Not needed. |
| What we write | Little at first, then six pieces that join two programs, some of them inside Kiln. | The block store and the walk along the lines of sight, in WebGL 2. |
| A first result | In days. | In weeks. |
| What we depend on | A young project with one author. | The engine's inner workings, at the version we fix. |


Every row but the last three favours building inside the engine. The reason is simple: each
requirement is something the engine already does, and Kiln would have to be taught it or be
joined to the engine for it. What speaks for Kiln is that its drawing exists today and can be
looked at within days, and the first look of section 8 uses it for exactly that.

**What was set aside.**

- **Detail by distance while still drawing chunk by chunk** (the first version of this plan).
  It is smaller, but the review showed three things against it. At one terabyte it would draw
  thousands of chunks in a frame, and the engine does a fixed amount of work for each. Its
  changes to the engine's drawing would be thrown away if the block store were needed in the
  end. And it could never give more than "Max" and "Blend" as they are. Its rule for choosing
  copies by distance is not lost: this route needs the same rule.
- **Another viewer as the 3D panel beside the engine**, Kiln or the accelerated 3D view of
  Vitessce. The table above says why. Section 9 keeps it as the alternative, and says when it
  would be weighed again.
- **Waiting for the engine.** Version 2.41.2 is still the newest published, and its development
  version still chooses one copy for the whole view. Its issue list has an open request for
  detail by region, with a report of a private trial, which I could not open.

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
view needs. One store is shared by all tiles and all channels, as in BigVolumeViewer, so that
the memory goes to whatever the view needs most and a hidden channel takes none. The values
are kept as the whole 16-bit numbers they are, and read as the nearest voxel, which is
exactly what the engine's 3D drawing does today. The first version therefore looks the same
as today's view wherever both show the same copy, and blocks need no extra voxels round
their edges.

**3. The lookup table.** One small table for each tile and channel, with one entry for every
block of the tile's full image. For a camera frame of 5056 x 2960 pixels that is 79 x 47
entries for each 64 planes, well under a megabyte for a tile. Following Kiln, a coarse block
writes itself into every entry it covers and a finer block overwrites its own, so the drawing
always finds the finest block that is loaded. An entry can also say "nothing loaded" or "known
to be empty". Each channel of a tile has its own table, so the number of channels is not
limited by the drawing.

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

When the view needs more blocks than the store holds, throwing out is not enough: blocks
would push each other out for ever. Then everything in view is drawn a notch coarser until it
fits, with a margin so that it does not flip back and forth, and the 3D card says so.
BigVolumeViewer does this, and the survey found it to be the usual remedy.

**7. Empty blocks.** While a block is copied, its brightest value is noted. A block whose
brightest value lies below the start of the contrast range shows nothing in "Max" or "Blend".
It is marked as empty, takes no room in the store, and is skipped in one stride. The brightest
value is remembered, so the marks are worked out again when the contrast range is changed. In
"Min", where the darkest voxel is the one that shows, this shortcut is switched off.
Light-sheet data has a great deal of dark background, so this should save both memory and
time. How much has to be measured.

This way a block has to be loaded once before it is known to be empty. The writer could save
that knowledge with the image, so that an empty block is never loaded at all; "Beside the
steps" in section 8 takes that up.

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

**11. Quick switching between the flat view and 3D.** Three things make the click quick.

- The coarsest copy of every tile is put into the block store when a dataset is opened,
  whichever view is showing. The first 3D picture is then there at once.
- While you look at the flat view, the store is filled in the background for the place you
  are looking at, using only what the flat view leaves over. The 3D picture is then already
  on its way to sharp when you ask for it.
- The flat view and the 3D view read the same chunks from the same loader. A chunk that one of
  them has unpacked does not have to be fetched or unpacked again for the other.

Whether the engine can be made to load for a panel that is not on screen has to be tried; it
is part of step 7.

**12. A run that is being acquired.** During a run the viewer already shows two kinds of
tiles, and the new drawing treats them differently.

- **Tiles that are finished** are handed to the page when their stack is complete on disk, as
  today. They join the block store like any other tile, so they are drawn with the same
  quality during the run as after it.
- **The tile that is being acquired** is not read from disk. The viewer shows it from a small
  copy that it keeps in memory and fills plane by plane (`live.py`), at most 512 voxels across
  and 256 planes deep. It is small enough to need none of this, so it stays on the engine's
  present drawing. Both are combined in one picture by the engine, which already combines
  separate draws without regard to their order.

### What a frame costs

The number of steps is about the same as today's view takes at the same Detail: roughly 800
steps for each doubling of distance at one pixel per voxel in a panel 1000 pixels high, half of
that at two pixels per voxel. What is new for each step is one look into the lookup table
whenever a new block is entered. What is saved is every empty block, and the fixed work for
every chunk. Whether this comes out faster or slower than today on the microscope computer is
not known, and step 0 measures the part that can be measured beforehand. Every channel that
is shown adds its own walk, so six channels cost about six times one.

### What we take from others, and what we do differently

From Kiln: the lookup table that coarse blocks fill and fine blocks overwrite; the mark for
empty regions; the rule that splits by size on the screen, with its guard against flicker;
the coarsest copy loaded first and kept; throwing out the longest unused with protection for
the newest; no new requests during a move; "Blend" that scales with the step.

From BigVolumeViewer: one store shared by many volumes; the rule that measures a voxel by its
largest side; making everything a notch coarser when the store is too small.

From Vitessce's accelerated 3D view: an example of this method written for WebGL 2, to read
while we write ours, and the idea of keeping the darkest and brightest value of a block in
its lookup entry.

Different from Kiln, because of where we run:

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
  Fiji opens directly. Open one tile in Kiln as well, in Edge or Chrome on the microscope
  computer; it reads a tile as the microscope's writer saves it. These show what the method
  makes of your data before we have written a line.
- **Three things to watch for**, which the survey names as the known weak spots of the
  method: whether you see the change from one copy to the next in "Max"; whether small bright
  structures grow dimmer with distance; and whether the dark surroundings of the specimen
  take long to load although they are empty.
- **Say what bothers you most** in today's view. This is question 1 of section 11.

This look does not hold anything up. It matters for two things: it tells us what to check
first when the new drawing shows its first picture, and it tells us whether the cut at the
front and the way the view turns (section 1) have to be added.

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

The probe is also opened once in Edge on the same computer, which stands for the newer
window mesoSPIM will get. It takes minutes, and it shows how much the newer browser gains.

Check: the probe's three answers are written into this plan. If the walk does not run in the
old browser, or is far too slow there, the new drawing has to wait for the newer window, and
the engine's own drawing stays for the old one. If it is far too slow in Edge as well, the
route is in question before anything has been built, and we talk.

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
next in "Max" on your own data (section 10, first risk). If the change shows as a line, the
cheapest cure is tried here: the distance at which the copy changes is shifted by a small
random amount for every pixel, so that the line becomes a soft band. Vitessce does this.

### Step 3. A store of fixed size

The store gets its fixed size from the graphics card's share. The longest unused block is
thrown out when it is full, and empty blocks are marked and skipped. When the view needs more
than the store holds, everything is drawn a notch coarser until it fits, and the 3D card says
so.

Check: on the pretend dataset of one terabyte, the zoomed-in view and the view from inside
stay within the store, the window stays alive however the view is moved, and the count of
blocks marked empty is written down.

### Step 4. "Blend"

"Blend" with each step counted by its length. "Min" is not required. It is a small addition to
the same walk and is added here if it costs no more than a day; otherwise the engine's own
drawing keeps it.

Check: in "Blend", a test volume of even brightness looks even across a change of copy. With
every block forced to one copy, "Blend" matches the engine's own drawing closely; it need not
match pixel for pixel, because the correction is made differently.

### Step 5. Several tiles and several channels

One lookup table and one draw for each tile and channel, combined by the engine, all reading
from the one store. Tiles that overlap. The overview for many tiles, which must hand over to
the tiles as before.

Check: the existing page tests for tiles, channels and the overview pass with the new drawing.
On the pretend dataset, the view of many tiles from a middle distance is counted here and timed
on the microscope computer. Six channels are shown at once on the microscope computer, and
the frame rate and the sharpness that the store allows are written down.

### Step 6. The pointer, the double-click and Auto contrast

The value under the pointer, the double-click that gives mesoSPIM a position, and the histogram
that Auto contrast reads, all through the new lookup.

Check: the existing tests for these pass with the new drawing.

### Step 7. Quick switching between the flat view and 3D

The coarsest copy of every tile goes into the store when a dataset is opened. While the flat
view is showing, the store is filled in the background for the place in view.

Check: on the microscope computer, the time from the click to the first 3D picture and to a
sharp one, with a dataset just opened and with one that has been looked at for a while. A
page test asserts that the first 3D picture after a click is never empty. Moving through the
flat view must not become slower because the store is being filled.

### Step 8. Time, and a run that is being acquired

Changing the time point empties and refills the store. During a run, each tile joins the store
when its stack is complete, and the tile that is being acquired is drawn from its small copy
in memory by the engine's present drawing, in the same picture.

Check: the rehearsal (`demo --live`) with the new drawing: finished tiles look the same during
the run as after it, the growing tile shows as it does today, and nothing flickers when a
tile is handed over. The existing tests for a growing run and for a time lapse pass.

### Beside the steps: a small table from the writer

The survey's main advice is to use the fact that mesoSPIM writes its own files. The writer
can save, next to each image, a small table with the darkest and brightest value of every
block. A viewer that reads it knows which blocks are empty under the present contrast range
without loading them. The table is a few megabytes for a terabyte, and a program that does
not know it ignores it.

This does not depend on any other step and can be tried on its own. Whether it is worth it
is decided by step 3: if loading empty blocks once costs noticeable time, this is the cure.

### Step 9. The controls and what they say

- **Detail** keeps its meaning: pixels of the screen per voxel. It now holds everywhere in the
  view, not only at one point.
- The reading beside it shows the range that is drawn, for example "0.8 µm in front, 13 µm at
  the back", how full the store is, and whether a full store made the picture coarser.
- The setting that brings back the engine's own drawing.
- No other new control, unless the steps before show that one is needed.

### Step 10. The whole thing on the microscope computer

The rehearsal (`demo --live --window`) and a real large dataset, in the mesoSPIM window, on the
Windows computer with its own graphics card, in the page as it is built for the old browser,
and once more in the newer window when mesoSPIM has it.

### When it is good enough

The new drawing becomes the default, and the engine's own is retired, if on the views of step
0, measured on the microscope computer:

- the front is drawn from the finest copy when zoomed in, within the store, on a real large
  dataset as on a small one;
- turning the specimen gives at least as many frames per second as step 0 measured for
  today's view, and never fewer than 15;
- after a move, the picture is sharp within 2 seconds when the data lies on a local disk;
- after a click from the flat view to 3D, the first picture is there within half a second and
  is sharp within 2 seconds;
- during a run, the finished tiles look as they do afterwards;
- six channels can be shown at once;
- the picture is never empty while it loads;
- the change from one copy to the next does not disturb you in "Max", and "Blend" is even
  across it;
- and you look at it and the complaint you named in the first look is gone.

The figures of 15 frames, half a second and 2 seconds are proposals. They are fixed, by you,
when step 0 has shown what today's view reaches.

## 9. The alternative: another viewer as the 3D panel

This was the route of the previous version of this file (commit `f267343` holds it in full,
with its steps). It is kept here because it is the way out if building inside the engine
fails, and because one of its viewers is used in the first look.

**What it would be.** The engine keeps everything except the 3D panel. Kiln's drawing surface
is laid exactly over the engine's 3D panel. The engine's camera is handed to Kiln for every
frame, and contrast, colour, visibility and the time point are passed across whenever they
change. A single tile is read by Kiln itself. A tiled acquisition goes through a supplier
that we write, which presents all tiles as one volume. It needs WebGPU, so it needs the newer
browser.

**What was tried.** Kiln 0.6.1 read a tile written by the microscope's own writer correctly
(section 5). No picture could be made in this container.

**What Kiln lacks for us:**

| What is missing | What would be done |
|---|---|
| Many tiles | The supplier presents them as one volume. No change to Kiln. |
| More than 1,000 blocks for a channel | Raise the limit in Kiln. It is one number, but the lookup table and the store have to be checked at the larger size. |
| A minimum projection | Not required. If "Min" is chosen in the 3D card, the engine draws it, as today. |
| A view that adds everything up ("Blend" as it is today) | First see whether Kiln's view in which the front hides the back serves you better than today's "Blend". If you want both, the adding view is added to Kiln. |
| More than four channels at once | Required. Kiln keeps a block store for each channel and its drawing code has four places for them. The number of places is raised, which is a change in a handful of its files. |
| The position under the pointer | The engine keeps drawing its own 3D picture from a coarse copy, unseen, and answers the pointer and the double-click from it as today. |
| A run that is being acquired | During a run the engine's own 3D drawing is shown, as today. Kiln takes over when a stack is finished. A way to tell Kiln that data has changed can come later. |

**When it would be weighed again:**

- if the probe of step 0 shows that the walk cannot be made fast enough in WebGL 2, in the old
  browser and in the new one;
- if the trial of step 1 shows that the design of section 7 does not fit the engine;
- or if the first look shows that the view in which the front hides the back, which Kiln has
  today, is what you want most.

Vitessce's accelerated 3D view could take Kiln's place in this alternative. It has seven
channels and runs on WebGL 2, and it keeps the data in 8 bits, which rules it out as it
stands.

## 10. Risks, and what comes later

### Risks

- **Fine bright structures grow dimmer with distance in "Max".** The writer makes each smaller
  copy by averaging (`ds2_mean_uint16` in its code), so a bright spot the size of one voxel
  keeps a quarter or an eighth of its brightness in the next copy. "Max" shows the brightest
  voxel along each line of sight, so it notices. Every doubling of distance brings another
  change of copy, so thin fibres or small nuclei would dim in steps from front to back, and a
  structure would change brightness as it crosses a boundary while you turn the specimen.
  Today's view does not have this, because it draws everything from one copy. BigVolumeViewer
  and Kiln both have it, and neither smooths it. The first look and step 2 show how much it
  disturbs on our data. If it does, there are four things to try:
  - Blur the boundary with a little randomness, as step 2 describes. This hides the line, not
    the dimming.
  - Move the change of copy further back. This does not remove the step; it puts it where it
    shows less, and it costs room in the store.
  - Let the writer save smaller copies that keep the brightest voxel and not the average, for
    use in "Max". This costs disk space and a change to the writer, and such copies would look
    wrong in the flat view, so they would have to be extra.
  - Mix two copies across a boundary. With one walk along each line of sight this is now
    possible, at the price of two lookups for each step near a boundary.
- **The old browser.** The walk is a longer program than anything the viewer runs on the
  graphics card today. Whether Chromium 83 on Windows accepts it and runs it quickly is not
  known. The probe of step 0 is there to find out before anything is built. The newer window
  that mesoSPIM will get replaces that browser with a current one and takes this risk away
  (section 11).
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
- **Many channels and 16 bits together cost sharpness and speed.** Both are required. They
  share one store, so six channels are each about half as sharp, in each direction, as one
  alone, and every channel shown adds a walk to each frame. The remedies are a larger share
  for the viewer, and hiding the channels that are not being looked at. Step 5 measures it.
- **Filling the store while the flat view is showing** may slow the flat view, or may not be
  possible without more change to the engine than expected. Step 7 is for this. If it fails,
  the first 3D picture after a click is the coarsest copy, and it sharpens from there.
- **A run that is being acquired.** Two ways of drawing share one picture during a run: the
  new one for finished tiles and the engine's present one for the growing tile. Where the two
  meet they must look alike in "Max" and in "Blend". Step 8 is for this, and until it is done
  the engine's own drawing is used during a run.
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

- **Mixing two copies** so that the change between them does not show, if the cheap cure of
  step 2 is not enough.
- **Smaller copies that keep the brightest voxel**, written by the writer beside the averaged
  ones, if small bright structures dim too much with distance in "Max".
- **A fixed time for each frame**, as BigVolumeViewer has, and **loading the middle of the
  screen first**, as map viewers do.
- **A full-sharpness still picture in "Max"** for a figure, built up over many passes from a
  dataset of any size.
- **A view in which the front hides the back**, like a solid object. Kiln has it. It needs the
  tiles of a channel to be walked in order along each line of sight, which the first version
  does not do.
- **Smoothing between voxels.** It needs either extra voxels round every block, as Kiln has,
  or more work at every step.
- **Fewer pixels, sharpened over several frames**, as Kiln does, for a calmer picture.
- **Asking only for blocks that a line of sight really reaches**, which matters once the front
  can hide the back.

## 11. What is decided, and what is still open

### What is decided (2026-12-08)

- **Neuroglancer stays**, and the new 3D drawing is built inside it. You are happy with it in
  general, and not with its 3D part.
- **The values stay 16-bit, and more than four channels can be shown at once.**
- **Clicking between the flat view and 3D has to be quick**, and **the 3D view has to be good
  during a run as well**, not only afterwards.
- **A minimum projection is not required.** You are not sure it is needed.
- **"Max" and "Blend" both have to work properly.**
- **mesoSPIM will get a current browser under the viewer**, by a move to Qt6 or by pywebview.
  Which of the two is not settled. This plan works with either, and with today's window.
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

### Qt6 or pywebview

Both give the viewer a current browser. The route of this plan does not need one, but it gains
from one: the walk is a long program for the graphics card, and a current browser runs such
programs more reliably than the one of 2020 in today's window. This is what each means for
the viewer; the rest of mesoSPIM is not weighed here.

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
is enough to compare the old browser with a new one in step 0.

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

   A view in which the front hides the back, like a solid object, is under "what comes later"
   in section 10. Kiln has one, and the first look lets you see it on your own data.
3. **How large is a tile, how many tiles, and how many channels at once?** The pretend dataset
   should be shaped like a real one. For channels the plan assumes up to eight at once; say if
   it should be more, because the memory for each channel shrinks as their number grows.
4. **Does such data lie on a local disk or on a network drive** when it is looked at?
5. **Which figures should "good enough" use?** Section 8 proposes 15 frames per second while
   turning, half a second to the first 3D picture after a click, and 2 seconds until sharp.
   They are yours to set.
6. **Qt6 or pywebview**, and roughly when?

Question 1 is part of the first look. The others do not hold up steps 0 and 1.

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
