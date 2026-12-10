# The Volume Viewer: a plan for a better 3D view

Written on 2026-12-08, against the Data viewer branch `data-viewer-py312` as it stood at commit
`105c4ac`. It is a plan to be argued with.

**Where it stands.** A first version of the new drawing has since been built on this branch,
as a trial that is switched off unless it is asked for. It draws the right picture in the
tests, also in the window mesoSPIM uses, but it was built on a computer without a graphics
card, so nothing is known yet about its speed or about how it looks on a real, large
acquisition. Section 12 says what was built, what was found on the way and what differs from
the plan. The next step is on the microscope computer, and
[`BLOCKS_CHECK.md`](../../mesoSPIM/test/mesospim_viewer/BLOCKS_CHECK.md) is the page for it.
The sections before section 12 are the plan as it was written, and still say "nothing is
built" where that was true at the time.

This plan was drafted by Claude, an AI assistant, in conversation with the developer of this
fork of mesoSPIM. Where the text says "I", it is the assistant speaking; "you" is that
developer, and anyone who runs the microscope.

## In short

The flat view of the Volume Viewer works well. The 3D view is the weak part, because it draws
the whole specimen at one sharpness. The proposal is to keep Neuroglancer for everything it
does today and to change only how the 3D picture is made: near parts sharp, far parts coarse,
within a fixed amount of the graphics card's memory. This is the method BigVolumeViewer uses.
It is meant to give a 3D view of a dataset of a terabyte, with 16-bit values, more than four
channels, a quick click between the flat view and 3D, and a good picture during a run.

Nothing is built or measured yet. The price is drawing code of our own inside Neuroglancer,
which has to be kept working when Neuroglancer changes. A guess is three to six months. The
part most likely to fail is the speed with six to eight channels shown at once, and a test
page on the microscope computer checks that before anything is built.

You are asked for three things: to look at one of your datasets in the Volume Viewer, in
BigVolumeViewer and in Kiln and say what bothers you most; to answer the questions in section
11; and to agree the figures for "good enough".

**The route, as it stands at the end of 2026-12-08: the 3D picture is made in a new way, inside
Neuroglancer.** Neuroglancer keeps everything it does today: loading the data, the flat view,
tiles, channels, contrast and colour, time, the live run and the controls. Only the way the 3D
picture is drawn is replaced, by the method that the viewers for very large volumes use: a
block store of fixed size on the graphics card, and one walk along each line of sight.

The route changed several times on that day, as the requirements became clear. The earlier
versions are kept in the history of the branch `volume-viewer-3d-plan`, where this file
lives:

1. Detail by distance while the engine keeps drawing chunk by chunk (commit `56407b0`). Set
   aside after a critical review
   ([`volume-viewer-3d-plan-review.md`](volume-viewer-3d-plan-review.md)).
2. Our own block store inside the engine (commit `e431db1`). This is the route of this file
   again.
3. Another viewer, Kiln, as the 3D panel beside the engine (commit `f267343`). Set aside
   because Kiln cannot run in today's mesoSPIM window, and because many tiles, more than four
   channels and a run that is being acquired are things the engine already handles and Kiln
   does not. Section 9 keeps it as the alternative.

Two reviews of this plan exist. The second, by three independent readers, led to many of the
corrections in the present text:
[`volume-viewer-3d-plan-review-2.md`](volume-viewer-3d-plan-review-2.md).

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
- **A tile** is one stack of camera images, taken at one position of the specimen. A large
  specimen is acquired as many tiles side by side.
- **A chunk** is a piece of one copy that is loaded and unpacked on its own. The writer packs
  the chunks of each 64 planes into one file.
- **A block** is a cube of 64 voxels along each side. Blocks are the unit the new drawing
  works with. The writer's chunks are made of whole blocks.
- **The block store** is a large picture in three dimensions, kept on the graphics card, that
  holds the blocks needed for the present view. It has a fixed size. Programmers call such a
  picture a texture. It is not something you see; it is where the graphics card keeps data.
- **The panel** is one of the views inside the window, flat or 3D. **The 3D card** is the group
  of controls for the 3D view at the side of the window, and has nothing to do with the
  graphics card.
- **The page** is the part of the viewer that runs inside the window's web browser. It has a
  helper, **the worker**, that loads and unpacks data in the background.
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

**Why it can work at all.** BigVolumeViewer can show data far larger than memory for the same
reason that our flat view already can: what is loaded depends on the screen, not on the dataset.
A screen has a few million pixels, so only a small part of the data can ever be seen at once,
provided each part is taken from the copy that suits its distance. Detail by distance is
therefore not an extra for large data. It is the thing that makes large data possible in 3D.

**What one terabyte is, in the viewer's terms.** These are sums, not measurements.

- About 500 billion voxels of 16 bits.
- About 120,000 chunks at the full image, with the writer's chunks of 64 x 256 x 256 voxels,
  each about 8 MB once it is unpacked. In blocks of 64 x 64 x 64 that is nearly two million.
- The viewer's share of the graphics card is at most 4,000 MB unless the configuration says
  otherwise (`memory.py`). That is 0.4 % of the dataset, and room for about 7,600 blocks at
  the very most, because the flat view takes its part of the share too. The viewer also
  limits this share to half of what it may use of the computer's memory, so 4,000 MB needs a
  computer with at least 64 GB.

**What a 3D view needs.** In "Max" and "Blend" nothing hides anything else, so the whole depth
in view counts. With detail by distance, and a panel of 1000 x 1000 pixels:

| Detail | Needed for each doubling of the distance in view, per channel | In blocks |
|---|---|---|
| 1 pixel per voxel | about 1.7 GB | about 3,200 |
| 2 pixels per voxel | about 0.2 GB | about 400 |
| 4 pixels per voxel | about 0.03 GB | about 50 |

A view from close up easily spans three or four doublings. Copies also come in steps of two,
so a region is usually drawn from a copy somewhat finer than it needs, and the real need is
about three times the table's. The table further assumes voxels that are cubes, tiles that
do not overlap, and a view with perspective. Regions that hold nothing but dark background need no
room at all, which works the other way. The conclusion holds either way: **how sharp the 3D
view can be is set by the graphics card's memory and the size of the panel, not by the size of
the dataset.** On a card that gives the viewer 4 GB, that is about two pixels per voxel for
one channel.

