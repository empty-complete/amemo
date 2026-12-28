// Ответ Каталиста в переписке: Markdown (render.ts), плашки записей открываются роутером, пометка слова показывает
// его определение по наведению, фокусу и нажатию (тот же текст, что в «Вопросах»).
import { useExitAnimation } from "@react-aria/utils";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { pickText } from "../../ui/lang";
import { useHeld } from "../../ui/motion/useHeld";
import { RecordCard } from "../../ui/RecordCard";
import { langOf, terms } from "./glossary";
import { renderAnswer, type Source } from "./render";
import "./i18n/load";

export function refTarget(ref: string) {
  return ref.startsWith("obj:")
    ? ({ to: "/object/$id", params: { id: ref.slice(4) } } as const)
    : ({ to: "/atom/$ref", params: { ref } } as const);
}

type Tip = { id: string; el: HTMLElement; pinned: boolean };

export function Answer({ text, sources }: { text: string; sources: Source[] }) {
  const { t, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const router = useRouter();
  const qc = useQueryClient();
  const root = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLSpanElement>(null);
  const tipId = useId();
  const [tip, setTip] = useState<Tip | null>(null);
  const words = useMemo(() => terms(lang), [lang]);
  const unknown = t("chat.record");

  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    setTip(null);
    el.replaceChildren(
      renderAnswer(text, {
        sources,
        terms: words,
        unknown,
        // адрес, каким его видит окно: нажатие с Ctrl открывает вкладку рядом
        href: (ref) => router.buildLocation(refTarget(ref) as never).publicHref,
      }),
    );
    let live = true;
    for (const a of el.querySelectorAll<HTMLAnchorElement>("a.chat-ref[data-pending]")) {
      const ref = a.dataset.ref ?? "";
      if (!ref.startsWith("atm:")) continue;
      qc.fetchQuery(q.record(ref))
        .then((view) => {
          const label = pickText((view.payload as { label?: unknown }).label as never, lang);
          if (live && label) {
            a.textContent = label;
            delete a.dataset.pending;
          }
        })
        .catch(() => {});
    }
    return () => {
      live = false;
    };
  }, [text, sources, words, unknown, router, qc, lang]);

  // пузырь под словом, внутри ответа; не выходит за его края
  useLayoutEffect(() => {
    const b = bubble.current;
    const host = root.current?.parentElement;
    if (!tip || !b || !host) return;
    const box = host.getBoundingClientRect();
    const word = tip.el.getBoundingClientRect();
    b.style.top = `${word.bottom - box.top + 4}px`;
    const left = Math.min(Math.max(0, word.left - box.left), Math.max(0, box.width - b.offsetWidth));
    b.style.left = `${left}px`;
    tip.el.setAttribute("aria-describedby", tipId);
    tip.el.setAttribute("aria-expanded", "true");
    return () => {
      tip.el.removeAttribute("aria-describedby");
      tip.el.setAttribute("aria-expanded", "false");
    };
  }, [tip, tipId]);

  // у пометки слова — определение, у плашки записи — её карточка (превью, не ссылка); пузырь уходит со своим текстом
  const leaving = useExitAnimation(bubble, !!tip);
  const last = useHeld(tip, !!tip);
  const shown = tip || leaving ? last : null;
  const term = shown ? words.find((w) => w.id === shown.id) : undefined;
  const previewRef = shown?.id.startsWith("ref:") ? shown.id.slice(4) : null;
  const previewOf = sources.find((s) => s.ref === previewRef);
  const idOf = (el: HTMLElement) =>
    el.matches("a.chat-ref") ? `ref:${el.dataset.ref}` : (el.dataset.term ?? "");
  const termOf = (target: EventTarget | null) =>
    target instanceof Element ? target.closest<HTMLElement>("button.chat-term, a.chat-ref") : null;

  return (
    <div className="chat-answer">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: события всплывают от настоящих ссылок и кнопок внутри ответа */}
      <div
        ref={root}
        className="chat-prose"
        onClick={(e) => {
          const target = e.target as Element;
          const mark = target.closest<HTMLElement>("button.chat-term");
          if (mark) {
            const id = mark.dataset.term ?? "";
            setTip((cur) => (cur?.el === mark && cur.pinned ? null : { id, el: mark, pinned: true }));
            return;
          }
          const chip = target.closest<HTMLAnchorElement>("a.chat-ref");
          if (!chip || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          router.navigate(refTarget(chip.dataset.ref ?? "") as never);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && tip) {
            e.stopPropagation();
            setTip(null);
          }
        }}
        onPointerOver={(e) => {
          const mark = termOf(e.target);
          if (mark && e.pointerType === "mouse" && !tip?.pinned)
            setTip({ id: idOf(mark), el: mark, pinned: false });
        }}
        onPointerOut={(e) => {
          if (termOf(e.target) && e.pointerType === "mouse") setTip((cur) => (cur?.pinned ? cur : null));
        }}
        onFocus={(e) => {
          const mark = termOf(e.target);
          if (mark) setTip((cur) => (cur?.el === mark ? cur : { id: idOf(mark), el: mark, pinned: false }));
        }}
        onBlur={(e) => {
          if (termOf(e.target)) setTip(null);
        }}
      />
      {term && (
        <span
          ref={bubble}
          id={tipId}
          role="tooltip"
          className="chat-termtip"
          data-exiting={leaving || undefined}
        >
          {term.what} {term.use}
        </span>
      )}
      {previewRef && (
        <span
          ref={bubble}
          id={tipId}
          role="tooltip"
          className="chat-refpreview"
          data-exiting={leaving || undefined}
          inert
        >
          <RecordCard refId={previewRef} summary={previewOf} />
        </span>
      )}
    </div>
  );
}
