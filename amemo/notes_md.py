"""Заметки Markdown, как в Obsidian: каждая запись отбора — .md-файл в своей папке, запись без папки — в корне;
объект (атом вида проект, документ, …) — такая же заметка (спецификация objects-as-atoms, разд. 4.3). Файлы
источников — в «Источники/» под исходными именами (а не по хэшу, как в подборке amem.bundle/2).

Заметка — YAML-шапка (amemo_id, вид, статус, теги, псевдонимы, «о чём» ссылками [[…]]) и текст: тело записи,
«Решили» отклонения, значения таблицей, формула, таблица, связи и источники ссылками на файлы. Имя файла —
название записи без знаков, запрещённых в именах файлов и ссылках Obsidian; повтор в одной папке — « (2)». Ссылки
между заметками — полным путём без «.md» и с подписью: [[Проекты/Кампус/Нагрузка|Нагрузка]] — так они однозначны
при одинаковых именах.

amemo_id в шапке — для обратной загрузки: тот же файл обновит ту же запись, а не создаст новую."""
from __future__ import annotations

import json
import os
import re
import shutil
import unicodedata
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path

import psycopg

from . import __version__, bundle, lookup, search
from .ids import uuid7
from .objects import NotHere, ObjectError, locate, volume_away
from .ocfl_store import StoreError

FORMAT = "amemo.notes-md/1"
MANIFEST = "amemo-notes.json"
NAME_MAX = 120                       # знаков в имени файла без расширения
_BAD = re.compile(r'[\\/:*?"<>|#^\[\]\x00-\x1f]')
DIRS = {"ru": "Источники", "en": "Sources"}
HEAD = {"ru": ("Значения", "Формула", "Таблица", "Связи", "Источники", "стр."),
        "en": ("Values", "Formula", "Table", "Links", "Sources", "p.")}


def _text(value, lang: str) -> str:
    """Строка на языке lang из LangString; нет — на русском, английском или любом."""
    if isinstance(value, str):
        return value
    if not isinstance(value, dict) or not value:
        return ""
    return value.get(lang) or value.get("ru") or value.get("en") or next(iter(value.values()), "") or ""


def shown_text(payload: dict, lang: str, note: str | None = None) -> tuple[str, dict]:
    """(текст записи в её заметке, тело, в которое этот текст пишется обратно). Текст — body и description, как на
    странице (search.whole_text), и в теле обратно они одно: body. Врозь — у вида со своим description (_part) и
    когда в заметке note нет ни абзаца из description: её выгрузила прежняя версия, она писала одно body, и
    description остаётся на месте, а не пропадает."""
    body, other = _text(payload.get("body"), lang), _text(payload.get("description"), lang)
    if search.own_description(payload):
        return body or (other if note else ""), payload      # прежняя выгрузка без body писала текстом description
    if note is not None and body and other and not search.shares(note, other):
        return body, payload
    return search.whole_text(payload, lang), search.one_text(payload)


def _part(payload: dict, lang: str) -> list[str]:
    """Второй текст вида со своим description — «Решили» отклонения — своим разделом под меткой: 0.1.0a19 режет
    заметку по ней и правкой текста раздел не считает, а parse читает его обратно (второй меткой он кончается)."""
    text = _text(payload.get("description"), lang) if search.own_description(payload) else ""
    return [f"## {search.PART_NAMES[lang]['description']}", "", text.strip(), ""] if text.strip() else []


def _filled(lines: list[str]) -> int:
    return sum(1 for x in "\n".join(lines).splitlines() if x.strip())


def _safe(name: str, fallback: str) -> str:
    """Имя файла без запрещённых знаков, пробелы сжаты, не длиннее NAME_MAX; пустое — fallback."""
    name = _BAD.sub(" ", unicodedata.normalize("NFC", name))
    name = re.sub(r"\s+", " ", name).strip(" .")[:NAME_MAX].strip(" .")
    return name or fallback


def _yaml(value) -> str:
    """Значение шапки: строки и списки — в JSON-записи (это допустимый YAML, кавычки и переводы строк экранированы)."""
    return json.dumps(value, ensure_ascii=False)


class _Names:
    """Пути заметок и файлов: в каждой папке имя занято один раз, повтор — « (2)», « (3)»."""

    def __init__(self) -> None:
        self.taken: set[str] = set()

    def place(self, folder: str, stem: str, ext: str) -> str:
        base = f"{folder}/{stem}" if folder else stem
        path, n = f"{base}{ext}", 1
        while path.lower() in self.taken:
            n += 1
            path = f"{base} ({n}){ext}"
        self.taken.add(path.lower())
        return path


