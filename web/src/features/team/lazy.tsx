// Lazy entry points of the team dialogs (TeamDialogs.tsx); each is used inside a Suspense with no fallback, since
// the dialog opens on a click and loads in a moment.
import { lazy } from "react";

const load = () => import("./TeamDialogs");
export const ConnectDialog = lazy(() => load().then((m) => ({ default: m.ConnectDialog })));
export const LeaveDialog = lazy(() => load().then((m) => ({ default: m.LeaveDialog })));
export const PublishDialog = lazy(() => load().then((m) => ({ default: m.PublishDialog })));
export const TeamSection = lazy(() => load().then((m) => ({ default: m.TeamSection })));
export const MyAsks = lazy(() => load().then((m) => ({ default: m.MyAsks })));
// «Кристалл переехал» (net-17): the address pasted by a member, loaded on the press of «Новый адрес»
export const MovedLook = lazy(() =>
  import("../crystals/about/Moved").then((m) => ({ default: m.MovedLook })),
);
