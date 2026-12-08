# How others show volumes that are larger than memory: a survey of ideas

Written on 2026-12-08, for the plan in [`volume-viewer-3d-plan.md`](volume-viewer-3d-plan.md).
Nothing in this file is built.

A note on when this was written. During the survey the plan had another viewer, Kiln, in the
3D panel beside Neuroglancer. The plan has since gone back to building the method inside
Neuroglancer. The lines "Where we stand" below were rewritten for that: each says what Kiln
and BigVolumeViewer do, and what the plan does with the idea. The section "What this changes
in the plan", near the end, gathers it.

It was written by Claude, an AI assistant, for the developer of this fork of mesoSPIM. "I" is
the assistant and "you" is the developer.

The question behind it came from you: before we build or adopt anything, which ideas have
others already worked out for showing a volume that does not fit into memory? We are happy to
write our own code, but not to find out again what is already known.

The words *engine*, *copy*, *chunk*, *block*, *block store*, *lookup table* and *line of sight*
mean the same as in the plan. One more is used here: the **working set** is the set of blocks
that the present view needs. The whole art of this field is to keep the working set small and
to have it on the graphics card in time.

## How this survey was made, and how far to trust it

Three readers were sent out at the same time: one for the research literature, one for
open-source viewers whose code can be read, and one for commercial programs and for other
fields with the same problem, such as map viewers and game engines. I read BigVolumeViewer and
Kiln again myself, and afterwards the most important papers.

Not everything could be read in the original. Each statement below therefore carries one of
three marks:

- **[read]** means the paper, the document or the code itself was read.
- **[summary]** means it comes from the summary of a web search and the original was not
  opened. Such a statement may be right, but treat it as a pointer, not as a fact.
- **[ours]** means it is our own reasoning and nobody else's finding.

What was read in the original: the code of BigVolumeViewer and Kiln; the code of about twenty
other open-source viewers, listed in the section on them below; the code of Cesium, Potree,
OpenSeadragon, deck.gl and Neuroglancer for how they order their loading; the description of
the Imaris file format and the code of its writer; and these papers: the survey of the field
by Beyer, Hadwiger and Pfister (2015), the "petascale" paper of Hadwiger and others (2012),
GigaVoxels (2009), Residency Octree (2023) and Palace (2025). The statements about commercial
programs other than Imaris, and about game engines, are almost all **[summary]**.

## What the field agrees on

The survey paper and every later paper that was read describe the same base, and it is the one
BigVolumeViewer and Kiln use **[read]**:

- The volume is cut into small blocks of equal size, and it is stored in several copies of
  decreasing sharpness.
- A block store of fixed size on the graphics card holds the working set, and a lookup table
  says where each block is.
- Each line of sight is walked once, and what is not loaded yet is drawn from a coarser copy.
- **The work should depend on the screen, not on the dataset.** A method counts as able to
  grow if the working set depends only on the size of the picture and on what is visible. This
  is the same point as "the cost of a frame must not depend on the number of blocks" in
  section 4 of the plan.
- **Small blocks for drawing, larger pieces for the disk.** Drawing likes blocks of 32 or 64
  voxels along a side, because small blocks waste less of the store on things that are not
  seen. Disks and networks like larger pieces. The microscope's writer already saves its
  chunks as whole multiples of 64, which fits.

So neither Kiln nor BigVolumeViewer is doing something unusual. They are careful versions of
what the field settled on about ten years ago.

**The most useful single finding is a third viewer of this kind.** The Vitessce project, a
viewer for tissue data that runs in the web browser, has an "accelerated 3D view" built on
exactly this base **[read]**. It is described in the section on open-source viewers below. It
matters for the plan because it is written for the older graphics interface, WebGL 2, which
Neuroglancer uses and which the plan's own drawing will use.

