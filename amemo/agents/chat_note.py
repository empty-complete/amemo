"""A note out of a talk (agent_chat_turn.offer, 0098): what the person told Catalyst to write down.

said   — the words stand in the question itself («Запиши: …»): written at once, letter for letter, as a quick note of
         the person;
folded — the thought is in the talk («зафиксируй»): Catalyst put it together, and it waits on a card for a press;
answer — an answer of Catalyst the person writes down themself: its words have just been read, there is no card.
check, research, literature, kinds — no note but a deed that waits on the same card: a check of the base, a search on
         the internet, a review of articles, kinds of records for a crystal. Its own request starts it
         (catalyst.dialogue, catalyst.research).

The record stands under the person. Words a model put together carry a mark for good: written_here.helped."""
from __future__ import annotations

import logging
import re
import uuid

from psycopg.types.json import Jsonb

from .. import api, private, text_signatures, textform, titles
from ..catalyst import destinations, scope
from . import chat, grouping

log = logging.getLogger("amemo.agents")

DEEDS = ("check", "research", "literature", "kinds")
SHORTEST, LONGEST = 20, 1200                    # characters of a folded thought
TITLE = (3, titles.TITLE_MAX)
TALK = 12_000                                   # characters of the talk a thought is folded out of, the newest first
RECORDS = 20                                    # records of the talk it may rest on
LINKS = 20
TOPIC = 500                                     # what a research takes (catalyst.research)
_ORDER = (r"(?:запиши(?:те)?|записать|зафиксируй(?:те)?|сохрани(?:те)?|(?:write|note|jot)\s+(?:(?:this|it)\s+)?down|"
          r"write|record|note)")
_SAID = re.compile(rf"\s*{_ORDER}\s*(?::|\s[-–—])\s*(?=\S)(.+)", re.IGNORECASE | re.DOTALL)
_ASKED = re.compile(r"(?<!\w)(?:запиш|запис(?:ать|ь|ью)(?!\w)|заметк|зафиксир|сохран|отмет(?:ь|ить)|write|note|record|"
                    r"save|jot)", re.IGNORECASE)
