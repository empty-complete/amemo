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
export const groups = {
  everywhere: {
    capture: k.capture.keys,
    find: k.find.keys,
    full: k.full.keys,
    settings: k.settings.keys,
    menu: k.menu.keys,
    fold: k.fold.keys,
    size: `${k.larger.keys} ${k.smaller.face}`,
    home: k.home.keys,
    news: k.news.keys,
    changes: k.changes.keys,
    folders: k.folders.keys,
  },
  tabs: {
    fresh: k.fresh.keys,
    close: k.close.keys,
    reopen: k.reopen.keys,
    next: k.next.keys,
    number: `${k.number.keys}…${k.last.face}`,
    walk: `${k.back.keys} ${k.forward.face}`,
  },
  record: {
    edit: k.edit.keys,
    save: k.save.keys,
    voice: k.voice.keys,
    source: k.source.keys,
    link: k.link.keys,
    bold: k.bold.keys,
    italic: k.italic.keys,
  },
  map: {
    depth: k.depth.map((x) => x.face).join(" "),
    screen: k.screen.keys,
    record: k.record.keys,
  },
  catalyst: { line: k.line.keys },
};
