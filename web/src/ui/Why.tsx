// «Нет сети (i)», «Здесь больше нельзя писать (!)»: the words of a state and the small mark after them, with one or two
// short sentences. The sentences begin where the words do, and are the name of the mark for a reader.
import { InfoTip } from "./InfoTip";

export function Why({
  words,
  text,
  warn,
  inside,
}: {
  words: string;
  /** Each sentence stands on a line of its own in a narrow window: «\n» between them. */
  text: string;
  /** Yellow, with «!»: something is not as the person left it. */
  warn?: boolean;
  /** The words stand in a row that is pressed whole (InfoTip). */
  inside?: boolean;
}) {
  const whole = text.replace(/\n/g, " ");
  return (
    <span className="why" data-warn={warn || undefined}>
      <span className="why__words" data-tip="">
        {words}
      </span>
      {inside && <span className="sr-only">: {whole}</span>}
      <InfoTip tone={warn ? "warning" : "info"} named={whole} inside={inside}>
        {text}
      </InfoTip>
    </span>
  );
}
