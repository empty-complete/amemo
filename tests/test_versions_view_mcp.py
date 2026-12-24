"""amemo_search tells an agent of a newer version in a cloud crystal it may read (review 2026-12-24, view-11): the
short hit list keeps other_version, and the record stands once."""
from test_mcp import call, connect, sync
from versions_support import cloud_crystal, cloud_edit, twin, write

pytest_plugins = ["test_service_write", "test_cli"]


def test_amemo_search_keeps_the_mark_of_a_newer_cloud_version(env, kb):
    lab = cloud_crystal(kb)
    body = {"kind": "note", "label": {"ru": "Кронштейн стальной"}, "summary_plain": {"ru": "Кронштейн стальной"},
            "basis": "author"}
    mine = write(kb, body, status="verified")
    cloud = twin(kb, mine, lab)
    cloud_edit(kb, cloud, {"summary_plain": {"ru": "Кронштейн стальной, правка на сервере"}})

    async def main():
        async with connect(env) as client:
            err, found = await call(client, "amemo_search", query="кронштейн стальной")
            assert not err, found
            refs = [i["ref"] for i in found["items"]]
            assert refs.count(f"atm:{mine}") == 1 and f"atm:{cloud}" not in refs
            item = next(i for i in found["items"] if i["ref"] == f"atm:{mine}")
            assert item["other_version"]["state"] == "newer" and item["other_version"]["ref"] == f"atm:{cloud}"
    sync(main)
