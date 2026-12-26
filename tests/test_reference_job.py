"""Длинный список со «Стоп» (литература 8.4, lit-24; П8.28): печатает отдельный процесс, служба в это время свободна;
без отметки шага процесс выходит сам. Первые два теста без базы, последний — с базой (CI)."""
import json
import time
from pathlib import Path

import pytest

from amemo import doc_jobs, reference_list
from amemo.cite import styles, worker

pytest_plugins = ["test_service_write", "test_cli"]

CARDS = json.loads((Path(__file__).parent / "fixtures" / "cite" / "cards.json").read_text(encoding="utf-8"))["cards"]


def many(n: int) -> list[dict]:
    names = list(CARDS)
    return [{"id": f"c{i}", "bib": {**CARDS[names[i % len(names)]], "citation-key": f"k{i}"}} for i in range(n)]


def wait(folder, job, until, seconds=60.0):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        state = worker.poll(folder, job)
        if until(state):
            return state
        worker.beat(folder, job)
        time.sleep(0.2)
    raise AssertionError(f"still {worker.poll(folder, job)}")


def test_a_list_printed_in_its_own_process_comes_back_whole(tmp_path):
    payload = {"cards": many(5), "style": "elsevier-with-titles", "order": "cited", "language": "en"}
    worker.start(tmp_path, "small", payload)
    state, made = wait(tmp_path, "small", lambda s: s[0] != "running")
    assert state == "done" and [line["id"] for line in made["lines"]] == [f"c{i}" for i in range(5)]
    assert worker.result(tmp_path, "small") == made


def test_p8_28_five_thousand_cards_stop_when_the_steps_stop_and_the_caller_stays_free(tmp_path):
    payload = {"cards": many(5000), "style": "elsevier-with-titles", "order": "cited", "language": "en",
               "alive": 1.5}
    began = time.monotonic()
    worker.start(tmp_path, "big", payload)
    assert time.monotonic() - began < 5          # start does not wait for the print
    assert worker.poll(tmp_path, "big")[0] == "running"
    # «Стоп»: no more steps, so no more beats — the process goes by itself, with no list
    end = time.monotonic() + 15
    while worker.poll(tmp_path, "big")[0] == "running" and time.monotonic() < end:
        time.sleep(0.2)
    assert worker.poll(tmp_path, "big") == ("gone", 0) and worker.result(tmp_path, "big") is None


def test_p8_28_a_long_list_is_a_job_with_a_count_and_stop(kb, store, docs, tmp_path, monkeypatch):
    from test_references_api import ARTICLE, PERSON, written
    for i in range(3):
        written(kb, store, docs, {"ref": "@c", "kind": "document", "label": {"en": f"c{i}"},
                                  "bib": {**ARTICLE, "title": f"Work {i}"}, "tags": ["long"]}, agent=PERSON)
    monkeypatch.setattr(reference_list, "SYNC_MAX", 2)
    started = reference_list.make(kb, tag="long", style="ieee", state=tmp_path)
    job = started["job"]
    assert job["kind"] == "list" and job["total"] == 3 and job["state"] == "running"
    ctx = type("Ctx", (), {"state": tmp_path})()
    end = time.monotonic() + 60
    while reference_list.job_view(kb, job["id"], state=tmp_path)["job"]["state"] == "running":
        doc_jobs.tick(kb, ctx, budget=0.2)
        assert time.monotonic() < end
        time.sleep(0.2)
    view = reference_list.job_view(kb, job["id"], state=tmp_path)
    assert view["job"]["state"] == "done" and view["job"]["done"] == 3
    assert len(view["list"]["lines"]) == 3 and view["list"]["style"] == "ieee"

    again = reference_list.make(kb, tag="long", style="apa", state=tmp_path)["job"]
    doc_jobs.tick(kb, ctx, budget=0.2)
    assert doc_jobs.stop(kb, again["id"])["state"] == "stopped"
    with pytest.raises(styles.StyleUnknown):
        reference_list.make(kb, tag="long", style="nope", state=tmp_path)  # the style first: no job for it
