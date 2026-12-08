# The plan for a better 3D view: a second review, by three independent readers

Written on 2026-12-08. It reviews [`volume-viewer-3d-plan.md`](volume-viewer-3d-plan.md) as it
stood at commit `7883320`, the version that builds the new 3D drawing inside Neuroglancer.

**Who wrote what.** The plan was drafted by Claude, an AI assistant, in conversation with the
developer of this fork of mesoSPIM. The first review
([`volume-viewer-3d-plan-review.md`](volume-viewer-3d-plan-review.md)) was written by the same
assistant, and it said of itself that it was not an independent read. This second review was
made differently: three separate instances of the assistant were each given the plan and the
code, without the author's reasoning, and each was asked a different question. They could not
see each other's work. This file is the author's summary of their three reports. Where a
reviewer verified a point in the code, it says so; where I checked the point again myself, it
says that too.

The words *engine*, *copy*, *chunk*, *block*, *block store* and *lookup table* mean the same as
in the plan.

## The three questions

1. **Does the design fit the engine's real code?** This reviewer read Neuroglancer 2.41.2 as
   it is installed in the viewer, the viewer's own edits to it, and the three other viewers
   that use the same method.
2. **Do the requirements, the sums and the order of the steps hold, and is the choice of route
   fair to the alternative?** This reviewer read the plan, the survey, the writer's code, Kiln
   and the research papers.
3. **Can the intended reader follow it, and do the four files still agree after a day of
   rewrites?**

## The verdict in short

- **The route is right**, in the judgment of both reviewers who looked at it, but **for a
  narrower reason than the plan gave**. The plan said the four new requirements decide it.
  They do not: 16 bits is a tie with Kiln, and sharing chunks between the flat view and 3D
  saves less than the plan claimed. What does decide it is that Kiln cannot run in today's
  mesoSPIM window at all, and that many tiles, the hard part of our data, is exactly what
  Kiln lacks.
- **The design had several details wrong or too simple.** None of them breaks the route. All
  are corrected in the plan now.
- **The gates were too weak.** As written, the steps would not have caught the most likely
  failure early. That is corrected too.
- **The most likely way for this to fail** is the cost of a frame when six to eight channels
  of 16-bit data are shown at once. The plan now says so and tests it first.

## What was found, and what was done about it

### 1. The first trial could not have passed, and tested the easy case

*Found by two reviewers independently, in the engine's code.*

The plan's first trial drew one tile from one copy and asked for the same picture as the
engine's own drawing, pixel for pixel, "because both read the nearest voxel". That does not
follow. The engine takes its samples at even distances across the whole depth of the view,
and at the edge of every chunk it reads a voxel slightly off the line of sight. A walk that
steps voxel by voxel samples in other places, so the two pictures differ a little everywhere.

The trial was also the case in which today's drawing is at its best: one small tile, one
channel. It exercised nothing that is new and hard.

*Done:* the trial now compares against a made-up volume whose right answer is known, within a
stated tolerance. The hard parts are moved forward into the probe of step 0: a block store of
full size, sending blocks to the graphics card while the view turns, three copies along one
line of sight, and six channels at once, with a figure it has to reach.

### 2. The cost of a frame with many channels was never multiplied out

*Found by the second reviewer, by arithmetic from the plan's own numbers.*

One channel, over four doublings of distance on a panel of 1000 x 1000 pixels, needs about
1.7 billion samples for each frame at the usual setting, and about 420 million at the coarser
setting the viewer uses while the view moves. Six channels while moving need about 2.5 billion
samples for a frame, so nearly 40 billion a second for 15 frames.

The paper the plan cites for "it has been measured on a card like ours" measured 14
milliseconds for one channel, and 38 to 58 for four. Carried on, that is 57 to 116
milliseconds for six to eight channels, which is 9 to 17 frames a second. And it was measured
with the newer graphics interface, on a newer browser, with the blocks already loaded.

*Done:* the plan states this as its first risk and tests it in step 0, before anything is
built.

### 3. Hundreds of tiles times six channels is thousands of draws

*Found by two reviewers, in the engine's code and in the viewer's own notes.*

