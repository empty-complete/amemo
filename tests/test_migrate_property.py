"""Повторный перенос как свойство (проверка PR 236, круг 6): случайные правки, переносы и переименования с обеих
сторон — в Obsidian (текст, перенос в папку, новое имя файла, новая и удалённая заметка) и в amemo (правка текста,
переименование тега), — затем два переноса подряд. Должно держаться:
(a) второй перенос ничего не меняет;
(b) текст, правленный в amemo, без галочки не заменяется;
(c) ни одна заметка не записана дважды;
(d) записи другого хранилища кристалла без галочки не трогаются;
и переименованный в amemo тег не возвращается."""
import random
import time
from pathlib import Path

import pytest

from amemo import api, db, records, tags

PERSON = "person:alice"

SEEDS = (11, 23, 47)
ROUNDS = 6
BUDGET = 16.0                           # секунд на всё: свойство проверяется, пока укладывается


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")         # уровень 4 — только текст
    db.prepare(pg)
    return pg


def pull(kb, store, docs, vault: Path, **kw) -> dict:
    return api.migration_run(kb, store, docs, agent=PERSON, path=str(vault), **kw)


def payloads(kb, crystal, vault_name: str) -> dict:
    rows = kb.execute("SELECT a.id, r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id "
                      "WHERE a.crystal = %s AND r.payload->'provenance'->>'import_vault' = %s",
                      (crystal, vault_name)).fetchall()
    return {rid: p for rid, p in rows}


class Vault:
    """Хранилище на диске и что в нём: заметка (её «личность») → путь, текст и тег."""

    def __init__(self, root: Path, rng: random.Random):
        self.root, self.rng, self.n = root, rng, 0
        self.notes: dict[int, dict] = {}
        self.retired_tags: set[str] = set()      # переименованы в amemo: новая заметка их не берёт

    def add(self, folder: str = "") -> int:
        self.n += 1
        ident = self.n
        tag = f"тег{self.rng.randint(1, 3)}" if self.rng.random() < 0.6 else None
        tag = None if tag in self.retired_tags else tag
        self.notes[ident] = {"path": f"{folder}Заметка {ident}.md", "title": f"Заметка {ident}",
                             "text": f"Мысль {ident}, вариант 0.", "tag": tag}
        self.save(ident)
        return ident

    def save(self, ident: int) -> None:
        note = self.notes[ident]
        file = self.root / note["path"]
        file.parent.mkdir(parents=True, exist_ok=True)
        tail = f"\n\n#{note['tag']}" if note["tag"] else ""
        file.write_text(f"# {note['title']}\n\n{note['text']}{tail}\n", encoding="utf-8")

    def edit(self, ident: int) -> None:
        note = self.notes[ident]
        note["text"] = f"Мысль {ident}, вариант {self.rng.randint(1, 10**9)}."
        self.save(ident)

    def move(self, ident: int) -> None:
        note = self.notes[ident]
        old = self.root / note["path"]
        name = Path(note["path"]).name
        if self.rng.random() < 0.5:
            note["path"] = f"Папка {self.rng.randint(1, 3)}/{name}"
        else:
            note["path"] = str(Path(note["path"]).parent / f"Новое имя {ident}.md").removeprefix("./")
        if (self.root / note["path"]) == old or (self.root / note["path"]).exists():
            return
        (self.root / note["path"]).parent.mkdir(parents=True, exist_ok=True)
        old.rename(self.root / note["path"])

    def delete(self, ident: int) -> None:
        (self.root / self.notes.pop(ident)["path"]).unlink()


def _record_of(kb, crystal, path: str):
    row = kb.execute("SELECT a.id FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.crystal = %s "
                     "AND r.payload->'provenance'->>'import_vault' = 'Сад' "
                     "AND r.payload->'provenance'->>'import_path' = %s", (crystal, path)).fetchone()
    return row[0] if row else None