**Channels share this memory.** More than four channels at once are wanted, and the values
stay 16-bit. With the default share of 4,000 MB there is room for about 7,600 blocks in all,
so about 1,200 for each of six channels and about 950 for each of eight. With the real need
at three times the table's, that is about three pixels per voxel for six channels. A channel
that is hidden costs nothing, and a larger share for the viewer buys sharpness back. These
are sums, and step 5 measures what is really reached.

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
4. **Many tiles.** A terabyte can be a few very deep tiles or hundreds of shallow ones. Far
   out, the overview stands in for all of them. Close up, few are in view. In between, dozens
   are in view at once, and every tile of every channel is drawn separately. With 300 tiles
   and 6 channels that is 1,800 separate draws in a frame, and the engine does a fixed amount
   of work for each. During a run there is no overview, so this is then the usual case. It is
   the second great risk of the plan (section 10), and how many tiles and channels a real
   acquisition has is question 2 of section 11.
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
  frame of a 13 GB volume with one channel, and 38 to 58 with four (the Residency Octree
  paper, 2023). That was with WebGPU, the newer way for a page to use the graphics card,
  which this route does not use, and with all blocks already loaded.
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
  3D works this way.
- **It is the only one of the two routes that can run in today's mesoSPIM window.** Kiln
  needs a newer browser. Whether our own drawing is fast enough in the old one is not known;
  step 0 tests it.
- **Many tiles are the hard part of our data, and the engine already places and combines
  them.** Kiln shows one volume.
- **The cost of a frame no longer depends on how many blocks are in view**, which is what a
  terabyte asks for (section 4).
- **Much of what is required is something the engine already does.** Any number of channels,
  a run that is being acquired, the pointer and the double-click do not have to be built
  again or passed between two programs.
- **One loader serves both views.** The flat view and the 3D view read the same chunks. This
  saves less than it sounds, because the flat view holds one thin slab and the 3D view needs
  whole volumes, but nothing has to be kept in step between two programs.
- **Less of the engine has to be replaced than "a new renderer" suggests.** Section 7 shows
  that the engine's own 3D drawing can be kept as the frame. Three parts of it are exchanged:
  what is asked to be loaded, where the data is kept on the graphics card, and the program
  that walks along the lines of sight.

**What it costs, said plainly:**

- **We write the drawing ourselves and keep it working.** The block store, the lookup table
  and the walk are ours, and they are tied to the inner workings of the engine at the version
  the viewer fixes.
- **The first picture takes weeks, not days.** I guess three to six months for the whole plan.
  My first guess was two to three; a reviewer put it at four to six and named what I had left
  out.
- **Two ways of drawing stay in the viewer for good.** The tile that is being acquired during
  a run keeps the engine's present drawing (section 7, point 12), so both have to be kept
  working.
- **The view in which the front hides the back, and smoothing between voxels, come later**,
  where Kiln has them today.

### How the two routes meet what is required

"Kiln beside the engine" is the alternative of section 9.

| What is required | Kiln beside the engine | Our own block store inside the engine |
|---|---|---|
| Runs in today's mesoSPIM window | No. It needs WebGPU, so a newer browser. | Meant to. Step 0 tests whether it is fast enough there. |
| Many tiles | A supplier of ours has to present them as one volume. Where tiles overlap or are shifted against each other, that comes close to stitching. | The engine places each tile, as today. Every tile of every channel is a separate draw, which is a cost of its own. |
| More than four channels | A change to Kiln's drawing code. | Yes. Every channel is a layer of the engine, and there is no fixed number. |
| 16-bit values | Yes, on graphics cards that can smooth 16-bit numbers; otherwise exact up to 4,096. | Yes. It is the engine's own way of keeping them. |
| Quick switching between flat and 3D | Two loaders and two stores, both kept loaded. | One loader. The coarsest copies are loaded when a dataset opens. |
| Good during a run | Kiln can load a channel afresh when told to, but has no way to follow a tile as it grows. | Finished tiles join the block store as they are handed over. The growing tile is drawn as today, in the same picture. |
| The pointer and the double-click | The engine draws an unseen picture to answer them. | The engine's, as today. |
| "Max" and "Blend" | "Max" yes. Its "Blend" is the kind in which the front hides the back. | "Max" as today. "Blend" as today, once it is made even across copies, which is still to be worked out. |
| What we write | Little at first, then six pieces that join two programs, some of them inside Kiln. | All of the new drawing: what is loaded and in which order, the block store, the lookup tables, the walk, what is thrown out, and the hand-over during a run. |
| A first result | In days. | In weeks. |
| What we depend on | A young project with one author. | Our own new code, which will have one author too, and the engine's inner workings at the version we fix. |

The first two rows decide it. Kiln cannot be used in the window mesoSPIM has today, and many
tiles are both the hard part of our data and the thing Kiln lacks. The other rows are closer
than the first version of this table made them look. What speaks for Kiln is that its drawing
exists today and can be looked at within days, and the first look of section 8 uses it for
exactly that.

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

- **Fetching and unpacking.** The engine's worker fetches and unpacks chunks as it does now, and
  the engine keeps a chunk's data on the page after it has sent it to the graphics card. A
  reviewer confirmed in the engine's code that a chunk can also be loaded without getting a
  picture of its own on the card. What changes is which chunks are asked for and in what order
  (point 4 below). The engine's own loading for the 3D view is switched off for the tiles that
  the new drawing takes over. One trap was found: a chunk whose loading finished after it was no
  longer wanted stays parked in the worker, and a later request does not fetch it from there.
  That needs a small edit to the engine, tried in step 0.
- **Contrast and colour.** In the engine's 3D drawing, the part that turns a voxel's value into
  a colour is a small piece of its own, written by the viewer for each channel. It is called
  once for every step and fetches the value itself. The new drawing calls the same piece and
  supplies the value from the block store, so contrast, colour and the controls in the panel
  work as before.
- **Putting tiles and channels together.** The engine already combines many separate draws into
  one picture in a way that does not depend on their order. For "Max" the tiles of one channel
  keep the brightest, and for "Blend" they add up with weights. The channels are then mixed by
  the engine as they are today. Today each draw is one chunk. In the new drawing each draw is
  one whole tile of one channel.
