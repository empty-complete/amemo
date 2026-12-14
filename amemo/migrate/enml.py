"""ENML (текст заметки Evernote) → Markdown (спецификация 2026-12-14-amemo-migration-notion-evernote-design).

Своё маленькое преобразование: среди зависимостей amemo нет конвертера HTML → Markdown. ENML разбирается
html.parser стандартной библиотеки: он не читает DTD и не раскрывает объявленных сущностей (только именованные
сущности HTML — &nbsp;, &amp;), а кривую разметку принимает, как браузер. Глубина вложения ограничена MAX_DEPTH:
глубже элементы ложатся в последний допустимый уровень.

Переводятся: заголовки h1–h6, p и div (абзацы), br, списки ul/ol (вложенные — отступом), li, b/strong, i/em,
s/del/strike, code, pre и блоки кода Evernote (div со стилем -en-codeblock), blockquote, hr, a, img с внешним
адресом, таблицы (первая строка — шапка, «|» в ячейке экранируется), en-todo (- [ ] / - [x]), en-media (через
media), en-crypt (не переносится: пометка в тексте и счёт encrypted). Остальные элементы (span, font, u, sup…) дают
свой текст."""
from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from html.parser import HTMLParser

MAX_DEPTH = 100
ENCRYPTED = "[зашифрованный фрагмент не перенесён]"
VOID = frozenset({"br", "hr", "img", "en-media", "en-todo", "meta", "input", "col", "area", "wbr"})
BLOCK = frozenset({"p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "table", "pre", "blockquote",
                   "hr", "en-note", "body", "html", "section", "article", "header", "footer", "center", "dl", "dt",
                   "dd", "address"})
_TODO = re.compile(r"\x00T([01])\x00")
_TODO_LINE = re.compile(r"^(\s*)(?:(?:[-*+]|\d+\.) )?\x00T([01])\x00 ?", re.M)


@dataclass
class _El:
    tag: str
    attrs: dict[str, str]
    children: list = field(default_factory=list)


