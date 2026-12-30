import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { covered } from "../../app/covered";
import { useDocumentFooter } from "./Document";
import { type Need, type Place, values } from "./kinds";
import { isValueQuestion, mark, type Visit } from "./state";

type Reading = { id: string; key: string; place: Place; by: HTMLElement; ref: string };

export function activeSheet(sheet: HTMLElement) {
  const active = document.activeElement;
  return (
    document.hasFocus() &&
    !document.hidden &&
    !covered() &&
    !sheet.closest("[inert]") &&
    (active === document.body || sheet.contains(active))
  );
}

function sameSource(before: Place, after: Place | null | undefined) {
  return after?.object === before.object && after.version === before.version;
}

// Sides can change order when the service sorts the new revisions by date.
function source(row: Need, reading: Reading) {
  if (row.kind !== "two_values") return { ref: "", place: row.place };
  const { sides } = values(row, "two_values");
  const side = sides.find((s) => s.ref === reading.ref);
  if (side) return side;
  const matches = sides.filter((s) => sameSource(reading.place, s.place));
  return matches.length === 1 ? matches[0] : undefined;
}

export function useReading(
  row: Need | undefined,
  visit: Visit,
  root: RefObject<HTMLElement | null>,
  retry: boolean,
) {
  const [opened, set] = useState<Reading>();
  // A late failure belongs to the submitted key. Only a fresh choice acknowledges its replacement.
  const [change, setChange] = useState<{ key: string; message: string }>();
  const key = row?.key;
  const previous = useRef(key);
  const reading = row && opened && visit.reading === opened.key ? opened : undefined;
  const live = reading && row && reading.key !== key ? source(row, reading) : reading;
  const doc =
    reading && live?.place && sameSource(reading.place, live.place)
      ? { ...reading, place: live.place, ref: live.ref }
      : undefined;
  const inDocument = useDocumentFooter(!!doc);
  const revised = change && change.key === key ? change.message : "";
  const wasRetry = useRef(false);
  const focus = useRef<"notice" | "restore" | HTMLElement | null>(null);
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = key;
    if (!row && opened) set(undefined);
    if (row && old && old !== row.key && mark(old) === mark(row.key) && isValueQuestion(row)) {
      focus.current = "notice";
      const lost = live?.place ? "news.sourceChanged" : "news.sourceGone";
      const message = reading && !doc ? lost : "news.revised";
      if (reading && !doc) set(undefined);
      setChange({ key: row.key, message });
      return;
    }
    if (retry !== wasRetry.current) focus.current = "notice";
    wasRetry.current = retry;
    const pending = focus.current;
    const sheet = root.current;
    if (!pending || !sheet) return;
    const area = sheet.querySelector(".news-document footer") ?? sheet;
    const notice = area.querySelector<HTMLElement>(retry ? "[data-reload] button" : ".need-error");
    // On dismissal the citation may be gone. The sheet's notice exists only after the panel unmounts.
    if (typeof pending !== "string") {
      focus.current = null;
      const fallback = notice ?? sheet.querySelector<HTMLElement>("h1") ?? sheet;
      if (activeSheet(sheet)) (sheet.contains(pending) ? pending : fallback).focus();
      return;
    }
    if (!notice) return;
    // Settings can leave focus on the body briefly before restoring the opener. Only the
    // question that receives that focus should move it off the old answer before Enter.
    const review = () => {
      const request = focus.current;
      if (typeof request !== "string") return;
      if (covered()) {
        focus.current = "restore";
        return;
      }
      const active = document.activeElement;
      if (sheet.closest("[inert]") || active?.closest("[inert]")) return;
      if (active === document.body) {
        if (request === "restore") return;
      } else if (!sheet.contains(active)) {
        focus.current = null;
        return;
      }
      if (!document.hasFocus() || document.hidden) return;
      focus.current = null;
      notice.focus();
      if (document.activeElement !== notice) focus.current = request;
    };
    review();
    if (!focus.current) return;
    const overlay = covered() || sheet.closest("[inert]") || document.activeElement?.closest("[inert]");
    const observer = overlay ? new MutationObserver(review) : undefined;
    observer?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["inert"],
    });
    document.addEventListener("focusin", review);
    window.addEventListener("focus", review);
    document.addEventListener("visibilitychange", review);
    return () => {
      observer?.disconnect();
      document.removeEventListener("focusin", review);
      window.removeEventListener("focus", review);
      document.removeEventListener("visibilitychange", review);
    };
  });

  const open = (place: Place, by: HTMLElement, ref = "") => {
    if (!row) return;
    visit.reading = row.key;
    visit.changed();
    const side = row.kind === "two_values" && values(row, "two_values").sides.find((s) => s.place === place);
    const choice = ref || (side && side.ref) || "";
    const id = [row.key, choice, place.object, place.version, place.page].join(":");
    set({ id, key: row.key, place, by, ref: choice });
  };
  const close = () => {
    focus.current = doc?.by ?? null;
    set(undefined);
  };
  const reviewed = () => {
    if (revised) setChange(undefined);
  };
  return { doc, inDocument, revised, reviewed, open, close, clear: () => set(undefined) };
}
