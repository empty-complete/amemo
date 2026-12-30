import { useEffect, useState } from "react";
import { motion } from "../../ui/motion/chips";
import { clock } from "./states";

const HANDS = ["◷", "◶", "◵", "◴"];

/** How long he has been at it, where the time of sending stands: the hand makes a step a second. The reader hears none
 * of it. */
export function Clock({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const { seconds, text } = clock(since, now);
  return (
    <span className="tbub__time" data-long={seconds >= 600 || undefined} aria-hidden="true">
      <span className="tbub__hand">{HANDS[motion() === "move" ? seconds % HANDS.length : 0]}</span>
      {text}
    </span>
  );
}
