// The connection wizard opened by hand («Подключения → Мастер»); by itself it opens when the service says wizard_due.
import { useSyncExternalStore } from "react";

let open = false;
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
