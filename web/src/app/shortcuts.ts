// The same physical key for a handler (code), a hint (keys, spaced in a menu) and the table in General.
// In another keyboard layout the code stays the same. In an editor Mod means the platform modifier.
import { MOD, MOD_KEY } from "../ui/platform";

export const goKey = "KeyG";
const faces: Record<string, string> = {
  Comma: ",",
  Equal: "+",
  Minus: "−",
  Backslash: "\\",
  ArrowLeft: "←",
  ArrowRight: "→",
};

function key(code: string, prefix: "mod" | "shift" | "both" | "go" | "alt" | "" = "") {
  const face = faces[code] ?? code.replace(/^(Key|Digit)/, "");
  const mod = prefix === "mod" || prefix === "both";
  const shift = prefix === "shift" || prefix === "both";
  const extra = shift ? "Shift+" : prefix === "alt" ? "Alt+" : "";
  const lead = prefix === "go" ? `${goKey.slice(-1)} ` : "";
  const aria = extra + (faces[code] ? (code === "Equal" ? "Plus" : code) : face);
  return {
    code,
    face,
    keys: lead + (mod ? MOD : "") + extra + face,
    menu: lead + (mod ? `${MOD_KEY} ` : "") + extra.replace("+", " ") + face,
    aria: mod ? `Control+${aria} Meta+${aria}` : aria,
    editor: `Mod-${face.toLowerCase()}`,
  };
}

export const shortcuts = {
  capture: key("KeyN", "mod"),
  find: key("KeyK", "mod"),
  full: key("KeyN"),
  settings: key("Comma", "mod"),
  menu: key("F10"),
  fold: key("KeyB", "mod"),
  larger: key("Equal", "mod"),
  smaller: key("Minus", "mod"),
  reset: key("Digit0", "mod"),
  home: key("KeyH", "go"),
  news: key("KeyN", "go"),
  changes: key("KeyC", "go"),
  folders: key("KeyC", "shift"),
  fresh: key("KeyT", "mod"),
  close: key("KeyW", "mod"),
  reopen: key("KeyT", "both"),
  next: key("Tab", "mod"),
  previous: key("Tab", "both"),
  number: key("Digit1", "mod"),
  last: key("Digit9", "mod"),
  back: key("ArrowLeft", "alt"),
  forward: key("ArrowRight", "alt"),
  edit: key("KeyE", "mod"),
  save: key("Enter", "mod"),
  voice: key("KeyR", "mod"),
  source: key("Backslash", "mod"),
  link: key("KeyK", "mod"),
  bold: key("KeyB", "mod"),
  italic: key("KeyI", "mod"),
  depth: [key("Digit1"), key("Digit2"), key("Digit3")],
  screen: key("KeyF"),
  record: key("KeyN"),
  line: key("Enter", "shift"),
};

const k = shortcuts;
type Entry = { keys: string; appOnly?: boolean };
const appOnly = (keys: string): Entry => ({ keys, appOnly: true });

export const groups: Record<string, Record<string, Entry>> = {
  everywhere: {
    capture: k.capture,
    find: k.find,
    full: k.full,
    settings: k.settings,
    menu: appOnly(k.menu.keys),
    fold: k.fold,
    size: appOnly(`${k.larger.keys} ${k.smaller.face}`),
    home: k.home,
    news: k.news,
    changes: k.changes,
    folders: k.folders,
  },
  tabs: {
    fresh: appOnly(k.fresh.keys),
    close: appOnly(k.close.keys),
    reopen: appOnly(k.reopen.keys),
    next: appOnly(k.next.keys),
    number: appOnly(`${k.number.keys}…${k.last.face}`),
    walk: appOnly(`${k.back.keys} ${k.forward.face}`),
  },
  record: {
    edit: k.edit,
    save: k.save,
    voice: k.voice,
    source: k.source,
    link: k.link,
    bold: k.bold,
    italic: k.italic,
  },
  map: {
    depth: { keys: k.depth.map((x) => x.face).join(" ") },
    screen: k.screen,
    record: k.record,
  },
  catalyst: { line: k.line },
};