One number from the literature is useful for us. The Residency Octree paper measured this
method in a web browser, with WebGPU, on a GeForce GTX 1080, which is the smaller sister of
the card in the microscope computer. A 16-bit volume of 13 GB took 14 milliseconds for a
frame with one channel and 38 to 58 with four, and the working set was a few hundred megabytes
**[read]**. Their largest dataset was 149 GB. Nobody in the papers that were read reports a
terabyte in a browser.

## The ideas beyond the base

They are grouped by the problem they solve. For each one the last line says where we stand:
whether Kiln or BigVolumeViewer already has it, and what we would do.

### 1. Deciding which blocks to load

**Ask the drawing itself which blocks it reached.** While the picture is drawn, each line of
sight notes which blocks it passed through, and only those are loaded. Blocks hidden behind
something solid are then never fetched. The survey calls this the most important step of the
last fifteen years **[read]**.
*Where we stand:* Kiln has it, and so do Vitessce, Tuvok and Voreen **[read]**.
BigVolumeViewer works the blocks out from the shape of the view instead, and so does the
plan. In "Max" nothing hides anything, so the gain is smaller there than in a view where the
front hides the back **[ours]**. The plan keeps it under "what comes later".

**A loading order made of several things at once.** Mature map viewers do not load "nearest
first" only. Cesium ranks by distance, by how close a piece is to the middle of the screen, by
how deep it is in the levels, and by whether it is needed for a first rough picture **[read]**.
OpenSeadragon and deck.gl load the middle of the screen first **[read]**.
Vitessce counts how many lines of sight asked for a block and weighs that by closeness to the
middle **[read]**. A planning library called lodstone recommends, for fluorescence, to load
from the middle of the depth outwards and not from the front, because nothing in such a
specimen hides what lies behind **[read]**.
*Where we stand:* Kiln orders by distance and has a careful order for the very first picture
**[read]**. BigVolumeViewer has a note in its code that an order is still to be done **[read]**.
The plan loads the coarsest copies first and then the nearest blocks.
Middle-of-the-screen-first would be a small addition, and is under "what comes later".

**Sharp in the middle first.** Cesium asks for less sharpness near the edge of the screen until
the middle is done **[read]**. *Where we stand:* neither Kiln nor BigVolumeViewer has it, and
the plan does not either. It is cheap, and it suits a microscope user who looks at the middle
of the picture.

**A complete medium picture before the final one.** Cesium first loads what a screen of a third
the height would need, and only then the rest **[read]**. This sits between "the coarsest copy
first" and "everything". *Where we stand:* neither has it, and the plan does not either. It is
worth trying if the wait between the coarse picture and the sharp one feels long.

**Do not ask for what will be stale, and cancel what is.** Requests are held back while the
view moves, start a fraction of a second after it stops, and are cancelled when their block is
no longer wanted **[read]** for Cesium and deck.gl.
*Where we stand:* Kiln does all three **[read]**. The plan makes no new requests during a
move, and its list of wanted chunks replaces the one before, so what is no longer wanted is
dropped.

**Go straight to the wanted copy.** When you zoom in deeply, the intermediate copies are
skipped, and the coarse copy stays as the stand-in **[read]** for Cesium.
*Where we stand:* Kiln's rule already asks for the wanted copy directly **[read]**, and the
plan's rule does the same.

### 2. What to do when the store is full

This is where the two viewers we know differ most, and where the wider field has a clear
opinion.

**Make everything a notch coarser until it fits.** When the working set is larger than the
store, the viewer raises the level of everything by a step and tries again, instead of loading
and throwing out in turns. Game engines do this for their textures **[summary]**, and
BigVolumeViewer does it for volumes: the volume that needs the most blocks is made one copy
coarser, again and again, until all fits **[read]**. A report from a game engine warns that
the step up and down can flip back and forth at the edge, so it needs a margin **[summary]**.

**Throw out by importance, not only by age.** A new block may push out a loaded one only if it
ranks higher. This stops two groups of blocks from pushing each other out for ever
**[read]** for Cesium's volume code and for Neuroglancer.