The plan said the cost of a frame must not depend on the number of blocks, and then drew each
tile of each channel separately. For 300 tiles and 6 channels that is 1,800 draws in a frame,
and the engine does a fixed amount of work for each: it prepares the drawing, and when the
view is still it makes a second pass for the histogram, and in "Blend" a third for the
pointer. The viewer's own notes already record this cost at 100 to 200 tiles.

During a run there is no overview to stand in for the tiles, so this is the normal case for
a live view, not a rare one.

*Done:* the plan names it. How many tiles and channels a real acquisition has is now a
question to answer before step 1, because it decides between about 170 draws and 1,800. The
coarsest copies of all tiles are kept together in a small store of their own, so that they do
not take a quarter of the main store.

### 4. The rule that chooses copies was not defined for our own files

*Found by the second reviewer, from the writer's code.*

The writer's first smaller copies halve only the two directions of the camera image. With
voxels of 1 x 1 x 5 µm, the full image and the next two copies all have the same largest
side, 5 µm. A rule that looks only at the largest side cannot tell them apart. Seen from the
side it would either always load the full image, sixteen times the data for nothing, or stop
two copies too early.

*Done:* the rule is now stated for each direction of a voxel separately.

### 5. "Blend" needs a precise definition

*Found by the first reviewer, in the engine's code.*

The plan said each step counts "in proportion to its length". The engine's own "Blend" does
not work in lengths: it corrects by the voxel size of whichever copy is drawn, and it weighs
each sample by a steep function of its opacity. Scaling by length before that weighing would
let the long steps in coarse blocks dominate the colour. And the growing tile of a live run,
which stays on the engine's present drawing, would look denser or thinner than the finished
tiles beside it.

*Done:* the plan says what has to be fixed: one length that everything is measured against,
the weighing done before the length is applied, and the same rule for the growing tile. It
also says that the Gain slider may change its meaning. This is real design work that is still
to be done, in step 4.

### 6. Loading: what stays, and what does not

*Found by the first reviewer, in the engine's code.*

- **Confirmed:** the engine keeps a chunk's data after sending it to the graphics card, and it
  can load a chunk without making a picture of it on the card. The question the first trial
  was meant to answer already has its answer.
- **A trap:** a chunk whose loading finished after it was no longer wanted is parked, and a
  later request does not fetch it from there. This needs a small change to the engine.
- **Wrong in the plan:** "the same rule runs on the page and in the worker". The rule depends
  on things only the page knows, such as which blocks are loaded and whether the store is
  full. The page has to decide and send a list of what is wanted. The viewer already has a
  piece that works like this.
- **The engine's own loading for 3D** has to be switched off for the tiles that the new
  drawing takes over, and kept for the growing tile.

*Done:* all four are in the design now.

### 7. Quick switching: sharing saves less than claimed

*Found by two reviewers.*

It is true that the flat view and the 3D view read the same chunks. But the flat view holds
one thin slab at one copy, and the 3D view needs whole volumes at other copies, so there is
little to share. Filling the block store in the background while the flat view shows is
harder than the plan assumed: in the flat layout the engine has no 3D panel at all to load
for, and its only ready way of asking for chunks would push in front of the flat view.

*Done:* the plan now rests quick switching on one thing that is cheap and certain, the
coarsest copies of all tiles loaded when a dataset opens. Filling in the background is kept
as something to try afterwards, and it is the first candidate to drop if it proves hard.

### 8. Two ways of drawing will stay

*Found by two reviewers.*

The plan said the engine's own 3D drawing is "retired" when the new one is good enough. It
cannot be: the growing tile of a run stays on it by design.

*Done:* the plan now says that the new drawing becomes the default and that the engine's own
is not removed, and it counts the upkeep of both among the costs and the risks.

### 9. Easier than the plan thought

- **Fewer pixels while the view moves** is already built into the engine and is on by default.
  The new drawing gets it for free. The plan had listed it as extra work.
- **One loop is enough.** The plan described a loop inside a loop and worried whether the old
  browser accepts it. Vitessce and BigVolumeViewer both use a single loop, and a single loop of
  this kind already runs in the viewer today.
