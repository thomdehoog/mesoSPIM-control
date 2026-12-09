# Trying the 3D view's new drawing on a Mac first

The new drawing of the 3D view ("Blocks") was built on a Linux machine without
a graphics card. `BLOCKS_CHECK.md` describes the trial on the microscope PC.
This page is for a step in between: a Mac with a graphics card, used before a
Windows computer is at hand. No microscope is needed. The tests make their own
tiles with the microscope's own writer, and they can read an acquisition you
already have.

## Why the Mac is worth it

The viewer is meant to run in a **Qt6** window, which brings a current browser
(Chromium 140) with it. That same browser comes with Qt6 on a Mac and on
Windows, so most of what the new drawing depends on is the same on both.

What a Mac with a graphics card can show:

- **Speed.** This is the first time the two drawings are compared on a real
  graphics card. A computer without one says nothing about speed.
- **How the block store behaves when the image is larger than the store.**
  Parts are fetched, drawn, and given up again as the view moves. On a
  graphics card this happens at the pace it will have at the microscope.
- **How it looks and feels by hand**: turning, zooming in, switching between
  the flat view and 3D, switching between the two drawings.

What a Mac cannot show:

- **The Windows graphics path.** On a Mac the browser draws through Apple's
  Metal, on Windows through Direct3D. The drawing's program for the graphics
  card is translated differently for each, so a fault in the Windows
  translation would not appear here.
- **The graphics card and driver of the microscope PC**, and its speed.
- **Windows file handling**, such as very long paths and files that are still
  being written.

One difference to keep in mind when reading the numbers: on Windows the viewer
asks how much memory the graphics card has, and lets the standard drawing use
half of it. On a Mac it cannot ask, so the standard drawing keeps its own
limit of about 1 GB. The block store has the size you give it on both.

## Setting up

The tests need only the viewer and the microscope's writers, not the whole of
mesoSPIM with its hardware parts. A small Python environment of its own is
enough, and it keeps Qt6 apart from the Qt5 that mesoSPIM still installs today.
Python 3.12 or newer is needed.

```
git clone https://github.com/thomdehoog/mesoSPIM-control.git
cd mesoSPIM-control
git checkout volume-viewer-3d-plan

python3 -m venv ../viewer-env
source ../viewer-env/bin/activate
pip install numpy zarr==3.1.3 tifffile npy2bdv psutil indexed pytest pytest-timeout playwright PyQt6 PyQt6-WebEngine
python -m playwright install chromium
```

All commands below are run from the repository's folder, with this environment
active. The page of the viewer is already built and saved in the repository, so
Node is not needed.

## The three parts

**1. The automatic tests** of the block drawing. They run in a test browser
without a window, and check that the picture is right. They do not measure
speed.

```
python -m pytest mesoSPIM/test/mesospim_viewer/test_blocks.py
```

**2. The rehearsal in the Qt6 window.** A window opens on the Mac's screen and
goes through what an operator does in 3D, in both drawings. Leave the window
alone and in front while it runs. A window that is covered or minimised is
drawn slowly or not at all, and then the numbers are wrong.

```
python -m mesoSPIM.test.mesospim_viewer.blocks_rehearsal --report blocks_mac.txt
```

The first line of the report names the browser and the graphics card. It
should say Chrome/140 and name the Mac's own chip, for example "Apple M2". If
it names "SwiftShader" or "llvmpipe" instead, the browser is drawing without
the graphics card, and the speed numbers mean nothing.

Then run it a second time with a small store, so that the image is much larger
than the store and parts have to be given up and fetched again:

```
python -m mesoSPIM.test.mesospim_viewer.blocks_rehearsal --megabytes 128 --report blocks_mac_small_store.txt
```

If you have an acquisition saved as OME-Zarr on the Mac or on a drive, add
`--data /path/to/it.ome.zarr`. It is only read. This is the most telling test
of all, because real acquisitions are far larger than the made-up ones.

**3. By hand, in the Qt6 window.** This opens the Volume Viewer window on its
own, with the new drawing offered:

```
python -m mesoSPIM.src.mesospim_viewer.demo --no-open
python -m mesoSPIM.src.mesospim_viewer.window --blocks --open testdata/mesospim_demo
```

The first command writes four made-up tiles into `testdata/mesospim_demo` and
then waits; stop it with Ctrl-C once it says it is serving them. The second
opens them in the window. `--open` says that the folder is a dataset to look
at. Without it the window takes the folder for one the microscope saves into,
and waits for an acquisition to appear.

