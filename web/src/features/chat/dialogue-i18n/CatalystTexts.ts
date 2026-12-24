import { i18n } from "../../../app/i18n";
import en from "./en.json";
import ru from "./ru.json";

// codes — тексты отказов и состояний маршрутов Каталиста: problemTitle читает их как error.code.<code>.
for (const [locale, dialogue] of Object.entries({ en, ru })) {
  i18n.addResourceBundle(
    locale,
    "translation",
    { dialogue, error: { code: dialogue.codes } },
    true,
  );
}
