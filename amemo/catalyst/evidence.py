"""Project untrusted structured findings onto the exact excerpts issued to a step."""
import json

from .dispatch import Refused


def checked(raw, sources):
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
                if (not isinstance(quote, str) or not quote or type(offset) is not int
                        or ("end" in cite and cite["end"] != offset + len(quote))):
                    continue
                i = offset - src["start"]
                if 0 <= i and src["quote"][i:i + len(quote)] == quote:
                    evidence.append({**src, "quote": quote, "start": offset, "end": offset + len(quote)})
                    break
        insufficient = not evidence or len(evidence) != len(item["evidence"])
        findings.append({**{k: item[k] for k in fields}, "evidence": evidence,
                         "status": "insufficient_evidence" if insufficient else item["status"],
                         "unverified": insufficient})
    return {"findings": findings}
