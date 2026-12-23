#!/usr/bin/env python3
"""Check relative links and anchors in the repository's Markdown files.

Finds Markdown links `[text](target)`, `<a href="…">`, `<img src="…">` and `<source srcset="…">`, skips
absolute URLs, and checks that the target file exists and that a `#anchor` names a heading of the target
Markdown file (GitHub slug rules: lowercase, punctuation removed, spaces to `-`, repeats get `-1`, `-2`)
or an explicit `id`/`name` in its HTML.

    python3 tools/check_links.py                 # README*.md, docs/**/*.md (except docs/superpowers), others
    python3 tools/check_links.py FILE…           # only these files

Also checks links from source files into the READMEs (`README.md#…`, `README.ru.md#…`) in amemo/, web/src,
desktop/, plugins/ and tools/. Exit code 1 when a link is broken.
"""
from __future__ import annotations

import re
import sys
import unicodedata
from pathlib import Path
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent.parent
SKIP_DIRS = {"node_modules", ".git", ".venv", "dist", "dist-mock", "graphify-out", "superpowers", "python",
             "target", "test-results", "playwright-report", "fixtures"}
MD_LINK = re.compile(r"(?<!!)\[(?:[^\]\[]|\[[^\]]*\])*\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)")
MD_IMAGE = re.compile(r"!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+\"[^\"]*\")?\s*\)")
HTML_ATTR = re.compile(r"<(?:a|img|source)\b[^>]*?\b(?:href|src|srcset)=\"([^\"]+)\"", re.I)
HTML_ID = re.compile(r"<[^>]+\b(?:id|name)=\"([^\"]+)\"", re.I)
HEADING = re.compile(r"^(#{1,6})\s+(.*?)\s*#*\s*$")
FENCE = re.compile(r"^\s*(```|~~~)")
CODE_REF = re.compile(r"(README(?:\.ru)?\.md)#([^\s\"'`)<>]+)")
CODE_DIRS = ("amemo", "web/src", "desktop", "plugins", "tools")
CODE_SUFFIXES = {".py", ".ts", ".tsx", ".rs", ".json", ".md", ".toml", ".js", ".mjs"}


def slug(text: str) -> str:
    """GitHub heading anchor: inline markup dropped, lowercase, punctuation removed, spaces to '-'."""
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = text.replace("`", "").lower()
    out = []
    for ch in text:
        cat = unicodedata.category(ch)
        if ch in " -_" or cat[0] in "LN" or cat == "Mn":
            out.append("-" if ch == " " else ch)
    return "".join(out)


def strip_code(lines: list[str]) -> list[str]:
    """Lines outside fenced code blocks, with inline code removed."""
    out, fenced = [], False
    for line in lines:
        if FENCE.match(line):
            fenced = not fenced
            out.append("")
            continue
        out.append("" if fenced else re.sub(r"`[^`]*`", "", line))
    return out


_anchors: dict[Path, set[str]] = {}


def anchors(path: Path) -> set[str]:
    if path not in _anchors:
        found: set[str] = set()
        seen: dict[str, int] = {}
        raw = path.read_text(encoding="utf-8").splitlines()
        for line in strip_code(raw):
            m = HEADING.match(line)
            if m:
                base = slug(m.group(2))
                n = seen.get(base, 0)
                seen[base] = n + 1
                found.add(base if n == 0 else f"{base}-{n}")
            found.update(HTML_ID.findall(line))
        _anchors[path] = found
    return _anchors[path]


def check_target(src: Path, target: str) -> str | None:
    if re.match(r"^[a-z][a-z0-9+.-]*:", target, re.I) or target.startswith("//"):
        return None                                           # http:, mailto:, data: …
    path_part, _, anchor = target.partition("#")
    path_part = unquote(path_part)
    dest = src if not path_part else (src.parent / path_part).resolve()
    if path_part.startswith("/"):
        dest = (ROOT / path_part.lstrip("/")).resolve()
    if not dest.exists():
        return f"missing file {path_part}"
    if anchor:
        if dest.is_dir() or dest.suffix.lower() != ".md":
            return None if dest.is_dir() else f"anchor #{anchor} on a non-Markdown file"
        if unquote(anchor).lower() not in {a.lower() for a in anchors(dest)}:
            return f"no heading for #{anchor} in {dest.relative_to(ROOT)}"
    return None


def md_files() -> list[Path]:
    out = []
    for path in sorted(ROOT.rglob("*.md")):
        rel = path.relative_to(ROOT)
        if any(part in SKIP_DIRS for part in rel.parts[:-1]):
            continue
        out.append(path)
    return out


def check_md(path: Path) -> list[str]:
    problems = []
    lines = strip_code(path.read_text(encoding="utf-8").splitlines())
    for no, line in enumerate(lines, 1):
        targets = MD_LINK.findall(line) + MD_IMAGE.findall(line)
        for attr in HTML_ATTR.findall(line):
            targets += [part.strip().split(" ")[0] for part in attr.split(",")]
        for target in targets:
            problem = check_target(path, target)
            if problem:
                problems.append(f"{path.relative_to(ROOT)}:{no}: {target}: {problem}")
    return problems


def check_code_refs() -> list[str]:
    problems = []
    for top in CODE_DIRS:
        base = ROOT / top
        if not base.exists():
            continue
        for path in sorted(base.rglob("*")):
            rel = path.relative_to(ROOT)
            if path.suffix not in CODE_SUFFIXES or path.suffix == ".md" or not path.is_file():
                continue
            if any(part in SKIP_DIRS for part in rel.parts) or path == Path(__file__).resolve():
                continue
            text = path.read_text(encoding="utf-8", errors="replace")
            for no, line in enumerate(text.splitlines(), 1):
                for name, anchor in CODE_REF.findall(line):
                    anchor = anchor.rstrip(".,;:")
                    if unquote(anchor).lower() not in {a.lower() for a in anchors(ROOT / name)}:
                        problems.append(f"{rel}:{no}: {name}#{anchor}: no such heading")
    return problems


def main(argv: list[str]) -> int:
    files = [Path(a).resolve() for a in argv] if argv else md_files()
    problems = [p for f in files for p in check_md(f)]
    if not argv:
        problems += check_code_refs()
    for p in problems:
        print(p)
    print(f"{len(files)} files, {len(problems)} broken links", file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