Give it one of your own acquisitions instead of the demo folder when you have
one: `python -m mesoSPIM.src.mesospim_viewer.window --blocks /path/to/it.ome.zarr`.
Switch to 3D. The 3D card at the side has the rows **Drawing** (Standard
or Blocks) and **Speed** (the button **Measure**). The checks by hand are the
numbered ones in `BLOCKS_CHECK.md`. Those that need mesoSPIM in demo mode
(following a run) are left for the microscope PC, because mesoSPIM itself still
uses Qt5.

## What to send back

- `blocks_mac.txt` and `blocks_mac_small_store.txt`, in full.
- The result of the automatic tests: the last lines of the output.
- The lines that **Measure** wrote, with a word on what was on the screen.
- Anything that looked wrong, with a screenshot.

## A prompt for a Claude Code session on the Mac

Start Claude Code in an empty folder, or in the folder that already holds the
repository, and paste the text below. Change the lines marked with `<...>`
first.

```text
You are on my Mac, which has Apple silicon and so a graphics card. Please help
me try the new drawing of the mesoSPIM Volume Viewer's 3D view here. It is
called "Blocks" in the window and is on trial. It was developed and tested on
Linux without a graphics card, so this is the first time it runs on a real
one. There is no microscope connected to this Mac and none is needed. I am a
microscopist, not a software engineer: explain what you do in plain sentences,
and tell me clearly when you need me to click or look at something.

Where things are
- Repository: thomdehoog/mesoSPIM-control, branch volume-viewer-3d-plan. Clone
  it here if this folder does not hold it yet.
- Read first: mesoSPIM/test/mesospim_viewer/BLOCKS_CHECK_MAC.md, and follow
  the commands given there. BLOCKS_CHECK.md beside it has the numbered checks
  by hand.
- My own acquisitions, to be read only: <paths to .ome.zarr folders, or "none">

What to do, in this order
1. Fetch the branch and check it out. Tell me the commit you are testing.
2. Make the small Python environment described in BLOCKS_CHECK_MAC.md, outside
   the repository folder, with Python 3.12 or newer. Do not install mesoSPIM's
   full list of packages: it holds Qt5 and parts for Windows hardware. Check
   that the viewer chooses Qt6:
   python -c "from mesoSPIM.src.mesospim_viewer.viewer import _qt; print(_qt().binding)"
   It should print PyQt6.
3. Run the automatic tests of the block drawing:
   python -m pytest mesoSPIM/test/mesospim_viewer/test_blocks.py
   If a test fails, run it once more on its own before judging it.
4. Run the rehearsal, as described in the file: once as it is, and once with
   --megabytes 128. Add --data for each of my own acquisitions. Tell me
   beforehand that a window will open and that I should leave it alone and in
   front. Afterwards read the reports and summarise them: which steps passed,
   the browser and the graphics card named in the first line, and for each
   measurement the pictures a second of the two drawings side by side. If the
   first line does not name the Mac's own graphics chip, stop and tell me,
   because then the speed numbers mean nothing.
5. Open the window for the checks by hand, as described in the file, and guide
   me through the numbered checks in BLOCKS_CHECK.md that can be done without
   mesoSPIM itself. Take them one at a time: tell me exactly what to click and
   what I should see, wait for my answer, and note the result. Begin with the
   ones under "What matters most". When I press Measure, ask me to paste the
   lines it wrote.

Rules
- Do not push anything, and do not open or change any pull request. The public
  pull requests of mesoSPIM/mesoSPIM-control must not be touched.
- Do not change code on your own. If something fails, find out why, show me
  the evidence (the test output, the report or the lines the window printed)
  and propose a fix. Wait for my answer before you change a file.
- Do not delete or change anything in my acquisitions. Test data goes into the
  temporary folder the rehearsal makes, or into testdata/ in the repository.
- Do not install anything outside the Python environment made for this,
  without asking me first.

What I want at the end
A file blocks_mac_report.md in the repository folder with: the commit tested,
the Mac (model, chip, memory, macOS version), the versions of Python, PyQt6 and
PyQt6-WebEngine, the result of the automatic tests, both rehearsal reports in
full, every Measure with what was on the screen, the result of every check by
hand, every error found with its lines, and your judgement: is the new drawing
quicker here, does it look right, and what has to be fixed before it goes to
the Windows computer.
```

Send `blocks_mac_report.md` back to the session that develops this branch. It
is plain text.
