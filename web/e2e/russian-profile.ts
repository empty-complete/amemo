/** The built mock application (playwright.config.ts). */
export const MOCK_APP = "http://127.0.0.1:5174";

/** Nothing on the page moves (src/styles/move.css): a scenario works on the finished state and never waits for it.
 * e2e/motion.spec.ts is the one that looks at the motion. */
const STILL = { name: "amemo.motion", value: "still" };

const profile = (origins: string[], localStorage: { name: string; value: string }[]) => ({
  cookies: [],
  origins: origins.map((origin) => ({ origin, localStorage })),
});

/** Initial state for browser scenarios that exercise the Russian UI. */
export const russianProfile = (...origins: string[]) =>
  profile(origins, [{ name: "amemo.locale", value: "ru" }, STILL]);

/** The same with no language stored: the browser's own decides. */
export const stillProfile = (...origins: string[]) => profile(origins, [STILL]);
