"""Строка списка с разметкой (литература, 8.4 и 8.6): куски текста с видом — обычный, курсив, полужирный, адрес.
Одна строка даёт простой текст, HTML и LaTeX. Форматтеры ГОСТ и CSL отдают её одинаково.
"""
from __future__ import annotations

import html
import re
from dataclasses import dataclass, field

STYLES = ("", "i", "b", "url")

_LATEX = {"\\": r"\textbackslash{}", "{": r"\{", "}": r"\}", "$": r"\$", "&": r"\&", "#": r"\#", "%": r"\%",
          "_": r"\_", "^": r"\textasciicircum{}", "~": r"\textasciitilde{}"}


_URL_CODES = {ch: f"%{ord(ch):02X}" for ch in "\\{}^ "}


def latex_escape(text: str) -> str:
    return "".join(_LATEX.get(ch, ch) for ch in text)


@dataclass
class Rich:
    parts: list[tuple[str, str]] = field(default_factory=list)

    def add(self, text: str, style: str = "") -> "Rich":
        if text:
            if self.parts and self.parts[-1][1] == style:
                self.parts[-1] = (self.parts[-1][0] + text, style)
            else:
                self.parts.append((text, style))
        return self

    def extend(self, other: "Rich") -> "Rich":
        for text, style in other.parts:
            self.add(text, style)
        return self

    def text(self) -> str:
        return "".join(t for t, _ in self.parts)

    def html(self) -> str:
        out = []
        for text, style in self.parts:
            esc = html.escape(text, quote=True)
            # a link only to the web: javascript: and other schemes of a received card stay text
            link = style == "url" and text.lower().startswith(("http://", "https://"))
            out.append(f'<a href="{esc}">{esc}</a>' if link else
                       {"i": f"<i>{esc}</i>", "b": f"<b>{esc}</b>"}.get(style, esc))
        return "".join(out)

    def latex(self) -> str:
        out = []
        for text, style in self.parts:
            if style == "url":
                # \ { } ^ of a hostile address would close \url{} and run a command: percent-encoded first
                safe = "".join(_URL_CODES.get(ch, ch) for ch in text)
                out.append(r"\url{" + safe.replace("%", r"\%").replace("#", r"\#") + "}")
                continue
            esc = latex_escape(text)
            out.append({"i": rf"\textit{{{esc}}}", "b": rf"\textbf{{{esc}}}"}.get(style, esc))
        return "".join(out)

    def __str__(self) -> str:
        return self.text()


_NUMBER = re.compile(r"^\s*(?:\[\d+\]|\d+\.(?=\s)|\(\d+\))\s*")


def unnumbered(line: Rich) -> Rich:
    """Строка без номера стиля в начале: «[1] », «1. », «(1) » — его ставит LaTeX (литература, 8.6)."""
    out = Rich()
    for i, (text, style) in enumerate(line.parts):
        out.add(_NUMBER.sub("", text, count=1) if i == 0 and style == "" else text, style)
    return out


def thebibliography(items: list[tuple[str, Rich]]) -> str:
    """Блок LaTeX: \\bibitem{метка} на строку, номера стиля нет, знаки экранированы."""
    width = "9" * max(1, len(str(len(items))))
    body = [rf"\bibitem{{{key}}} {unnumbered(line).latex()}" for key, line in items]
    return "\n".join([rf"\begin{{thebibliography}}{{{width}}}", *body, r"\end{thebibliography}"]) + "\n"