def _folders(conn, ids: list[uuid.UUID]) -> dict[uuid.UUID, str | None]:
    if not ids:
        return {}
    rows = conn.execute("SELECT id, folder FROM atom WHERE id = ANY(%s)", (ids,)).fetchall()
    return {r[0]: r[1] for r in rows}


def _number(x) -> str:
    return f"{x:g}" if isinstance(x, float) else str(x)


def _values(values: list[dict], lang: str, head: tuple) -> list[str]:
    rows = []
    for v in values:
        name = _text(v.get("label"), lang) or v.get("property", "")
        if v.get("amount") is not None:
            amount = _number(v["amount"])
        elif v.get("lower_bound") is not None or v.get("upper_bound") is not None:
            amount = f"{_number(v.get('lower_bound', '…'))}…{_number(v.get('upper_bound', '…'))}"
        else:
            amount = v.get("value_text") or v.get("value_state") or ""
        rows.append(f"| {name} | {amount} | {v.get('unit') or ''} |".replace("\n", " "))
    return [f"## {head[0]}", "", "| | | |", "|---|---|---|", *rows, ""] if rows else []


def _table(table: dict, lang: str, head: tuple) -> list[str]:
    cols = table.get("columns") or []
    if not cols:
        return []
    codes = [c.get("code") for c in cols]
    out = [f"## {head[2]}", "", "| " + " | ".join(_text(c.get("label"), lang) or c.get("code", "") for c in cols) + " |",
           "|" + "---|" * len(cols)]
    for row in table.get("rows") or []:
        cells = [row.get(c) for c in codes] if isinstance(row, dict) else list(row)
        out.append("| " + " | ".join("" if c is None else str(c).replace("|", "\\|").replace("\n", " ")
                                     for c in cells) + " |")
    return [*out, ""]


