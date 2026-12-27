// Pass Card: the card of a person as they gave it out, front and back, drawn as the owner approved it: 300 × 476,
// a portrait without a frame, a band, a seal and the stripes of the id. One component for every place that shows
// a card; the small still portrait of a list is PassFace. Both load lazily: see lazy.tsx.
import { type PointerEvent as Moved, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { desktop } from "../../ui/desktop";
import { shownId } from "../settings/identity/api";
import { addressOf } from "./address";
import { DOTS, dotsOf, fieldOf, stripesOf } from "./passField";
import { usePortrait, useStillPortrait } from "./portrait";
import "./pass-i18n/load";
import "./pcard.css";

export type CardLine = "name" | "about" | "site" | "link";
export interface PassCardProps {
  name: string;
  about?: string | null;
  site?: string | null;
  link?: string | null;
  /** the id of the key behind the card; nobody has signed a card without one */
  id?: string | null;
  /** the day of the signature: 2026-12-24 */
  issued?: string | null;
  /** the signature over these words was checked here: only then the seal stands */
  verified?: boolean;
  /** own words that wait for the signature: the portrait of the key stays, the seal is faint */
  draft?: boolean;
  /** the signature itself: the dots on the back are its bits */
  sig?: string | null;
  /** the lines are fields, and every change goes out at once */
  onChange?: (line: CardLine, value: string) => void;
  /** the first launch: the card comes in on its strap */
  hang?: boolean;
}

/** Letters of a line; an older «О себе» may have 500 and several lines: it is read whole and never cut. */
export const LINE_MAX = 80;
export const ABOUT_MAX = 500;
/** An older text that no field of one line holds: it is changed in «Профиль». */
export const isLong = (about: string) => about.length > LINE_MAX || about.includes("\n");
const LINES = ["about", "site", "link"] as const;
/** More than fits on the face in two lines. */
const FACE_MAX = 60;

/** The dark slants on the band, 26 units apart. */
const SLANTS = Array.from({ length: 14 }, (_, i) => `M${i * 26 - 13} 0h13l-7 13h-13z`).join("");

/** «24.12.2026», "24 Dec 2026": the day as the card says it; the zone of this computer does not move it. */
function dayOf(issued: string, lang: string): string {
  const day = issued.slice(0, 10);
  if (!lang.startsWith("en")) return day.split("-").reverse().join(".");
  const at = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(at.getTime())) return day;
  const parts = { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" } as const;
  return new Intl.DateTimeFormat("en-GB", parts).format(at);
}

/** A line of a card: an address that may be opened is a link and shows itself, the rest is text. */
function Said({ text }: { text: string }) {
  const to = addressOf(text);
  // the desktop app opens web pages only: a letter there is a text to copy
  if (!to || (desktop() && !to.startsWith("https:"))) return <>{text}</>;
  return (
    <a href={to} title={to} target="_blank" rel="noreferrer noopener">
      {text}
    </a>
  );
}

function Seal() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true">
      <path d="M16 2.5 27.7 9.2v13.6L16 29.5 4.3 22.8V9.2Z" />
      <path className="pcard__tick" d="m10.5 16.3 3.8 3.8 7.4-8" />
    </svg>
  );
}

