/** Initial state for browser scenarios that exercise the Russian UI. */
export function russianProfile(...origins: string[]) {
  return {
    cookies: [],
    origins: origins.map((origin) => ({ origin, localStorage: [{ name: "amemo.locale", value: "ru" }] })),
  };
}
