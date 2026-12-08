# The plan for a better 3D view: a critical review

Written on 2026-12-08. It reviews [`volume-viewer-3d-plan.md`](volume-viewer-3d-plan.md) as it
stood at commit `0db1118`. The plan itself is not changed by this review; the last section
lists the changes I would make to it, for you to accept or refuse.

Added later on 2026-12-08: the eight changes were accepted and have been worked into the plan.
For the eighth, the source of BigVolumeViewer was read, which this review still lists as not
checked. Kiln had not been tried when this note was added; a small trial followed later the
same day and is described in section 5 of the plan. What follows is the review as it was
written, against the earlier text of the plan.

Added later still on 2026-12-08: the plan was then rewritten around a different route. It now
goes directly to the method of BigVolumeViewer and Kiln, built inside the engine, which this
review calls "stage 2" or "way B". Points 2 and 3 below, about the size of "way A" and the
number of chunks drawn, were among the reasons. The text this review was written against is
at commit `0db1118`, and the last version of the plan on that first route is at commit
`56407b0` of this branch.

Added at the end of 2026-12-08: the route changed once more. Neuroglancer stays, and only its 3D
panel is given to another viewer, Kiln, drawn with WebGPU. The block store inside the engine
became the fallback. The main worry of this review still stands for the new route, and the
plan keeps its answer to it: a look at real data, and one small trial, before anything is built.

Added last on 2026-12-08: the route went back to the block store inside the engine, after
four requirements were named: 16-bit values, more than four channels at once, quick switching
between the flat view and 3D, and a 3D view that is good during a run. A second review, by
three independent readers, is in
[`volume-viewer-3d-plan-review-2.md`](volume-viewer-3d-plan-review-2.md). It is the
independent read that this review asks for below.

One caution before you read on. This review was written by the author of the plan: Claude, an AI
assistant, working with the developer of this fork of mesoSPIM. "I" is the assistant and "you"
is the developer. I looked for weak points as hard as I could, and I checked facts again where I
could, but it is not an independent read. If the plan is going to cost weeks of work, a second
reader would be worth having.

## In short

The direction holds: the far parts of a specimen should come from smaller copies than the near
parts, and trying this inside the engine first is still the cheapest way to learn whether it is
enough. Nothing I checked today speaks against that.

The plan is too sure of itself in four places, and these matter more than everything else:

1. **It recommends a cure before the complaint has been seen.** Nobody has looked at the 3D
   view on real data for this plan, and you have not yet said what bothers you most.
2. **It calls the first stage "small". It is not.** I read the engine's drawing code again
   for this review, and the change touches five places, not one.
3. **At one terabyte the first stage may fail on its own main risk**, the number of chunks
   drawn in each frame, and the plan only finds that out after the first stage is built. A
   test of one afternoon on the microscope computer could tell us beforehand.
4. **The visible step between a fine and a coarse region is treated too lightly**, and for
   "Blend" the plan misses a second cause of such a step altogether.

The rest of this document explains these four, then lists smaller points, then says what I
checked and what I could not check.

## What holds up

- **The description of today's 3D view is right.** The engine chooses one copy for the whole
  view, and a chunk that is not loaded is simply not drawn. I read this again today in the
  engine's code.
- **Updating the engine would not help.** The version the viewer uses, 2.41.2, is still the
  newest one published. I also read the same file in the engine's development version today:
  it still chooses one copy for the whole view. So the plan is right that this has to be
  written by us.
- **The sums for one terabyte are sound as sums**: what a view needs depends on the screen and
  the graphics card, not on the size of the dataset.
- **The order "inside the engine first" is reasonable**, provided the points below are taken
  up.

## The four main points

### 1. The cure was chosen before the complaint was seen

The plan says in section 6 that way A "answers the complaint directly", because "the complaint
is the choice of the copy". That is my reading of the code and of a remark that the 3D view is
weak. It is not something anyone observed. The plan's own first open question is "what bothers
you most", and its own step 0 is "measure what we have". The recommendation came before both.

This matters because a 3D view can feel wrong for reasons that have nothing to do with detail.
Two that I know are in the viewer today:

- Everything nearer to the eye than a tenth of the distance to the point the view turns about
  is cut away. When you move into a specimen, the front disappears.
- The view always turns about one point. If that point is not where you are looking, the
  specimen swings away when you turn it.

The plan does nothing about either. If these are what makes the view feel strange to you, the
whole of stage 1 could be built and the complaint would still be there.

**What I would change:** nothing is recommended as settled until you have answered the first
open question, ideally while looking at one of your own datasets in the viewer and in
BigVolumeViewer side by side. The plan puts that look in step 0 as "it costs an hour". It should
be the very first thing, before step 0.

