// @vitest-environment node
// The map is the memory map everywhere: no "sky" or "star" in web code (spec 2026-12-08, part 3).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOTS = ["src", "e2e", "bench", "tools"];
const FILES = [".size-limit.json"];
const TEXT = /\.(ts|tsx|mjs|css|json)$/;
// These files must still name the old keys to move or test them (Task 3).
const LEGACY = new Set([
  "src/app/migrate-storage.ts",
  "src/app/migrate-storage.test.ts",
  "e2e/map-migration.spec.ts",
  "tests/naming.test.ts",
]);
const OLD = /(?<![a-z])sky|Sky|\b[Ss]tars?\b|(?<![а-яё])[Нн]еб(?:о|а|е|у|ом)(?![а-яё])|[Зз]в[её]зд/;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walk(path);
    return TEXT.test(entry.name) ? [path] : [];
  });
}

test("web code calls the map the memory map", () => {
  const found = [...ROOTS.flatMap(walk), ...FILES]
    .filter((path) => !LEGACY.has(path.split("\\").join("/")))
    .flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, i) => (OLD.test(line) ? [`${path}:${i + 1}: ${line.trim()}`] : [])),
    );
  expect(found).toEqual([]);
});
