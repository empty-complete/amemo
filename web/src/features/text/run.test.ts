// Where a page with scripts of a record may open, and that nothing of it is ever heard here.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runsHere } from "./run";

const here = Number(window.location.port);
const browserIs = (value: unknown) =>
  Object.defineProperty(navigator, "userAgentData", { configurable: true, value });
const chromium = (version: string, mobile = false) => ({
  mobile,
  brands: [
    { brand: "Not A;Brand", version: "999" },
    { brand: "Chromium", version },
  ],
});
afterEach(() => {
  Reflect.deleteProperty(navigator, "userAgentData");
});

test("the button is only in the interface the service of this computer gives itself", () => {
  browserIs(chromium("152"));
  expect(runsHere(here)).toBe(true);
  // another address of the interface, a server or a service open to the network, a service of an earlier amemo
  expect([here + 1, null, undefined].map(runsHere)).toEqual([false, false, false]);
});

test("and only in a browser that can keep a page from the network", () => {
  const none = { mobile: false, brands: [] };
  for (const browser of [undefined, none, chromium("151"), chromium("160", true)]) {
    browserIs(browser);
    expect(runsHere(here), JSON.stringify(browser)).toBe(false);
  }
});

test("no window of amemo listens for messages: a page with scripts has nobody to talk to", () => {
  const src = resolve(process.cwd(), "src");
  const hears = /addEventListener\(\s*["'`]message|\bonmessage\b/i;
  const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
    (file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file),
  );
  expect(files.filter((file) => hears.test(readFileSync(join(src, file), "utf8")))).toEqual([]);
});