*Where we stand:* Kiln throws out the block unused for longest and protects the newest
**[read]**, and with its limit of 1,000 blocks for a channel a full store would be the normal
case on our data. The plan takes BigVolumeViewer's remedy: when the view needs more than the
store holds, everything is drawn a notch coarser until it fits, with a margin against
flipping back and forth (section 7, point 6, and step 3).

### 3. Hiding the change from one copy to the next

Everybody has this problem. Kiln lists it among its known problems, and the literature calls it
unsolved in general **[read]**. Five partial cures exist.

**Mix two copies instead of switching.** Each point is drawn as a mixture of the two nearest
copies, sliding from one to the other with distance. GigaVoxels and the petascale paper do
this **[read]**, Cesium's volume code does it **[read]**, and Imaris is said to do it since
version 9.5 **[summary]**. The price is two readings for every step in the zone of change, and
both copies in the store.

**Let new blocks fade in** over a few frames instead of appearing at once **[summary]**. Cheap.
Kiln has an experimental setting of this kind **[read]**.

**Never let neighbours differ by more than one copy** **[summary]**.

**Blur the border between two copies with a little randomness.** Vitessce shifts the distance
at which the copy changes by a small random amount for every pixel, so the border is a soft
band of fine grain instead of a line **[read]**. This costs nothing.

**Keep the old blocks on screen until the new ones are complete.** A design note of the NiiVue
project replaces a region only when all its finer blocks have arrived, so that a region never
shows a patchwork of two copies **[read]**.

*Where we stand:* neither Kiln nor BigVolumeViewer mixes copies. Whether the change disturbs
you is a question for the first look. If it does, the plan first tries the soft band, which
costs nothing (step 2). Mixing two copies is the fuller cure, and is under "what comes
later".

### 4. "Max" and copies made by averaging

The plan already names this risk: the writer makes each smaller copy by averaging, so a small
bright structure loses brightness with every copy, and "Max" shows it. The survey paper does
not mention maximum projection at all **[read]**, which says something about how little
attention it got. Two ideas were found.

**Smaller copies that keep the brightest voxel.** A second set of copies is made in which each
voxel is the brightest of the voxels it stands for, not their average. A coarse "Max" picture
is then never dimmer than the sharp one, and a coarse value is an upper limit for everything
beneath it **[summary]** (Roerdink 2003). Structures look a little fatter in such copies
**[ours]**.

**The brightest value of every block, kept in a small table.** With it the viewer can skip a
block that cannot contain anything brighter than what the line of sight has already found, and
skip every block that lies below the dark end of the contrast range **[summary]** for the
principle. For a terabyte the table is about four megabytes **[ours]**.

**Refining "Max" costs almost nothing if the picture remembers.** Voreen keeps, for every
pixel, the brightest value found so far, and for every block a mark that it has been counted.
When a finer block arrives, only that block is walked again **[read]**. Tuvok has a related
trick for all projections: each line of sight remembers where it first had to make do with a
coarse block, and the next pass starts there **[read]**. Both must start again whenever the
view moves.

*Where we stand:* Vitessce and Tuvok keep the darkest and brightest value of every block in
their lookup table **[read]**, though they work it out after loading. Nobody we looked at keeps
copies with the brightest voxel for microscopy. This is the one place where
we are better off than other viewers, because **mesoSPIM writes its own files**. Section
"What we can do on the writing side" below takes it up.

### 5. Empty space

**Know that a block is empty before asking for it.** Kiln's own file format carries a table of
statistics for every block, and with OME-Zarr it learns that a block is empty only after
loading it once **[read]**. Other formats carry this knowledge in the file: Zarr version 3 can
pack many chunks into one file with an index that marks the missing ones, and the map format
3D Tiles has a list of which pieces exist **[read]**.

**"Empty" should follow the contrast range.** The petascale paper and Residency Octree keep
the smallest and largest value for every region, and treat a region as empty when the present
contrast setting maps all of it to nothing **[read]**. Kiln uses a fixed limit of 100 out of
65,535, or the start of the contrast range saved in the file **[read]**. A camera's dark
background sits at about that value, so on our data much of the dark surroundings may count as
"not empty" **[ours]**, not checked on a real tile.

