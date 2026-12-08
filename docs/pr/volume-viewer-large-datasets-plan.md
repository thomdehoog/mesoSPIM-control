# The Volume Viewer with very large datasets: opening, the flat view, and time

Written on 2026-12-08 by Claude, an AI assistant, for the developer of this fork of mesoSPIM;
"you" in the text is the developer. Nothing in this file is built, and nothing in it has been
measured.

These points were part of the plan for the 3D view
([`volume-viewer-3d-plan.md`](volume-viewer-3d-plan.md)). A review of that plan found that they
are not about 3D drawing and blurred what "the 3D work is done" would mean, so they were moved
here. This file is short on purpose. It is mostly a list of things to measure, because until
they are measured nobody knows whether there is anything to repair.

The words *engine*, *copy* and *chunk* mean the same as in the 3D plan: the engine is
Neuroglancer, the program that draws the picture; a copy is one of the smaller and smaller
versions of an image that an OME-Zarr store holds; a chunk is a piece of one copy, the unit in
which the data is saved and loaded. The microscope's writer packs many chunks into one larger
file by default.

## What this is about

The Volume Viewer has to work properly with a dataset of about one terabyte. For the 3D view
that is the subject of the other plan. Three more questions come with such a dataset, and they
would be there even if the viewer had no 3D view at all.

### 1. How long does it take to open?

A terabyte from the microscope is hundreds of tiles. The writer packs its chunks into larger
files by default, which keeps the number of files moderate; with packing switched off it
would be more than a hundred thousand files. The viewer already avoids going
through an old acquisition file by file when it opens one. Whether that is enough at this size
is not known. It depends a great deal on the drive: a local disk answers quickly, a network
drive may need a noticeable time for every file it is asked about.

### 2. Is the flat view smooth with many tiles at a middle distance?

Seen from far away, one small overview picture stands in for all the tiles. Seen from close up,
only a few tiles are in view. In between, dozens of tiles are in view at once, and each of them
is a source of its own that the engine has to go through for every frame. This is where a large
acquisition is most likely to feel slow.

If it does, the next things to try would be a second overview of a middle size, or one picture
for each group of neighbouring tiles. Neither is planned before the measurement says it is
needed.

### 3. What happens with a run of many time points?

It was decided on 2026-12-08 that both kinds of terabyte have to work: one large specimen
without time points, and a run of many time points.

A run of many time points is shown one time point at a time, which the viewer already does.
Each time point is small, so drawing it is probably easy. What may be hard is opening a run of
thousands of time points, and stepping from one to the next without a wait. **This is a guess.**
Nobody has tried it at this size.

## What to measure first

**Two pretend datasets of one terabyte**, one of each kind. The viewer's server can hand out
stores that exist only in memory, so a pretend dataset can produce each chunk when it is asked
for and costs no disk. These are good for counting: how many files the viewer asks about when
it opens, how many sources and chunks it goes through for a frame. They are not good for
timing, because their chunks come from the viewer's own Python server and not from a disk.

**One real large dataset on the microscope computer**, on the drive where such data really
lies. This is where the times are taken.

The numbers to write down:

- seconds from "open" until the first picture, and how many files were asked about on the way;
- frames per second in the flat view while moving across the specimen, from far away, from a
  middle distance and from close up;
- seconds from choosing another time point until its picture is there;
- how much memory the viewer uses in each of these, in the computer and on the graphics card.

## What is still needed from you

These are questions 2 and 10 of the 3D plan, which belong here just as much:

- **How large is a tile, and how many tiles and channels** does a large specimen have? And for
  a run over time: how many time points, and how large is each? The pretend datasets should be
  shaped like real ones.
- **Does such data lie on a local disk or on a network drive** when it is looked at?
- **How long may opening take** before it bothers you? A figure agreed beforehand makes the
  measurement mean something.

## How this relates to the 3D plan

The two plans share the pretend dataset of one large specimen and the memory limits the viewer
is given. Otherwise they are independent, and neither has to wait for the other. If time is
short, the measurements here are quick and could be taken on the same visit to the microscope
computer as the first look of the 3D plan.
