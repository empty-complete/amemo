// The dialogs and the team section of team crystals in one lazy chunk (TeamDialogs-*.js and its CSS): they open on
// a person's action, so the main bundle carries only the marks, the record line and the state logic (lazy.tsx).
export { ConnectDialog } from "./ConnectDialog";
export { DivergenceDialog, DivergenceView } from "./Divergence";
export { LeaveDialog } from "./LeaveDialog";
export { PublishDialog } from "./PublishDialog";
export { TeamSection } from "./TeamSection";
