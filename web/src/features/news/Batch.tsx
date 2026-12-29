import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { useAnew } from "../../ui/motion/useAnew";
import { refresh } from "./actions";
import { useGuard, useReplacementFocus } from "./guard";
import { Word } from "./parts";
import type { Restored, Taken, Visit } from "./state";

export function Skipped({ code }: { code?: string }) {
  const { t } = useTranslation();
  return code ? <span>{t(code === "refused" ? "news.refusedBack" : `news.${code}`)}</span> : null;
}

type Offer = { take: (signal: AbortSignal) => Promise<Restored>; n: number; taken?: Taken };

/** Keep the question, both presses and the receipt in the two original cells. */
export function Batch({
  visit,
  receipt,
  taken,
  reload,
  heading,
  n,
  remove,
  mixed,
  single,
  open,
  take,
  undo,
  children,
}: {
  visit: Visit;
  receipt: string;
  taken?: Taken;
  reload?: () => Promise<Offer>;
  heading: ReactNode;
  n: number;
  remove?: "links" | "records";
  mixed?: number;
  /** The only thing of a group has its own button: the one for all would say the same. */
  single?: boolean;
  open: boolean;
  take: (signal: AbortSignal) => Promise<Restored>;
  undo: (id: string, signal: AbortSignal) => Promise<Restored>;
  children: (title: ReactNode, actions: ReactNode, result?: Restored) => ReactNode;
}) {
  const { t } = useTranslation();
  const [ask, setAsk] = useState<Offer>();
  const client = useQueryClient();
  const saved = visit.receipts.get(receipt);
  const result = saved?.result;
  const { run, wheel, error } = useGuard();
  const { box, keep } = useReplacementFocus();
  const count = ask?.n ?? n;
  const question =
    remove === "links"
      ? t("news.links", { count })
      : remove
        ? t("news.removeAsk", { records: t("news.records", { count }) })
        : mixed
          ? t("news.mixedAsk", { records: t("news.records", { count: mixed }), n: count - mixed })
          : t("news.backAsk", { n: count });
  const start = (yes: boolean) =>
    void run("ask", async () => {
      keep();
      setAsk(yes ? { take, n, taken } : undefined);
    });
  const perform = () =>
    void run("take", async (signal) => {
      if (!ask) return;
      try {
        const out = await ask.take(signal);
        if (signal.aborted) return;
        keep();
        setAsk(undefined);
        visit.receipt(receipt, { ...out, total: ask.n }, ask.taken);
        refresh(client);
      } catch (e) {
        if (!reload || !(e instanceof ApiError && e.code === "group_changed")) throw e;
        const next = await reload();
        if (signal.aborted) return;
        keep();
        setAsk(next.n ? next : undefined);
        void client.invalidateQueries({ queryKey: ["done"], exact: true });
      }
    });
  const back = (id: string) =>
    void run("undo", async (signal) => {
      const out = await undo(id, signal);
      if (signal.aborted) return;
      const left = new Set(out.skipped.map((s) => s.key));
      const held = saved?.taken;
      keep();
      visit.receipt(
        receipt,
        left.size ? { ...out, undone: left.size, total: result?.total } : undefined,
        held && { ...held, rows: held.rows.filter((row) => left.has(row.key)) },
      );
      refresh(client);
    });
  const total = result?.total ?? n;
  const amount = result?.skipped.length ? t("news.of", { n: result.undone, total }) : result?.undone;
  const id = result?.undo;
  const show = ask && open;
  useAnew(box, result ? "taken" : show ? "asked" : "");
  return children(
    show ? <strong>{question}</strong> : heading,
    (open || result) && (
      <div ref={box} className="need-actions" role="status">
        {error && (
          <span className="need-error" role="alert">
            {t(error)}
          </span>
        )}
        {result ? (
          <>
            <span>{t(remove ? "news.removedN" : "news.restoredN", { n: amount })}</span>
            {id && <Word label={t("news.undo")} busy={wheel === "undo"} onClick={() => back(id)} />}
          </>
        ) : show ? (
          <>
            <Word label={t("news.no")} onClick={() => start(false)} />
            <Word label={t(remove ? "news.remove" : "news.back")} busy={wheel === "take"} onClick={perform} />
          </>
        ) : (
          !single && (
            <Word label={t(remove ? "news.removeAll" : "news.backAll")} onClick={() => start(true)} />
          )
        )}
      </div>
    ),
    result,
  );
}
