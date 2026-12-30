// DOCX с вёрсткой (заголовки, таблицы, рисунки) — docx-preview, лениво. Цитата подсвечена и прокручена в вид.
// Не отрисовалось — показывает запасной вид (извлечённый текст), как раньше.
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../../api/auth";
import { RegionState } from "../../ui/RegionState";
import { markQuote, scrollWithin } from "./mark";
import "../record/i18n/load";

export { markQuote };

export default function DocxView({
  url,
  quotes,
  fallback,
  hint,
  whenMarked,
}: {
  url: string;
  quotes: string[];
  /** Что показать, если файл не отрисовался: извлечённый текст. */
  fallback: ReactNode;
  hint?: ReactNode;
  whenMarked?: ReactNode;
}) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ok" | "image" | "missing" | "failed">("loading");
  const key = quotes.join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: quotes — по содержимому (key)
  useEffect(() => {
    let alive = true;
    setState("loading");
    (async () => {
      try {
        const [{ renderAsync }, res] = await Promise.all([import("docx-preview"), apiFetch(url)]);
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        if (!alive || !box.current) return;
        box.current.replaceChildren();
        await renderAsync(blob, box.current, undefined, {
          className: "docx",
          inWrapper: false,
          ignoreWidth: true,
          ignoreHeight: true,
          breakPages: false,
          experimental: false,
        });
        if (!alive || !box.current) return;
        const first = quotes.map((q) => (box.current ? markQuote(box.current, q) : null)).find(Boolean);
        const plain = box.current.innerText?.trim() ? "ok" : "image";
        setState(first ? "ok" : quotes.length ? "missing" : plain);
        scrollWithin(first ?? null);
      } catch {
        if (alive) setState("failed");
      }
    })();
    return () => {
      alive = false;
    };
  }, [url, key]);
  if (state === "failed") return <>{fallback}</>;
  return (
    <div className="docxview">
      {state === "ok" && hint}
      {state === "missing" && <p className="muted">{t("page.quote_none")}</p>}
      {state === "loading" && <RegionState state="loading" />}
      <div ref={box} className="docxview__doc" aria-label={t("source.docx")} role="document" />
      {state === "ok" && quotes.length > 0 && whenMarked}
    </div>
  );
}