### 2. The first stage is not small

The plan's table says way A needs "small changes to how a chunk is drawn" and gives its size as
"small". It also says the engine "already has the two hooks that A needs". The second hook, a
box to cut a chunk to, does exist, but it is set once for a whole tile, not for each chunk.
Reading the drawing code again, these are the places that have to change:

- the rule that chooses what to draw, which the page and its background worker share (this the
  plan names);
- the loop that draws the chunks, which must set the cutting box and the step length anew for
  every chunk;
- the small program on the graphics card that walks along each line of sight, which today
  takes the same steps for every chunk in view and must learn to take larger steps in coarse
  regions;
- the second pass that finds the value under the pointer, and the pass that makes the
  histogram for Auto contrast, which both go over the drawn chunks again;
- the background worker's loading order, so that the coarse copy is loaded first and kept.

Each of these also has to work in the old browser of the mesoSPIM window. "A matter of days to
a couple of weeks" is therefore too low. Several weeks with the tests is more honest, and it is
still a guess.

The plan also says, in section 4, that "everything stage 1 builds is needed for stage 2 as
well" and that "only the drawing would be replaced". The cells, the loading order and the test
dataset do carry over. But the drawing is where most of stage 1's work in the engine goes, and
that part would be thrown away. If stage 2 is likely, and the plan itself says one terabyte
makes it more likely, then stage 1 is partly a detour, and the plan should say so plainly.

### 3. The number of chunks drawn may sink the first stage at one terabyte

The plan knows this risk and names it. What it does not do is put a number on it early.

The writer saves its smaller copies in chunks of 64 x 64 x 64 voxels, which is half a megabyte
each. Small chunks are good for loading only what is needed, and bad for an engine that does a
fixed amount of work for every chunk it draws. From the plan's own table:

- At 2 pixels per voxel, a view that reaches over four doublings of distance draws roughly
  900 to 1,600 chunks for one channel.
- At 1 pixel per voxel it is several thousand for one channel.
- Each further channel adds the same again, and the passes for the pointer and the histogram
  go over the chunks once more.

The viewer's own README records a view that drew 3,456 chunks in a frame, and the overview for
many tiles was built to bring that down to 8. So we already know that a few thousand chunks in
a frame is a load worth avoiding. We do not know how long such a frame takes on the microscope
computer, and that single number decides whether stage 1 can reach its goal.

It can be measured with what exists today. The scene of 36 tiles in two channels, with the
overview switched off, draws those 3,456 chunks. Timing a frame of it in the mesoSPIM window
on the microscope computer takes an afternoon and no new code in the engine.

**What I would change:** this measurement becomes a gate *before* stage 1, not a finding after
it. If a frame with a few thousand chunks is quick enough at least when the view stands still,
stage 1 is worth building. If it is not, the effort should go straight to the one-pass drawing
of stage 2, or the goal for one terabyte should be set lower.

One thing softens this. The viewer already draws more coarsely while the view is moving and
sharpens when it stops. The plan should use that: a low ceiling of chunks while moving, and a
higher one when still. As written, it has one ceiling for both.

### 4. The step between fine and coarse is under-weighted

**In "Max".** I checked today how the microscope's writer makes its smaller copies: each voxel
of a smaller copy is the average of the voxels it replaces. A bright spot the size of one voxel
therefore keeps only a quarter or an eighth of its brightness in the next smaller copy. "Max"
shows the brightest voxel along each line of sight, so it is exactly the projection that
notices this.

The plan describes the result as a possible "step in brightness at a cell's edge" and offers to
"move the change-over further back". That is too mild in two ways. First, it is not one edge:
every doubling of distance brings another change of copy, so fine bright structures such as
thin fibres would grow dimmer in steps from front to back. Second, moving the change-over back
does not remove a step; it puts the same step somewhere else and costs memory. Today's view
does not have this problem, because it draws everything from one copy and is evenly dim or
evenly sharp.

This may still be perfectly acceptable. BigVolumeViewer, as far as I remember, lives with the
same thing. But it is the property most likely to make you say "this looks wrong", and it
should be tried on real data before the cells are built, not found at step 2.

**In "Blend".** The plan does not mention this at all. "Blend" adds up what lies along each
line of sight, and the engine corrects the brightness for the number of steps taken. Today that
correction is one number for the whole view. Once coarse regions are walked in larger steps,
the correction has to be made for each region separately, or a coarse region will look thinner
than a fine one beside it. It is a contained piece of work, but it belongs in step 2 and in the
tests, since you decided that "Max" and "Blend" must both work at every step.