**A region of one value is as good as empty.** Palace stores a block whose voxels are all the
same as a single number, and Vitessce and Voreen do the same **[read]**. Voreen also keeps the
average of every region and shows that when nothing better has loaded, so there is never a
black hole **[read]**.

**More elaborate methods exist** (SparseLeap, distance maps). They have to be rebuilt whenever
the contrast changes, and one recent paper found that skipping empty blocks gained little once
loading is the slow part **[summary]**. Not for now.

*Where we stand:* the table of the brightest value per block from point 4 solves this as well.

### 6. Keeping every frame on time

**A fixed time for each frame.** BigVolumeViewer draws only some of the pixels in a pass,
stops when 30 milliseconds are used up, fills the gaps from their neighbours and finishes over
the next frames **[read]**. The frame rate then does not depend on the graphics card.

**Fewer pixels while moving**, and a calmer picture built up over many frames when still. Kiln
does both **[read]**. For "Max", taking the brightest value over several slightly shifted
frames gives the right picture in the end, where averaging them would not **[ours]**.

**A limit on the work for one frame.** Potree sends at most two pieces to the graphics card in
a frame **[read]**. Sending a block briefly holds up the page with the older interface, less
so with WebGPU.

**A picture for the record.** arivis has a slower export that draws at full sharpness
**[summary]**. For "Max", an exact full-sharpness still can be built by filling the store
several times over and keeping the brightest value **[ours]**. This would give a figure for a
paper from a dataset of any size.

**Let the measured frame rate set the quality.** Vitessce makes its steps coarser when the
frame rate falls below 50, coarsest below 30, and finer again in small steps once the view is
still **[read]**. VVDViewer shortens its time for a frame as the mouse moves faster, and Voreen
limits how much it sends to the graphics card in one frame, in megabytes and in milliseconds
**[read]**. The quality then follows the graphics card that is really there, not a setting.

*Where we stand:* Kiln draws fewer pixels while moving and builds a calmer picture when
still. Neuroglancer already draws fewer pixels while the view moves, so the plan's drawing
gets that without extra work (section 7, point 10). A fixed time for each frame, and quality
that follows the measured frame rate, are under "what comes later", for the case that the
frame rate on the microscope computer is uneven.

### 7. Many channels, and time

**Residency Octree** was made for tissue with up to sixty channels. It keeps one store for all
channels, lets each channel sit at its own sharpness, and lets the user say which channels
matter most **[read]**. Its own stated limit is memory that grows with the number of channels
**[read]**. It needs WebGPU and reads OME-Zarr. I did not find its code published.

**Time.** Cesium ranks time points by how close they are to the present one, and game engines
load the next frames of a volume ahead **[read]** and **[summary]**. Kiln shows one time point
and loads nothing ahead **[read]**.

*Where we stand:* four channels at once is Kiln's limit. More than four are required of us,
and the plan follows this paper in using one store for all channels. The paper's own timings
are also the plan's warning: 14 milliseconds for a frame with one channel grew to between 38
and 58 with four, on a card like ours.

### 8. Many volumes at once

BigVolumeViewer shows many volumes together, each with its own lookup table and all sharing
one store **[read]**. That is exactly an acquisition of many tiles, and it is the arrangement
the plan takes. Kiln shows one volume, so with Kiln the tiles would first have to be
presented as one. No other viewer in this survey was found to draw many tiles at once in
this way.

## What commercial programs say about themselves

Only Imaris documents its method openly. For the others this is what their public pages say,
and most of it is **[summary]**.