def export(conn: psycopg.Connection, *, store, out: Path, selection: bundle.Selection, agent: str,
           with_files: bool = True, lang: str = "ru", owner: str | None = None, leave_out: bool = False) -> dict:
    """Записать заметки отбора в zip out и вернуть манифест (format, counts). Отбор и его замыкание — как у
    подборки (bundle.gather): заметка о чём-то тянет за собой и объект. with_files — файлы источников из store.
    owner, leave_out и то, что ответ говорит сверх записанного манифеста, — как у bundle.export."""
    out = Path(out)
    if out.exists():
        raise bundle.BundleError(f"{out.name}: already exists — notes are written to a new place")
    if with_files and store is None:
        raise bundle.BundleError("with_files: the object store is required (store)")
    lang = lang if lang in DIRS else "ru"
    sources_dir = DIRS[lang]
    head = HEAD[lang]
    atoms, left = bundle.gather(conn, selection, owner=owner, leave_out=leave_out)
    folder_of = _folders(conn, list(atoms))
    names = _Names()
    path_of: dict[uuid.UUID, str] = {}
    label_of: dict[uuid.UUID, str] = {}
    for rid in sorted(atoms):
        label = _text(atoms[rid]["payload"].get("label"), lang)
        label_of[rid] = label or f"atm:{rid}"
        path_of[rid] = names.place(folder_of.get(rid) or "", _safe(label, str(rid)), ".md")

    def wiki(rid: uuid.UUID) -> str:
        return f"[[{path_of[rid][:-3]}|{label_of[rid]}]]"

    # источники текущих ревизий и файлы под исходными именами
    found = lookup.revisions_sources(conn, "atom", [r["id"] for r in atoms.values()])
    object_ids = {bundle._ref_uuid(s["object"]) for ss in found.values() for s in ss}
    objects = {o: lookup.get_object(conn, o) for o in sorted(object_ids)}
    file_of: dict[tuple[uuid.UUID, int], str] = {}
    missing: list[str] = []
    links = bundle._links(conn, set(atoms))

    work = out.parent / f".{out.name}.{uuid7()}.part"
    work.mkdir(parents=True)
    try:
        for oid, o in objects.items():
            if not o or o["kind"] != "file":
                continue
            for v in o["versions"]:
                stem, ext = os.path.splitext(_safe(o.get("original_name") or "", str(oid)))
                rel = names.place(sources_dir, stem, ext) if with_files else f"{sources_dir}/{stem}{ext}"
                file_of[(oid, v["n"])] = rel
                if with_files:
                    target = work / rel
                    target.parent.mkdir(parents=True, exist_ok=True)
                    try:
                        shutil.copyfile(locate(conn, store, o["id"], v["n"]), target)      # копия или файл на месте
                    except NotHere as e:
                        if volume_away(conn, store):
                            raise bundle.BundleError(f"obj:{oid} version {v['n']}: the file is not copied from the "
                                                     f"store: {bundle._reason(e)}") from e
                        # файла здесь нет: заметки выходят без него, ссылка не ведёт в пустоту (рецензия lost-5)
                        del file_of[(oid, v["n"])]
                        target.unlink(missing_ok=True)
                        missing.append(f"{o.get('original_name') or 'obj:' + str(oid)} v{v['n']}")
                        continue
                    except (StoreError, ObjectError, OSError) as e:
                        raise bundle.BundleError(f"obj:{oid} version {v['n']}: the file is not copied from the store: "
                                                 f"{bundle._reason(e)}") from e
        counts = {"notes": 0, "files": len(file_of) if with_files else 0}
        for rid, row in atoms.items():
            p = row["payload"]
            about = [wiki(e) for e in (bundle._ref_uuid(a) for a in p.get("about") or []) if e in path_of]
            meta = {"amemo_id": f"atm:{rid}", "kind": row["code"],
                    "status": row["status"], "title": label_of[rid],
                    "tags": p.get("tags") or [], "aliases": p.get("aliases") or [],
                    "codes": p.get("codes") or [], "about": about,
                    "updated": row["recorded_at"].isoformat()}
            lines = ["---", *(f"{k}: {_yaml(v)}" for k, v in meta.items() if v not in ([], None, "")), "---", ""]
            text, _ = shown_text(p, lang)
            if text:
                lines += [text.rstrip(), ""]
            content = p.get("content") or {}
            generated = len(lines)
            lines += _values(content.get("values") or [], lang, head)
            if (formula := content.get("formula")) and formula.get("latex"):
                lines += [f"## {head[1]}", "", "$$", formula["latex"], "$$", ""]
            if content.get("table"):
                lines += _table(content["table"], lang, head)
            mine = [lk for lk in links if bundle._ref_uuid(lk["src"]) == rid and not lk["retired_at"]]
            linked = [(lk["rel"], bundle._ref_uuid(lk["dst"])) for lk in mine]
            linked = [(rel, d) for rel, d in linked if d in path_of]
            if linked:
                lines += [f"## {head[3]}", "", *(f"- {rel}: {wiki(d)}" for rel, d in linked), ""]
            srcs = found.get(row["id"], [])
            if srcs:
                lines += [f"## {head[4]}", ""]
                for s in srcs:
                    oid = bundle._ref_uuid(s["object"])
                    o = objects.get(oid) or {}
                    rel = file_of.get((oid, s["object_version"]))
                    # страница — только у PDF: у текста, таблицы, документа «стр. 1» ничего не говорит
                    name = (rel or o.get("original_name") or "").lower()
                    page = s.get("page") if name.endswith(".pdf") else None
                    ref = (f"[[{rel}{f'#page={page}' if page else ''}]]"
                           if rel else o.get("url") or o.get("original_name") or s["object"])
                    where = f", {head[5]} {page}" if page else ""
                    # one line per source: a quote over several lines of a PDF comes as one line
                    quote = f" — «{' '.join(str(s['quote']).split())}»" if s.get("quote") else ""
                    lines.append(f"- {ref}{where}{quote}")
                lines.append("")
            # what the export writes itself (values, formula, table, links, sources) stands under a marker, also
            # when there is none: a repeated import cuts only there, so a person's own «## Источники» stays theirs
            # with the number of non-empty lines it writes below: more lines there were typed by a person
            lines[generated:generated] = [mark(_filled(lines[generated:])), ""]
            if part := _part(p, lang):
                lines[generated:generated] = [mark(_filled([*part, *lines[generated:]])), "", *part]
            file = work / path_of[rid]
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")
            counts["notes"] += 1
        manifest = {"format": FORMAT, "created_at": datetime.now(timezone.utc).isoformat(), "agent": agent,
                    "amem_version": __version__, "selection": selection.as_json(), "counts": counts,
                    "with_files": with_files, "lang": lang}
        (work / MANIFEST).write_text(json.dumps(manifest, ensure_ascii=False, indent=1), encoding="utf-8")
        part = work.with_name(work.name + ".zip")
        try:
            with zipfile.ZipFile(part, "w") as z:
                for f in sorted(p for p in work.rglob("*") if p.is_file()):
                    name = f.relative_to(work).as_posix()
                    z.write(f, name, compress_type=zipfile.ZIP_DEFLATED if name.endswith((".md", ".json"))
                            else zipfile.ZIP_STORED)
            os.replace(part, out)
        finally:
            part.unlink(missing_ok=True)
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return {**manifest, **bundle.told(missing, left)}