class _Tree(HTMLParser):
    """Дерево элементов ENML; незакрытые закрываются по ближайшему открытому того же имени."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = _El("root", {})
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        el = _El(tag, {k: (v or "") for k, v in attrs})
        self.stack[-1].children.append(el)
        if tag not in VOID and len(self.stack) < MAX_DEPTH:
            self.stack.append(el)

    def handle_startendtag(self, tag, attrs):
        self.stack[-1].children.append(_El(tag, {k: (v or "") for k, v in attrs}))

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        self.stack[-1].children.append(data)


@dataclass
class Hooks:
    """Что решает вызывающий: media(атрибуты en-media) → Markdown вложения; link(href, текст) → Markdown ссылки;
    counts — счёт непереносимого (encrypted)."""
    media: Callable[[dict], str] = lambda attrs: ""
    link: Callable[[str, str], str] = lambda href, text: _plain_link(href, text)
    counts: dict[str, int] = field(default_factory=dict)


def _plain_link(href: str, text: str) -> str:
    if not href:
        return text
    if not text or text == href:
        return f"<{href}>" if re.match(r"^[a-z][a-z0-9+.-]*:", href, re.I) else href
    return f"[{text}]({href})"


def _wrap(mark: str, text: str) -> str:
    """**текст** с пробелами по краям снаружи: «** a **» Markdown не понимает."""
    core = text.strip()
    if not core:
        return text
    lead = text[:len(text) - len(text.lstrip())]
    tail = text[len(text.rstrip()):]
    return f"{lead}{mark}{core}{mark}{tail}"


def _clean(text: str) -> str:
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n (?=\S)", "\n", text)        # пробел от сжатия пробелов после br; отступы списков — по 4
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _raw(node) -> str:
    """Текст как есть (для кода): br и строки-div — переводы строк."""
    if isinstance(node, str):
        return node
    if node.tag == "br":
        return "\n"
    inner = "".join(_raw(c) for c in node.children)
    return inner + "\n" if node.tag in ("div", "p") and inner and not inner.endswith("\n") else inner


def _codeblock(node: _El) -> bool:
    return node.tag == "div" and "-en-codeblock" in node.attrs.get("style", "").replace(" ", "")


def _inline(children: list, hooks: Hooks) -> str:
    out = []
    for c in children:
        out.append(re.sub(r"\s+", " ", c.replace("\xa0", " ")) if isinstance(c, str) else _element(c, hooks))
    return "".join(out)


def _element(n: _El, hooks: Hooks) -> str:
    t = n.tag
    if t in ("b", "strong"):
        return _wrap("**", _inline(n.children, hooks))
    if t in ("i", "em"):
        return _wrap("*", _inline(n.children, hooks))
    if t in ("s", "del", "strike"):
        return _wrap("~~", _inline(n.children, hooks))
    if t == "code":
        text = _raw(n).replace("\n", " ")
        fence = "``" if "`" in text else "`"
        return f"{fence}{text}{fence}" if text.strip() else text
    if t == "br":
        return "\n"
    if t == "a":
        return hooks.link(n.attrs.get("href", "").strip(), _inline(n.children, hooks).strip())
    if t == "img":
        src, alt = n.attrs.get("src", "").strip(), n.attrs.get("alt", "").strip()
        return f"![{alt}]({src})" if re.match(r"^https?://", src, re.I) else alt
    if t == "en-media":
        return hooks.media(n.attrs)
    if t == "en-todo":
        return "\x00T1\x00" if n.attrs.get("checked", "").strip().lower() == "true" else "\x00T0\x00"
    if t == "en-crypt":
        hooks.counts["encrypted"] = hooks.counts.get("encrypted", 0) + 1
        return ENCRYPTED
    if t in ("script", "style", "head", "title"):
        return ""
    if t in BLOCK:
        return "\n\n" + _block(n, hooks) + "\n\n"
    return _inline(n.children, hooks)


def _list(n: _El, hooks: Hooks, depth: int) -> str:
    lines: list[str] = []
    number = 1
    for c in n.children:
        if isinstance(c, str):
            if c.strip():
                lines.append("    " * depth + "- " + c.strip())
            continue
        if c.tag in ("ul", "ol"):                 # Evernote кладёт вложенный список прямо в список
            lines.append(_list(c, hooks, depth + 1))
            continue
        parts, subs = [], []
        for x in (c.children if c.tag == "li" else [c]):
            if not isinstance(x, str) and x.tag in ("ul", "ol"):
                subs.append(_list(x, hooks, depth + 1))
            else:
                parts.append(x)
        text = re.sub(r"\s*\n\s*", " ", _clean(_inline(parts, hooks)))
        marker = f"{number}." if n.tag == "ol" else "-"
        number += 1
        lines.append("    " * depth + f"{marker} {text}".rstrip())
        lines += subs
    return "\n".join(x for x in lines if x.strip())


def _cell(n: _El, hooks: Hooks) -> str:
    return re.sub(r"\s*\n\s*", " ", _clean(_inline(n.children, hooks))).replace("|", "\\|")


def _rows(n: _El) -> list[_El]:
    out = []
    for c in n.children:
        if isinstance(c, str):
            continue
        if c.tag == "tr":
            out.append(c)
        elif c.tag in ("thead", "tbody", "tfoot"):
            out += _rows(c)
    return out


def _table(n: _El, hooks: Hooks) -> str:
    rows = [[_cell(c, hooks) for c in r.children if not isinstance(c, str) and c.tag in ("td", "th")]
            for r in _rows(n)]
    rows = [r for r in rows if r]
    if not rows:
        return ""
    width = max(len(r) for r in rows)
    rows = [r + [""] * (width - len(r)) for r in rows]
    lines = ["| " + " | ".join(rows[0]) + " |", "|" + " --- |" * width]
    lines += ["| " + " | ".join(r) + " |" for r in rows[1:]]
    return "\n".join(lines)


def _block(n: _El, hooks: Hooks) -> str:
    t = n.tag
    if t in ("h1", "h2", "h3", "h4", "h5", "h6"):
        text = re.sub(r"\s*\n\s*", " ", _clean(_inline(n.children, hooks)))
        return "#" * int(t[1]) + " " + text if text else ""
    if t == "pre" or _codeblock(n):
        code = _raw(n).strip("\n")
        return f"```\n{code}\n```" if code.strip() else ""
    if t in ("ul", "ol"):
        return _list(n, hooks, 0)
    if t == "li":
        return "- " + re.sub(r"\s*\n\s*", " ", _clean(_inline(n.children, hooks)))
    if t == "blockquote":
        inner = _clean(_inline(n.children, hooks))
        return "\n".join("> " + line if line else ">" for line in inner.split("\n"))
    if t == "hr":
        return "---"
    if t == "table":
        return _table(n, hooks)
    return _clean(_inline(n.children, hooks))


def to_markdown(enml: str, hooks: Hooks | None = None) -> str:
    """Документ ENML (с <?xml?> и DOCTYPE или без) → текст Markdown."""
    hooks = hooks or Hooks()
    tree = _Tree()
    tree.feed(enml)
    tree.close()
    text = _clean(_inline(tree.root.children, hooks))
    # флажок в начале строки — пункт списка задач, в середине строки — просто [ ] / [x]
    text = _TODO_LINE.sub(lambda m: f"{m.group(1)}- [{'x' if m.group(2) == '1' else ' '}] ", text)
    return _TODO.sub(lambda m: f"[{'x' if m.group(1) == '1' else ' '}] ", text).strip()
