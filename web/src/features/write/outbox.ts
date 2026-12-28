import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { auth } from "../../api/auth";
import { api } from "../../api/client";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import { textLang } from "../../ui/lang";
import { clearCaptureFiles, readCaptureFile } from "./captureFileStore";
import { submitCapture, uploadCaptureFile } from "./captureSubmission";
import {
  captureScope,
  dropHeld,
  forgetOnDevice,
  isOpen,
  onDraftsChange,
  publicDraftText,
  type QuickDraft,
  readQuickDrafts,
  storeQuickDraft,
} from "./quickDrafts";
import { resolveDraft } from "./resolve";
import { notFiled } from "./submitQueue";
import { titleOf } from "./title";

export async function captureNames(d: QuickDraft, kind: string, qc: QueryClient) {
  const found = d.text.trim() ? await resolveDraft(d, kind, qc) : { tags: [], about: [], links: [] };
  const about = [...new Set([d.about, ...found.about].filter((ref): ref is string => !!ref))];
  return { ...found, about };
}

/** The first attempt and a replay use the same public text, names, title and language. */
export function noteBatch(d: QuickDraft, found: Awaited<ReturnType<typeof captureNames>>) {
  const visible = publicDraftText(d);
  const file = visible === d.text ? d.files?.[0]?.name : undefined;
  const body = visible.trim() ? visible : (file ?? "");
  const slot = textLang(body, d.lang ?? "ru");
  const label = { [slot]: titleOf(body.trim(), file) };
  const links = found.links.map((dst) => ({ rel: "see_also", src: "@n0", dst }));
  const payload = {
    ref: "@n0",
    kind: "note",
    basis: "author",
    label,
    summary_plain: label,
    body: { [slot]: body },
    ...(found.about.length ? { about: found.about } : {}),
    ...(found.tags.length ? { tags: found.tags } : {}),
  };
  return { payload, links };
}

/** The service did not take the thought and did not refuse it; a window out of date (api/renew.ts) wrote nothing. */
export const lostConnection = (e: unknown) =>
  e instanceof ApiError
    ? [0, 502, 503, 504].includes(e.status) || e.code === "session_old"
    : e instanceof TypeError;

function waiting(scope: string) {
  try {
    // A foreground request still owns its copy until it finishes or the page goes away.
    return readQuickDrafts().filter(
      (d) => d.homeScope === scope && !d.away && !isOpen(d.id) && (d.delivery === "queued" || d.refused),
    );
  } catch {
    return [];
  }
}

export function useOutboxCounts(scope?: string) {
  const [counts, setCounts] = useState({ scope, queued: 0, refused: 0 });
  useEffect(() => {
    if (!scope) return;
    const update = () => {
      const rows = waiting(scope);
      const queued = rows.filter((d) => d.delivery === "queued").length;
      const refused = rows.filter((d) => d.refused).length;
      setCounts((c) =>
        c.scope === scope && c.queued === queued && c.refused === refused ? c : { scope, queued, refused },
      );
    };
    update();
    return onDraftsChange(update);
  }, [scope]);
  return counts.scope === scope ? counts : { queued: 0, refused: 0 };
}

async function deliver(qc: QueryClient, scope: string) {
  const batch = waiting(scope).filter((d) => d.delivery === "queued");
  if (!batch.length) return;
  const epoch = auth.generation();
  const session = await qc.fetchQuery({ ...q.session(), staleTime: 0, networkMode: "always" });
  if (!session.can_write || captureScope(session) !== scope) return;
  for (let d of batch) {
    const plan = d.outbox;
    if (!plan) continue;
    const visible = publicDraftText(d);
    const hidden = visible !== d.text;
    const current = () => {
      const known = qc.getQueryData(q.session().queryKey);
      if (!known?.can_write || auth.generation() !== epoch || captureScope(known) !== scope) return false;
      return waiting(scope).some(
        (row) => row.id === d.id && row.delivery === "queued" && row.updated === d.updated,
      );
    };
    const check = () => {
      if (!current()) throw new Error("The queued draft changed");
    };
    if (!current()) continue;
    try {
      if (hidden && !visible.trim()) throw new Error("No public text");
      const found = plan.found ?? (await captureNames(d, plan.markKind, qc));
      if (!hidden) {
        for (const [index, entry] of (d.files ?? []).entries()) {
          if (entry.uploaded) continue;
          const file = await readCaptureFile(d.id, entry);
          const uploaded = await uploadCaptureFile(file, entry, check);
          check();
          const files = [...(d.files ?? [])];
          files[index] = { ...entry, uploaded };
          d = { ...d, files };
          d.updated = storeQuickDraft(d);
        }
      }
      check();
      if (!plan.found) {
        d = { ...d, outbox: { ...plan, found } };
        d.updated = storeQuickDraft(d);
      }
      const { payload, links } = noteBatch(d, found);
      const files = hidden ? [] : (d.files ?? []);
      const { crystal } = plan;
      const result = await submitCapture(
        d.id,
        visible,
        payload,
        files,
        check,
        undefined,
        links,
        crystal,
        d.pasted,
      );
      const made = (result.records[0] as { ref?: string } | undefined)?.ref;
      if (!made || !current()) continue;
      const privateRemoved = result.warnings?.some((w) => w.code === "private_removed");
      const keep = hidden || privateRemoved;
      storeQuickDraft({
        ...d,
        delivery: "published",
        outbox: undefined,
        privateRemoved,
        text: keep ? d.text : "",
        files: keep ? d.files : undefined,
      });
      if (!keep) void clearCaptureFiles(d.id, files).catch(() => {});
      if (d.recover) await dropHeld(d.recover).catch(() => {});
      if (plan.folder && auth.generation() === epoch) {
        const body = { refs: [made], folder: plan.folder, create: false };
        await api.POST("/records/move", { body }).catch(notFiled);
      }
    } catch (e) {
      if (!current() || lostConnection(e)) continue;
      // A refused thought is editable again. It cannot be delivered by the queue a second time.
      storeQuickDraft({ ...d, delivery: undefined, outbox: undefined, refused: true });
    }
    if (plan.generation && auth.generation() === epoch)
      await forgetOnDevice(d.id, plan.generation).catch(() => {});
    void qc.invalidateQueries();
  }
}

let running = false;
export async function drainOutbox(qc: QueryClient, scope: string) {
  if (running) return;
  running = true;
  try {
    if (navigator.locks) {
      await navigator.locks.request("amemo.outbox", { ifAvailable: true }, async (lock) => {
        if (lock) await deliver(qc, scope);
      });
    } else await deliver(qc, scope);
  } finally {
    running = false;
  }
}

/** Only notes explicitly sent by this login are retried. A failed connection waits for the next wake-up. */
export function useOutbox(qc: QueryClient, scope?: string) {
  const { queued } = useOutboxCounts(scope);
  const pending = queued > 0;
  useEffect(() => {
    if (!scope) return;
    const send = () => void drainOutbox(qc, scope).catch(() => {});
    const visible = () => {
      if (document.visibilityState === "visible") send();
    };
    send();
    window.addEventListener("online", send);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("online", send);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [qc, scope]);
  useEffect(() => {
    if (!pending || !scope) return;
    const timer = setInterval(() => void drainOutbox(qc, scope).catch(() => {}), 30_000);
    return () => clearInterval(timer);
  }, [qc, scope, pending]);
}
