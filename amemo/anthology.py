"""Антология — подборка проверенного и предпочтительного с читаемым отчётом (подпроект 5, часть F).

Отбор: действующие записи со статусом verified и те auto_verified, чей нынешний текст сравнили с источником или
последним писал человек (условия отбора — как у bundle.Selection, статусы заменяются на эти). Атомы с rank deprecated
не входят. Если об одной записи есть несколько значений одного параметра и среди них есть preferred, в
антологию идут только preferred — у получателя не будет двух значений там, где база уже выбрала одно.

Подборка пишется тем же bundle.export (формат amem.bundle/1, импорт — bundle.import_). Отчёт — самодостаточная
HTML-страница: записи по полю «О чём», значения, суть, источники с местом и цитатой.
"""

from __future__ import annotations

import html
import uuid
from collections import defaultdict
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path

import psycopg

from . import bundle, lang, lookup, review
from .bundle import BundleError, Selection

ANTHOLOGY_STATUSES = ("verified", "auto_verified")
# auto_verified сам по себе — только пройденная автопроверка или сравнение прежнего текста
_STANDS = f"rec.status = 'verified' OR {review.proof_sql('rec.id', 'r.n')} IS NOT NULL"


# что нужно отбору от записи: тел тысяч записей ради ранга он не читает
_COLUMNS = ("rec.id, coalesce(rec.origin, rec.id), r.payload->>'rank', "
            "CASE WHEN rec.kind = 'parameter' THEN r.payload->'about' END, "
            f"CASE WHEN rec.kind = 'parameter' THEN r.payload#>>'{{content,values,0,property}}' END, {_STANDS}")


def _chosen(conn: psycopg.Connection, selection: Selection, owner: str | None) -> dict[uuid.UUID, uuid.UUID]:
    """Атомы антологии по отбору selection: id → общий id версий одной записи в разных кристаллах. «Тот же параметр» —
    те же записи в about и то же свойство первого значения."""
    rows = bundle._select(conn, replace(selection, statuses=ANTHOLOGY_STATUSES), owner,  # noqa: SLF001 — отбор подборки
                          _COLUMNS)
    kept: dict[uuid.UUID, uuid.UUID] = {}
    groups: dict[tuple, dict[bool, list[uuid.UUID]]] = defaultdict(lambda: {True: [], False: []})
    for aid, record, rank, about, prop, stands in rows:
        if rank == "deprecated" or not stands:
            continue
        kept[aid] = record
        if about and prop:
            groups[tuple(sorted(about)), prop][rank == "preferred"].append(aid)
    for ids in groups.values():
        if ids[True]:
            for aid in ids[False]:
                del kept[aid]
    return kept


def select(conn: psycopg.Connection, selection: Selection = Selection(), owner: str | None = None) -> list[str]:
    """Ссылки atm: атомов антологии по отбору selection (статусы заменяются на ANTHOLOGY_STATUSES), упорядоченные;
    owner — чьи записи «mine» в selection.authors."""
    return [f"atm:{aid}" for aid in sorted(_chosen(conn, selection, owner), key=str)]


def count(conn: psycopg.Connection, selection: Selection, *, owner: str | None = None, private: bool = True) -> dict:
    """bundle.count для антологии: records — войдут, private — вошли бы ещё с include_private; устаревших в ней нет."""
    taken = set(_chosen(conn, selection if private else replace(selection, include_private=False), owner).values())
    hidden = set(_chosen(conn, replace(selection, include_private=True), owner).values()) - taken if private else ()
    return {"records": len(taken), "outdated": 0, "private": len(hidden)}


def _text(value) -> str:
    """Текст LangString на языке вызова (amemo.lang.current()) с заменой на другой слот; пусто — «»."""
    return lang.pick(value, lang.current()) or ""


def _label(payload: dict) -> str:
    return _text(payload.get("label"))


def _value_text(v: dict) -> str:
    unit = v.get("unit") or ""
    if v.get("value_text"):
        return f"{v['value_text']} {unit}".strip()
    if v.get("amount") is not None:
        return f"{v['amount']:g} {unit}".strip()
    lo, hi = v.get("lower_bound"), v.get("upper_bound")
    if lo is not None or hi is not None:
        return f"{'' if lo is None else f'{lo:g}'}…{'' if hi is None else f'{hi:g}'} {unit}".strip()
    return ""


def default_title() -> str:
    return "Anthology" if lang.current() == "en" else "Антология"


def _record_noun(count: int, english: bool) -> str:
    if english:
        return "record" if count == 1 else "records"
    if 11 <= count % 100 <= 14:
        return "записей"
    if count % 10 == 1:
        return "запись"
    if 2 <= count % 10 <= 4:
        return "записи"
    return "записей"


def _place(selectors: list[dict], english: bool) -> str:
    out = []
    prefixes = {"page": "p. " if english else "с. ", "sheet": "sheet " if english else "лист "}
    for s in selectors or ():
        t, v = s.get("type"), s.get("label") or s.get("value")
        out.append(f"{prefixes.get(t, '')}{v}")
    return ", ".join(out)


