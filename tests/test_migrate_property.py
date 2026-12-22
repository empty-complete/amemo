"""Повторный перенос как свойство (проверка PR 236): правки, переносы и переименования с обеих сторон, затем два
переноса подряд. Каждое зерно начинается с одного и того же списка, в котором есть все действия (правка в amemo и два
переноса файла, выгрузка поверх заметки, распакованная выгрузка, новая заметка под старым именем, переименование
папки, в том числе на пути другого хранилища, пустая заметка, объединение, перенос записи в другой кристалл, первый перенос без import_vault, дневные
заметки в обоих хранилищах), потом — случайные раунды; число раундов постоянное. Должно держаться:
(a) второй перенос ничего не меняет;
(b) текст, правленный в amemo, без галочки не заменяется;
(c) ни одна заметка не записана дважды;
(d) записи другого хранилища кристалла без галочки не трогаются;
и переименованный в amemo тег не возвращается."""
import itertools
import random
import zipfile
from pathlib import Path

import pytest

from amemo import api, bundle, crystals, db, merges, notes_md, records, tags
from amemo.migrate import writer

PERSON = "person:alice"
SEEDS = (11, 47)
ROUNDS = 4                              # случайных раундов после списка
DAYS = [f"Дневник/2026-01-0{d}.md" for d in range(1, 4)]
THEIRS = ("SELECT a.id, r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id "
          "WHERE r.payload->'provenance'->>'import_vault' = 'Работа'")


@pytest.fixture
def kb(pg, monkeypatch):
    monkeypatch.setenv("AMEMO_BACKEND", "none")         # уровень 4 — только текст
    db.prepare(pg)
    return pg


def pull(kb, store, docs, root: Path, **kw) -> dict:
    return api.migration_run(kb, store, docs, agent=PERSON, path=str(root), **kw)


def body_of(kb, rid) -> dict:
    return kb.execute("SELECT payload FROM atom_current WHERE atom_id = %s", (rid,)).fetchone()[0]


def garden_records(kb) -> dict:
    """Записи «Сада» во всех кристаллах: первый перенос шёл без import_vault, и признанное хранилище его не пишет."""
    return dict(kb.execute("SELECT a.id, r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id "
                           "WHERE r.payload->'provenance'->>'import_source' = 'obsidian' "
                           "AND r.payload->'provenance'->>'import_vault' IS NULL").fetchall())


def exported(kb, store, tmp_path, rid) -> str:
    """Текст выгрузки одной записи (как «Выгрузить» в приложении)."""
    out = tmp_path / f"{rid}.zip"
    notes_md.export(kb, store=store, out=out, selection=bundle.Selection(refs=(f"atm:{rid}",)), agent=PERSON)
    with zipfile.ZipFile(out) as z:
        [name] = [n for n in z.namelist() if n.endswith(".md")]
        text = z.read(name).decode("utf-8")
    out.unlink()
    return text


class Garden:
    """Хранилище «Сад» на диске: заметка («личность») → путь."""

    def __init__(self, root: Path, rng: random.Random):
        self.root, self.rng, self.n = root, rng, 0
        self.files: dict[int, str] = {}
        self.retired_tags: set[str] = set()
        root.mkdir()

    def write(self, ident: int, text: str) -> None:
        file = self.root / self.files[ident]
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")

    def add(self, path: str | None = None, text: str | None = None) -> int:
        self.n += 1
        ident = self.n
        self.files[ident] = path or f"Заметка {ident}.md"
        if text is None:
            tag = f"тег{self.rng.randint(1, 3)}" if self.rng.random() < 0.6 else None
            tag = None if tag in self.retired_tags else tag
            text = f"# Заметка {ident}\n\nМысль {ident}, вариант 0.\n" + (f"\n#{tag}\n" if tag else "")
        self.write(ident, text)
        return ident

    def text(self, ident: int) -> str:
        return (self.root / self.files[ident]).read_text(encoding="utf-8")

    def edit(self, ident: int) -> None:
        self.write(ident, self.text(ident).rstrip() + f"\n\nДописано {self.rng.randint(1, 10**9)}.\n")

    def move(self, ident: int, rename: bool) -> None:
        name = Path(self.files[ident]).name
        target = f"Новое имя {ident}.md" if rename else f"Папка {self.rng.randint(2, 4)}/{name}"
        if target == self.files[ident] or (self.root / target).exists():
            return
        (self.root / target).parent.mkdir(parents=True, exist_ok=True)
        (self.root / self.files[ident]).rename(self.root / target)
        self.files[ident] = target

    def unique(self, ident: int) -> bool:
        """Содержание непустое и ни у кого больше: такой файл можно переименовать (пару найдёт содержание)."""
        text = self.text(ident)
        return bool(text.strip()) and sum(1 for i in self.files if self.text(i) == text) == 1