# --- загрузка: .md или zip хранилища Obsidian (план 12, PR 2) ---

_FRONT = re.compile(r"\A---\r?\n(.*?)\r?\n---\r?\n?", re.S)
_H1 = re.compile(r"^#\s+(.+?)\s*$", re.M)
_GENERATED = re.compile(r"^## (?:" + "|".join(re.escape(h) for hs in HEAD.values() for h in hs[:5]) + r")\s*$", re.M)
# the export puts it before the parts it writes itself; older exports have no marker
MARK = "<!-- amemo: generated below -->"           # exports of 445b03d4: without the number of lines


def mark(lines: int) -> str:
    return f"<!-- amemo: generated below: {lines} -->"

BELOW = "the text below the amemo marker is not brought in: move it above the marker"
_MARK = re.compile(r"^<!-- amemo: generated below(?:: (\d+))? -->\s*$", re.M)
_PART = re.compile(r"\s*## (?:" + "|".join(re.escape(names["description"]) for names in search.PART_NAMES.values())
                   + r")[^\S\n]*\n")


def typed_below(tail: str) -> bool:
    """Below the marker are lines the export never writes (a person typed them there): they are not brought in, and
    the import says so. The export writes generated headings, list items, table rows and a $$ block."""
    formula = False
    for line in (tail or "").splitlines():
        bare = line.strip()
        if bare == "$$":
            formula = not formula
            continue
        if formula or not bare or _MARK.match(bare) or _GENERATED.match(bare) or bare.startswith(("- ", "|")):
            continue
        return True
    return False


def split_generated(text: str) -> tuple[str, str]:
    """A text of an older export cut by the rule it was read with: the part before the first heading that looks
    generated, and the rest (a person's own «## Источники» cannot be told apart there)."""
    cut = _GENERATED.search(text or "")
    return ((text[:cut.start()], text[cut.start():]) if cut else (text or "", ""))
SKIP_DIRS = {".obsidian", ".trash", ".git"}


def is_notes(root: Path) -> bool:
    """Папка загрузки — заметки Markdown (а не подборка): нет manifest.json, есть .md."""
    from .migrate import unpacked_root

    # a full copy zipped again lies in one top folder and holds the .md pages of its packs
    if (Path(root) / "manifest.json").is_file() or (unpacked_root(Path(root))[0] / "manifest.json").is_file():
        return False
    return any(_notes(Path(root)))


def _notes(root: Path):
    """Заметки загрузки: .md вне служебных папок; у выгрузки amemo (есть MANIFEST) .md в «Источники/» — файлы
    источников, а не заметки."""
    sources = set(DIRS.values()) if (root / MANIFEST).is_file() else set()
    for f in sorted(root.rglob("*.md")):
        rel = f.relative_to(root)
        if rel.parts[0] in sources:
            continue
        if f.is_file() and not f.is_symlink() and not any(p in SKIP_DIRS or p.startswith(".") for p in rel.parts):
            yield f, rel


def _tags(value) -> list[str]:
    """Теги шапки как написаны (регистр не меняется: «Работа» остаётся «Работа»), без # и повторов; повтор, который
    отличается только регистром, — тот же тег (первое написание остаётся)."""
    items = value if isinstance(value, list) else re.split(r"[,\s]+", value) if isinstance(value, str) else []
    out: list[str] = []
    for t in items:
        t = str(t).strip().lstrip("#").strip()
        if t and ":" not in t.split()[0]:
            out = merge(out, [t])
    return out


def merge(first: list[str], more: list[str]) -> list[str]:
    """first и те теги more, которых в first нет без учёта регистра (первое написание остаётся)."""
    out = list(first)
    for t in more:
        if not any(x.lower() == t.lower() for x in out):
            out.append(t)
    return out


_HEX = re.compile(r"[0-9a-f]{3}|[0-9a-f]{6}|(?=[a-f]*\d)(?:[0-9a-f]{4}|[0-9a-f]{8})", re.I)