- **Fewer pixels while the view moves.** The engine already draws the 3D picture smaller during
  a move and enlarges it. The new drawing gets this without further work.
- **The value under the pointer and Auto contrast** do not come from the 3D drawing at all. They
  are read from the flat view's data, and stay as they are. What the new drawing has to provide
  is the position under the pointer, for the double-click, and the small histogram in the panel.

### What is new

**1. Blocks.** Every copy is thought of as a grid of blocks of 64 x 64 x 64 voxels. The
writer's chunks are a whole number of blocks at every copy: 16 blocks in a chunk of the full
image, 4 in the next copy, and exactly one from there on. So a block is always cut from a
single chunk.

**2. The block store.** One large picture in three dimensions on the graphics card, or a few
if one cannot be made large enough (step 0 finds out), divided into places of one block
each. Its size is the graphics card's share that the viewer
already works out (`memory.py`, or `gpu_memory_MB` in the configuration), less what the flat
view needs. One store is shared by all tiles and all channels, as in BigVolumeViewer, so that
the memory goes to whatever the view needs most and a hidden channel takes none. The values
are kept as the whole 16-bit numbers they are, and read as the nearest voxel, which is
exactly what the engine's 3D drawing does today. The first version should therefore look
very close to today's view wherever both show the same copy, and blocks need no extra voxels
round their edges. A block is sent to the graphics card straight from its chunk, without
being cut out first.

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
  the direction along the stack alone, so a block has two or four or eight finer blocks
  beneath it, and a voxel is not a cube. With voxels of 1 x 1 x 5 µm, the full image and the
  next two copies all have the same largest side, so a rule that looked only at the largest
  side could not tell them apart. The rule therefore looks at each direction of a voxel
  separately, as seen from the eye: a block is split when a direction that the finer copy
  would improve covers more pixels than the Detail slider asks for.
- Close to the limit a block stays split only if its finer blocks are already loaded, as in
  Kiln, so that the picture does not flicker while you move.
- The page applies the rule, because only the page knows which blocks are loaded, whether the
  store is full and which blocks are empty. It sends the worker a list of the chunks that are
  wanted, nearest to the eye first, and sends it again whenever the view changes. The viewer
  already has a piece that tells the worker what to load in this way.

**5. Coarsest first, and kept.** The coarsest copy of every tile is loaded when a dataset is
opened and is never thrown out. That is what makes "never a hole" true: there is always
something to fall back to. The writer's coarsest copy of a tile is tiny, about 40 voxels
across, so these copies are packed together in a small store of their own and do not take
places in the main one.

**6. Filling and throwing out.** When a wanted chunk has arrived, its wanted blocks are copied
into free slots of the store and written into the lookup table. When the store is full, the
block that has gone unused for longest makes room, and its entries fall back to the coarser
block behind it. Blocks used in the last moments are protected.

When the view needs more blocks than the store holds, throwing out is not enough: blocks
would push each other out for ever. Then everything in view is drawn a notch coarser until it
fits, with a margin so that it does not flip back and forth, and the 3D card says so.
BigVolumeViewer does this, and the survey found it to be the usual remedy.

(Changed after the first trial on a real graphics card, December 2026. Whole notches left the
store between a quarter and a half full, and the margin made the same view come out differently
depending on what was looked at before. Now the limit is found from the view alone each time it
changes, as a number and not in notches: the smallest one at which the blocks fit. The parts
away from the middle of the picture give way first, up to two copies, before the middle does.
`limitFor` in `blocks.js`, `chooseBlocks` in `blocks_geometry.js`.)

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
sight the drawing moves in steps. Whenever a step enters a new block, it looks that block up,
and from then on steps as far as that block's voxels are long. Each value goes through the
engine's piece for contrast and colour. An empty or missing block is crossed at once. This
is one simple loop, of the kind the viewer's 3D drawing already runs today, and it is how
Vitessce and BigVolumeViewer do it. The walk stops at the true end of the tile: the writer
fills up the last chunk by repeating the last plane, and those planes must not be counted.

**9. "Blend" that looks even across copies.** In "Blend" a coarse block walked in long steps
has to look as dense as a fine one beside it. This is not yet worked out, and a reviewer
showed why it is not simple. The engine today does not measure in lengths: it corrects by the
voxel size of whichever copy it draws, and it weighs every sample by a steep function of its
opacity. What has to be settled in step 4 is one length that everything is measured against,
with the weighing done before the length is applied, and the same rule for the growing tile
of a run, which stays on the engine's present drawing. The Gain slider may change its
meaning in the process. "Max" needs no such correction.

**10. Moving and still.** While the view moves, the Detail rule is relaxed, as the viewer
already does, the picture is drawn with fewer pixels, as the engine already does, and no new
blocks are asked for until the move ends, as in Kiln.

**11. Quick switching between the flat view and 3D.** One thing makes the click quick, and it
is cheap: the coarsest copies of all tiles are loaded when a dataset is opened, whichever
view is showing (point 5). The first 3D picture is then there at once, and it sharpens from
there.

A second thing could make it sharper sooner: filling the block store in the background while
you look at the flat view. Two reviewers found this harder than it sounds. In a flat layout
the engine has no 3D panel to load for, and its ready way of asking for chunks would push in
front of the flat view. It is therefore optional, tried in step 7 only if the simple version
feels slow, and the first thing to drop.

**12. A run that is being acquired.** During a run the viewer already shows two kinds of
tiles, and the new drawing treats them differently.

- **Tiles that are finished** are handed to the page when their stack is complete on disk, as
  today. They join the block store like any other tile, so they are drawn with the same
  quality during the run as after it.
- **The tile that is being acquired** is not read from disk. The viewer shows it from a small
  copy that it keeps in memory and fills plane by plane (`live.py`), at most 512 voxels across
  and 256 planes deep. It is small enough to need none of this, so it stays on the engine's
  present drawing. Both are combined in one picture by the engine, which a reviewer confirmed
  is possible. In "Max" the two will look alike. In "Blend" they will only when point 9 is
  settled.

Two things follow. The engine's present 3D drawing stays in the viewer for good, for the
growing tile. And a run has no overview to stand in for its tiles, so a zoomed-out view
during a run draws every finished tile separately.

### What a frame costs