export function PassCard(p: PassCardProps) {
  const { name, about, site, link, id, issued, verified = false, draft = false, sig, onChange, hang } = p;
  const { t, i18n } = useTranslation();
  const [back, setBack] = useState(false);
  // the back side is made at the first turn
  const [turned, setTurned] = useState(false);
  const [sealed] = useState(verified);
  const toBack = useRef<HTMLButtonElement>(null);
  const toFront = useRef<HTMLButtonElement>(null);
  // a colour means a checked key: without one everybody has the same bare relief
  const field = useMemo(() => fieldOf(verified || draft ? id : null), [id, verified, draft]);
  const { canvas, press, lively } = usePortrait(field, back);
  const number = shownId(id);
  const stripes = useMemo(() => stripesOf(id), [id]);
  const letters = [...name].length;
  const size = letters > 26 ? 3 : letters > 19 ? 2 : letters > 15 ? 1 : 0;
  const long = !onChange && !!about && (about.length > FACE_MAX || about.includes("\n"));

  // the side that turned away takes nothing any more: the focus goes over with the card
  useEffect(() => {
    if (turned) (back ? toFront : toBack).current?.focus({ preventScroll: true });
  }, [back, turned]);
  const turn = (to: boolean) => {
    setTurned(true);
    setBack(to);
  };

  const lean = (e: Moved<HTMLDivElement>) => {
    if (!lively) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width;
    const y = (e.clientY - box.top) / box.height;
    const { style } = e.currentTarget;
    style.setProperty("--ry", `${(x - 0.5) * 13}deg`);
    style.setProperty("--rx", `${(0.5 - y) * 9}deg`);
    style.setProperty("--mx", `${x * 100}%`);
    style.setProperty("--my", `${y * 100}%`);
    style.setProperty("--sh", "1");
    press(x * 300, y * 476);
  };
  const rest = (e: Moved<HTMLDivElement>) => {
    for (const part of ["--ry", "--rx", "--sh"]) e.currentTarget.style.removeProperty(part);
    press();
  };

  const input = (line: CardLine, value: string) => (
    <input
      className="pcard__input"
      value={value}
      maxLength={LINE_MAX}
      placeholder={t(`pcard.${line}`)}
      aria-label={t(`pcard.${line}`)}
      autoComplete="off"
      spellCheck={false}
      onChange={(e) => onChange?.(line, e.target.value)}
    />
  );
  const said = { about, site, link };

  return (
    <article
      className="pcard"
      aria-label={name ? `Pass Card: ${name}` : "Pass Card"}
      data-signed={verified || undefined}
      data-fresh={(verified && !sealed) || undefined}
      data-hang={hang || undefined}
      data-lively={lively || undefined}
    >
      {hang && <span className="pcard__strap" aria-hidden="true" />}
      <div className="pcard__tilt" onPointerMove={lean} onPointerLeave={rest} onPointerCancel={rest}>
        <div className="pcard__body" data-back={back || undefined}>
          <div className="pcard__side" inert={back}>
            <div className="pcard__plastic">
              <svg className="pcard__band" viewBox="0 0 300 13" aria-hidden="true">
                <path d={SLANTS} />
              </svg>
            </div>
            <canvas ref={canvas} className="pcard__portrait" width={201} height={237} aria-hidden="true" />
            {!onChange && (
              <button
                ref={toBack}
                type="button"
                className="pcard__turn"
                aria-label={t("pcard.back")}
                onClick={() => turn(true)}
              />
            )}
            <div className="pcard__top">
              <svg viewBox="0 0 32 32" aria-hidden="true">
                <path d="M9 21 16 11l7 7" />
                <circle cx="9" cy="21" r="3.2" fill="#2a78d6" />
                <circle cx="16" cy="11" r="4" fill="#1baf7a" />
                <circle cx="23" cy="18" r="3.2" fill="#eb6834" />
              </svg>
              <b>amemo</b>
              <span>PASS CARD</span>
            </div>
            <div className="pcard__facts">
              <span>
                {t("pcard.signed")}
                <strong>{issued && (verified || draft) ? dayOf(issued, i18n.language) : "····"}</strong>
              </span>
              <span>
                {t("pcard.id")}
                <strong>{number.slice(0, 4) || "····"}</strong>
              </span>
              {/* the faint seal of a draft is only a picture: nothing is signed yet */}
              <span className="pcard__seal" aria-hidden={!verified || undefined}>
                {(verified || draft) && (
                  <>
                    <Seal />
                    {t("pcard.seal")}
                  </>
                )}
              </span>
            </div>
            <div className="pcard__said" data-size={size}>
              {onChange ? input("name", name) : <p className="pcard__name">{name}</p>}
              {LINES.map((line) => {
                const typed = said[line] ?? "";
                if (onChange && !(line === "about" && isLong(typed)))
                  return <div key={line}>{input(line, typed)}</div>;
                const text = said[line]?.trim();
                // at the first launch the lines stay where they were typed; elsewhere an empty one is left out
                if (!text) return hang ? <p key={line}>{"\u00a0"}</p> : null;
                return (
                  <p key={line} className={`pcard__${line}`}>
                    {line === "about" ? text : <Said text={text} />}
                  </p>
                );
              })}
            </div>
            <div className="pcard__code">
              <svg viewBox="0 0 260 36" preserveAspectRatio="none" aria-hidden="true">
                <rect width="260" height="36" />
                <path d={stripes} />
              </svg>
              <span>{number || "····-····-····-····-····"}</span>
            </div>
          </div>
          <div className="pcard__side pcard__side--back" inert={!back}>
            <div className="pcard__plastic">
              <div className="pcard__strip" />
            </div>
            {turned && (
              <>
                <button
                  ref={toFront}
                  type="button"
                  className="pcard__turn"
                  aria-label={t("pcard.front")}
                  onClick={() => turn(false)}
                />
                <div className="pcard__behind" data-long={(long && (about?.length ?? 0) > 160) || undefined}>
                  {sig && (
                    <svg
                      className="pcard__dots"
                      viewBox={`0 0 ${DOTS.across} ${DOTS.down}`}
                      shapeRendering="crispEdges"
                      aria-hidden="true"
                    >
                      <path d={dotsOf(sig)} />
                    </svg>
                  )}
                  {verified && <b>{t("pcard.holds")}</b>}
                  {long && <p>{about}</p>}
                  {verified && (
                    <small>
                      ML-DSA-44 + Ed25519
                      <br />
                      {issued && dayOf(issued, i18n.language)}
                    </small>
                  )}
                  <small className="pcard__number">{number}</small>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

/** The portrait of a list: small and still. Without the id of a checked card it is bare plastic. */
export function PassFace({ id }: { id?: string | null }) {
  const canvas = useStillPortrait(id);
  return <canvas ref={canvas} className="pface" width={64} height={64} aria-hidden="true" />;
}