**What I would change:** a quick trial before step 1. Draw the front half of one real tile from
one copy and the back half from the next smaller one, in "Max" and in "Blend", and look at it.
This is far less work than the cells, and it tests the two things we know least about: how the
step looks on your data, and whether cutting and stepping per chunk works in the engine as I
believe.

## Smaller points

- **The gate cannot be failed.** "As smooth as today, or smoother" and "you look at it and the
  complaint is gone" are not measurable. The gate needs numbers that are agreed beforehand: for
  example frames per second while turning, seconds until the picture is sharp after a move, and
  seconds to open a dataset.
- **The microscope computer comes last, and should come early.** Tests in this container draw
  without a graphics card, so they can count chunks but cannot tell whether anything is smooth.
  The plan puts the microscope computer at step 7. It should appear at step 0 and again after
  step 2.
- **"Voxel size" is not defined for our copies.** The writer's first smaller copies halve only
  the two directions of the camera image and leave the direction of the light sheet alone, so
  a voxel is not a cube. The rule "one voxel covers so many pixels" needs to say which side of
  the voxel it means. The engine uses an average of the three sides. Seen from the side of a
  stack, that choice can be visibly wrong.
- **Two plans are folded into one.** Opening a terabyte quickly, and many tiles at a middle
  distance in the flat view, are real concerns, but they are not about 3D drawing. Inside this
  plan they blur what "the 3D work is done" means. They deserve a short plan of their own.
- **Many time points are only asserted.** You said both kinds of terabyte must work. The plan
  says a run of many time points is "built first" as a pretend dataset, but it never works out
  what is different about it. Each time point is small, so 3D drawing is probably easy; what
  may be hard is opening thousands of time points and stepping through them. That is a guess
  too, and the plan should say that it is one.
- **The pretend dataset can mislead.** It is produced by the viewer's own Python server, chunk
  by chunk, so loading times measured on it say nothing about a real disk. Its smaller copies
  must also really be averages of its large one, or the trial of point 4 means nothing on it.
  It is good for counting what is loaded and drawn, and for nothing else.
- **BigVolumeViewer is described from memory.** The plan says so, which is honest, but its
  whole stage 2 rests on that description. Reading the source is an hour's work and should
  happen before the gate, not after.
- **A separate viewer was dismissed quickly.** For the mesoSPIM window the reasons are good.
  For your wish to look at data away from the microscope computer later, they are weaker: an
  ordinary modern browser has the newer graphics interface that viewers such as Kiln need.
  Nobody has tried Kiln on our data. An hour with it would show what such a viewer makes of a
  mesoSPIM dataset, and whether the later wish needs any building at all.

## What I checked for this review, and what I could not

Checked today, by reading the code on the branch:

- How the writer makes its smaller copies (by averaging) and how large their chunks are.
- Where the engine sets the cutting box, the step count and the brightness correction while it
  draws (once for each tile, not for each chunk).
- That 2.41.2 is the newest published version of the engine, and that the development version
  still chooses one copy for the whole view.
- The README's count of 3,456 chunks drawn in one frame.

Not checked, and still open:

- How the 3D view looks and feels on real data. I have never seen it run on a graphics card.
- How long a frame with thousands of chunks takes on the microscope computer.
- The source of BigVolumeViewer, and Kiln in practice.
- Whether a newer Qt for the mesoSPIM window is a realistic option. It would bring a newer
  browser and with it the newer graphics interface, but it is a change to all of mesoSPIM and
  not to the viewer alone.
- All figures for memory and chunk counts are sums from the layout of the files. None is a
  measurement.

## The changes I would make to the plan

In order of importance:

1. Put two things before step 0: your answer to "what bothers you most", and the look at one
   of your datasets in the viewer and in BigVolumeViewer side by side.
2. Add a gate before stage 1: the time of a frame with a few thousand chunks, measured in the
   mesoSPIM window on the microscope computer with today's viewer.
3. Add the quick trial of one tile drawn from two copies, in "Max" and "Blend", before the
   cells are built.
4. Describe way A honestly: list the five places that change, call its size "medium", raise the
   estimate, and say that its drawing work would not carry over to stage 2.
5. Give the gate after stage 1 numbers, and give the ceiling of chunks two values, one for a
   moving view and one for a still one.
6. Add the brightness correction for "Blend" to step 2, and say which side of a voxel the rule
   of step 1 means.
7. Move opening time, the flat view at one terabyte and the many time points into a short plan
   of their own.
8. Read the BigVolumeViewer source, and spend an hour with Kiln, before anything in stage 2 is
   relied on.

None of this needs building to start. Points 1 and 2 need you and the microscope computer;
the rest is writing.