- **Blocks need not be cut out on the page.** They can be sent to the graphics card straight
  from the chunk.

### 10. Smaller corrections of fact

- **The value under the pointer** does not come from the 3D drawing at all. It is read from
  the flat view's data. **Auto contrast** does not measure in 3D either. Only the position
  under the pointer, and the small histogram in the panel, concern the new drawing.
- **"Max" keeps the brightest only across the tiles of one channel.** Channels are then mixed
  by the engine in its own way, as today.
- **The writer pads the last chunk** by repeating the last plane. The walk must stop at the
  true end of the tile, or "Blend" counts those planes twice.
- **The writer packs its chunks into larger files by default** (I checked this: one file for
  each 64 planes). The plan's glossary said a chunk is saved as one file. Kiln was only tried
  on files that were not packed.
- **A share of 4,000 MB needs a computer with at least 64 GB of memory**, because the viewer
  limits the card's share to half of what it may use of the computer's memory.
- **The memory sums are right, the conclusion was optimistic.** Copies come in steps of two,
  so the real need is about three times the table's. Six channels then get about three pixels
  per voxel, not two.

### 11. The comparison of the two routes was tilted

*Found by the second reviewer, checked against Kiln's code.*

Against Kiln, the plan overstated three rows: Kiln can load a channel again when told to;
sharing chunks saves little; and Kiln's "Blend" is the kind in which the front hides the
back, which the plan elsewhere treats as desirable. In Kiln's favour, it understated two:
Kiln is exact in 16 bits only on graphics cards that support it, and presenting many
overlapping tiles as one volume amounts to stitching. "A young project with one author"
describes our own new drawing just as well.

*Done:* the table is corrected, and the reasons for the route are the two that hold.

### 12. The estimate

My guess was two to three months. The second reviewer puts it at four to six, and names what
my guess left out: about ten visits to the microscope computer, the testing of two drawings
in two browsers and two projections, the table from the writer, and any reserve. I think the
reviewer is nearer the truth. The plan now says three to six months and says it is a guess.

### 13. Clarity and leftovers

*Found by the third reviewer.*

- Every cross-reference between sections, steps and questions points at the right place.
- Several sentences contradicted each other after the rewrites. They are corrected.
- The survey still spoke in many places as if Kiln were the route. Its lines "Where we stand"
  are rewritten.
- The plan did not say at the top what it costs or what it asks of the reader. It now opens
  with a short summary.
- "I" and "you" were never said to be anyone. Each file now says who wrote it.
- Words used without explanation are explained where they first appear: tile, panel, the 3D
  card, and "picture" for a store on the graphics card.

## What is left for you to decide

The reviewers found questions the plan did not ask. They are added to section 11 of the plan,
where they are questions 2 to 8:

1. **How large is a tile, how many tiles, and how many channels at once?** This now comes
   before step 1, because it decides how many separate draws a frame has.
2. **How much memory does the microscope computer have?**
3. **If today's mesoSPIM window cannot run the new drawing fast enough, is it acceptable that
   it keeps today's 3D view until the newer window comes?**
4. **May the viewer read full-size data and use the graphics card during a run**, if there is
   any chance that it slows the acquisition?
5. **What is the usual distance between planes, and from which side do you usually look?**
6. **May the writer be changed**, and what about data that is already acquired?
7. **How many sessions at the microscope computer can you give?**

And three judgments that are yours:

- **Should the first look be a condition for starting?** The reviewers say yes: if small
  bright structures dim too much with distance in "Max", the cure lies in the writer and
  should come first. The plan now treats it so.
- **Should filling the store in the background be dropped** until the simple version has been
  seen? Under "don't overfit" I would drop it for now, and the plan marks it as optional.
- **Which figure should the probe of step 0 have to reach?** The plan proposes 15 frames a
  second with six channels while the view moves.

## What the reviewers could not check

Nothing that needs a graphics card or a browser: whether the old browser accepts the new
drawing's program and how long it takes to prepare, how large a single picture on the card
may be, and how long sending a block takes. The first reviewer did not read Kiln's code; the
second did.
