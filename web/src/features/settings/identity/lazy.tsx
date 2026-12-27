// Lazy entry points of the key windows (KeyWindows.tsx); each stands inside a Suspense with no fallback, since a
// window opens on a press and loads in a moment.
import { lazy } from "react";

const load = () => import("./KeyWindows");
export const DoorCode = lazy(() => load().then((m) => ({ default: m.DoorCode })));
export const EnterKey = lazy(() => load().then((m) => ({ default: m.EnterKey })));
export const SaveKey = lazy(() => load().then((m) => ({ default: m.SaveKey })));