The number of steps is about the same as today's view takes at the same Detail: roughly 800
steps for each doubling of distance at one pixel per voxel in a panel 1000 pixels high, half of
that at two pixels per voxel. What is new for each step is one look into the lookup table
whenever a new block is entered. What is saved is every empty block, and the fixed work for
every chunk. Whether this comes out faster or slower than today on the microscope computer is
not known, and step 0 measures the part that can be measured beforehand.

**Multiplied out, this is the plan's greatest risk.** Over four doublings of distance on a
panel of 1000 x 1000 pixels, one channel needs about 1.7 billion samples for a frame at two
pixels per voxel, and about 420 million at the coarser setting the viewer uses while the view
moves. Every channel that is shown adds its own walk. Six channels while moving need about
2.5 billion samples for a frame, so nearly 40 billion a second for 15 frames. The one
measurement we have from a card like ours (section 5) was 38 to 58 milliseconds for four
channels, which carried on gives 9 to 17 frames a second for six to eight. Whether the
microscope computer reaches that with our kind of drawing is what step 0 has to show.

**The number of tiles matters too.** Every tile of every channel is a draw of its own, and
the engine does a fixed amount of work for each: it prepares the draw, and when the view is
still it makes a second pass for the histogram and, in "Blend", a third for the pointer.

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
  engine. Kiln shows one image. With hundreds of tiles this is thousands of draws, which is
  one of the first risks in section 10.
- **Loading is the engine's.** The page decides which chunks are wanted, the engine fetches
  and unpacks them, and their blocks are sent to the graphics card from the chunk. Kiln cuts
  its blocks in its own background workers.
- **Nearest voxel first, smoothing later.** Kiln smooths between voxels and pays for it with
  extra voxels round every block. We start with what the engine does today.
- **A run that is being acquired.** Finished tiles join the store one by one, and the growing
  tile is drawn beside them. Kiln has nothing for this.

## 8. The steps

Each step ends in something that can be checked. The steps are small on purpose, in the way the
viewer was built so far: try it, measure it, and keep only what works.

**The engine's own 3D drawing stays in the viewer, behind a setting, until the new one has
passed the last step.** Every step below can then be compared with it side by side, and a
dataset that the new drawing handles badly can still be looked at.

The microscope computer comes into several steps. Tests in a container without a graphics card
can count blocks and compare pictures, but cannot tell whether anything is smooth.

### First: a look at real data, and your answers

- **Look side by side.** Open one of your own datasets in the 3D view of the Volume Viewer, and
  the same dataset in BigVolumeViewer. mesoSPIM can save a run as BigDataViewer HDF5, which
  Fiji opens directly. Open one tile in Kiln as well, in Edge or Chrome on the microscope
  computer; I prepare a small folder for that. In a trial here Kiln read the description and
  the coarsest copy of a tile from the microscope's writer correctly, but no picture could be
  made, and the tile was not packed into larger files as the writer does by default. So this
  is also the first real test of Kiln on our files.
- **Three things to watch for**, which the survey names as the known weak spots of the
  method: whether you see the change from one copy to the next in "Max"; whether small bright
  structures grow dimmer with distance; and whether the dark surroundings of the specimen
  take long to load although they are empty.
- **Say what bothers you most** in today's view. This is question 1 of section 11.
- **Say how large a tile is, how many tiles and how many channels at once** a real
  acquisition has. This is question 2 of section 11.

**This look comes before step 1, and it can change the order of the work.** If small bright
structures dim too much with distance in "Max", no drawing can repair that, because it comes
from the way the smaller copies are made. The cure is then in the writer, copies that keep
the brightest voxel, and it comes first. The look also tells us what to check first when the
new drawing shows its first picture, and whether the cut at the front and the way the view
turns (section 1) have to be added.

### Step 0. A probe on the microscope computer, and today's numbers

**The probe** is a small test page, opened in the mesoSPIM window on the microscope computer
and once more in Edge on the same computer, which stands for the newer window mesoSPIM will
get. It touches nothing in the viewer. It tries the hard parts of the design on made-up data,
before anything is built:

- A block store of the full size, in 16-bit whole numbers. How large may one picture in three
  dimensions be on this card and in this browser? If one cannot hold the whole store, the
  drawing has to choose among several at every step, and the probe measures what that costs.
- The walk of section 7, with three copies along one line of sight and a look into the lookup
  table at each new block. Does the old browser accept the program, and how long does it take
  to prepare it?
- Six channels at once, and then eight, each a walk of its own, on a panel of 1000 x 1000
  pixels.
- Fifty boxes and then three hundred, each drawn for six channels, to see what many tiles
  cost.
- Sending blocks to the graphics card while the view turns. How long does one block take,
  and does the picture stutter?

**The figure it has to reach** is proposed as 15 frames a second with six channels while the
view moves, at the Detail the viewer uses during a move. It is yours to set (section 11).

**A half-day trial inside the engine** belongs here too: loading a chunk without giving it a
picture of its own on the graphics card, including the case a reviewer found in which a chunk
that finished loading too late stays parked.

**Today's numbers**, taken with the viewer as it is, on six fixed views: a whole tile from
outside; the same tile zoomed in to a small structure near the front; the view from inside a
large specimen; an acquisition of many tiles from far away, from a middle distance and close
up. Counted in the tests: which copy is drawn, how many chunks are loaded and drawn, how much
memory is used. Taken on the microscope computer with a real dataset: frames per second while
turning, and seconds until the picture is sharp after a move.

**The pretend dataset** of one terabyte, shaped like one large specimen, is built here too
(section 4, point 6), with the numbers of tiles and channels you have given.

**What follows from the probe:**

- If it reaches the figure in today's window, the plan goes ahead as written.
- If it reaches the figure only in Edge, the new drawing waits for the newer window, and
  today's window keeps today's 3D view. Whether that is acceptable is question 4 of section
  11.
- If it does not reach the figure in Edge either, the route is in question before anything
  has been built. Fewer channels at once, a smaller panel or a coarser picture while moving
  may still make it acceptable, and we talk.

### Step 1. A trial: one tile, one channel, one copy, "Max"

The smallest thing that has every part in it, inside the engine: a block store, a lookup
table, and the walk, for a single tile of a single channel, with every block taken from the
same copy. Nothing is chosen and nothing is thrown out yet.