@pytest.mark.parametrize("seed", SEEDS)
def test_two_pulls_after_changes_on_both_sides(kb, store, docs, tmp_path, seed, monkeypatch):
    rng = random.Random(seed)
    work = tmp_path / "Работа"
    for path, text in {"README.md": "# README\n\nРабочее.\n", "Проекты/План.md": "# План\n\nРабочий план.\n",
                       "Проекты/Итоги.md": "# Итоги\n\nРабочие итоги.\n",
                       **{f"Дело {i}.md": f"# Дело {i}\n\nДело {i}.\n" for i in range(3)},
                       **{d: f"# {d}\n\nРабочий день.\n" for d in DAYS}}.items():
        (work / path).parent.mkdir(parents=True, exist_ok=True)
        (work / path).write_text(text, encoding="utf-8")
    crystal = pull(kb, store, docs, work, name=f"Сад и работа {seed}")["crystal"]["id"]
    theirs = dict(kb.execute(THEIRS).fetchall())
    team = crystals.create(kb, f"Команда {seed}", agent=PERSON)["id"]

    garden = Garden(tmp_path / "Сад", rng)
    garden.add("README.md", "# README\n\nЛичное.\n")          # те же пути, что у «Работы»
    for d in DAYS:
        garden.add(d, f"# {d}\n\nЛичный день {d}.\n")
    x = [garden.add(f"Папка 1/Заметка {garden.n + 1}.md" if i % 3 == 0 else None) for i in range(8)]
    garden.add("Пустая.md", "")
    for name in ("План", "Итоги"):                            # «Папка 5» станет «Проекты» — путями «Работы»
        garden.add(f"Папка 5/{name}.md", f"# {name}\n\nЛичное: {name}.\n")
    for name in ("Шаблон А", "Шаблон Б"):
        garden.add(f"Папка 1/{name}.md", "# Шаблон\n\nШаблон.\n")
    with monkeypatch.context() as old:                         # первый перенос — версией без import_vault
        made = writer.payload
        old.setattr(writer, "payload", lambda note, kind, attachments=None, vault=None: made(note, kind, attachments))
        first = pull(kb, store, docs, garden.root, crystal=crystal)
    assert not first["rejected"], first
    created = len(garden.files)
    assert len(garden_records(kb)) == created
    edited: dict = {}                            # запись → тело, правленное в amemo
    renamed: set[str] = set()
    still: set[int] = set()                      # копии выгрузки, слитые и ушедшие: их файлы больше не трогают
    no_rename: set[int] = set()                  # запись помнит старое содержание: новое имя её не найдёт

    def rid_of(ident):
        path = garden.files[ident]
        return next((rid for rid, p in garden_records(kb).items() if p["provenance"].get("import_path") == path), None)

    def amemo_edit(ident):
        rid = rid_of(ident)
        if rid is None:
            return
        body = {**body_of(kb, rid), "body": {"ru": f"Правка в amemo {rng.randint(1, 10**9)}."}}
        records.commit(kb, [records.Item("atom", body, rid)], agent=PERSON, reason="правка в amemo")
        edited[rid] = body_of(kb, rid)
        no_rename.add(ident)

    def scripted():
        nonlocal created
        amemo_edit(x[1])                                         # правка в amemo, два переноса файла, правка файла
        yield "amemo edit"
        garden.move(x[1], rename=False)
        yield "move"
        garden.move(x[1], rename=True)
        yield "rename"
        garden.edit(x[1])
        yield "edit after the amemo edit"
        garden.write(x[2], exported(kb, store, tmp_path, rid_of(x[2])))
        yield "export in place"
        copy = garden.add(f"Выгрузка/{Path(garden.files[x[3]]).name}", exported(kb, store, tmp_path, rid_of(x[3])))
        still.add(copy)
        created += 1
        yield "unpacked export"
        old_path = garden.files[x[4]]
        garden.move(x[4], rename=True)
        garden.add(old_path, "# Под старым именем\n\nСовсем новая.\n")
        created += 1
        yield "new note under an old name"
        for ident, path in list(garden.files.items()):
            if path.startswith("Папка 1/"):
                target = path.replace("Папка 1/", "Папка 1 новая/", 1)
                (garden.root / target).parent.mkdir(parents=True, exist_ok=True)
                (garden.root / path).rename(garden.root / target)
                garden.files[ident] = target
        yield "folder rename"
        for ident, path in list(garden.files.items()):
            if path.startswith("Папка 5/"):
                target = path.replace("Папка 5/", "Проекты/", 1)
                (garden.root / target).parent.mkdir(parents=True, exist_ok=True)
                (garden.root / path).rename(garden.root / target)
                garden.files[ident] = target
        yield "folder rename onto paths of the other vault"
        garden.add("Пустая 2.md", "")
        created += 1
        yield "empty note"
        survivor = rid_of(x[5])
        merges.merge(kb, survivor, rid_of(x[6]), agent=PERSON)
        edited[survivor] = body_of(kb, survivor)
        still.add(x[6])
        no_rename.add(x[5])
        yield "merge"
        crystals.move(kb, team, [f"atm:{rid_of(x[7])}"], agent=PERSON)
        still.add(x[7])
        yield "move to another crystal"

    def randomly():
        nonlocal created
        for n in range(ROUNDS):
            touched: set[int] = set()
            for _ in range(rng.randint(1, 3)):
                action = rng.choice(["edit", "move", "rename", "add", "amemo", "amemo", "tag"])
                live = [i for i in garden.files if i not in touched and i not in still]
                if action == "add":
                    garden.add(rng.choice([None, f"Папка 2/Заметка {garden.n + 1}.md"]))
                    created += 1
                elif action == "tag":
                    used = sorted({t for p in garden_records(kb).values() for t in p.get("tags") or []} - renamed
                                  - {f"{t}-новый" for t in renamed})
                    if used:
                        old = rng.choice(used)
                        tags.rename(kb, old, f"{old}-новый", agent=PERSON)
                        renamed.add(old)
                        garden.retired_tags.add(old)
                        edited.update({rid: body_of(kb, rid) for rid in edited})
                elif live:
                    ident = rng.choice(live)
                    touched.add(ident)                  # одна заметка — одно изменение в источнике за раунд
                    if action == "edit":
                        garden.edit(ident)
                        if ident in no_rename or rid_of(ident) in edited:
                            no_rename.add(ident)
                    elif action == "move" or (action == "rename" and (ident in no_rename or not garden.unique(ident))):
                        garden.move(ident, rename=False)
                    elif action == "rename":
                        garden.move(ident, rename=True)
                    else:
                        amemo_edit(ident)
            yield f"random round {n}"

    for step in itertools.chain(scripted(), randomly()):        # each action, then two pulls, then the next one
        once = pull(kb, store, docs, garden.root, crystal=crystal)
        assert not once["rejected"], (seed, step, once)
        again = pull(kb, store, docs, garden.root, crystal=crystal)
        c = again["counts"]
        # (a) второй перенос ничего не меняет
        assert (c["atoms"], c["revised"], c["elsewhere"], c["links"]) == (0, 0, 0, 0), (seed, step, once, again)
        mine = garden_records(kb)
        # (b) правка в amemo остаётся
        for rid, body in edited.items():
            assert mine[rid]["body"] == body["body"], (seed, step, rid, mine[rid])
        # (c) ни одна заметка не записана дважды
        assert len(mine) == created, (seed, step, sorted(p["provenance"]["import_path"] for p in mine.values()))
        # (d) другое хранилище не тронуто
        assert dict(kb.execute(THEIRS).fetchall()) == theirs, (seed, step)
        # переименованный тег не возвращается
        for p in mine.values():
            assert not {tags.fold(t) for t in p.get("tags") or []} & {tags.fold(t) for t in renamed}, (seed, step, p)
