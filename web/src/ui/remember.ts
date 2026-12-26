// The one place where this computer remembers a person's choice (literature spec, section 4.5). The first entry is
// «the notice was shown»: the notice «amemo больше не копирует файлы.» appears once.
const PREFIX = "amemo.remember.";

export type Remembered = "docs-notice";

export function remembered(key: Remembered): boolean {
  try {
    return localStorage.getItem(PREFIX + key) === "1";
  } catch {
    return false; // storage closed (private window): the choice lasts this page
  }
}

export function remember(key: Remembered): void {
  try {
    localStorage.setItem(PREFIX + key, "1");
  } catch {
    // storage closed: nothing to keep
  }
}