| Program | What is documented | What is not |
|---|---|---|
| Imaris | The file format and its writer are open **[read]**: copies by averaging, blocks of about one megabyte, an axis is halved only when it is not already thin, a brightness histogram for each copy, channel and time point. The file format's own description shows blocks of mixed sharpness chosen by the view **[read]**. | The rule for choosing sharpness, and the sizes of its stores. |
| arivis (ZEISS) | The whole volume is thinned until it fits the graphics card, the 3D view works in 8 bits, a slider sets the memory used, and a slow export draws at full sharpness **[summary]**. | Nothing says that the 3D view chooses sharpness region by region. |
| Amira and Avizo | A tree of copies, loading on demand, separate budgets for the computer and the graphics card, loading only when the user is still **[summary]**. | The user guide was not read. |
| syGlass | A tree of blocks, drawn block by block from front to back, tested up to 16 TB by its own account **[summary]**. | The file format. |
| NVIDIA IndeX | Spreads the volume over many graphics cards **[summary]**. | Not a method for one computer. |
| Aivia, NIS-Elements, LAS X, Dragonfly, VGSTUDIO | Nothing useful was found. | |

Two things stand out. Imaris writes files in which the pieces on disk are the pieces it draws,
and its documents say plainly that it does not adapt to other layouts **[read]**. And arivis
draws in 8 bits, which halves the memory for the same sharpness.

## Open-source viewers

The code of about twenty viewers was read for this, without running any of them. The first
finding is how few really show a volume larger than memory in 3D.

### Those that do

**Vitessce, the "accelerated 3D view"** (in active development; its licence, MIT, allows use
and change with credit). I checked the main points of this one myself.

- It runs in the web browser on the older graphics interface, WebGL 2, with the three.js
  library **[read]**.
- Blocks of 32 voxels along a side, a block store of 16,384 blocks (about half a gigabyte),
  and a lookup table whose every entry also holds the darkest and brightest value of its
  block **[read]**.
- It asks the drawing which blocks were reached, loads an overview first, and cancels what is
  no longer asked for **[read]**.
- It offers a maximum projection, a minimum projection and a view in which the front hides the
  back, for up to seven channels **[read]**.
- It reads OME-Zarr **[read]**.
- Its camera can be kept in step with a Neuroglancer view shown beside it, by the project's
  own list of changes **[read]**. That is the arrangement of the plan's alternative: another
  viewer as the 3D panel beside Neuroglancer (section 9 of the plan).
- **Its limits for us:** the block store is 8-bit. 16-bit data is squeezed into 8 bits using a
  range taken from the overview **[read]**, so a contrast range chosen later in the viewer
  works on 256 steps and not on 65,536. Copies larger than 16,384 x 16,384 x 4,096 voxels are
  not loaded **[read]**. It is built as a part of Vitessce's own page framework, so taking it
  out for use in ours is more work than with Kiln, which was made to be built in **[ours]**.

**Tuvok, the core of ImageVis3D** (last changed in 2017), is the fullest example of the
research method in open code: the drawing reports missing blocks, and several passes follow
one another until nothing is missing **[read]**. It is a desktop program.

**Voreen** has a 3D view over a tree of blocks with a store of 512 MB, 16-bit blocks, and the
refinement for "Max" described in point 4 **[read]**. Desktop.

**VVDViewer and FluoRender**, both made for fluorescence microscopy, keep one copy for the
whole view and draw as many blocks as fit into a time budget, carrying on in the next frame
**[read]**. Desktop.

**Vaa3D TeraFly** takes a different road, the one of map programs: it shows one small volume
of 256 voxels along a side, and zooming in on a region opens the next sharper copy around it,
first as an enlarged preview and then for real **[read]**. This is simple and works on
terabytes, but the picture is never sharp near and coarse far at once.

**Planning only.** lodstone, which grew out of trials for the napari viewer, and design notes
in the NiiVue project describe the same method and add rules of their own, quoted in the
sections above. Neither draws a picture this way yet **[read]**.

### Those that do not

These show one copy for the whole view, and it has to fit **[read]** for each:

- **napari** shows the coarsest copy in 3D, or one that the user fixes.
- **Vol-E of the Allen Institute** takes the sharpest copy that fits, or a sharper one for a
  smaller region that the user sets.
