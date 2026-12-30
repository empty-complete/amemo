// Windows does not tell Usage.ts from usage.ts: two modules of one folder must differ by more than the case of a letter.
test("no two modules of a folder have one name on Windows", () => {
  const names = Object.keys(import.meta.glob("../**/*.{ts,tsx}")).map((path) => path.replace(/\.tsx?$/, ""));
  expect(names.length).toBeGreaterThan(200);
  const seen = new Map<string, string>();
  const twice = names.filter((name) => {
    const other = seen.get(name.toLowerCase());
    seen.set(name.toLowerCase(), name);
    return other !== undefined && other !== name;
  });
  expect(twice).toEqual([]);
});
