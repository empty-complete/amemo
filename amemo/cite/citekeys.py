"""Метка ссылки (литература, 8.3): ключ для \\cite и для источников bib:метка.

- Ставится один раз, в ASCII, единственная в базе: фамилия первого автора и год («kolmogorov1941»), при занятом
  имени — хвост a, b, …. Машина её больше не меняет: правка года, названия или объединение метку не трогают.
- Главная метка — bib["citation-key"] (её ставит служба там, где начинается ревизия: check._card_body). Каждое имя,
  которое было у карточки, — строка cite_key; main — текущее. У полученного тела, где метки нет, главная строка
  cite_key ставится без правки тела: тело чужое.
- bib:метка разрешается, только когда имя есть ровно у одной действующей карточки (resolve).
"""
from __future__ import annotations

import re
import uuid

from .. import visibility
from . import translit

RETIRED = ("rejected", "deprecated", "superseded")
MAX = 64


def _base(bib: dict) -> str:
    who = ""
    for person in bib.get("author") or bib.get("editor") or []:
        if isinstance(person, dict):
            who = str(person.get("family") or person.get("literal") or "").strip()
            if who:
                break
    if not who:
        who = str(bib.get("number") or "").strip() if bib.get("type") in ("standard", "legislation", "patent") else ""
    if not who:
        words = [w for w in re.split(r"\W+", str(bib.get("title") or "")) if len(w) > 2]
        who = words[0] if words else ""
    stem = re.sub(r"[^a-z0-9]", "", translit.ascii(who).lower())[:24] or "card"
    if stem[0].isdigit():
        stem = "n" + stem
    issued = bib.get("issued")
    year = ""
    if isinstance(issued, dict):
        parts = issued.get("date-parts") or []
        good = isinstance(parts, list) and parts and isinstance(parts[0], list) and parts[0]
        year = str(parts[0][0]) if good else str(issued.get("raw") or "")[:4]
    elif issued:
        year = str(issued)[:4]
    return stem + (year if re.fullmatch(r"\d{4}", year) else "")


def _tail(n: int) -> str:
    """0 → «», 1 → «a», 26 → «z», 27 → «aa»."""
    out = ""
    while n > 0:
        n -= 1
        out = chr(ord("a") + n % 26) + out
        n //= 26
    return out


def make(bib: dict, taken) -> str:
    """Новая метка карточки, которой нет среди taken (множество или функция «имя занято»)."""
    busy = taken if callable(taken) else (lambda k: k in taken)
    base = _base(bib)
    n = 0
    while n < 27 and busy(base + _tail(n)):
        n += 1
    if n < 27:
        return base + _tail(n)
    # за буквами имена идут подряд (занятое не освобождается), и конец ряда ищется делением пополам: у тысяч
    # «Отчёт N» перебор спрашивал базу о каждом прежнем имени
    low, high = 26, 52
    while busy(base + _tail(high)):
        low, high = high, high * 2
    while high - low > 1:
        mid = (low + high) // 2
        if busy(base + _tail(mid)):
            low = mid
        else:
            high = mid
    return base + _tail(high)


def valid(key) -> bool:
    return isinstance(key, str) and 0 < len(key) <= MAX and re.fullmatch(r"[^\s{}%#\\,~]+", key) is not None


def names_of(cards: list[dict]) -> list[tuple[dict, list[str]]]:
    """The labels a written file gives each card (reference_list.collect: key, keys, also): the main ones of all cards are
    reserved first, a taken or invalid one gets a tail; then each valid other name not taken yet (files-lists-6)."""
    taken: set[str] = set()
    mains = []
    for card in cards:
        key = card.get("key") if valid(card.get("key")) else None
        key = key if key and key not in taken else make(card.get("bib") or {}, taken)
        taken.add(key)
        mains.append(key)
    out = []
    for card, key in zip(cards, mains):
        names = [key]
        for other in [*(card.get("keys") or []), *(card.get("also") or [])]:
            if valid(other) and other not in taken:
                taken.add(other)
                names.append(other)
        out.append((card, names))
    return out


def _taken(conn, reserved=()):
    return lambda k: k in reserved or conn.execute("SELECT 1 FROM cite_key WHERE key = %s LIMIT 1",
                                                   (k,)).fetchone() is not None


def main(conn, atom_id: uuid.UUID) -> str | None:
    row = conn.execute("SELECT key FROM cite_key WHERE atom_id = %s AND main", (atom_id,)).fetchone()
    return row[0] if row else None


def fill(conn, bib: dict, old_bib: dict | None, atom_id: uuid.UUID | None, reserved=()) -> dict:
    """bib новой ревизии с меткой: прежняя метка остаётся, если человек её не сменил; у карточки без метки —
    главная строка cite_key (метка до этой части или полученная), иначе новая."""
    if valid(bib.get("citation-key")):
        return bib
    keep = (old_bib or {}).get("citation-key")
    if not valid(keep) and atom_id is not None:
        keep = main(conn, atom_id)
    return {**bib, "citation-key": keep if valid(keep) else make(bib, _taken(conn, reserved or ()))}


