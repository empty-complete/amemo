"""Поля элемента Zotero → блок bib карточки (спецификация литературы, разделы 5.3 и 9.2; план, lit-34a).

Своя таблица amemo, сделанная по открытой схеме полей Zotero (типы элементов и их поля); CSL-JSON от API не
используется. Пустых полей Zotero не присылает: отсутствие ключа — не ошибка. Тип, которого нет в таблице, даёт
карточку «Документ» из того, что есть; исходный JSON целиком хранится в card_raw.

Чего здесь нет нарочно: теги (они ждут предложением «Теги: 5», П9.7 — в bib.keyword не попадают), заметки, поле
extra и связи — всё это остаётся в исходной записи.

  bib(data) — блок bib из data элемента;
  tags(data) — теги элемента по порядку, без повторов;
  attachment_title(data) — название карточки вложения без родителя.
"""
from __future__ import annotations

import re

# тип элемента Zotero → тип CSL карточки (packs/core/bib/types.yaml и остальные типы CSL как есть)
TYPES = {
    "journalArticle": "article-journal", "magazineArticle": "article-magazine",
    "newspaperArticle": "article-newspaper", "preprint": "article", "book": "book", "bookSection": "chapter",
    "conferencePaper": "paper-conference", "standard": "standard", "statute": "legislation", "thesis": "thesis",
    "report": "report", "patent": "patent", "letter": "personal_communication", "email": "personal_communication",
    "presentation": "speech", "dataset": "dataset", "webpage": "webpage", "blogPost": "post-weblog",
    "forumPost": "post", "document": "document", "manuscript": "manuscript", "map": "map", "artwork": "graphic",
    "encyclopediaArticle": "entry-encyclopedia", "dictionaryEntry": "entry-dictionary", "case": "legal_case",
    "hearing": "hearing", "bill": "bill", "film": "motion_picture", "videoRecording": "motion_picture",
    "audioRecording": "song", "podcast": "song", "radioBroadcast": "broadcast", "tvBroadcast": "broadcast",
    "interview": "interview", "computerProgram": "software",
}

# поле Zotero → переменная CSL, общее для всех типов
COMMON = {
    "title": "title", "shortTitle": "title-short", "abstractNote": "abstract", "volume": "volume", "issue": "issue",
    "pages": "page", "numPages": "number-of-pages", "numberOfVolumes": "number-of-volumes", "edition": "edition",
    "series": "collection-title", "seriesNumber": "collection-number", "publisher": "publisher",
    "place": "publisher-place", "DOI": "DOI", "ISBN": "ISBN", "ISSN": "ISSN", "url": "URL", "accessDate": "accessed",
    "language": "language", "number": "number", "versionNumber": "version", "status": "status",
    "archive": "archive", "archiveLocation": "archive_location", "callNumber": "call-number",
    "citationKey": "citation-key",
}

# поле Zotero → переменная CSL у одного типа (сильнее общего)
BY_TYPE = {
    "journalArticle": {"publicationTitle": "container-title", "journalAbbreviation": "container-title-short"},
    "magazineArticle": {"publicationTitle": "container-title"},
    "newspaperArticle": {"publicationTitle": "container-title"},
    "preprint": {"repository": "publisher", "archiveID": "number"},
    "bookSection": {"bookTitle": "container-title"},
    "encyclopediaArticle": {"encyclopediaTitle": "container-title"},
    "dictionaryEntry": {"dictionaryTitle": "container-title"},
    "conferencePaper": {"proceedingsTitle": "container-title", "conferenceName": "event-title"},
    "standard": {"organization": "authority", "type": "genre"},
    "statute": {"nameOfAct": "title", "publicLawNumber": "number", "code": "container-title",
                "dateEnacted": "issued"},
    "thesis": {"thesisType": "genre", "university": "publisher"},
    "report": {"reportNumber": "number", "reportType": "genre", "institution": "publisher"},
    "patent": {"patentNumber": "number", "issuingAuthority": "authority", "country": "jurisdiction",
               "filingDate": "submitted", "issueDate": "issued", "applicationNumber": "call-number"},
    "letter": {"letterType": "genre"},
    "presentation": {"presentationType": "genre", "meetingName": "event-title"},
    "webpage": {"websiteTitle": "container-title", "websiteType": "genre"},
    "blogPost": {"blogTitle": "container-title"},
    "forumPost": {"forumTitle": "container-title"},
    "manuscript": {"manuscriptType": "genre"},
    "map": {"mapType": "genre"},
    "dataset": {"repository": "publisher", "identifier": "number"},
    "computerProgram": {"company": "publisher"},
}