def body_tags(text: str) -> list[str]:
    """#теги текста Markdown, как их читает перенос из Obsidian (вне кода, ссылок и адресов, вложенный тег целиком),
    без цветов вида #fff и #1a2b3c — так же, как читает текст полный редактор (web/src/features/write/tokens.ts,
    bodyTags)."""
    from .migrate.obsidian import inline_tags

    return [t for t in inline_tags(text) if not _HEX.fullmatch(t)]


def inspect(root: Path) -> dict:
    """Отчёт загрузки заметок без базы: формат, сколько заметок и сколько из них выгружены из amemo (amemo_id)."""
    notes = list(_notes(Path(root)))
    with_id = 0
    for f, _ in notes:
        m = _FRONT.match(f.read_text(encoding="utf-8", errors="replace")[:4096])
        with_id += bool(m and re.search(r"^amemo_id:", m.group(1), re.M))
    return {"format": "markdown", "counts": {"notes": len(notes), "with_id": with_id}, "ok": True,
            "damaged": [], "unexpected": []}


def parse(text: str, stem: str) -> dict:
    """Заметка → {meta, title, body, tags}: шапка YAML (кривая — как нет её), название — title, первый
    заголовок # или имя файла; у выгруженной из amemo (amemo_id) — без разделов, которые выгрузка дописала сама.
    description — раздел «Решили» отклонения между двумя метками (_part), его правка читается; нет его — None."""
    import yaml

    meta: dict = {}
    m = _FRONT.match(text)
    if m:
        try:
            loaded = yaml.safe_load(m.group(1))
            meta = loaded if isinstance(loaded, dict) else {}
        except yaml.YAMLError:
            meta = {}
        text = text[m.end():]
    cut_by, tail, typed, second = None, "", False, None
    if meta.get("amemo_id"):
        mark = _MARK.search(text)
        cut = mark or _GENERATED.search(text)
        if cut:
            text, tail, cut_by = text[:cut.start()], text[cut.start():], "marker" if mark else "heading"
            if mark:
                below = tail[mark.end() - mark.start():]
                if (named := _PART.match(below)) and (after := _MARK.search(below, named.end())):
                    second = below[named.end():after.start()].strip() or None
                    mark, below = after, below[after.end():]
                written = mark.group(1)
                typed = (sum(1 for x in below.splitlines() if x.strip()) > int(written) if written is not None
                         else typed_below(below))
    title = str(meta.get("title") or "").strip()
    if not title and (h1 := _H1.search(text)) and not text[:h1.start()].strip():
        title, text = h1.group(1), text[h1.end():]
    # tail — the part cut off by a heading (an older export): a note that becomes a new record gets it back;
    # typed — a person wrote text below the marker, which is not brought in
    return {"meta": meta, "title": title or stem, "body": text.strip(), "tags": _tags(meta.get("tags")), "cut": cut_by,
            "tail": tail.strip() if cut_by == "heading" else "", "typed": typed, "description": second}


def summary(given: str, body: str, title: str) -> str:
    """«Простыми словами» — обязательно у атома (шаблон has_label): из шапки, иначе первый абзац текста (до 240
    знаков), иначе название — как делает и редактор интерфейса."""
    first = re.split(r"\n\s*\n", body, maxsplit=1)[0].strip() if body else ""
    return given.strip() or first[:240] or title


