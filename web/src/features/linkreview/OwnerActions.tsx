// Решения владельца по связи: «Убрать связь» (POST /links/{id}/withdraw) и «Вернуть» убранную
// (POST /link-vetoes/{id}/restore), список убранных — GET /link-vetoes?atom=. Кнопки видит только владелец
// (session.owner); служба проверяет это сама. Если связь за это время изменилась, списки обновляются и человек
// видит, что произошло.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText, problemText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { formatDate } from "../../ui/format";
import { pickText } from "../../ui/lang";
import { recordPath } from "../records/RecordLinks";
import { atomId, historyKey, type Veto } from "./api";

type LinkView = components["schemas"]["LinkView"];

/** Отношения, которые обход предлагает и владелец может убрать (link_review.SEMANTIC_RELS). */
export const SEMANTIC_RELS = new Set([
  "answers",
  "refines",
  "example_of",
  "depends_on",
  "contradicts",
  "see_also",
]);

const vetoKey = (ref: string) => ["link-vetoes", ref] as const;

/** Владелец этой базы с правом записи — по ответу службы (session.owner). */
export function useIsOwner(): boolean {
  const session = useQuery(q.session());
  return session.data?.owner === true;
}

/** После решения или устаревшего ответа: связи, история, убранные, карта — всё перечитать. */
function useRefresh(ref: string) {
  const qc = useQueryClient();
  return () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["links", ref] }),
      qc.invalidateQueries({ queryKey: historyKey(ref) }),
      qc.invalidateQueries({ queryKey: vetoKey(ref) }),
      qc.invalidateQueries({ queryKey: ["graph"] }),
      qc.invalidateQueries({ queryKey: ["graph-roles"] }),
      qc.invalidateQueries({ queryKey: ["graph-bridge"] }),
    ]);
}

/** Объяснение об устаревшей странице по записи: переживает обновление списков, из-за которого строка со
 * связью или запретом исчезает вместе со своей кнопкой. Показывает его блок убранных связей. */
const notices = new Map<string, number>();
const listeners = new Set<() => void>();
function setNotice(ref: string, on: boolean) {
  if (on) notices.set(ref, Date.now());
  else notices.delete(ref);
  for (const fn of listeners) fn();
}
function useNotice(ref: string) {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => notices.get(ref) ?? 0,
  );
}
// a link of the cloud server did not change: its refusal has its own words
const isStale = (err: unknown) =>
  err instanceof ApiError && (err.status === 404 || (err.status === 409 && err.code !== "cloud_link"));

/** 404 и 409 — состояние сменилось, пока страница была открыта: объяснить и обновить, а не просто «ошибка». */
function ErrorBox({ err }: { err: unknown }) {
  const { t } = useTranslation();
  if (isStale(err)) return null; // объяснение — в блоке записи (StaleNotice), строка сейчас исчезнет
  return (
    <div className="fielderr" role="alert">
      <p>{err instanceof ApiError && err.status ? problemText(err) : t("region.offline")}</p>
    </div>
  );
}

/** «Убрать связь» в раскрытой истории: причина обязательна, подтверждение — второй кнопкой. У связи, которая есть
 * на облачном сервере (cloud), кнопки нет. */
export function WithdrawLink({ recordRef, link }: { recordRef: string; link: LinkView }) {
  const { t } = useTranslation();
  const owner = useIsOwner();
  const refresh = useRefresh(recordRef);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const field = useId();
  const m = useMutation({
    mutationFn: async () =>
      data(
        await api.POST("/links/{id}/withdraw", {
          params: { path: { id: link.id } },
          body: { reason: reason.trim() },
        }),
      ),
    onSuccess: () => refresh(),
    onMutate: () => setNotice(recordRef, false),
    onError: (err) => {
      if (isStale(err)) {
        setNotice(recordRef, true);
        void refresh();
      }
    },
  });
  if (!owner || link.cloud || !SEMANTIC_RELS.has(link.rel)) return null;
  if (m.isSuccess) {
    return (
      <p role="status" className="muted">
        {t("linkhistory.withdrawn_done")}
      </p>
    );
  }
  return (
    <div className="lev__actions">
      {!open ? (
        <div className="lev__row">
          <Button size="sm" variant="outline" onPress={() => setOpen(true)}>
            {t("linkhistory.withdraw")}
          </Button>
        </div>
      ) : (
        <form
          className="lev__actions"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim()) m.mutate();
          }}
        >
          <label htmlFor={field}>{t("linkhistory.withdraw_reason")}</label>
          <textarea
            id={field}
            className="fld"
            rows={2}
            value={reason}
            required
            onChange={(e) => setReason(e.target.value)}
          />
          <p className="muted">{t("linkhistory.withdraw_hint")}</p>
          <div className="lev__row">
            <Button type="submit" size="sm" isDisabled={!reason.trim()} isPending={m.isPending}>
              {t("linkhistory.withdraw_confirm")}
            </Button>
            <Button size="sm" variant="ghost" onPress={() => setOpen(false)}>
              {t("linkhistory.cancel")}
            </Button>
          </div>
        </form>
      )}
      {m.error && <ErrorBox err={m.error} />}
    </div>
  );
}