DATES = {"date": "issued", "accessDate": "accessed", "filingDate": "submitted", "issueDate": "issued",
         "dateEnacted": "issued"}

# вид автора Zotero → роль CSL; прочие виды (contributor, reviewedAuthor, …) остаются в исходной записи
CREATORS = {"author": "author", "editor": "editor", "seriesEditor": "collection-editor", "translator": "translator",
            "inventor": "author", "contributor": None, "bookAuthor": "container-author", "director": "director",
            "interviewee": "author", "recipient": "recipient", "presenter": "author", "programmer": "author",
            "cartographer": "author", "artist": "author", "sponsor": "author", "podcaster": "author",
            "assignee": None, "attorneyAgent": None}

_CYRILLIC = re.compile(r"[\u0400-\u04FF]")
_LATIN = re.compile(r"[A-Za-z]")
_MONTHS = {m: i for i, m in enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov",
                                       "dec"), 1)}


def _text(value) -> str:
    return " ".join(value.split()) if isinstance(value, str) else ""


def date(value) -> dict | None:
    """Дата Zotero как дата CSL: «2021», «2021-03», «2021-03-02T09:15:00Z», «2021-03-02 09:15:00», «March 2020».
    Не разобрана — {"raw": как есть}: год из неё берёт cards._year."""
    text = _text(value)
    if not text:
        return None
    m = re.match(r"(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?(?:[T ]|$)", text)
    if m:
        parts = [int(m.group(1))] + [int(g) for g in m.groups()[1:] if g and int(g) > 0]
        return {"date-parts": [parts]}
    m = re.fullmatch(r"([A-Za-z]{3})[a-z]*\.?\s+(\d{4})", text)
    if m and m.group(1).lower() in _MONTHS:
        return {"date-parts": [[int(m.group(2)), _MONTHS[m.group(1).lower()]]]}
    m = re.search(r"\b(1[5-9]\d{2}|20\d{2})\b", text)
    return {"date-parts": [[int(m.group(1))]], "raw": text} if m else {"raw": text}


def _name(creator: dict) -> dict | None:
    if _text(creator.get("name")):
        return {"literal": _text(creator["name"])}
    family, given = _text(creator.get("lastName")), _text(creator.get("firstName"))
    if not family and not given:
        return None
    return {k: v for k, v in (("family", family), ("given", given)) if v}


def _language(data: dict) -> str | None:
    """Язык карточки (5.3: стоит всегда): первые две буквы поля language, а без него — по письму названия."""
    raw = _text(data.get("language")).lower()
    words = {"english": "en", "russian": "ru", "русский": "ru", "английский": "en", "german": "de",
             "deutsch": "de", "french": "fr", "français": "fr"}
    if raw in words:
        return words[raw]
    if re.fullmatch(r"[a-z]{2}([-_][a-z]{2,4})?", raw):
        return raw[:2]
    title = _text(data.get("title")) or _text(data.get("nameOfAct"))
    if _CYRILLIC.search(title):
        return "ru"
    if _LATIN.search(title):
        return "en"
    return None


