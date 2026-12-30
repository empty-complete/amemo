// One state in the grey line (FINAL 21): a few words, a small mark where there is something to explain, a press where
// there is something to press. Scrolled away, the same words stand in the bar at the title.
import { Why } from "../../ui/Why";
import "./session.css";

export interface Said {
  words: string;
  /** One or two short sentences under the mark. */
  why?: string;
  /** Yellow: something is not as the person left it. */
  warn?: boolean;
  presses?: { word: string; run: () => void }[];
  /** It was said before the editor opened: nobody hears it once more. */
  stands?: boolean;
}

/** again: said once more, in the bar. */
export function StateLine({ said, again }: { said: Said; again?: boolean }) {
  const { words, why, warn, presses, stands } = said;
  return (
    <span
      className="sessline"
      data-warn={warn || undefined}
      data-asks={(presses && presses.length > 1) || undefined}
      role={again || stands ? undefined : warn ? "alert" : "status"}
    >
      {why ? (
        <Why words={words} text={why} warn={warn} />
      ) : (
        words && (
          <span className="sessline__words" data-tip="">
            {words}
          </span>
        )
      )}
      {presses?.map(({ word, run }) => (
        <button key={word} type="button" className="smallbtn" onClick={run}>
          {word}
        </button>
      ))}
    </span>
  );
}
