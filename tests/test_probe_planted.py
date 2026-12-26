"""Probe only: the proof test notices a batch projection that skips the last record of a page."""
import pytest

from amemo import search
from test_sync_page_projection import test_a_read_by_pages_writes_the_rows_of_main

pytest_plugins = ["test_team_service", "sync_support"]


def test_probe_the_proof_notices_a_skipped_record(two, monkeypatch):
    real = search.refresh_records

    def skipping(conn, target, record_ids):
        ids = list(record_ids)
        real(conn, target, ids[:-1] if len(ids) > 1 else ids)
    monkeypatch.setattr(search, "refresh_records", skipping)
    with pytest.raises(AssertionError):
        test_a_read_by_pages_writes_the_rows_of_main(two, monkeypatch)
