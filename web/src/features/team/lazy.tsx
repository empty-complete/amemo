// Lazy entry points of the team dialogs (TeamDialogs.tsx); each is used inside a Suspense with no fallback, since
// the dialog opens on a click and loads in a moment.
import { lazy } from "react";

const load = () => import("./TeamDialogs");
export const ConnectDialog = lazy(() => load().then((m) => ({ default: m.ConnectDialog })));
export const LeaveDialog = lazy(() => load().then((m) => ({ default: m.LeaveDialog })));
export const PublishDialog = lazy(() => load().then((m) => ({ default: m.PublishDialog })));
export const DivergenceDialog = lazy(() => load().then((m) => ({ default: m.DivergenceDialog })));
export const DivergenceView = lazy(() => load().then((m) => ({ default: m.DivergenceView })));
export const TeamSection = lazy(() => load().then((m) => ({ default: m.TeamSection })));