This step shows whether the design of section 7 fits the engine in practice: whether the
engine's own loading for 3D can be switched off for one tile and the page's list of wanted
chunks put in its place, and whether the engine's piece for contrast and colour can be used
by the new walk.

Check: a made-up volume whose right "Max" picture is known beforehand, a bright grid of
points in a dark box, is drawn and compared with that answer, within a stated tolerance. The
picture cannot be expected to match the engine's own drawing pixel for pixel, because the
engine takes its samples in other places along each line of sight. A real tile is then
compared with the engine's drawing by eye. On the microscope computer, the frame rate is
taken for this easy case and for a hard one: a store filled to its full size.

**This is the second gate, after the probe.** If the trial works and is not slower than
today's drawing, the rest is built. If it does not, the reasons are written down here and the
route is reconsidered.

### Step 2. Detail by distance, and never a hole

The rule that chooses blocks is switched on. The page applies it and sends the worker a list
of the chunks it wants. The coarsest copy is loaded first and kept. Finer blocks overwrite
coarser ones in the lookup table as they arrive.

Check: a picture in which every block is tinted by its copy, for the views of step 0. The fine
blocks must sit in front and the coarse ones behind, and this is looked at from the front,
from the side and from above, because our voxels are not cubes and the rule treats each
direction separately. A page test slows the loading down and
asserts that no region in view is ever empty, in the way the existing tests assert that no
plane is ever blank. On the microscope computer: you look at the change from one copy to the
next in "Max" on your own data (section 10, first risk). If the change shows as a line, the
cheapest cure is tried here: the distance at which the copy changes is shifted by a small
random amount for every pixel, so that the line becomes a soft band. Vitessce does this.

### Step 3. A store of fixed size

The store gets its fixed size from the graphics card's share. The longest unused block is
thrown out when it is full, and empty blocks are marked and skipped. When the view needs more
than the store holds, the parts away from the middle of the picture are drawn coarser, as much
as it takes to fit, and the 3D card says so. The share of the graphics card is divided here
between the flat view and the store.

The computer's own memory is settled here as well. A chunk of the full image is 8 MB and
holds 16 blocks, and the engine keeps the whole chunk even if two of its blocks are wanted.
For a full store that can be anything from 4 GB to more than 20 GB, against a limit of at
most 8,000 MB that the flat view shares. So a chunk is let go once its wanted blocks are on
the graphics card, and fetched again if they are needed later.

Check: on the pretend dataset of one terabyte, the zoomed-in view and the view from inside
stay within the store and within the computer's memory, the window stays alive however the
view is moved, and the count of blocks marked empty is written down. On a real dataset on
the microscope computer, the time spent loading blocks that turn out to be empty is taken.

### Step 4. "Blend"

"Blend" made even across copies, as point 9 of section 7 describes. The rule is worked out
here, on paper and on a test volume, before it is built. "Min" is not required and is left
out. If "Min" is chosen in the 3D card, the engine's own drawing shows it, as today.

Check: in "Blend", a test volume of even brightness looks even across a change of copy, and
the growing tile of the rehearsal looks as dense as the finished tiles beside it. You look at
"Blend" on your own data, old and new side by side, and say whether the new one is right.

### Step 5. Several tiles and several channels

One lookup table and one draw for each tile and channel, combined by the engine, all reading
from the one store. Tiles that overlap. The overview for many tiles, which must hand over to
the tiles as before.

Check: the existing page tests for tiles, channels and the overview pass with the new drawing.
On the pretend dataset, the view of many tiles from a middle distance is counted here and timed
on the microscope computer. Six channels are shown at once on the microscope computer, and
the frame rate and the sharpness that the store allows are written down.

### Step 6. The pointer, the double-click and Auto contrast

The double-click that gives mesoSPIM a position, and the small histogram in the panel, with
the new drawing. The value under the pointer and Auto contrast are read from the flat view's
data and need no change.

Check: the existing tests for these pass with the new drawing.

### Step 7. Quick switching between the flat view and 3D

The coarsest copies of all tiles are loaded when a dataset is opened, whichever view is
showing.

Check: on the microscope computer, the time from the click to the first 3D picture and to a
sharp one, with a dataset just opened and with one that has been looked at for a while. A
page test checks that the first 3D picture after a click is never empty.

Only if the time to a sharp picture is too long is the optional part tried: filling the store
in the background while the flat view is showing (section 7, point 11). Moving through the
flat view must then not become slower.

### Step 8. Time, and a run that is being acquired

Changing the time point keeps the picture of the old time point on screen until the coarsest
copy of the new one has arrived, and then refills the store. During a run, each tile joins
the store when its stack is complete, and the tile that is being acquired is drawn from its
small stand-in in memory by the engine's present drawing, in the same picture.

The viewer then reads full-size data from the disk the microscope is writing to, and uses
the graphics card, while the acquisition runs. Whether that may slow an acquisition has to be
measured before it is switched on by default (question 5 of section 11).

Check: the rehearsal (`demo --live`) with the new drawing: finished tiles look the same during
the run as after it, the growing tile shows as it does today, and nothing flickers when a
tile is handed over. The existing tests for a growing run and for a time lapse pass.

### Beside the steps: a small table from the writer

The survey's main advice is to use the fact that mesoSPIM writes its own files. The writer
can save, next to each image, a small table with the darkest and brightest value of every
block. A viewer that reads it knows which blocks are empty under the present contrast range
without loading them. The table is a few megabytes for a terabyte, and a program that does
not know it ignores it.

This does not depend on any other step and can be tried on its own. It matters more than it
may seem. The smaller copies are averages, so they cannot prove that the finer blocks beneath
them are empty, and without the table every dark chunk near the eye is loaded once, at 8 MB
each. Whether it is worth it is decided by the timing on real data in step 3. It needs your
word that the writer may be changed (question 7 of section 11), and data that is already
acquired would need a pass that works the table out afterwards.

### Step 9. The controls and what they say

- **Detail** keeps its meaning: pixels of the screen per voxel. It now holds everywhere in the
  view, not only at one point. Drawn from blocks, the volume starts at a voxel to a pixel (as
  sharp as the screen can show) and the slider ends there: it only limits the detail.
- The reading beside it shows the range that is drawn, for example "0.8 µm in front, 13 µm at
  the back", how full the store is, and whether a full store made the picture coarser.
