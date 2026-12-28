// Проверка манифеста сборки: тяжёлые куски (граф, 3D, pdf.js, KaTeX, CodeMirror) не входят в первую загрузку.
// Обходит статические imports входа; динамические (lazy) — не в счёт.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const path = process.argv[2] ?? "python/amemo_web/dist/.vite/manifest.json";
const manifest = JSON.parse(readFileSync(path, "utf8"));
const LAZY = new RegExp(
  [
    "AgentChat|CatalystPass|DocumentManage|ResourceDecision|ReviewPage|TeamBuilder|KeeperSettings",
    "MigrationFlow|OntologyWizard|MapCanvas|Map3D|layout-|physics-|markdownRenderer|RecordEditor",
    "PdfPage|SourceView|BodyEditor|KindDrawer|codemirror|katex|force-graph|3d-force-graph|three|pdfjs",
    "DictationSceneLive|ThinkingOrbLive|voice-ring|thinking-orbs|Versions-|yaml-",
    "PassCard|CardStep|CardWindow|KeyWindows|FindWindow|SearchResults",
    "RecordMenu|RecordListWindow|TreeDialogs|ExportForm|MoveDialog|CrystalLabel|FileTexts",
    "(?:^|[/_])(?:ListBox|label|needs)-",
    "features/find/(?:options|chips|recent|known|answer|people|actions|filters|i18n)",
  ].join("|"),
  "i",
);

const entries = Object.entries(manifest).filter(([, c]) => c.isEntry);
if (!entries.length) throw new Error("в манифесте нет входа");
const seen = new Set();
const walk = (key) => {
  if (seen.has(key)) return;
  seen.add(key);
  for (const k of manifest[key]?.imports ?? []) walk(k);
};
for (const [key] of entries) walk(key);
const bad = [...seen].filter(
  (k) =>
    LAZY.test(k) || LAZY.test(manifest[k]?.file ?? "") || manifest[k]?.css?.some((file) => LAZY.test(file)),
);
if (bad.length) {
  console.error(
    `В первую загрузку попали ленивые куски:\n${bad.map((k) => `  ${k} → ${manifest[k].file}`).join("\n")}`,
  );
  process.exit(1);
}
// подписи React Aria на чужих языках (vite.locales.ts): по слову из украинских и немецких
const dist = new URL("..", pathToFileURL(resolve(path)));
const foreign = Object.values(manifest).filter(
  (c) =>
    c.file.endsWith(".js") && /Перетягування|Ziehvorgang/.test(readFileSync(new URL(c.file, dist), "utf8")),
);
if (foreign.length) {
  console.error(`Подписи лишних языков в кусках: ${foreign.map((c) => c.file).join(", ")}`);
  process.exit(1);
}
console.log(`Первая загрузка: ${seen.size} кусков, ленивых среди них нет.`);
