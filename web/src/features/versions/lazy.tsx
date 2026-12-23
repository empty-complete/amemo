// Lazy entry points of the versions screens: they and their words load in one chunk (Versions-*.js, vite.config.ts)
// when a record has another version, the screen «Версии» opens, or a summary is shown. Main chunk.
import { lazy } from "react";

export const VersionStrip = lazy(() => import("./VersionStrip").then((m) => ({ default: m.VersionStrip })));
export const VersionsView = lazy(() => import("./VersionsView").then((m) => ({ default: m.VersionsView })));
export const ProposalPane = lazy(() => import("./ProposalPane").then((m) => ({ default: m.ProposalPane })));
export const CrystalSummary = lazy(() =>
  import("./CrystalSummary").then((m) => ({ default: m.CrystalSummary })),
);
export const SendVersion = lazy(() => import("./SendVersion").then((m) => ({ default: m.SendVersion })));