function RestoreButton({ recordRef, veto }: { recordRef: string; veto: Veto }) {
  const { t } = useTranslation();
  const refresh = useRefresh(recordRef);
  const m = useMutation({
    mutationFn: async () =>
      data(await api.POST("/link-vetoes/{id}/restore", { params: { path: { id: veto.veto_id } } })),
    onSuccess: () => refresh(),
    onMutate: () => setNotice(recordRef, false),
    onError: (err) => {
      if (isStale(err)) {
        setNotice(recordRef, true);
        void refresh();
      }
    },
  });
  return (
    <>
      <Button size="sm" variant="outline" isPending={m.isPending} onPress={() => m.mutate()}>
        {t("linkhistory.restore")}
      </Button>
      {m.error && <ErrorBox err={m.error} />}
    </>
  );
}

/** Подпись соседа убранной связи: связи уже нет в списке, поэтому — из самой записи (если она читателю видна). */
function OtherLabel({ ref_ }: { ref_: string }) {
  const { t, i18n } = useTranslation();
  const rec = useQuery({ ...q.record(ref_), retry: false });
  const label = rec.data
    ? pickText((rec.data.payload as { label?: unknown }).label as never, i18n.language)
    : "";
  return <Link {...recordPath(ref_)}>{label || t("linkhistory.other_note")}</Link>;
}

function StaleNotice({ recordRef }: { recordRef: string }) {
  const { t } = useTranslation();
  const at = useNotice(recordRef);
  if (!at) return null;
  return (
    <div className="fielderr" role="alert">
      <p>{t("linkhistory.stale")}</p>
      <Button size="sm" variant="ghost" onPress={() => setNotice(recordRef, false)}>
        {t("linkhistory.dismiss")}
      </Button>
    </div>
  );
}

/** Убранные владельцем связи этой записи: кто и почему убрал; владелец может вернуть. Пусто — блока нет. */
export function WithdrawnLinks({ recordRef }: { recordRef: string }) {
  const { t, i18n } = useTranslation();
  const owner = useIsOwner();
  const qc = useQueryClient();
  const vetoes = useQuery({
    queryKey: vetoKey(recordRef),
    queryFn: async () =>
      data(await api.GET("/link-vetoes", { params: { query: { atom: recordRef, active: true } } })),
    // служба без /link-vetoes (404) — блока просто нет
    retry: (n, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && n < 2,
  });
  if (vetoes.isError) {
    if (vetoes.error instanceof ApiError && vetoes.error.status === 404) return null;
    return (
      <div className="lev__withdrawn">
        <p className="muted">{errorText(vetoes.error, t("region.offline"))}</p>
      </div>
    );
  }
  const items = vetoes.data?.items ?? [];
  if (!items.length) return <StaleNotice recordRef={recordRef} />;
  const self = atomId(recordRef);
  // подписи соседей — из уже загруженных связей и истории, если есть; иначе — ссылка по id
  const labels = new Map<string, string>();
  for (const l of qc.getQueryData<LinkView[]>(["links", recordRef]) ?? [])
    labels.set(atomId(l.other.ref), l.other.label);
  return (
    <section className="lev__withdrawn" aria-labelledby={`wd-${self}`}>
      <StaleNotice recordRef={recordRef} />
      <h3 id={`wd-${self}`}>{t("linkhistory.withdrawn_title", { count: items.length })}</h3>
      <ul>
        {items.map((v) => {
          const out = atomId(v.src) === self;
          const other = out ? v.dst : v.src;
          return (
            <li key={v.veto_id}>
              <span className="muted">
                {out ? "" : "← "}
                {t(`record.rel.${v.rel}`, { defaultValue: v.rel })}
                {out ? " →" : ""}
              </span>
              {labels.has(atomId(other)) ? (
                <Link {...recordPath(other)}>{labels.get(atomId(other))}</Link>
              ) : (
                <OtherLabel ref_={other} />
              )}
              <span className="muted">
                {formatDate(v.created_at, i18n.language)}
                {v.reason ? ` · ${v.reason}` : ""}
              </span>
              {owner && <RestoreButton recordRef={recordRef} veto={v} />}
            </li>
          );
        })}
      </ul>
      {owner && <p className="muted">{t("linkhistory.restore_hint")}</p>}
    </section>
  );
}