def _origin(by: str | None) -> str:
    if isinstance(by, str) and by.startswith("person:"):
        return "person"
    return "import" if by in ("import", "zotero") else "made"


def sync(conn, atom_id: uuid.UUID, payload: dict | None) -> None:
    """Строки cite_key записи по её текущей ревизии. Ничего не стирается: прежние имена остаются не главными."""
    bib = payload.get("bib") if isinstance(payload, dict) else None
    if not isinstance(bib, dict):
        return
    key = bib.get("citation-key")
    if not valid(key):
        if main(conn, atom_id) is None:
            conn.execute("INSERT INTO cite_key (key, atom_id, main, origin) VALUES (%s, %s, true, 'made')",
                         (make(bib, _taken(conn)), atom_id))
        return
    if main(conn, atom_id) == key:
        return
    origin = _origin((payload.get("bib_by") or {}).get("citation-key"))
    if conn.execute("SELECT 1 FROM cite_key WHERE key = %s AND main", (key,)).fetchone() is None:
        conn.execute("UPDATE cite_key SET main = false WHERE atom_id = %s AND main", (atom_id,))
        conn.execute("INSERT INTO cite_key (key, atom_id, main, origin) VALUES (%s, %s, true, %s) "
                     "ON CONFLICT (key, atom_id) DO UPDATE SET main = true", (key, atom_id, origin))
        return
    # the label of the body is another card's: it stays as a name of this card, and the card keeps (or gets) a main
    # label of its own with a tail, so two works never print under one \bibitem; the next save changes nothing
    conn.execute("INSERT INTO cite_key (key, atom_id, main, origin) VALUES (%s, %s, false, %s) "
                 "ON CONFLICT (key, atom_id) DO NOTHING", (key, atom_id, origin))
    if main(conn, atom_id) is None:
        conn.execute("INSERT INTO cite_key (key, atom_id, main, origin) VALUES (%s, %s, true, 'made')",
                     (make(bib, _taken(conn)), atom_id))


def carry(conn, survivor: uuid.UUID, retired: uuid.UUID) -> None:
    """Объединение: все имена второй карточки остаются именами первой (origin merge, не главные)."""
    conn.execute("INSERT INTO cite_key (key, atom_id, main, origin) SELECT key, %s, false, 'merge' FROM cite_key "
                 "WHERE atom_id = %s ON CONFLICT (key, atom_id) DO NOTHING", (survivor, retired))


def uncarry(conn, survivor: uuid.UUID, retired: uuid.UUID) -> None:
    """Отмена объединения: имена, которые пришли от второй карточки, уходят у первой."""
    conn.execute("DELETE FROM cite_key WHERE atom_id = %s AND origin = 'merge' AND key IN "
                 "(SELECT key FROM cite_key WHERE atom_id = %s)", (survivor, retired))


def resolve_many(conn, keys: list[str]) -> dict[str, uuid.UUID]:
    """{имя: карточка} одним запросом: имя, которое есть ровно у одной действующей карточки; других имён в ответе
    нет."""
    # a card hidden from the call answers like an unknown label; the count of two still holds across hidden cards
    found: dict[str, list] = {}
    if keys:
        for key, atom_id, seen in conn.execute(
                f"SELECT k.key, k.atom_id, {visibility.sql('a')} FROM cite_key k JOIN atom a ON a.id = k.atom_id "
                "WHERE k.key = ANY(%s) AND a.status <> ALL(%s)", (list(keys), list(RETIRED))).fetchall():
            found.setdefault(key, []).append((atom_id, seen))
    return {key: rows[0][0] for key, rows in found.items() if len(rows) == 1 and rows[0][1]}


def resolve(conn, key: str) -> uuid.UUID | None:
    """Карточка с этим именем, если она одна среди действующих; иначе None — источник остаётся внешним."""
    return resolve_many(conn, [key]).get(key)


# --- метки из текста статьи (литература, 8.3) ---

_PANDOC = re.compile(r"\[([^\[\]]*@[^\[\]]*)\]")
_PANDOC_KEY = re.compile(r"(?:^|[\s;,\-])-?@([A-Za-z0-9_][\w:.#$%&+?<>~/\-]*)")
_LATEX = re.compile(r"\\[A-Za-z]*cite[A-Za-z]*\*?\s*(?:\[[^\]]*\]\s*){0,2}\{([^{}]*)\}")


def scan(text: str) -> list[str]:
    """Метки статьи по порядку первого появления: [@метка], [см. @a, с. 3; @b] и семейство \\cite{a,b}. Голое
    @имя — знак человека в amemo, меткой оно не считается."""
    found: list[tuple[int, str]] = []
    for m in _PANDOC.finditer(text):
        for k in _PANDOC_KEY.finditer(m.group(1)):
            found.append((m.start(1) + k.start(1), k.group(1).rstrip(".:")))
    for m in _LATEX.finditer(text):
        offset = m.start(1)
        for part in m.group(1).split(","):
            key = part.strip()
            if key:
                found.append((offset + m.group(1).find(part), key))
    return list(dict.fromkeys(key for _, key in sorted(found)))
