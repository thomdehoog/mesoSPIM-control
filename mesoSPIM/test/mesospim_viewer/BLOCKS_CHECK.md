# Trying the 3D view's new drawing on the microscope PC

The 3D view of the Volume Viewer can now be drawn in a second way. The
standard way draws each tile from one copy of its image: the whole tile sharp,
or the whole tile coarse. The new way draws the parts near the eye finely and
the parts far away coarsely, from a store of fixed size on the graphics card.
It is called **Blocks** in the window, because it works with small cubes of the
image, 64 voxels along each side.

The new drawing is **on trial**. It is switched off unless you ask for it, and
the standard drawing is untouched.

It was built and tested on a Linux machine without a graphics card. There it
draws the right picture, in the test browser and in the Qt window that mesoSPIM
uses. Two things could not be found out there, and this page is about them:

- **Is it quicker?** A computer without a graphics card says nothing about
  speed.
- **Does it look better on real data?** The tests use made-up specimens of a
  few hundred megabytes. Your acquisitions are hundreds of times larger.

Demo mode is enough for everything here. No laser has to be on.

## What you need

- The microscope PC, with mesoSPIM's usual Python environment.
- This branch: `volume-viewer-3d-plan` of `thomdehoog/mesoSPIM-control`.
- One or two of your own acquisitions saved as OME-Zarr: a small one, and the
  largest you have. They are only read.
- A folder with a few GB free for the data the rehearsal makes.

## Switching it on, and off again

Add this to mesoSPIM's configuration file, or add the entry to the
`volume_viewer` section if you already have one:

```python
volume_viewer = {
    'block_drawing': True,       # offer the new drawing, and start with it
    # 'block_memory_MB': 2048,   # how much of the graphics card its store may fill (1024 when left out)
}
```

The next time the Volume Viewer is opened, the 3D card at the side of the
window has two more rows:

- **Drawing**, with the buttons **Standard** and **Blocks**. A click changes the
  drawing at once, so the two can be compared on the same view. The line under
  it says how full the store is, and whether anything is still on its way.
- **Speed**, with the button **Measure**. It turns the specimen for a few
  seconds in each drawing and writes down how many pictures a second each one
  reached. The view is put back afterwards. The lines can be selected and
  copied.

Remove `block_drawing` from the configuration and the viewer is exactly as it
was before.

## The four parts

1. **The automatic tests** (about ten minutes, nobody has to watch):
   `python -m pytest mesoSPIM/test/mesospim_viewer/test_blocks.py`
2. **The rehearsal** (ten to twenty minutes, leave the window alone while it
   runs). One command opens the Volume Viewer on the PC's own screen and
   graphics card, with the new drawing switched on, and goes through what an
   operator does in 3D. Name one of your own acquisitions and it is tried too:

   ```
   python -m mesoSPIM.test.mesospim_viewer.blocks_rehearsal --data D:\data\my_run.ome.zarr
   ```

   It writes `volume_viewer_blocks.txt`: PASS or FAIL for each step, and how
   quickly each drawing turned the specimen. `--data` can be given several
   times. To come back later for another acquisition without the made-up
   data, add `--only-data`.
3. **Your own acquisitions, by hand.** The checks are numbered below. This is
   the part that matters most, because only you can say whether the picture is
   better.
4. **A run followed in 3D**, in mesoSPIM's demo mode, with the Volume Viewer
   open in 3D and **Blocks** chosen.

## What matters most

If time is short, do these first.

- **Does the block drawing start at all on this graphics card?** The first
  three steps of the rehearsal answer that. If the graphics card refuses the
  drawing's program, the viewer falls back to the standard drawing by itself
  and the report says why.
- **The Measure button on your largest acquisition**, once seen whole and once
  zoomed in on a detail, with the channels you usually show. These are the
  numbers the whole trial is about.
- **Standard against Blocks on the same view**: is the picture the same
  specimen in the same place, and is it sharper where you look?

## The checks by hand

Open the Volume Viewer, open your acquisition, wait for the flat picture, and
click **3D**. Look at the flat view first each time: the viewer sets the
contrast there, and a specimen that was never seen flat is dark in 3D in both
drawings.

For each check, note what you saw. A sentence is enough.

1. **The first picture.** Choose **Blocks**. A coarse picture should be there
   within a second or two and become sharper while you watch. It should never
   be empty or have holes. Note the line under **Drawing**.