- The setting that brings back the engine's own drawing.
- No other new control, unless the steps before show that one is needed.

### Step 10. The whole thing on the microscope computer

The rehearsal (`demo --live --window`) and a real large dataset, in the mesoSPIM window, on the
Windows computer with its own graphics card, in the page as it is built for the old browser,
and once more in the newer window when mesoSPIM has it.

### When it is good enough

The new drawing becomes the default if, on the views of step 0, measured on the microscope
computer with the channels you usually show at once (six is proposed):

- the front is drawn from the finest copy when zoomed in, within the store, on a real large
  dataset as on a small one;
- turning the specimen gives at least as many frames per second as step 0 measured for
  today's view, and never fewer than 15;
- after a move, the picture is sharp within 2 seconds when the data lies on a local disk;
- after a click from the flat view to 3D, the first picture is there within half a second and
  is sharp within 2 seconds;
- during a run, the finished tiles look as they do afterwards;
- eight channels can be shown at once, even if more slowly;
- the picture is never empty while it loads;
- the change from one copy to the next does not disturb you in "Max", and "Blend" is even
  across it;
- and you look at it and the complaint you named in the first look is gone.

The figures of 15 frames, half a second and 2 seconds are proposals. They are fixed, by you,
when step 0 has shown what today's view reaches.

The engine's own 3D drawing is not removed. It stays for the growing tile of a run, for
"Min", and behind a setting for any dataset the new drawing handles badly.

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

The first two are the most likely ways for this plan to fail. The probe of step 0 tests both
before anything is built.

- **The cost of a frame with six to eight channels.** Every channel shown is a walk of its
  own through 16-bit data. Section 7 multiplies it out: six channels while the view moves need
  about 2.5 billion samples for one frame on a panel of 1000 x 1000 pixels. The one published
  measurement on a card like ours, carried on from four channels to six and eight, gives 9 to
  17 frames a second, and it was made with the newer graphics interface, in a newer browser,
  and with the blocks already loaded. The remedies are a coarser picture while moving, a
  smaller panel, and hiding the channels that are not being looked at. If these are not
  enough, the requirement of many channels at once and the requirement of a smooth view
  cannot both be met on this card, and you would have to choose.
- **Hundreds of tiles times several channels is thousands of draws.** The engine draws each
  tile of each channel separately, and does a fixed amount of work for each: it prepares the
  drawing, and when the view is still it makes a second pass for the histogram and, in
  "Blend", a third for the pointer. With 300 tiles and 6 channels that is 1,800 draws in a
  frame. Seen from far away, the overview picture stands in for the tiles, but a run that is
  being acquired has no overview, so for a live view this is the normal case. The remedies
  are to skip the extra passes for tiles in the new drawing, to draw only the tiles in view,
  and, if that is not enough, to draw all tiles of a channel in one pass, which is a larger
  change to the engine.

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
- **Our voxels are not cubes.** A plane is often several times further from the next than a
  pixel is wide, and the writer's first smaller copies halve only the two directions of the
  camera image. The rule that chooses a copy therefore looks at each direction of a voxel
  separately (section 7, point 4). It has not been tried, and the view from the side is where
  it would go wrong. Step 2 checks it from three directions.
- **"Blend" is not yet defined across copies.** The engine's own "Blend" corrects by the
  voxel size of the one copy it draws. With several copies along one line of sight, and with
  the growing tile of a run on the engine's present drawing beside them, one rule has to hold
  for all. Step 4 works it out. The Gain slider may then mean something slightly different
  from today, and a picture set up in "Blend" before may look brighter or darker after.
- **Memory in the computer, not on the card.** A chunk of the full image is 8 MB and holds 16
  blocks, and the engine keeps all of it even if two blocks are wanted. For a full store that
  is between 4 GB and more than 20 GB, against the engine's limit for the computer's memory
  (an eighth of it, at most 8,000 MB), which the flat view shares. Step 3 lets a chunk go once
  its wanted blocks are on the graphics card. The price is that such a chunk is read from disk
  again when its other blocks are needed.
- **The viewer's share of the card needs a large computer.** The viewer limits the card's
  share to half of what it may use of the computer's memory, so the full 4,000 MB is only
  given on a computer with at least 64 GB. How much the microscope computer has is question 3
  of section 11.
- **Chunks that are held twice on the card.** A chunk that the flat view shows has its own
  picture on the graphics card, and its blocks may be in the store as well. The share has to
  be divided between the two, and how is settled in step 3.
- **Empty surroundings are loaded once.** The smaller copies are averages, so a dark coarse
  block does not prove that the finer blocks beneath it are dark. Without the table from the
  writer, every chunk near the eye is fetched once to find out. On a network drive that may
  be the longest wait in the whole view.
- **Reading during a run.** The viewer would read full-size data from the disk the microscope
  is writing to, and use the graphics card, while an acquisition runs. Whether that can slow
  an acquisition is not known, and it is measured in step 8 before it becomes the default.
- **Many channels and 16 bits together cost sharpness and speed.** Both are required. They
  share one store, so six channels are each about half as sharp, in each direction, as one
  alone, and every channel shown adds a walk to each frame. The remedies are a larger share
  for the viewer, and hiding the channels that are not being looked at. Step 5 measures it.
- **The first 3D picture after a click is coarse.** Quick switching rests on the coarsest
  copies, so the picture starts coarse and sharpens. Filling the store beforehand, while the
  flat view is showing, would shorten that, but the engine has no ready way to do it without
  pushing in front of the flat view. It is tried only if step 7 shows that it is needed.
- **Two ways of drawing stay, for good.** During a run the new drawing shows the finished
  tiles and the engine's present one shows the growing tile, in one picture. Where the two
  meet they must look alike in "Max" and in "Blend". Step 8 is for this, and until it is done
  the engine's own drawing is used during a run. Both drawings have to be tested and kept
  working from then on.
- **Edits to the engine have to be carried along.** Each edit is tied to a piece of the
  engine's text and fails loudly when the engine changes, as the existing ones do. This route
  adds more of them than anything before it, and more to carry when the engine is updated.
- **The complaint may be something else.** If what feels wrong is the cut at the front or the
  way the view turns (section 1), none of this helps with it, and it has to be added.
