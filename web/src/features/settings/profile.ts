import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { q } from "../../api/queries";

const changed = "amemo:profile-name";
const temporary = new Map<string, string>();

function subscribe(listener: () => void) {
  window.addEventListener(changed, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(changed, listener);
    window.removeEventListener("storage", listener);
  };
}

function read(key: string) {
  if (temporary.has(key)) return temporary.get(key) ?? "";
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function useProfileName() {
  const { data } = useQuery(q.session());
  const key = data && `amemo.profile.name:${JSON.stringify([data.base, data.agent])}`;
  const value = useSyncExternalStore(subscribe, () => (key ? read(key) : null));
  const handle = data?.agent.startsWith("person:") ? data.agent.slice("person:".length) : "";
  const loginName =
    /^[\p{L}][\p{L} .’'-]{0,63}$/u.test(handle) && !/^(owner|user|local|reader|writer)$/i.test(handle)
      ? handle
      : "";
  function setName(name: string) {
    if (!key) return;
    try {
      localStorage.setItem(key, name);
      temporary.delete(key);
    } catch {
      temporary.set(key, name);
    }
    window.dispatchEvent(new Event(changed));
  }
  return { name: (value ?? loginName).trim(), value: value ?? loginName, setName, ready: Boolean(key) };
}