2. **The same view in both drawings.** Click **Standard**, wait until the
   picture stops changing, then **Blocks**, and back. The specimen must not
   jump, change size or change brightness. A shift of about half a voxel of a
   coarse copy is known and equal in both drawings. Parts close to the eye may
   be sharper in **Blocks**.
3. **Zooming in on a detail.** Scroll in until one tile fills the view. The
   part you look at should be as sharp as the flat view within about two
   seconds. Then look at the far side of the specimen: is it coarser in a way
   that disturbs you?
4. **Turning.** Drag to turn the specimen, in each drawing. Then press
   **Measure** and copy the lines. Do this four times: seen whole and zoomed
   in, each with one channel shown and with all the channels you usually show.
5. **Max and Blend.** Repeat check 2 in **Blend**. Look at the places where a
   sharp part of a tile meets a coarse part: is the brightness even across
   them? If the line under **Drawing** says that some tiles are drawn the
   standard way, compare those tiles with their neighbours: in Blend they may
   differ in brightness, which is a known limit.
6. **Zooming out again.** After a close look, scroll back out. The picture may
   be blurred for a moment before it is sharp again. How long?
7. **From the flat view to 3D and back**, a few times, in each drawing. How
   long until there is a picture, and until it is sharp?
8. **Pointing.** Move the pointer over a tile in 3D. It should be boxed, and
   its cell on the map should light up, as in the standard drawing. A click
   selects it.
9. **Contrast.** Drag the contrast limits of a channel while in 3D. The
   picture should follow at once, and the little histogram behind the limits
   should look as it does in the standard drawing. (**Auto** measures on the
   flat view only, in both drawings.)
10. **Time points**, if the acquisition has several. Step through them with
    `[` and `]`. The old picture should stay until the new one is there, with
    no dark moment in between.
