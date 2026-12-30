import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError } from "../../api/errors";

export const HOLD = 400;
export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export const failure = (e: unknown) =>
  e instanceof ApiError && (e.status === 0 || e.code === "needs_connection")
    ? "news.offline"
    : e instanceof ApiError && e.code === "changed_since"
      ? "news.changed"
      : e instanceof ApiError && e.code === "former_text_here"
        ? "error.code.former_text_here"
        : "news.failed";

/** The same guard in both directions. The old button can still receive a second press before React redraws. */
export function useGuard() {
  const hold = useRef(0);
  const [busy, setBusy] = useState("");
  const [wheel, setWheel] = useState("");
  const [error, setError] = useState("");
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = async (label: string, work: (signal: AbortSignal) => Promise<void>, long = false) => {
    if (hold.current > Date.now()) return;
    hold.current = Infinity;
    setBusy(label);
    setError("");
    const controller = new AbortController();
    const wheel = setTimeout(() => setWheel(label), long ? 0 : 300);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const doing = work(controller.signal);
      if (long) await doing;
      else
        await Promise.race([
          doing,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              controller.abort();
              reject(new Error("timeout"));
            }, 15_000);
          }),
        ]);
    } catch (e) {
      if (mounted.current) setError(failure(e));
    } finally {
      clearTimeout(timer);
      clearTimeout(wheel);
      hold.current = Date.now() + HOLD;
      if (mounted.current) {
        setBusy("");
        setWheel("");
      }
    }
  };
  return { run, busy, wheel, error, setError };
}

/** Follow a pressed button to its replacement unless the person has moved on during the request. */
export function useReplacementFocus() {
  const box = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const keep = () => {
    pending.current = !!box.current?.contains(document.activeElement);
  };
  useLayoutEffect(() => {
    if (!pending.current) return;
    pending.current = false;
    box.current?.querySelector("button")?.focus({ preventScroll: true });
  });
  return { box, keep };
}
