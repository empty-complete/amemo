import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { drawn, type Piece } from "../versions/changes";
import { type FieldChange, paragraphs } from "./diff";
import "./review.css";

/** A run of unchanged paragraphs this long or longer folds into one line that opens it. */
const FOLD_FROM = 2;

/** Pieces of a comparison in a line: what went is struck, what came is underlined, and a reader hears which it is. */
export function Words({ pieces }: { pieces: Piece[] }) {
  const { t } = useTranslation();
  return (
    <>
      {drawn(pieces).map((p, i) =>
        p.op === "same" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: куски сравнения неизменны и упорядочены
          <span key={i}>{p.text}</span>
        ) : p.op === "del" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: куски сравнения неизменны и упорядочены
          <del key={i}>
            <span className="sr-only">{t("review.diff_removed")} </span>
            {p.text}
          </del>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: куски сравнения неизменны и упорядочены
          <ins key={i}>
            <span className="sr-only">{t("review.diff_added")} </span>
            {p.text}
          </ins>
        ),
      )}
    </>
  );
}

/** A long text: runs of unchanged paragraphs fold into «12 абзацев без изменений», which opens them. */
function Text({ pieces }: { pieces: Piece[] }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<Set<number>>(new Set());
  const paras = paragraphs(pieces);
  if (paras.length <= FOLD_FROM) return <Words pieces={pieces} />;
  const out: ReactNode[] = [];
  for (let i = 0; i < paras.length; ) {
    let j = i;
    while (j < paras.length && paras[j]?.same) j++;
    if (j - i >= FOLD_FROM && !open.has(i)) {
      const at = i;
      out.push(
        <button
          key={`f${at}`}
          type="button"
          className="diff__fold linkbtn"
          onClick={() => setOpen((s) => new Set(s).add(at))}
        >
          {t("review.diff_unchanged", { count: j - i })}
        </button>,
      );
      i = j;
      continue;
    }
    const end = Math.max(j, i + 1);
    for (let k = i; k < end; k++) out.push(<Words key={k} pieces={paras[k]?.pieces ?? []} />);
    i = end;
  }
  return <>{out}</>;
}

/** Изменённые поля: в тексте удалённое зачёркнуто, добавленное подчёркнуто, неизменные абзацы свёрнуты; множества
 * (теги, источники, ссылки) — метками «добавлено» и «убрано». Одна раскладка для проверки, истории и версий. */
export function DiffFields({ changes, plainBody }: { changes: FieldChange[]; plainBody?: boolean }) {
  const hideBody = plainBody && changes.filter((c) => c.field === "body").length === 1;
  const { t } = useTranslation();
  return (
    <dl className="diff">
      {changes.map((c) => (
        <div key={`${c.field}-${c.slot ?? ""}`}>
          <dt className={hideBody && c.field === "body" ? "sr-only" : undefined}>
            {t(`review.field.${c.field}`, { defaultValue: c.field })}
            {c.slot && <span className="diff__slot"> · {c.slot}</span>}
          </dt>
          <dd>
            {c.added || c.removed ? (
              <ul className="diff__set">
                {(c.removed ?? []).map((x) => (
                  <li key={`-${x}`}>
                    <del>
                      <span className="sr-only">{t("review.diff_removed")} </span>
                      {x}
                    </del>
                  </li>
                ))}
                {(c.added ?? []).map((x) => (
                  <li key={`+${x}`}>
                    <ins>
                      <span className="sr-only">{t("review.diff_added")} </span>
                      {x}
                    </ins>
                  </li>
                ))}
              </ul>
            ) : (
              <Text pieces={c.pieces} />
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
