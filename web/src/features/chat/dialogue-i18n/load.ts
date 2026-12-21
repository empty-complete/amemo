import { i18n } from "../../../app/i18n";
import en from "./en.json";
import ru from "./ru.json";

for (const [locale, dialogue] of Object.entries({ en, ru })) {
  i18n.addResourceBundle(locale, "translation", { dialogue }, true);
}