def report(conn: psycopg.Connection, refs: list[str], *, title: str | None = None) -> str:
    """HTML-отчёт по записям refs: группы по полю «О чём» (about), в группе — запись, значения, суть, источники."""
    language = lang.current() or "ru"
    english = language == "en"
    if title is None:
        title = default_title()
    basis_label = "basis" if english else "основание"
    sources_label = "Sources" if english else "Источники"
    ids = {uuid.UUID(r.split(":", 1)[1]) for r in refs}
    atoms = bundle._current(conn, "atom", ids)  # noqa: SLF001
    about_ids = {uuid.UUID(a.split(":", 1)[1]) for r in atoms.values() for a in r["payload"].get("about") or ()}
    subjects = bundle._current(conn, "atom", about_ids)  # noqa: SLF001
    found = lookup.revisions_sources(conn, "atom", [r["id"] for r in atoms.values()])
    names: dict[str, str] = {}

    def object_name(oid: str) -> str:
        if oid not in names:
            o = lookup.get_object(conn, oid) or {}
            names[oid] = o.get("original_name") or o.get("url") or oid
        return names[oid]

    groups: dict[str, list[dict]] = defaultdict(list)
    for r in atoms.values():
        about = r["payload"].get("about") or []
        key = f"atm:{about[0].split(':', 1)[1]}" if about else ""          # ent: — тот же адрес, что atm:
        groups[key].append(r)

    def group_title(ref: str) -> str:
        if not ref:
            return "Other" if english else "Прочее"
        row = subjects.get(uuid.UUID(ref.split(":", 1)[1]))
        return _label(row["payload"]) if row else ref

    e = html.escape
    parts = []
    for key in sorted(groups, key=lambda k: (k == "", group_title(k))):
        items = []
        for r in sorted(groups[key], key=lambda x: _label(x["payload"])):
            p = r["payload"]
            vals = ", ".join(t for t in (_value_text(v) for v in (p.get("content") or {}).get("values") or ()) if t)
            srcs = []
            for s in found.get(r["id"]) or ():
                quote = f" — «{e(s['quote'])}»" if s.get("quote") else ""
                srcs.append(f"<li>{e(object_name(str(s['object'])))}"
                            f"{', ' + e(_place(s['selectors'], english)) if s.get('selectors') else ''}{quote}</li>")
            basis = p.get("basis")
            basis_text = f" · {basis_label}: {e(basis)}" if basis and not srcs else ""
            sources_html = f'<ul class=src aria-label="{sources_label}">{"".join(srcs)}</ul>' if srcs else ""
            items.append(
                "<article>"
                f"<h3>{e(_label(p))}</h3>"
                f"<p class=meta>{e(p.get('kind', ''))}{' · ' + e(vals) if vals else ''}"
                f"{basis_text}</p>"
                f"{'<p>' + e(_text(p.get('summary_plain'))) + '</p>' if p.get('summary_plain') else ''}"
                f"{sources_html}"
                f"<p class=ref>atm:{r['record_id']}</p>"
                "</article>")
        parts.append(f"<section><h2>{e(group_title(key))}</h2>{''.join(items)}</section>")
    made = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    count = len(atoms)
    selection_label = "verified and preferred" if english else "проверенное и предпочтительное"
    lead = f"{count} {_record_noun(count, english)} · {selection_label}"
    return (
        f"<!doctype html><html lang={language}><meta charset=utf-8>"
        "<meta name=viewport content='width=device-width, initial-scale=1'>"
        f"<title>{e(title)}</title>"
        "<style>body{font:16px/1.55 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;"
        "color:#1d1f24;background:#fbfbfd}h1{font-size:1.6rem;margin:0 0 .25rem}h2{font-size:1.15rem;margin:2rem 0 .5rem;"
        "border-bottom:1px solid #d8dbe2;padding-bottom:.25rem}h3{font-size:1rem;margin:1rem 0 .15rem}"
        ".meta,.ref,.lead{color:#5b6070;font-size:.875rem;margin:0}.ref{font-family:ui-monospace,monospace;font-size:.75rem}"
        "ul.src{margin:.25rem 0;padding-left:1.1rem;font-size:.9rem}"
        "@media (prefers-color-scheme:dark){body{color:#e8eaef;background:#16181d}h2{border-color:#33363f}"
        ".meta,.ref,.lead{color:#a2a7b4}}</style>"
        f"<h1>{e(title)}</h1><p class=lead>{lead} · {made}</p>"
        + "".join(parts) + "</html>")


def export(conn: psycopg.Connection, *, store, folder: Path, agent: str, selection: Selection = Selection(),
           with_files: bool = False, title: str | None = None, owner: str | None = None,
           leave_out: bool = False) -> dict:
    """Записать антологию подборкой в folder (zip, если имя кончается на .zip) и вернуть
    {"manifest": ответ bundle.export, "refs": атомы, "report": HTML-отчёт}. Пустой отбор — BundleError bundle_empty.
    owner и leave_out — как у bundle.export; оставленных дома записей нет и в отчёте."""
    refs = select(conn, selection, owner)
    if not refs:
        raise BundleError("the anthology is empty: the selection has no records of yours and none compared with a "
                          "source", code="bundle_empty")
    ids = [uuid.UUID(ref.split(":", 1)[1]) for ref in refs]
    found = {r[0] for r in conn.execute("SELECT DISTINCT status FROM atom WHERE id = ANY(%s::uuid[])", (ids,))}
    kept: list[str] = []
    html = ""

    def reading(included: set[uuid.UUID]) -> str:
        # В отчёте только выбранные записи той версии, которая вошла в подборку.
        nonlocal html
        kept.extend(ref for aid, ref in zip(ids, refs, strict=True) if aid in included)
        html = report(conn, kept, title=title)
        return html

    manifest = bundle.export(conn, store=store, folder=folder, agent=agent, with_files=with_files, leave_out=leave_out,
                             reading=reading,
                             selection=Selection(refs=tuple(refs), include_private=selection.include_private,
                                                 statuses=tuple(s for s in ANTHOLOGY_STATUSES if s in found)))
    return {"manifest": manifest, "refs": kept, "report": html}