def bib(data: dict) -> dict:
    """Блок bib из data элемента Zotero. Тип вне таблицы — «document»; пустые и незнакомые поля не переносятся."""
    zotero_type = data.get("itemType") if isinstance(data.get("itemType"), str) else ""
    out: dict = {"type": TYPES.get(zotero_type, "document")}
    fields = {**COMMON, **BY_TYPE.get(zotero_type, {})}
    for name, value in data.items():
        target = fields.get(name)
        if target is None or name == "language":
            continue
        if name in DATES or target in ("issued", "accessed", "submitted"):
            parsed = date(value)
            if parsed is not None and target not in out:
                out[target] = parsed
            continue
        text = _text(value) if not isinstance(value, (int, float)) or isinstance(value, bool) else str(value)
        if text and target not in out:
            out[target] = text
    if "issued" not in out and (parsed := date(data.get("date"))) is not None:
        out["issued"] = parsed
    if isinstance(out.get("ISBN"), str):
        isbns = [x for x in re.split(r"[\s,;]+", out["ISBN"]) if x]
        out["ISBN"] = isbns if len(isbns) > 1 else (isbns[0] if isbns else None)
        if out["ISBN"] is None:
            del out["ISBN"]
    for creator in data.get("creators") or []:
        if not isinstance(creator, dict):
            continue
        role = CREATORS.get(creator.get("creatorType") or "author", None)
        person = _name(creator)
        if role and person:
            out.setdefault(role, []).append(person)
    lang = _language(data)
    if lang:
        out["language"] = lang
    return out


def tags(data: dict) -> list[str]:
    from .. import cards

    seen: list[str] = []
    for tag in data.get("tags") or []:
        name = (cards.tag(_text(tag.get("tag"))) or "") if isinstance(tag, dict) else ""  # as the record keeps it
        if name and name not in seen:
            seen.append(name)
    return seen


_SUFFIX = re.compile(r"\.[A-Za-z]\w{0,4}$")            # расширение файла, но не год: «СП 20.13330.2016»


def attachment_title(data: dict) -> str:
    """Название карточки вложения без родителя: его title, а без него — имя файла; у имени файла — без расширения
    (5.5). Title добавленного файла — чаще всего тоже имя файла: у него расширение то же, что у filename."""
    name = _text(data.get("filename"))
    title = _text(data.get("title")) or name
    suffix = _SUFFIX.search(name)
    if suffix and len(title) > len(suffix[0]) and title.lower().endswith(suffix[0].lower()):
        return title[:-len(suffix[0])]
    return title


# --- обратно: блок bib → новый элемент Zotero («Отправить», lit-37) ---
# Поле, которого у типа Zotero может не быть, не посылается (Zotero отклонил бы весь элемент): DOI таких типов
# уходит строкой «DOI: …» в extra, как делает сам Zotero. Список полей по типам — по открытой схеме, осторожно.

_TO_TYPE = {"article-journal": "journalArticle", "article-magazine": "magazineArticle",
            "article-newspaper": "newspaperArticle", "article": "preprint", "book": "book", "chapter": "bookSection",
            "paper-conference": "conferencePaper", "standard": "standard", "legislation": "statute",
            "thesis": "thesis", "report": "report", "patent": "patent", "webpage": "webpage", "dataset": "dataset",
            "manuscript": "manuscript", "map": "map", "software": "computerProgram", "document": "document"}
