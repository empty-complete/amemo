// The connection wizard opened by hand («Подключения → Мастер»); by itself it opens when the service says wizard_due.
import { useSyncExternalStore } from "react";

let open = false;
let shown = false; // the wizard is on screen, opened by hand or by itself: other notices wait for it
const subs = new Set<() => void>();
const emit = () => {
  for (const fn of subs) fn();
};

export function openWizard() {
  open = true;
  emit();
}

export function closeWizard() {
  open = false;
  emit();
}

export const useWizardOpen = () =>
  useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => open,
    () => open,
  );

export function setWizardShown(value: boolean) {
  if (shown === value) return;
  shown = value;
  emit();
}

export const useWizardShown = () =>
  useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => shown,
    () => shown,
  );
