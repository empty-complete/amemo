// A window that its caller simply stops rendering has no time to leave. How to use it, both halves together:
//
//   1. The dialog draws itself in <Window>, whose isOpen is true by default.
//   2. Where the dialog is called, the condition goes inside <Leaving>:
//        <Leaving>{asking && <MoveDialog refs={refs} onClose={() => setAsking(false)} />}</Leaving>
//
// When the condition turns false, <Leaving> keeps the last dialog with the props it had, tells its Window to close
// and lets go of it when the window is off the screen. A dialog opened again meanwhile is a new one, with new state.
// A window whose dialog stays mounted and says isOpen itself needs no <Leaving>.
//
// Two edges are left as they are:
//   - On its way out the dialog takes no press and no key, but its requests and timers go on for those 120 ms. To stop
//     them every dialog would have to ask whether it still stays, and it would win nothing: an answer that comes in
//     this time does what the same answer did a moment before the closing, and one that comes later meets a dialog
//     that is gone, as with any other. What must not happen after the closing is cancelled by the press that closes.
//   - Where the condition only switches one dialog for another, the old one goes at once and the new one comes. Two
//     windows on the screen would darken the page twice and fight for the focus, and the eye is on the new one.
import {
  createContext,
  Fragment,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useHeld } from "./motion/useHeld";

interface Stay {
  /** false — the caller let go of the dialog: its window closes. */
  open: boolean;
  /** A window is on the screen; the returned call says that it is gone. */
  hold: () => () => void;
}
const StayContext = createContext<Stay | null>(null);

export function Leaving({ children }: { children: ReactNode }) {
  const outer = useContext(StayContext);
  const here = !!children;
  const last = useHeld(children, here);
  const windows = useRef(0);
  const [state, setState] = useState({ here, gone: !here, turn: 0 });
  if (state.here !== here)
    // nothing on the screen (the dialog is still loading, or shows no window): nothing to wait for
    setState(here ? { here, gone: false, turn: state.turn + 1 } : { ...state, here, gone: !windows.current });
  const hold = useCallback(() => {
    windows.current += 1;
    return () => {
      windows.current -= 1;
      if (!windows.current) setState((s) => (s.here || s.gone ? s : { ...s, gone: true }));
    };
  }, []);
  const open = here && (outer?.open ?? true);
  const stay = useMemo(() => ({ open, hold }), [open, hold]);
  if (state.gone) return null;
  return (
    <StayContext value={stay}>
      <Fragment key={state.turn}>{last}</Fragment>
    </StayContext>
  );
}

/** For Window: whether the caller still wants the dialog. */
export const useStays = () => useContext(StayContext)?.open ?? true;

/** Rendered inside a window: as long as it is there, <Leaving> keeps the dialog. */
export function OnScreen() {
  const hold = useContext(StayContext)?.hold;
  useLayoutEffect(() => hold?.(), [hold]);
  return null;
}