11. **A full store.** Zoom in and move around for a minute. If the line under
    **Drawing** says "the store is full: parts away from the middle are drawn
    coarser", note it, and note how the picture looks: the middle should stay
    sharp and the edges give way. Then try a larger `block_memory_MB` and see whether the
    message goes away. The Windows Task Manager (Performance, GPU, "Dedicated
    GPU memory") shows how much of the card is in use; it should stay well
    below what the card has.
12. **Ten minutes of use.** Move, zoom, turn and switch channels for a while.
    The memory in the Task Manager should level off, not keep growing.
13. **A run in demo mode**, with the Volume Viewer in 3D and **Blocks**
    chosen. The tile that is being acquired is drawn the standard way while it
    grows. Each finished tile should change over to blocks without a flicker.
14. **Min.** In the **Min** projection every tile is drawn the standard way.
    That is intended; only check that nothing goes wrong when you switch to it
    and back.

## What is already known

These are limits of the trial as it stands. You do not need to report them as
new, but do say if one of them bothers you.

- **Zooming out can blur the newly seen parts for a moment**, because their
  blocks have to be loaded. The part you were looking at should stay sharp:
  it is drawn from the finer blocks already there until the coarser ones have
  arrived. If it turns blurry and sharp again, note it.
- **Min is always the standard drawing**, and so is the tile of a run while it
  is still being acquired.
- **Very many tiles at once.** Every tile in view needs at least one slot in
  the store. When there are more tiles in view than slots, the rest are drawn
  the standard way, and the line under **Drawing** says how many. Seen from far
  away the overview picture stands in for the tiles, as it does today.
- **In Blend, a tile drawn the standard way can differ in brightness** from its
  neighbours drawn from blocks.
- **The two drawings choose the copy of the image differently** at the same
  **Detail** setting, so they are not pixel for pixel alike. A few per cent of
  difference in brightness is expected. A part that is missing, shifted or
  much brighter is not.
- **The two drawings start at a different Detail.** Blocks starts as sharp as
  the screen can show (a voxel to a pixel), and its slider ends there. Standard
  starts one step lower, because at the screen's sharpness it often cannot load
  everything. Once you have moved the slider, both use your setting. To compare
  the two at the same Detail, also with **Measure**, move the slider first.
- **The very first picture of a tile is very coarse.** Until its finer blocks
  have arrived, a tile is drawn from one small picture of itself, made from
  the coarsest copy on disk. The microscope's writer makes that copy only
  about 16 pixels across. On a local disk the finer blocks should follow
  within a fraction of a second. If the coarse stand-in stays visible for
  longer, say how long: there is a simple remedy.

## What decides whether the new drawing stays

The plan (`docs/pr/volume-viewer-3d-plan.md`, "When it is good enough")
proposes these marks. They are proposals; you set them.

- Turning gives at least as many pictures a second as the standard drawing,
  and never fewer than 15.
- After a move the picture is sharp within 2 seconds, from a local disk.
- After a click from the flat view to 3D there is a picture within half a
  second, and it is sharp within 2 seconds.
- The picture is never empty while it loads.
- You look at it and find it better than the standard drawing.

## What to send back

- `volume_viewer_blocks.txt` from the rehearsal.
- The lines of every **Measure**, with a word about what was on the screen
  (which acquisition, how many channels, seen whole or zoomed in).
- Your notes on the checks by hand.
- A screenshot of the same view in both drawings wherever they differ in a way
  that matters to you.
- The name of the graphics card and how much memory it has.

## A prompt for a Claude Code session on the microscope PC

Start Claude Code in the folder that holds this repository and paste the text
below. Change the lines marked with `<...>` first.

```text
You are on the Windows PC of a mesoSPIM light-sheet microscope. Please help me
try the new drawing of the Volume Viewer's 3D view on this PC. It is called
"Blocks" in the window and is on trial. It was developed and tested on Linux
without a graphics card, so this is the first time it runs on a real graphics
card and on real data. I am a microscopist, not a software engineer: explain
what you do in plain sentences, and tell me clearly when you need me to click
something.

Where things are
- Repository: this folder. Branch to test: volume-viewer-3d-plan of
  thomdehoog/mesoSPIM-control.
- Python environment of mesoSPIM: <name of the conda environment, or the path to python.exe>
- A folder you may fill with test data: <for example D:\viewer_check>
- One or two of my own acquisitions, to be read only: <paths to .ome.zarr folders>
- Read first: mesoSPIM/test/mesospim_viewer/BLOCKS_CHECK.md. Follow the
  commands given there.

What to do, in this order
1. Fetch the branch and check it out. Tell me the commit you are testing.
2. Run the automatic tests of the block drawing:
   python -m pytest mesoSPIM/test/mesospim_viewer/test_blocks.py
   Install pytest, pytest-timeout and playwright into the environment if they
   are missing. If a test fails, run it once more on its own before judging it.
3. Run the rehearsal, with my largest acquisition:
   python -m mesoSPIM.test.mesospim_viewer.blocks_rehearsal --data <path>
   Tell me beforehand that a window will open and that I should leave it
   alone. Afterwards read volume_viewer_blocks.txt and summarise it: which
   steps passed, the graphics card, and for each measurement the pictures a
   second of the two drawings side by side.
4. Ask me before you change mesoSPIM's configuration file. With my yes, add
   'block_drawing': True to its volume_viewer section (make the section if
   there is none) and show me the lines you changed. Then start mesoSPIM in
   demo mode (python mesoSPIM/mesoSPIM_Control.py -D), or ask me to.
5. Guide me through the numbered checks by hand in BLOCKS_CHECK.md, one at a
   time. For each, tell me exactly what to click and what I should see, wait
   for my answer, and note the result. Begin with the ones under "What matters
   most". When I press Measure, ask me to paste the lines it wrote.
6. After each part, look in mesoSPIM's newest log file for errors.

Rules
- Do not push anything, and do not open or change any pull request. The public
  pull requests of mesoSPIM/mesoSPIM-control must not be touched.
- Do not change code on your own. If something fails, find out why, show me
  the evidence (the test output, the report or the log lines) and propose a
  fix. Wait for my answer before you change a file.
- Do not delete or change anything in my acquisitions, and nothing outside
  the test-data folder named above.
- Never switch a laser on or move real hardware. Demo mode only.

What I want at the end
A file blocks_check_report.md in the repository folder with: the commit
tested, the PC (Windows version, graphics card and its memory, the computer's
memory), the result of the automatic tests, the rehearsal's report in full,
every Measure with what was on the screen, the result of every check by hand,
every error found with its log lines, and your judgement: is the new drawing
quicker here, does it look right, and what has to be fixed first.
```

Send `blocks_check_report.md` and `volume_viewer_blocks.txt` back to the
session that develops this branch. Both are plain text.
