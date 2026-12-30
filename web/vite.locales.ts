import type { Plugin } from "vite";

const OURS = /(?:en-US|ru-RU)\.m?js$/;

/** React Aria несёт свои подписи на 34 языках, у amemo их два: остальные в сборку не идут (около 30 kB сжатыми).
 * Словарь библиотеки пропускает пустые языки сам; браузеру на третьем языке достаются английские слова. */
export const ourLocales: Plugin = {
  name: "amemo-locales",
  apply: "build",
  load: {
    filter: { id: /\/dist\/private\/intl\/(?:\w+\/)?[a-z]{2}-[A-Z]{2}\.m?js$/ },
    handler: (id) => (OURS.test(id) ? undefined : "export default undefined;"),
  },
};
