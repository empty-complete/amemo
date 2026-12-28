// The list of «Приложения» and its windows share one state and one set of deeds.
import { createContext, useContext } from "react";
import type { Deeds } from "./deeds";
import type { AppsState } from "./state";

type Apps = AppsState & { deeds: Deeds };
export const AppsContext = createContext<Apps | null>(null);

export function useApps(): Apps {
  const apps = useContext(AppsContext);
  if (!apps) throw new Error("useApps: no AppsList around");
  return apps;
}