- **Viv and Avivator** let the user pick a copy.
- **itk-vtk-viewer** loads sharper copies until the frame rate drops, then steps back.
- **Drishti** thins the data until it fits.

**Neuroglancer** itself has not changed in this respect: its development version still draws
the whole 3D view from one copy **[read]**. There is an open request for detail by region in
its issue list, with a description of a private trial of it **[summary]**. I could not open
the page, and the code of that trial is not public.

**The Residency Octree paper's own program** was not found as open code. Vitessce's view looks
like a relative of it **[ours]**.

## What we can do on the writing side

This is the main thing the survey adds to the plan. Other viewers have to take files as they
come. mesoSPIM writes its own, so some of the hardest problems can be made easy before the
data ever reaches a viewer. All three ideas below help whichever program draws the picture.

1. **A small table with the darkest and brightest value of every block**, written by the
   writer next to the image. It answers three questions at once: which blocks are empty under
   the present contrast range, which blocks a "Max" line of sight can skip, and what the
   contrast range of the whole image is. It costs a few megabytes for a terabyte and almost no
   time while writing. OME-Zarr has no place for it, so it would be an extra file of ours, and
   a viewer that does not know it simply ignores it.
2. **Smaller copies that keep the brightest voxel**, beside the averaged ones, for "Max". With
   the writer's present layout they would add about a third to the size on disk **[ours]**. This
   is only worth doing if the first look shows that the dimming of small bright structures
   disturbs you.
3. **Pieces on disk that match the blocks that are drawn.** The writer's chunks are 256 x 256
   voxels across and 64 planes deep, so one chunk holds 16 blocks, and all of it is loaded
   even when two blocks are wanted. Whether that matters is measured in step 3 of
   the plan. Nothing in the files has to change for the plan to work.

A fourth idea, an **8-bit copy for display**, would halve the memory, so that twice as many
blocks fit on the same graphics card. It is set aside for now, because the contrast range could
then no longer be changed freely in the viewer.

## What this changes in the plan

The survey was written while the plan had another viewer, Kiln, in the 3D panel beside
Neuroglancer. After it, four requirements were named: 16-bit values, more than four channels
at once, quick switching between the flat view and 3D, and a 3D view that is good during a
run. The plan then went back to building the method inside Neuroglancer. The second review
found that two reasons carry that choice: Kiln cannot run in today's mesoSPIM window, and
many tiles are what Kiln lacks. The survey serves the route as follows.

- **It confirms the method.** What the plan builds is what the field settled on. It has been
  measured in a browser on a graphics card like ours, though with the newer graphics
  interface, and the measurement is fast for one channel and slow for four.
- **It gives us something to read while we write.** Vitessce's accelerated 3D view is this
  method written for WebGL 2, the graphics interface Neuroglancer uses, under a licence that
  allows reuse. Kiln and BigVolumeViewer are the other two.
- **It says why neither existing web viewer can simply be put beside Neuroglancer:**

| | Kiln | Vitessce's accelerated 3D view |
|---|---|---|
| Graphics interface | WebGPU, the newer one | WebGL 2, the older one |
| Values | 16-bit | 8-bit, squeezed from 16 |
| Channels at once | 4 | 7 |
| Maximum projection | yes | yes |
| Minimum projection | no | yes |
| Front hides the back | yes | yes |
| Empty blocks | fixed limit | from the darkest and brightest value of each block |
| Many tiles at once | no | not found |
| A run that is being acquired | no | not found |
| Made to be built into another page | yes | no, it is a part of Vitessce |

- **It adds ideas to the design**, which the plan now carries: one store shared by all tiles
  and channels; making everything a notch coarser when the store is too small; a soft band in
  place of a line where the copy changes; and the table from the writer.
- **It names three weak spots to watch for** in the first look and in the steps: the change
  from one copy to the next in "Max", small bright structures that dim with distance, and
  what happens when the store is full.
