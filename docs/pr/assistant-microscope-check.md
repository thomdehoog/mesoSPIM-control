# AI Assistant (fork PR #11): checks on the microscope PC

**Branch:** `claude/jolly-tesla-qw0bme` of `thomdehoog/mesoSPIM-control` (PR #11, stacked on #8 `remote-control-ai-assistant`)
**Commit tested:** `4ea1fcf` "Docs: SenseNova Loop-9B on 50 of the cases", on both days

- **2026-12-02:** the automatic tests and the live walkthrough against a simulated instrument.
- **2026-12-04:** the assistant inside mesoSPIM on the real microscope, with a sample, driven by an operator.

Nothing in the code was changed on either day. This file records what was found, so that the next session can start from it.

## 2026-12-04: on the microscope

mesoSPIM was started from this branch with the microscope's own configuration (Photometrics Iris 15, ASI Tiger, cDAQ; 5x, a cleared brain sample), and the operator chatted with Claude Haiku 5.5 from the chat window.

### What works

- **The chat drives the microscope.** Laser, intensity, exposure, live and stop were set and read back. In fifteen minutes the assistant made 191 Remote Control calls, all answered `ok`.
- **The call log.** Every one of those calls is a line in mesoSPIM's log, with who called (`tdehoo | AI Assistant (claude-haiku-5-5)`), the command and its arguments, the outcome, the time it took and the result. The API key is not in the log.
- **The assistant says when it cannot check something.** After placing a box it could not verify, it said so and asked the operator to look.

Not confirmed by this file: the key's light and remembering the key in the Windows password store, **Clear context**, **Create skill**, and ticking skills. The operator used the window, but these were not gone through one by one with a record.

### What went wrong: a box 1.2 mm from where it should be

The operator asked for a region of interest on the border of the cortex. The box was drawn in the dark area below the sample.

1. `look` (without a new snap) shows the model a stored copy of the frame whose longer side is 256 pixels (`FRAME_COPY_SIDE`), here 150 x 256 for a frame of 2960 x 5056.
2. Its answer was right, in that copy's pixels: "columns 102-122 and rows 100-120 (centre about x 112, y 110). These coordinates are estimates from a small preview." The answer does not say how large the preview is.
3. The assistant had to guess the scale to the full frame. It placed the box at columns 1900-2300, rows 3400-3800 (centre 2100, 3600). Scaled by 19.75 in both directions, the centre is column 2212, row 2172, which lies on the bright rim of the sample.
4. The camera window drew the box exactly where it was asked to.
5. The second `look`, meant to check the box, shows the camera frame. The box is drawn on the screen only, so the assistant cannot see what it drew.

### What went wrong: "up" for down

The operator then dragged the box onto the border by hand and asked where it was. `get_display` returned `box_roi` with x 1615, y 2605, `offset_x` 335 and `offset_y` 277 (pixels from the frame's centre). The assistant reported the place correctly, and "235 um up from the frame centre". The box is below the centre: `offset_y` counts along the rows, downwards, and nothing in the tool's description or the manual says so. The frame readout names its directions (`"right"`, `"up"`); this one does not.

### What went wrong: a change on screen was not looked at

Told "I move it to the cortex" (the operator had moved the box), the assistant took it as a request, sent no command in two turns and asked which way to move. Asked "I moved the box myself onto the cortex border. Where is it now?", it called `get_display` and answered correctly. One read of the state would have settled the first wording as well.

### The coordinate system comes from a setting of the assistant's own

For a stage move that brings something in the image to the centre, the assistant needs to know which way the image moves with the stage. It reads that from `axes` in the configuration's `ai_assistant` block (`x`: right or left, `y`: up or down), and assumes x right, y up when the block is missing, as it is in this microscope's configuration. Every frame of this session carries a suggested move marked `"scale": "nominal"`.

mesoSPIM already says this elsewhere: `flip_XYZFT_button_polarity` in `ui_options` (used by the stage buttons and the Tile View), and `flip_xyz` of the image writers. On the same day, tiles saved by the OME-Zarr writers lay mirrored on this microscope until the writers took the sign from `flip_XYZFT_button_polarity` (pull request #117 upstream). From those tiles, a stage move of +x shifts the image to the right here and +y shifts it down, so the assumed "y up" is probably wrong on this microscope. This was not confirmed with the assistant: `calibrate` at 5x (small x and y moves and back) would show it.

The operator's view: as for the viewer, the coordinate system should be inferred from the configuration, in one place.

### Other things seen

- **Camera images reach mesoSPIM's log.** With the configuration's logging level at DEBUG, the Anthropic client library logs every request in full, images included: 82 lines held 67 MB of a 76 MB log after fifteen minutes. A saved conversation never holds a camera image; the log does, by this route.
- **Many status reads.** 104 of the 191 calls were `get_snapshot`, often two or three in a row. It works; why was not looked into.
- **PyTorch is installed at startup.** A plugin of the branch below this one (the neural denoise processor) installs `torch` when it is missing, which held the start for about 80 seconds.
- **The ETL file.** This branch is older than the focus column (`F-Absolute-um`) of the microscope's ETL files and would write a file back without it on "save ETL config". The session ran on copies of the files.

### Proposed, none done

Small, and all about telling the model where things are:

1. `look` gives positions in pixels of the full frame, or says how large the picture it showed is.
2. `box_roi`'s offset names its directions in words, as the frame readout does.
3. One sentence in `ai_assistant/manual.md`: when the operator says something was changed on screen, read the state first.
4. The Anthropic library's logger is kept above DEBUG, so that no image is written to the log.
5. The image-to-stage directions are derived from `flip_XYZFT_button_polarity`, after `calibrate` has confirmed on the microscope which way they go.

Larger, left out for now: a picture of the camera window with its overlays for `look`, so that the assistant can see a box it drew.

## 2026-12-02: automatic tests

## The PC

| | |
|---|---|
| Windows | 11 Enterprise LTSC, 10.0.26100 |
| CPU | Intel Core i9-9900K @ 3.60 GHz |
| Memory | 128 GB |
| Graphics card | NVIDIA GeForce RTX 5080 |
| Python | 3.12.16, conda env `pr11-aiassistant` (branch's `requirements-conda-mamba.txt` + `pydantic-ai==2.14.1`, `anthropic` 0.125.0, `keyring`, `pytest`, `pytest-timeout`) |

## Results

| Test | Result |
|---|---|
| Real-PyQt profile (`run.py pyqt`) | **PASS**: all smoke scripts plus 45 pytest tests |
| Offline tests (`test/ai_assistant`, `test/remote_control`, without `live/`) | **2 files cannot be collected on the branch as it is**; with the missing support files restored, **85 of 85 pass** |
| Live desk walkthrough (`live/desk_walkthrough.py`, real Claude Haiku 5.5, simulated instrument) | **9 of 9 PASS** (after restoring `evals/`) |
| By hand in mesoSPIM (setup tab, chat window, skills) | Not done yet |

### Real-PyQt profile

Every script passed: the widgets and 84 commands; warning routing; the TCP bind rules (loopback only, no password or hostname refused, a silent client dropped); asynchronous mutations over MCP and TCP; polling during an operation; PyQt-owned sockets; 1000 reconnects with every call answered; the assistant tab built offscreen. On Windows the offscreen platform has no fonts, so the tab's widths were not measured (the script says so).

The log shows `AttributeError: 'Window' object has no attribute 'AcquisitionProgressBar'` tracebacks during this profile. They come from the test's stand-in main window, which has no progress bars; `get_display`'s window read fails against it. They are harmless here, but the stand-in could gain the two bars so the output is clean.

### Offline tests: the branch is missing its test support

On a fresh clone, `test_desk_tools.py` and `test_call_log.py` fail on import:

```
ModuleNotFoundError: No module named 'mesoSPIM.test.remote_control.support.fakes'
```

Commit `82e8148` ("Remote Control and AI Assistant: subpackages, no saved chat, leaner tests and docs"), which is in #8, deleted the offline test support: `support/fakes.py`, the Qt-free PyQt5 stand-in in `test/remote_control/conftest.py`, and `test/ai_assistant/test_assistant.py`. The tests added in #11 still use them:

- `test_desk_tools.py` and `test_call_log.py` import `RecordingCore` from `support/fakes.py`.
- `test/ai_assistant/conftest.py` expects `test/remote_control/conftest.py` to install the Qt stand-in; the branch's version does not.
- `test_temperature.py::test_get_frame_and_snap_point_to_look_for_judging_an_image` imports `FakeAcceptor` from `test_assistant.py`.
- `live/desk_walkthrough.py` imports `test/ai_assistant/evals/harness.py`, which is not on the branch either.

These files exist only on other branches of the fork. To run the tests I restored them locally from commit `c107d1f` (branch `agent/gui-handles`), adding only files that were missing:

- `test/remote_control/support/`: `fakes.py`, `fake_state.py`, `acquisitions.py`, `harness.py`, `writers.py`
- `test/remote_control/conftest.py`: the version with the Qt stand-in (the branch's version is kept at `D:\pr11-aiassistant_check\conftest.branch-version.py`)
- `test/ai_assistant/test_assistant.py`: as a helper only; its own tests are for an earlier assistant and fail against #11, so they were left out of the run
- `test/ai_assistant/evals/` with its subfolders

With these files restored, **85 of 85 offline tests pass**.

**Needs fixing before the PR can go upstream:** commit the support files that #8's and #11's tests and live scripts depend on, or change those tests so they don't need them.

### Live desk walkthrough

A real model (Claude Haiku 5.5) on the simulated instrument, with the desk as the setup tab would fill it:

```
PASS  get_status answers a question about the assistant itself
PASS  search is used for a question about how mesoSPIM works
PASS  a small procedure is carried out
PASS  Create skill calls save_skill and the operator is asked
PASS  the skill is written as a valid personal skill
PASS  the next chat loads the new personal skill for a matching request
PASS  an earlier conversation is found by search
PASS  an unticked skill is not loaded
PASS  a declined skill is asked about and not written

9 of 9 checks passed with claude-haiku-5-5
```

In the small procedure (laser at 30 %, exposure 50 ms, snap, saturation), the model called `set_state`, `snap` and `get_frame`, and reported 0 % saturated pixels.

## Before this goes to the public PR

1. **The missing test support** described above: without it, two of #11's test files and its live walkthrough cannot run on a fresh clone.
2. (Small) Give the real-PyQt stand-in window the two progress bars, so the profile's output has no tracebacks.
3. The proposals of 2026-12-04 above, as far as they are taken up.

## Not done yet

- **The setup tab and the skills, step by step, with a record:** provider, model, key and its light; remembering the key in the Windows password store; **Clear context**; **Create skill**; ticking system and personal skills.
- **`calibrate` on the microscope**, to confirm the image-to-stage directions.
- **The live Remote Control tests** (`run.py live tcp` and `run.py live mcp`). These need an operator to start a transport in the GUI, and they move the stage.
