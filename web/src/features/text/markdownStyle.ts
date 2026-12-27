// Вид Markdown в редакторе и в исходнике записи — цветами темы, одинаково годный светлой и тёмной. Готовая подсветка
// CodeMirror сделана для белого листа: её тёмно-синих и тёмно-красных слов на тёмной странице не видно. Внутри кода
// цветов нет, как и при чтении.
import { HighlightStyle } from "@codemirror/language";
import { tags } from "@lezer/highlight";

// У адреса и скобок внутри ссылки два правила сразу: действует то, что ниже.
export const markdownStyle = HighlightStyle.define([
  { tag: [tags.heading, tags.strong], fontWeight: "600" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  {
    tag: tags.link,
    color: "var(--foreground)",
    textDecoration: "underline",
    textDecorationColor: "color-mix(in oklab, var(--muted) 62%, transparent)",
    textDecorationThickness: "1px",
    textUnderlineOffset: "0.15em",
  },
  { tag: tags.monospace, fontFamily: "var(--mono)" },
  { tag: tags.url, color: "var(--muted)", fontFamily: "var(--mono)", textDecoration: "none" },
  {
    tag: [tags.processingInstruction, tags.labelName, tags.contentSeparator],
    color: "var(--muted)",
    textDecoration: "none",
  },
]);