def import_(conn: psycopg.Connection, store, docs, root: Path, *, agent: str, dry_run: bool = True,
            lang: str = "ru", crystal=None) -> dict:
    """Заметки папки root (распакованная загрузка) → записи: с amemo_id существующей записи — её новая ревизия
    (если поменялись название, текст или теги), иначе — новая заметка (вид из шапки kind, иначе note) в папке по
    пути файла. Объекты выгрузок до 0.1.0a14 (шапка class) не трогаются; объект с шапкой kind — обычная запись. dry_run — только план. Ответ — как у bundle.import_:
    counts (new, changed, same, skipped — ключи как у подборки), changeset_id, warnings, queued, collisions, complete."""
    from . import check, drafts, folders
    from .check import Proposal

    root = Path(root)
    counts = {"new": 0, "changed": 0, "same": 0, "skipped": 0}
    warnings: list[str] = []
    proposals: list[Proposal] = []
    places: list[str | None] = []
    # каждый тег — в написании пула, как при записи из редактора, и одно на всю загрузку: заметки пишутся вместе
    spell = drafts.Speller(conn)
    for f, rel in _notes(root):
        note = parse(f.read_text(encoding="utf-8", errors="replace"), f.stem)
        meta = note["meta"]
        if note["typed"]:
            warnings.append(f"{rel.as_posix()}: {BELOW}")
        folder = rel.parent.as_posix() if rel.parent.as_posix() != "." else None
        if meta.get("class"):
            counts["skipped"] += 1
            continue
        ref = str(meta.get("amemo_id") or "")
        current = None
        if ref.startswith(("atm:", "ent:")):
            try:
                current = bundle._current(conn, "atom", {bundle._ref_uuid(ref)}).get(bundle._ref_uuid(ref))
            except (ValueError, bundle.BundleError):
                current = None
            if current is None:
                warnings.append(f"{rel.as_posix()}: записи {ref} в кристалле нет — загружается как новая")
        if current is not None:
            shown, p = shown_text(current["payload"], lang, note["body"])    # как в выгрузке: тот же текст — не правка
            p = dict(p)
            # an older export cut at the first heading that looked generated: compare with the record cut the same
            # way, and keep its tail when writing, so a person's own section after such a heading stays
            tail = ""
            if note.get("cut") == "heading":
                shown, tail = split_generated(shown)
                shown = shown.strip()
            # #теги текста — только те, которых в тексте записи не было: выгрузка обратно без правок — не правка
            had = {t.lower() for t in body_tags(shown or "")}
            # теги, что уже стоят на записи, — как стоят: пул без выведенных записей переписал бы их без правки
            own = set(p.get("tags") or [])
            tags = merge(note["tags"], [t for t in body_tags(note["body"]) if t.lower() not in had])
            note["tags"] = merge([], [t if t in own else spell([t])[0] for t in tags])
            before = (_text(p.get("label"), lang).strip(), shown.strip(), p.get("tags") or [])
            decided = note["description"]
            if decided == _text(p.get("description"), lang).strip():
                decided = None
            if before == (note["title"].strip(), note["body"].strip(), note["tags"]) and not decided:
                counts["same"] += 1
                continue
            p["label"] = {**(p.get("label") or {}), lang: note["title"]}
            if note["body"] != shown:
                text = note["body"] + (f"\n\n{tail.strip()}" if tail.strip() else "")
                p["body"] = {**(p.get("body") or {}), lang: text} if text else p.get("body")
            if decided:
                p["description"] = {**(p.get("description") or {}), lang: decided}
            p["tags"] = note["tags"] or None
            proposals.append(Proposal("atom", {k: v for k, v in p.items() if v is not None}, current["record_id"]))
            counts["changed"] += 1
        else:
            if note["tail"]:                  # an older export becomes a new record: nothing of its text is lost
                note["body"] = f"{note['body']}\n\n{note['tail']}".strip()
            note["tags"] = spell(merge(note["tags"], body_tags(note["body"])))
            plain = summary(str(meta.get("summary") or meta.get("description") or ""), note["body"], note["title"])
            payload = {"ref": f"@n{len(proposals)}", "kind": str(meta.get("kind") or "note"),
                       "label": {lang: note["title"]}, "summary_plain": {lang: plain}, "basis": "author"}
            if note["body"]:
                payload["body"] = {lang: note["body"]}
            if note["description"]:
                payload["description"] = {lang: note["description"]}
            if note["tags"]:
                payload["tags"] = note["tags"]
            proposals.append(Proposal("atom", payload))
            counts["new"] += 1
        places.append(folder)
    out = {"changeset_id": None, "counts": counts, "queued": [], "warnings": warnings, "collisions": [],
           "complete": True}
    if dry_run or not proposals:
        return out
    # crystal — кристалл новых заметок (amemo.crystals), None — основной; правка заметки её не переносит
    made = check.submit(conn, store, docs, proposals, agent=agent, reason="загрузка заметок Markdown",
                        crystal=crystal)
    if made.state != "approved":
        raise bundle.BundleError("the notes are not written: " + "; ".join(
            f"{i.get('where', '')}: {i.get('message', i.get('code', ''))}"
            for i in (made.report.get("issues") or [])[:5] if i.get("severity") == "violation"))
    # записи ответа — в порядке предложений (check.submit: план за планом)
    for rec, folder in zip(made.records, places):
        folders.move(conn, f"atm:{rec['record_id']}", folder, agent=agent)
    return out | {"changeset_id": str(made.changeset_id), "queued": made.queued, "complete": made.complete}