_BASIC = ("title", "abstractNote", "date", "language", "url", "accessDate", "shortTitle", "extra")
_FIELDS = {
    "journalArticle": (*_BASIC, "publicationTitle", "journalAbbreviation", "volume", "issue", "pages", "series",
                       "DOI", "ISSN"),
    "magazineArticle": (*_BASIC, "publicationTitle", "volume", "issue", "pages", "ISSN"),
    "newspaperArticle": (*_BASIC, "publicationTitle", "edition", "place", "pages", "ISSN"),
    "preprint": (*_BASIC, "repository", "archiveID", "place", "DOI"),
    "book": (*_BASIC, "series", "seriesNumber", "volume", "numberOfVolumes", "edition", "place", "publisher",
             "numPages", "ISBN"),
    "bookSection": (*_BASIC, "bookTitle", "series", "seriesNumber", "volume", "numberOfVolumes", "edition", "place",
                    "publisher", "pages", "ISBN"),
    "conferencePaper": (*_BASIC, "proceedingsTitle", "conferenceName", "place", "publisher", "volume", "pages",
                        "series", "DOI", "ISBN"),
    "standard": (*_BASIC, "organization", "type", "number", "versionNumber", "status", "publisher", "place",
                 "numPages", "DOI"),
    "statute": (*_BASIC, "nameOfAct", "code", "publicLawNumber", "dateEnacted", "pages"),
    "thesis": (*_BASIC, "thesisType", "university", "place", "numPages"),
    "report": (*_BASIC, "reportNumber", "reportType", "institution", "place", "pages", "seriesTitle"),
    "patent": (*_BASIC, "place", "country", "assignee", "issuingAuthority", "patentNumber", "filingDate",
               "applicationNumber", "issueDate", "pages"),
    "webpage": (*_BASIC, "websiteTitle", "websiteType"),
    "dataset": (*_BASIC, "repository", "identifier", "place", "versionNumber", "DOI"),
    "manuscript": (*_BASIC, "manuscriptType", "place", "numPages"),
    "map": (*_BASIC, "mapType", "scale", "seriesTitle", "edition", "place", "publisher", "ISBN"),
    "computerProgram": (*_BASIC, "company", "place", "versionNumber", "ISBN"),
    "document": (*_BASIC, "publisher"),
}
_TO_CREATOR = {"author": "author", "editor": "editor", "translator": "translator",
               "collection-editor": "seriesEditor", "container-author": "bookAuthor", "director": "director",
               "recipient": "recipient"}


def _zdate(value) -> str | None:
    if not isinstance(value, dict):
        return None
    parts = (value.get("date-parts") or [[]])[0]
    if parts and all(isinstance(p, int) for p in parts):
        return "-".join([f"{parts[0]:04d}", *(f"{p:02d}" for p in parts[1:3])])
    raw = value.get("raw")
    return raw if isinstance(raw, str) and raw.strip() else None


def _creator(kind: str, name: dict) -> dict | None:
    if not isinstance(name, dict):
        return None
    if isinstance(name.get("literal"), str) and name["literal"].strip():
        return {"creatorType": kind, "name": name["literal"].strip()}
    family, given = name.get("family"), name.get("given")
    if not (isinstance(family, str) and family.strip()):
        return None
    return {"creatorType": kind, "lastName": family.strip(), "firstName": given.strip() if isinstance(given, str)
            else ""}


def item(bib: dict) -> dict:
    """Блок bib карточки → data нового элемента Zotero (itemType, поля, creators, без тегов и ключей). Тип CSL, которого
    нет в таблице, даёт «document»."""
    zt = _TO_TYPE.get(bib.get("type"), "document")
    allowed = set(_FIELDS[zt])
    by_csl: dict[str, str] = {}
    for zfield, csl in (*BY_TYPE.get(zt, {}).items(), *COMMON.items()):
        if zfield in allowed and csl not in by_csl:
            by_csl[csl] = zfield
    data: dict = {"itemType": zt, "creators": [], "tags": [], "collections": [], "relations": {}}
    for csl, value in bib.items():
        if csl in ("type", "keyword") or csl in _TO_CREATOR.values():
            continue
        if csl in ("issued", "accessed", "submitted"):
            zfield = next((z for z, c in DATES.items() if c == csl and z in allowed), None)
            text = _zdate(value)
            if zfield and text:
                data[zfield] = text
            continue
        zfield = by_csl.get(csl)
        text = value if isinstance(value, str) else str(value) if isinstance(value, int) else None
        if text is None or not text.strip():
            continue
        if zfield:
            data[zfield] = text.strip()
        elif csl == "DOI":
            data["extra"] = (data.get("extra", "") + f"\nDOI: {text.strip()}").strip()
    for csl, kind in _TO_CREATOR.items():
        for name in bib.get(csl) or []:
            got = _creator(kind, name)
            if got:
                data["creators"].append(got)
    return data