- **It fills "what comes later"**: mixing two copies, a fixed time for each frame, the middle
  of the screen first, copies that keep the brightest voxel, and a full-sharpness still.

And these are consciously left out, because they solve problems we do not have at one
terabyte: lookup tables in several layers (needed from about a thousand times our size),
the elaborate methods for skipping empty space, volumes kept compressed on the graphics card,
and volumes stored as a trained network.

## What was not read

- The papers by Fogal and others (2013) on block sizes, by Gobbetti and others (2008), by
  Roerdink (2003) on copies that keep the brightest voxel, and SparseLeap (2018) are cited
  from summaries.
- The documents of arivis, Amira, syGlass and NVIDIA IndeX, and the talks from game studios,
  could not be opened.
- The open request in Neuroglancer's issue list (number 1134) could not be opened.
- 3D Slicer was skipped. For webknossos, Agave, ndv and pygfx only a search of the code was
  made, and it found no drawing of this kind.
- No program in this survey was run.

## Sources

Papers read in their own text:

- Beyer, Hadwiger, Pfister, "State-of-the-Art in GPU-Based Large-Scale Volume Visualization",
  2015: <https://johanna-b.github.io/files/documents/STAR_CGF_GPULargeScaleVolVis.pdf>
- Hadwiger, Beyer, Jeong, Pfister, "Interactive Volume Exploration of Petascale Microscopy Data
  Streams Using a Visualization-Driven Virtual Memory Approach", 2012:
  <https://johanna-b.github.io/files/documents/petascale_volume_rendering_vis2012.pdf>
- Crassin, Neyret, Lefebvre, Eisemann, "GigaVoxels", 2009:
  <https://maverick.inria.fr/Publications/2009/CNLE09/CNLE09.pdf>
- Herzberger and others, "Residency Octree: A Hybrid Approach for Scalable Web-Based
  Multi-Volume Rendering", 2023: <https://arxiv.org/pdf/2309.04393>
- Drees and Risse, "Palace", 2025: <https://arxiv.org/pdf/2509.26213>

Code and documents read:

- BigVolumeViewer at commit `ea965b8` (`render/VolumeRenderer.java`, `cache/TextureCache.java`)
  and Kiln at commit `03dc8d9` (`docs/architecture/streaming.md`,
  `docs/rendering/resolution-taa.md`, `docs/reference/issues.md`, `src/engine.ts`).
- Vitessce at commit `fdcff4b` (<https://github.com/vitessce/vitessce>), the folder
  `packages/view-types/spatial-accelerated/src`: `VolumeDataManager.js`,
  `shaders/VolumeFragmentShader.js`, `VolumeView.js`, and the project's `CHANGELOG.md`.
- Tuvok (`Renderer/GL/GLVolumePool.cpp`, `GLGridLeaper.cpp`), Voreen
  (`modules/opencl/processors/singleoctreeraycastercl.cpp`, `cl/octree_mip.cl`), VVDViewer and
  FluoRender (`FLIVR/TextureRenderer.cpp`), Vaa3D TeraFly (`terafly/src/control/CViewer.cpp`),
  lodstone (`src/lodstone/planner.py`), NiiVue (`notes/budget-plans.md`), napari, Vol-E, Viv,
  itk-vtk-viewer, Drishti, scenery and Livre.
- Cesium (`VoxelTraversal.js`, `Cesium3DTile.js`, `Cesium3DTileset.js`), Potree, OpenSeadragon,
  deck.gl and Neuroglancer, for the order of loading and for throwing out.
- The Imaris file format description and the code of ImarisWriter
  (<https://github.com/imaris/ImarisWriter>).
- The specifications of 3D Tiles and of sharding in Zarr version 3.

Named from summaries only: Fogal, Schiewe, Krüger (2013); Gobbetti, Marton, Iglesias Guitián
(2008); Roerdink (2003); Hadwiger and others, SparseLeap (2018); Usher and Pascucci (2020);
the public pages of arivis, Amira and Avizo, syGlass and NVIDIA IndeX.
