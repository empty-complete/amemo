// Lazy entry points of the versions screens: one chunk (Versions-*.js, its own size-limit entry) with their words.
// Main chunk.
import { lazy } from "react";

const load = () => import("./Versions");
export const VersionStrip = lazy(() => load().then((m) => ({ default: m.VersionStrip })));
export const VersionsView = lazy(() => load().then((m) => ({ default: m.VersionsView })));
export const ProposalPane = lazy(() => load().then((m) => ({ default: m.ProposalPane })));
export const CrystalSummary = lazy(() => load().then((m) => ({ default: m.CrystalSummary })));
export const SendVersion = lazy(() => load().then((m) => ({ default: m.SendVersion })));
export const DraftMerge = lazy(() => load().then((m) => ({ default: m.DraftMerge })));
