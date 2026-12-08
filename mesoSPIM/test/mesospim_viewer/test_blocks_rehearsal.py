"""The report of the block drawing's rehearsal.

The rehearsal itself (``blocks_rehearsal.py``) needs the real window and is run by
hand on the microscope PC. What can be checked anywhere is the part that writes its
report. That part matters: a rehearsal takes a quarter of an hour, and a report that
stumbled over one missing number would throw all of it away.
"""

from __future__ import annotations

from types import SimpleNamespace

from .blocks_rehearsal import BlocksRehearsal, report_lines, store_said


def test_the_store_is_described_in_a_sentence():
    status = {
        "megabytes": 1024, "usedMegabytes": 412.5, "coarser": 1,
        "drawn": {"blocks": 6, "waiting": 0, "engine": 2, "away": 10},
        "byCopy": {"2": 40, "0": 300, "1": 120},
    }
    said = store_said(status)
    assert "412 of 1024 MB in use" in said
    assert "6 tiles drawn from blocks" in said
    assert "2 left to the standard drawing" in said and "10 out of view" in said
    # The copies are named from the finest to the coarsest.
    assert "300 from copy 0, 120 from copy 1, 40 from copy 2" in said
    assert "1 notch(es) coarser" in said
    # Before anything is drawn there is little to say, and nothing to stumble over.
    assert store_said({}) == "0 of 0 MB in use; 0 tiles drawn from blocks"


def test_the_report_is_written_whatever_the_measurements_hold():
    whole = {
        "view": [1600, 900], "screenPerSecond": 60, "drawings": {
            "standard": {"pictures": 30, "perSecond": 7.5, "pictureMs": 131.0, "longestWaitMs": 210.0, "completeMs": 1900.0},
            "blocks": {"pictures": 120, "perSecond": 30.2, "pictureMs": 31.0, "longestWaitMs": 48.0, "completeMs": 600.0},
        },
    }
    # A graphics card so slow that not one picture was finished, and a picture that never became complete.
    stuck = {
        "view": [1600, 900], "screenPerSecond": 60, "drawings": {
            "standard": {"pictures": 0, "perSecond": 0.0, "pictureMs": None, "longestWaitMs": None, "completeMs": None},
        },
    }
    rehearsal = SimpleNamespace(
        results=[("PASS", "The window opens and the page starts", "a card, a browser"), ("FAIL", "Many tiles", "nothing was lit")],
        about={"card": "a graphics card", "browser": "Chrome/83"},
        measured=[("seen whole", whole), ("zoomed in", stuck), ("not in 3D", {"problem": "Switch to 3D first."})],
    )
    text = "\n".join(report_lines(rehearsal, failed=1, took_s=612.0))
    assert "PASS  The window opens and the page starts" in text and "FAIL  Many tiles" in text
    assert "standard:  7.5 pictures a second, 131 ms for one picture" in text
    assert "blocks:    30.2 pictures a second, 31 ms for one picture" in text
    assert "complete after 0.6 s" in text and "not complete after a minute" in text
    assert "Switch to 3D first." in text
    assert "1 of 2 checks passed, in 612 s. Send this file along" in text
    # The short form of a measurement, used inside a check's own line.
    assert BlocksRehearsal.measured_said(whole).startswith("standard: 7.5 pictures a second while turning, 131 ms for one picture; blocks: 30.2")
    assert BlocksRehearsal.measured_said(stuck) == "standard: 0.0 pictures a second while turning, no picture drawn"
    assert BlocksRehearsal.measured_said({"problem": "Switch to 3D first."}) == "Switch to 3D first."