REF = re.compile(r"atm:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
_LISTED = re.compile(r"(?m)^\s*(?:[-*+•]|\d+[.)])\s+")
UNCLEAR = {"ru": "Не сложилось в одну мысль. Скажите, о чём записать.",
           "en": "It did not come out as one thought. Say what to write about."}
WAITS = {"check": {"ru": "Проверить записи?", "en": "Check the records?"},
         "research": {"ru": "Искать в интернете?", "en": "Search the internet?"},
         "literature": {"ru": "Искать статьи?", "en": "Search for articles?"},
         "kinds": {"ru": "Подобрать виды записей?", "en": "Choose the kinds of records?"}}
ASK = ('When the owner tells you to write down, record or fix a thought as a note of their own, return '
       '{"note":{"how":"said","text":"…"},"answer":"…"} if the words of the note stand in this message: text is copied '
       'from it letter for letter. If the thought is in the conversation, return '
       '{"note":{"how":"folded","text":"…","title":"…","links":[1]},"answer":"…"}: one thought, 1 to 6 sentences, in '
       "the owner's words where they said it, no headings, no list, nothing that was not said in this conversation, no "
       'numbers that were not said; title names its subject in two to eight words; links: the numbers of up to 3 '
       'talk_records it rests on. This is not {"remember"}: that is your own memory. ')
DEED = ('To check the whole base or a crystal for contradictions and gaps return {"action":"check"}. When the owner '
        'asks to look something up on the internet return {"action":"research","topic":"the question in their words"}; '
        'for a review of articles on a subject return {"action":"literature","topic":"…"}. When they ask which kinds '
        'of records a crystal should have return {"action":"kinds","topic":"what they keep there, in their words"}. ')


def own(text: str) -> dict:
    """The words of the person as a note."""
    text = private.strip(text).strip()
    return {"id": str(uuid.uuid4()), "how": "said", "title": titles.title_of(text), "text": text, "links": []}


def said(question: str) -> str | None:
    """The words after «Запиши:»: no model is needed to know what they are."""
    found = _SAID.fullmatch(question)
    return found[1].strip() if found else None


def asked(question: str) -> bool:
    """The question has a word of the order: only then a note may come of it."""
    return _ASKED.search(question) is not None


def words(offer: dict | None, language: str) -> str:
    """The text of the exchange beside its card: what the model reads of it later, and a reader without the card."""
    if offer is None:
        return UNCLEAR[language]
    if offer["how"] in DEEDS:
        return WAITS[offer["how"]][language]
    return offer["text"] if offer["how"] == "said" else f"{offer['title']}\n\n{offer['text']}"


def numbered(turns: list[dict]) -> list[dict]:
    """The records of the talk, each once, the newest first: [{ref, label}]."""
    out: dict[str, str] = {}
    for turn in reversed(turns):
        for source in turn["sources"]:
            out.setdefault(source["ref"], source["label"])
    return [{"ref": ref, "label": label} for ref, label in list(out.items())[:RECORDS]]


def newest(turns: list[dict]) -> list[dict]:
    """As many of the last exchanges as one thought is folded out of, the last one always."""
    out: list[dict] = []
    left = TALK
    for turn in reversed(turns):
        left -= len(turn["user"]) + len(turn["assistant"])
        if out and left < 0:
            break
        out.append(turn)
    return out[::-1]


def checked(note, question: str, *, talk: str, records: list[dict]) -> dict | None:
    """The offer a note of the model makes, or None: not one thought, or something nobody said. talk — every text of
    this conversation the model has read; records — numbered()."""
    if not isinstance(note, dict) or not isinstance(note.get("text"), str):
        return None
    text = private.strip(note["text"]).strip()
    if note.get("how") == "said" and text and text in question:
        return own(text)
    title = note.get("title")
    if not SHORTEST <= len(text) <= LONGEST or chat._broken(text) or not isinstance(title, str):
        return None
    if re.search(r"\n\s*\n", text) or re.search(r"(?m)^\s*#", text) or len(_LISTED.findall(text)) > 1:
        return None
    title = " ".join(private.strip(title).split()).strip(" .")
    if not TITLE[0] <= len(title) <= TITLE[1] or chat._broken(title):
        return None
    numbers = set(re.findall(r"\d+", talk))
    if any(n not in numbers for n in re.findall(r"\d+", f"{title} {text}")):
        return None
    given = note.get("links") if isinstance(note.get("links"), list) else []
    links = [records[n - 1] for n in dict.fromkeys(n for n in given[:3] if type(n) is int) if 0 < n <= len(records)]
    return {"id": str(uuid.uuid4()), "how": "folded", "title": title, "text": text, "links": links}


def deed(action, topic, question: str) -> dict:
    """A deed that waits for a press; its words are the subject the model named, else the question."""
    words = private.strip(topic).strip() if isinstance(topic, str) else ""
    words = words if words and not chat._broken(words) else question
    return {"id": str(uuid.uuid4()), "how": action, "title": "", "text": " ".join(words.split())[:TOPIC], "links": []}


def view(conn, offer: dict, record) -> dict:
    """The card as it stands now: the record itself says whether it is still there. One that was taken back stands
    open again while its record is away. settled — the record is put away on its own page, where one sees what goes: it
    has changed since, or its cloud crystal has it."""
    state, settled = "left" if offer.get("left") else "offered", False
    if record is not None:
        row = conn.execute("SELECT status, EXISTS (SELECT 1 FROM remote r WHERE r.crystal = a.crystal) OR EXISTS "
                           "(SELECT 1 FROM atom_revision r WHERE r.atom_id = a.id AND r.n > 1) FROM atom a "
                           "WHERE a.id=%s", (record,)).fetchone()
        if row is not None and row[0] not in ("deprecated", "rejected"):
            state, settled = "written", row[1]
        elif not offer.get("open"):
            state = "gone"
    return {"id": offer["id"], "how": offer["how"], "title": offer["title"], "text": offer["text"],
            "links": offer["links"], "crystal": offer.get("crystal"), "folder": offer.get("folder"),
            "record": f"atm:{record}" if record else None, "state": state, **({"settled": True} if settled else {})}


def _row(conn, login, slot, turn, owner):
    """The exchange the card stands in, as the page shows it: one that is no longer shown has no card."""
    row = conn.execute(f"SELECT {chat.TURN_FIELDS} FROM agent_chat_turn WHERE login=%s AND slot=%s AND client_key=%s "
                       "AND answer<>'' ORDER BY id DESC LIMIT 1",
                       (login, slot, chat._uuid(turn, "turn_id"))).fetchone()
    with scope.operation(conn, owner):
        if row is None or not chat._permitted(conn, [row], owner, slot, page=True):
            raise chat.ChatError(404, "no_turn", "this answer is no longer in its chat")
    return row


def _now(conn, login, slot, turn, owner):
    row = _row(conn, login, slot, turn, owner)
    with scope.operation(conn, owner):
        return chat._turn_now(conn, row, owner, chat.preferences(conn, owner)[1])


def _given(offer: dict | None, sources: list, body: dict) -> dict:
    """What the card holds at the press: the person may have changed its words, its links and its place."""
    text, title, links = body.get("text"), body.get("title", ""), body.get("links", [])
    crystal, folder = body.get("crystal"), body.get("folder")
    if (not isinstance(text, str) or not text.strip() or len(text) > chat.ANSWER_LIMIT or chat._broken(text)
            or not isinstance(title, str) or chat._broken(title) or len(title) > titles.TITLE_MAX
            or not isinstance(links, list) or len(links) > LINKS
            or not all(isinstance(ref, str) and REF.fullmatch(ref) for ref in links)
            or not isinstance(folder, str | None) or not isinstance(crystal, str | None)):
        raise chat.ChatError(400, "bad_request", "expected the text of the note, its title, links and place")
    text = text.strip()
    names = {link["ref"]: link["label"] for link in [*sources, *(offer or {}).get("links", [])]}
    return {"id": (offer or {}).get("id") or str(uuid.uuid4()), "how": (offer or {}).get("how") or "answer",
            "title": " ".join(title.split()) or titles.title_of(text), "text": text,
            "links": [{"ref": ref, "label": names.get(ref, ref)} for ref in dict.fromkeys(links)],
            "crystal": str(chat._uuid(crystal, "crystal")) if crystal else None, "folder": folder or None}


def _slot(text: str) -> str:
    """The language of the text by its letters, as the page tells it (textLang)."""
    ru, en = len(re.findall("[а-яё]", text, re.I)), len(re.findall("[a-z]", text, re.I))
    return "ru" if ru and ru * 2 >= en or not en else "en"


def write(conn, store, docs, *, login, owner, slot, turn, body, provider=None) -> dict:
    """[Записать] on the card of this exchange → the exchange with the card as it stands now. Outside of the scope of
    a step: the person writes, wherever they may write themself. A second press writes nothing; after «Отменить» the
    same words are the same record again, other ones a new record."""
    row = _row(conn, login, slot, turn, owner)
    offer, record = row[16], row[17]
    before = view(conn, offer, record) if offer else None
    if before and before["state"] == "written":
        return _now(conn, login, slot, turn, owner)
    if offer and offer["how"] in DEEDS:
        raise chat.ChatError(400, "bad_request", "this card is not a note")
    note = _given(offer, row[3], body)
    said_in = {ref for *_, ref, _ in textform.link_spans(note["text"]) if REF.fullmatch(ref)}
    there = grouping.visible_pins(conn, {link["ref"] for link in note["links"]} | said_in)
    note["links"] = [link for link in note["links"] if link["ref"] in there]        # the card shows what was linked
    if (record is not None and note["crystal"] in (None, before["crystal"])
            and all(note[k] == before[k] for k in ("title", "text", "links", "folder"))):
        if api.records_back(conn, [before["record"]], agent=owner, store=store)["done"]:
            _keep(conn, login, slot, row[0], {k: v for k, v in offer.items() if k not in ("open", "left")}, record)
            return _now(conn, login, slot, turn, owner)
    times = (offer or {}).get("times", 0)
    lang = _slot(note["text"])
    label = {lang: note["title"]}
    proposal = {"target": "atom", "payload": {"ref": "@n0", "kind": "note", "basis": "author", "label": label,
                                              "summary_plain": label, "body": {lang: note["text"]}}}
    links = [{"rel": "see_also", "src": "@n0", "dst": ref}
             for ref in dict.fromkeys([link["ref"] for link in note["links"]] + sorted(said_in & there.keys()))]
    own_words = note["how"] == "said"
    done = api.submit(conn, store, docs, agent=owner, proposals=[proposal], links=links, provider=provider,
                      client_key=f"talk-note:{row[0]}" + (f":{times}" if times else ""), typed=own_words,
                      inferred_destination=note["crystal"] is None,
                      crystal=destinations.for_submit(conn, [proposal], note["crystal"], external=False, owner=owner))
    made = done["records"][0]
    if not own_words and done.get("changeset_id"):
        text_signatures.helped(conn, uuid.UUID(done["changeset_id"]))
    if note["folder"]:
        try:
            api.records_folder(conn, [made["ref"]], note["folder"], agent=owner, may_create=True, store=store,
                               create=False)
        except (api.BadRequest, api.Conflict, api.Missing, api.Forbidden, ValueError) as exc:
            log.warning("a note of the talk is not in its folder: %s", type(exc).__name__)
            note["folder"] = None                       # the card says where the record really is
    # a record of a cloud crystal that has not come back yet leaves the card as it was: a second press asks again
    new = conn.execute("SELECT id, crystal FROM atom WHERE id=%s", (uuid.UUID(made["record_id"]),)).fetchone()
    if new:
        note["crystal"] = str(new[1])                   # also of a note that was told no place: the card names it
    _keep(conn, login, slot, row[0], {**note, "times": times + 1 if new else times}, new and new[0])
    return _now(conn, login, slot, turn, owner)


def _keep(conn, login, slot, key, offer: dict, record) -> None:
    conn.execute("UPDATE agent_chat_turn SET offer=%s, offer_record=%s WHERE login=%s AND slot=%s AND client_key=%s "
                 "AND answer<>''", (Jsonb(offer), record, login, slot, key))


REFUSED = (ValueError, api.Conflict, api.Missing, api.Forbidden, chat.ChatError)


def at_once(conn, store, docs, answered: dict, *, login, owner, slot, place=None, provider=None, code=None) -> dict:
    """The person's own words are written as soon as he has understood the order. What cannot be written stays on the
    card with [Записать]: nothing that was said is lost, and the card says why (code — the refusal in one word)."""
    offer = answered.get("offer")
    if not offer or offer["how"] != "said" or offer["state"] != "offered":
        return answered
    body = {"title": offer["title"], "text": offer["text"], "links": [], **(place or {})}
    try:
        return write(conn, store, docs, login=login, owner=owner, slot=slot, turn=answered["id"], body=body,
                     provider=provider)
    except REFUSED as exc:
        log.warning("the words of the person wait on their card: %s", type(exc).__name__)
        return {**answered, "offer": {**offer, "refused": code(exc) if code else "unknown"}}


def leave(conn, *, login, owner, slot, turn, left) -> dict:
    """× on a card nobody has written, and «Вернуть» under it: it stands as one grey line, or waits again. «Отменить»
    on a written one is left false too: its record goes, and the card stands open again with its words."""
    if type(left) is not bool:
        raise chat.ChatError(400, "bad_request", "left: true or false")
    row = _row(conn, login, slot, turn, owner)
    offer, record = row[16], row[17]
    card = view(conn, offer, record) if offer else None
    if card is None or card["state"] == "gone":
        return _now(conn, login, slot, turn, owner)
    change = {"left": left}
    if card["state"] == "written":
        if left or card.get("settled"):
            return _now(conn, login, slot, turn, owner)
        skipped = api.records_away(conn, [card["record"]], agent=owner)["skipped"]
        if skipped and skipped[0]["why"] != "already":
            raise chat.ChatError(409, "busy", "the record cannot be put away now")
        change["open"] = True
    conn.execute("UPDATE agent_chat_turn SET offer=offer || %s WHERE login=%s AND slot=%s AND client_key=%s "
                 "AND offer IS NOT NULL", (Jsonb(change), login, slot, row[0]))
    return _now(conn, login, slot, turn, owner)
