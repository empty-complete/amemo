// The one place where this computer remembers a person's choice (literature spec, section 4.5). The first entry is
// «the notice was shown»: the notice «amemo больше не копирует файлы.» appears once.
const PREFIX = "amemo.remember.";

export type Remembered = "docs-notice" | "backup-notice";
/** Values remembered on this computer: the last folder typed in «Путь» of «Добавить» (browser without the app), the
 * choice «Файлы» of each Zotero library, the order and the language of the list window, the keys that were made before
 * the address on the internet changed («moved-keys»). */
export type RememberedValue =
  | "docs-folder"
  | `zotero-files:${string}`
  | RefsChoice
  | "export-program"
  | "moved-keys";
/** «export-program»: the program last chosen in «Экспорт» (literature 8.1). The order, the language and «Латиницей»
 * of the list window (literature 8.4). */
export type RefsChoice = "refs-order" | "refs-language" | "refs-latin";
// «Файлы» of «Отправить в Zotero» (lit-37): its own answer for the own library and for each group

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

export function recalled(key: RememberedValue): string {
  try {
    return localStorage.getItem(PREFIX + key) ?? "";
  } catch {
    return "";
  }
}

export function keep(key: RememberedValue, value: string): void {
  try {
    localStorage.setItem(PREFIX + key, value);
  } catch {
    // storage closed: nothing to keep
  }
}

/** One of a few values, or fallback when nothing (or something else) is kept. */
export function recall<T extends string>(key: RememberedValue, allowed: readonly T[], fallback: T): T {
  const value = recalled(key);
  return (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}
