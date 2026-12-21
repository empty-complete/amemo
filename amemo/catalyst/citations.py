"""Verbatim source anchors. No whitespace, case, or punctuation folding."""

import re
from urllib.parse import quote as escape, unquote, urlsplit

DOI = re.compile(r"10\.\d{4,9}/[^\s<>]+", re.I)


def locate(text, quote, prefix="", suffix=""):
    if not quote:
        return None
    needle = prefix + quote + suffix
    start = text.find(needle)
    if start < 0 or text.find(needle, start + 1) >= 0:
        return None
    return start + len(prefix)


def candidate(pages, quote, prefix="", suffix="", *, page=None):
    """A pinned page can disambiguate. Searching a new edition requires a unique match across pages."""
    if not quote:
        return None
    needle = prefix + quote + suffix
    match = None
    for n, text in enumerate(pages or [], 1):
        if page is not None and n != page:
            continue
        if needle not in text:
            continue
        start = locate(text, quote, prefix, suffix)
        if match is not None or start is None:
            return None
        match = {"page": n, "start": start, "end": start + len(quote)}
    return match


def reference(value):
    """Return a safe HTTPS reference, keeping the caller's original identifier in revision data."""
    if (
        not isinstance(value, str)
        or not value
        or len(value) > 2048
        or any(ord(c) <= 32 or ord(c) == 127 for c in value)
    ):
        return None
    doi = re.sub(r"^doi:", "", value, flags=re.I)
    if DOI.fullmatch(doi):
        return "https://doi.org/" + escape(doi, safe="/:()-._")
    try:
        p = urlsplit(value)
        if (
            p.scheme != "https"
            or not p.hostname
            or p.username is not None
            or p.password is not None
            or "\\" in value
            or p.port not in (443, None)
        ):
            return None
    except ValueError:
        return None
    if p.hostname.lower() == "doi.org":
        doi = unquote(p.path[1:])
        if not DOI.fullmatch(doi):
            return None
        return "https://doi.org/" + escape(doi, safe="/:()-._")
    return value