@pytest.mark.parametrize("seed", SEEDS)
def test_two_pulls_after_random_changes_on_both_sides(kb, store, docs, tmp_path, seed):
    rng = random.Random(seed)
    started = time.monotonic()
    other = tmp_path / "Работа"
    other.mkdir()
    (other / "README.md").write_text("# README\n\nРабочее хранилище.\n", encoding="utf-8")
    for i in range(3):
        (other / f"Дело {i}.md").write_text(f"# Дело {i}\n\nРабочее дело {i}.\n", encoding="utf-8")
    crystal = pull(kb, store, docs, other, name=f"Сад и работа {seed}")["crystal"]["id"]
    theirs = payloads(kb, crystal, "Работа")
    assert len(theirs) == 4

    vault = Vault(tmp_path / "Сад", rng)
    vault.root.mkdir()
    (vault.root / "README.md").write_text("# README\n\nЛичное хранилище.\n", encoding="utf-8")
    for i in range(8):
        vault.add("Папка 1/" if i % 3 == 0 else "")
    created = 9                                  # заметок, у которых когда-либо была запись (README тоже)
    first = pull(kb, store, docs, vault.root, crystal=crystal)
    assert first["counts"]["atoms"] == created and not first["rejected"], first
    ids = {ident: _record_of(kb, crystal, note["path"]) for ident, note in vault.notes.items()}
    edited: dict[int, str] = {}                  # запись → текст, правленный в amemo
    renamed: set[str] = set()                    # теги, переименованные в amemo

    for _ in range(ROUNDS):
        if time.monotonic() - started > BUDGET:
            break
        touched: set[int] = set()
        for _ in range(rng.randint(1, 3)):
            action = rng.choice(["edit", "move", "move", "add", "delete", "amemo", "amemo", "tag"])
            live = [i for i in vault.notes if i not in touched]
            if action == "add":
                ids[vault.add(rng.choice(["", "Папка 2/"]))] = None
                created += 1
            elif action == "tag":
                used = sorted({n["tag"] for i, n in vault.notes.items() if n["tag"] and ids.get(i)} - renamed)
                if used:
                    old = rng.choice(used)
                    tags.rename(kb, old, f"{old}-новый", agent=PERSON)
                    renamed.add(old)
                    vault.retired_tags.add(old)
            elif live:
                ident = rng.choice(live)
                touched.add(ident)               # одна заметка — одно изменение в источнике за раунд
                if action == "edit":
                    vault.edit(ident)
                elif action == "move":
                    vault.move(ident)
                elif action == "delete":
                    vault.delete(ident)
                elif action == "amemo" and ids.get(ident):
                    rid = ids[ident]
                    body = kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]
                    text = f"Правка в amemo {rng.randint(1, 10**9)}."
                    records.commit(kb, [records.Item("atom", {**body, "body": {"ru": text}}, rid)], agent=PERSON,
                                   reason="правка в amemo")
                    edited[rid] = text
        once = pull(kb, store, docs, vault.root, crystal=crystal)
        assert not once["rejected"], once
        again = pull(kb, store, docs, vault.root, crystal=crystal)
        c = again["counts"]
        # (a) второй перенос ничего не меняет
        assert (c["atoms"], c["revised"], c["elsewhere"], c["links"]) == (0, 0, 0, 0), (seed, once, again)
        for ident, note in vault.notes.items():
            ids[ident] = ids.get(ident) or _record_of(kb, crystal, note["path"])
        mine = payloads(kb, crystal, "Сад")
        # (b) правка в amemo остаётся
        for rid, text in edited.items():
            assert mine[rid]["body"] == {"ru": text}, (seed, rid, mine[rid])
        # (c) ни одна заметка не записана дважды
        assert len(mine) == created, (seed, sorted(p["provenance"]["import_path"] for p in mine.values()))
        paths = [p["provenance"]["import_path"] for p in mine.values()]
        assert len(paths) == len(set(paths)), (seed, paths)
        # (d) другое хранилище не тронуто
        assert payloads(kb, crystal, "Работа") == theirs
        # переименованный тег не возвращается
        for p in mine.values():
            assert not {tags.fold(t) for t in p.get("tags") or []} & {tags.fold(t) for t in renamed}, (seed, p)
