import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { useDocumentFooter } from "./Document";
import { type Need, type Place, values } from "./kinds";
import { isValueQuestion, mark, type Visit } from "./state";

type Reading = { id: string; key: string; place: Place; by: HTMLElement; ref: string };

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
  const focus = useRef(false);
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = key;
    if (!row && opened) set(undefined);
    if (row && old && old !== row.key && mark(old) === mark(row.key) && isValueQuestion(row)) {
      focus.current = true;
      const lost = live?.place ? "news.sourceChanged" : "news.sourceGone";
      const message = reading && !doc ? lost : "news.revised";
      if (reading && !doc) set(undefined);
      setChange({ key: row.key, message });
      return;
    }
    if (retry !== wasRetry.current) focus.current = true;
    wasRetry.current = retry;
    if (!focus.current) return;
    const sheet = root.current;
    const area = sheet?.querySelector(".news-document footer") ?? sheet;
    const target = area?.querySelector<HTMLElement>(retry ? "[data-reload] button" : ".need-error");
    // Move off the old answer before another Enter can choose a newly displayed value.
    if (target) {
      focus.current = false;
      if (document.activeElement === document.body || sheet?.contains(document.activeElement)) target.focus();
    }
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
    set(undefined);
    if (doc?.by.isConnected) doc.by.focus();
    else root.current?.querySelector<HTMLElement>(".need-error, .need-title, h1")?.focus();
  };
  const reviewed = () => {
    if (revised) setChange(undefined);
  };
  return { doc, inDocument, revised, reviewed, open, close, clear: () => set(undefined) };
}