- **The estimates are rough.** The first look, step 0 and step 1 look like two to three
  weeks. The whole plan looks like three to six months of work with its tests. My first guess
  was two to three months; a reviewer put it at four to six and named what I had left out:
  about ten visits to the microscope computer, the testing of two drawings in two browsers
  and two projections, the table from the writer, and any reserve. All of these are guesses,
  and step 1 will tell more, because it touches every part once.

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
- **Sharpening over several frames**, as Kiln does, for a calmer picture. Drawing fewer
  pixels while the view moves is already in the engine.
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
  Which of the two is not settled. This plan is meant to work with either, and with today's
  window; whether today's window is fast enough is what the probe of step 0 finds out.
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

Both give the viewer a current browser. The route of this plan is meant to work without one, but
it gains from one: the walk is a long program for the graphics card, and a current browser runs
such programs more reliably than the one of 2020 in today's window. This is what each means for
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
2. **How large is a tile, how many tiles, and how many channels at once?** This decides how
   many separate draws a frame has, between roughly 170 and 1,800, and how the pretend
   dataset is shaped. For channels the plan assumes six as usual and up to eight; say if it
   should be more, because the memory for each channel shrinks as their number grows.
3. **How much memory does the microscope computer have?** The viewer's share of the graphics
   card depends on it (section 4).
4. **If today's mesoSPIM window cannot run the new drawing fast enough**, is it acceptable
   that it keeps today's 3D view until the newer window comes?
5. **May the viewer read full-size data and use the graphics card during a run**, if there is
   any chance that it slows the acquisition? Or should the live view stay with the coarse
   copies until that has been measured?
6. **What is the usual distance between planes, and from which side do you usually look?**
   The rule that chooses copies has to be right for voxels that are not cubes.
7. **May the writer be changed**, for the small table of empty blocks and perhaps for copies
   that keep the brightest voxel? And what about data that is already acquired?
8. **How many sessions at the microscope computer can you give?** The plan needs about ten.
9. **Which figures should be reached?** For the probe of step 0, 15 frames a second with six
   channels while the view moves is proposed. For "good enough", section 8 proposes 15 frames
   a second while turning, half a second to the first 3D picture after a click, and 2 seconds
   until sharp. They are yours to set.
10. **Does such data lie on a local disk or on a network drive** when it is looked at?
11. **Qt6 or pywebview**, and roughly when?
12. **Should "Blend" one day hide what lies behind?** Today, and after this plan, the front
    does not hide the back in either projection. For reference, what the three projections
    show:
    - *Max* shows, for every pixel, the brightest voxel that lies behind it. Fine bright
      structures stand out and nothing is ever hidden, but there is little sense of what is
      in front and what is behind. It is the maximum projection a microscopist knows.
    - *Blend* adds up every voxel behind a pixel, as strongly as the Gain slider says. Thick
      or dense regions then look heavier than thin ones, which gives more sense of a body,
      and a dim haze can wash the picture out.
    - *Min* shows the darkest voxel, for specimens that are dark on a bright ground.

    A view in which the front hides the back, like a solid object, is under "what comes
    later" in section 10. Kiln has one, and the first look lets you see it on your own data.

Questions 1 and 2 are part of the first look and come before step 1. Questions 3 and 4 are
needed to read the result of the probe in step 0. Questions 5 to 8 are needed by the step
they belong to, which is step 8, step 2, the table from the writer, and the planning of the
visits. The others do not hold anything up.

**Two judgments are also yours.** The reviewers advise that the first look should be a
condition for starting, and the plan now treats it so. And filling the store in the
background while the flat view shows is marked as optional; under "don't overfit" I would
leave it out until the simple version has been seen.

## 12. What was built, and what was found

This section was added after the plan, when a first version of the new drawing had been
built. In the window the new drawing is called **Blocks**, and today's drawing **Standard**.

### What there is now

The new drawing is a trial. It is off unless the configuration asks for it
(`volume_viewer = {'block_drawing': True}`), and today's drawing is untouched. When it is on,
the 3D card has a row **Drawing** to switch between the two on the same view, a line that
says what the store holds, and a row **Speed** with a button that measures both drawings.

Step by step, against section 8:

| Step | What the plan asked for | Where it stands |
| --- | --- | --- |
| 0 | A probe on the microscope computer, and today's numbers | Not done as written. Instead the viewer itself can measure both drawings (the **Measure** button), and a rehearsal runs the whole trial in the real window. The numbers have to come from the microscope computer. |
| 1 | One tile, one channel, one copy, "Max" | Built. A made-up tile whose every square has a known brightness is drawn as it is known to look. |
| 2 | Detail by distance, and never a hole | Built. Each part of a tile takes the copy that fits its distance; what has not arrived is drawn from the tile's small copy. |
| 3 | A store of fixed size | Built. The store is one 3D texture of a fixed size; the block not looked at for the longest time makes room; a full store draws the parts away from the middle of the picture coarser, as much as it takes to fit, and says so. |
| 4 | "Blend" | Built. Even across the border between a fine and a coarse part of a tile. |
| 5 | Several tiles and several channels | Built. All share one store. Tested with 16 tiles in two channels and a store of eight blocks, and tried with 144 tiles in two channels. |
| 6 | The pointer, the double-click and Auto contrast | Built. Pointing names the same place as in today's drawing, and the contrast panel gets its histogram from the blocks. |
| 7 | Quick switching between the flat view and 3D | Partly. The blocks are cut from the chunks the engine has already loaded for the flat view, and a tile asks for its small copy only when it is in the picture. How long the first picture takes on a large acquisition is not known. |
| 8 | Time, and a run that is being acquired | Built. Another time point replaces the picture without a dark moment. The tile that is being acquired stays with today's drawing while it grows; a finished tile changes over to blocks. |
| beside | A small table from the writer | Not built, and so far not needed. Python makes each tile's small copy on request from the coarsest copy on disk (`coarse.py`). |
| 9 | The controls and what they say | Built: the rows **Drawing** and **Speed**, and the line that says how full the store is. |
| 10 | The whole thing on the microscope computer | Still to do. |

The tests are in `mesoSPIM/test/mesospim_viewer/test_blocks.py`. Most of them draw a picture
in a browser without a graphics card and read the pixels back.

### What could be checked without the microscope, and what could not

Checked here:

- The picture is right: a made-up tile is drawn square by square as it is known to look, and
  four tiles in two channels look as today's drawing shows them, within a few per cent.
- The trial also runs in the window mesoSPIM uses. The Qt window with its old browser was
  installed on the development machine (it reports Chromium 87, where the Windows PC has 83),
  with drawing done in software. There the rehearsal of the block drawing passes every step: a
  tile from the microscope's own writer is drawn from blocks, the two drawings are 2 % apart in
  "Max" and in "Blend", and a run that is followed in 3D ends up drawn from blocks.

Not checked, because it needs a graphics card or real data:

- **Speed.** Nothing measured here says anything about it.
- **A real, large acquisition.** The largest thing drawn here was a few hundred megabytes.
- **Windows**, and the graphics card's own driver.

### What was found on the way

- **A coarse copy lies half a coarse voxel off.** The files give every copy of a tile the same
  position, and the microscope's writer does the same. A coarse copy is therefore drawn about
  half of one of its voxels away from the voxels it was averaged from. Today's drawing has
  the same shift. It is small, but it is why two pictures from different copies can never
  match exactly, and it could be put right in the writer.
- **The two drawings choose copies differently.** At the same **Detail**, today's drawing
  takes one copy for a whole tile. The block drawing asks, for each side of a voxel, how
  large it comes out on the screen, and is usually sharper across the picture. The two are
  therefore not pixel for pixel alike.
- **How finely a line of sight is walked matters more than expected.** Walking in steps of one
  voxel, the picture was 7 % from the engine's. With half a voxel it is 3.5 %, and with a
  quarter 2 %. A picture at rest is now walked in half-voxel steps, and a picture in motion in
  whole ones.
- **A specimen never seen in the flat view is dark in 3D**, in both drawings. The viewer
  measures the contrast on the flat view only. This is how it was before; it is noted here
  because it looks like a fault of the new drawing when it is met first.
- **The small copy of a tile takes Python 6 to 17 milliseconds**, on the test tiles. It is
  made from the coarsest copy on disk. The microscope's present writer goes on making copies
  until the camera image is about 16 pixels across, so for its tiles the coarsest copy is
  tiny and quick to read. The other side of that: a tile's small copy is then only about 16
  voxels across, which is a very coarse stand-in. It is on the screen only until finer blocks
  have arrived, and on a local disk that should be a fraction of a second. If the first
  picture looks too coarse for too long on real data, the small copy can be made from a
  larger copy instead, at the price of a little more reading for each tile.
- **Every tile in the picture needs a slot in the store.** With more tiles in view than
  slots, the rest are drawn today's way, and the card says how many. Small copies of tiles
  that have left the view make room for the ones that are in it. Seen from far away, the
  overview picture stands in for the tiles as it does today, and then nothing is drawn from
  blocks at all.
- **A first hint about speed, from drawing in software.** Without a graphics card the
  processor does the drawing, very slowly, so the numbers themselves mean little. Their
  ratio is still worth noting. With twelve small tiles in two channels, one picture at rest
  took the block drawing about 0.3 seconds and today's drawing about 0.6 seconds when the
  tiles were seen whole. Zoomed in on one of them it took the block drawing about 1.3 seconds
  and today's drawing about 25 seconds. The block drawing leaves out the tiles that are out
  of view; why today's drawing is that slow in this view was not looked into. A graphics card
  works differently from a processor, and the ratio there may be another.
- **The work the page does for each picture is small.** With 288 tiles and channels, choosing
  the blocks took a few milliseconds for a picture. The drawing itself could not be timed
  here.
- **A finished stack of a time lapse must not be held back.** Each tile of the library has a
  guard that keeps unfinished files from being read. The small copy first asked the guard
  about the whole tile and was refused for good; it now asks about the stack it wants.

### What differs from the plan

- **No probe page.** The plan wanted a test page on the microscope computer before anything
  was built, to see whether the speed with many channels is enough. You asked for everything
  to be built first and tried on the microscope afterwards, so the real drawing takes the
  place of the probe, and the measurement is built into the viewer.
- **Blocks are cut from the engine's chunks**, on the page, and not loaded by a loader of our
  own. The engine keeps reading every kind of store, limiting requests and forgetting old
  chunks, as section 7 wanted.
- **The small copy of a tile can be given up.** The plan held it for as long as the tile is
  shown. With hundreds of tiles that would fill the store with small copies alone, so a small
  copy is held only while its tile is in the picture.
- **The histogram is counted from the blocks in the store**, a sample of them, and not from a
  pass over the picture.

### Known limits of the trial

- After zooming out, the picture can be blurred for a moment while coarser blocks are loaded.
- "Min" stays with today's drawing.
- In "Blend", a tile left to today's drawing can differ in brightness from its neighbours
  drawn from blocks.
- The lookup tables take memory of their own, beside the store. For the largest tiles this
  has not been measured.
- Everything about speed.

### What comes next

A step in between was added on 2026-12-09, because a Windows computer is not at hand yet and a
Mac with a graphics card is. mesoSPIM is to move to Qt6, so the rehearsal was run in a Qt6
window (PyQt6-WebEngine 6.140, Chromium 140) on the same Linux machine: all nine steps and a
saved acquisition pass, with no change to the drawing. Before that only the Qt5 window had
been tried. `BLOCKS_CHECK_MAC.md` describes the try on the Mac. It gives the first numbers on
a real graphics card, and shows how the store behaves when the image is larger than the store.
It cannot show the Windows graphics path, which stays for the microscope computer.

The trial on the microscope computer. `BLOCKS_CHECK.md` in `mesoSPIM/test/mesospim_viewer`
lists what to bring and what to look at, and
`python -m mesoSPIM.test.mesospim_viewer.blocks_rehearsal --data <an acquisition>` does most of
the measuring by itself and writes a report. What comes back decides between three ways on:
the new drawing becomes the default, it is made quicker first, or the alternative of section
9 is taken up again. The questions of section 11 are still open.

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
- The Residency Octree paper, read for its design and its measurements on a GTX 1080; the
  program was not tried
  (<https://vcg.seas.harvard.edu/publications/20231023-residency-octree>).
- The second review, by three independent readers, with what each verified in the code:
  [`volume-viewer-3d-plan-review-2.md`](volume-viewer-3d-plan-review-2.md).
