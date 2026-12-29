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
//   - On its way out the dialog takes no press and no key, but its requests and timers go on for those 120 ms. That
//     changes nothing: a request outlives its dialog anyway and calls the same functions of the caller, and a timer
//     has at most one more tick. A dialog that must not act once it is closed sees to it in its onClose.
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
  const windows = useRef(0);
  const [state, setState] = useState({ here, gone: !here, turn: 0 });
  // Once the last window has gone, release its props too: they may hold a one-time link.
  const last = useHeld(children, here || state.gone);
  if (state.here !== here)
    // nothing on the screen (the dialog is still loading, or shows no window): nothing to wait for
    setState(here ? { here, gone: false, turn: state.turn + 1 } : { ...state, here, gone: !windows.current });
  // A window can outlive its opener too, e.g. a deed that closes the whole selection bar.
  const above = outer?.hold;
  const hold = useCallback(() => {
    const release = above?.();
    windows.current += 1;
    return () => {
      release?.();
      windows.current -= 1;
      if (!windows.current) setState((s) => (s.here || s.gone ? s : { ...s, gone: true }));
    };
  }, [above]);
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
