"""Project untrusted structured findings onto the exact excerpts issued to a step."""
import json

from .dispatch import Refused


ACCEPTED = ("confirmed", "supported", "verified", "resolved")
STATUS = ("Keep status in English. Use one of " + ", ".join(ACCEPTED)
          + " only for a conclusion supported by the evidence. Otherwise use uncertain or disputed.")


def status(word):
    code = word.strip().casefold()
    return code if code in ACCEPTED else word


def answer(value):
    """Mark old and new answers alike, without changing the saved evidence or trusting a model's flag."""
    if isinstance(value, dict) and isinstance(value.get("findings"), list):
        for item in value["findings"]:
            if isinstance(item, dict) and isinstance(item.get("status"), str) and "unverified" in item:
                # Older research answers used this service code for checked quotations.
                reviewed = item.get("research") is True and item["status"] == "reviewed"
                item["confirmed"] = not item["unverified"] and (reviewed or status(item["status"]) in ACCEPTED)
    return value


def _quoted(cites, pages):
    """Quotes of the pages of attached files ({index, quote} into inputs.documents): each one must occur once on its
    page. Returns the pinned citations, or None when one of them is not found there."""
    if cites is None:
        return []
    if not isinstance(cites, list) or len(cites) > 32:
        return None
    from .citations import locate

    out = []
    for cite in cites:
        if not isinstance(cite, dict) or type(cite.get("index")) is not int or not 0 <= cite["index"] < len(pages):
            return None
        page, quote = pages[cite["index"]], cite.get("quote")
        if not isinstance(quote, str) or locate(page["text"], quote) is None:
            return None
        at = page["text"].index(quote)
        out.append({"object": page["object"], "version": page["version"], "digest": page["digest"],
                    "page": page["page"], "title": page.get("name") or "", "quote": quote,
                    "prefix": page["text"][max(0, at - 40):at],
                    "suffix": page["text"][at + len(quote):at + len(quote) + 40]})
    return out


def checked(raw, sources, pages=()):
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        raise Refused("invalid_result") from None
    if not isinstance(data, dict) or not isinstance(data.get("findings"), list) or not 1 <= len(data["findings"]) <= 12:
        raise Refused("invalid_result")
    findings = []
    for item in data["findings"]:
        fields = ("claim", "kind", "status", "alternative", "limitations", "action")
        if (not isinstance(item, dict) or any(not isinstance(item.get(k), str) or
                len(item[k]) > 2000 for k in fields) or not item["claim"].strip()
                or not isinstance(item.get("evidence"), list) or len(item["evidence"]) > 32):
            raise Refused("invalid_result")
        evidence = []
        for cite in item["evidence"]:
            if not isinstance(cite, dict):
                continue
            for src in sources:
                if any(cite.get(k) != src[k] for k in ("atom", "revision", "language", "field")):
                    continue
                quote, offset = cite.get("quote"), cite.get("start")
                if not isinstance(quote, str) or not quote:
                    continue
                i = offset - src["start"] if type(offset) is int else -1
                exact = (0 <= i and src["quote"][i:i + len(quote)] == quote
                         and ("end" not in cite or cite["end"] == offset + len(quote)))
                if not exact:
                    # the model miscounted the place: a quote that occurs once in the issued excerpt is found by
                    # its text (the service finds the place); a repeated one stays refused
                    i = src["quote"].find(quote)
                    if i < 0 or src["quote"].find(quote, i + 1) >= 0:
                        continue
                    offset = src["start"] + i
                evidence.append({**src, "quote": quote, "start": offset, "end": offset + len(quote)})
                break
        # quotes of attached files are checked the same way: a quote that is not on its page refuses the finding
        quoted = _quoted(item.get("citations"), pages) if pages else []
        insufficient = (quoted is None or not (evidence or quoted)
                        or len(evidence) != len(item["evidence"]))
        findings.append({**{k: item[k] for k in fields}, "evidence": evidence,
                         **({"citations": quoted} if quoted else {}),
                         "status": "insufficient_evidence" if insufficient else status(item["status"]),
                         "unverified": insufficient})
    return {"findings": findings}
