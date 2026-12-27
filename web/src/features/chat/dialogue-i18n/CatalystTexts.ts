import { addStrings } from "../../../app/i18n";
import en from "./en.json";
import ru from "./ru.json";

// codes — тексты отказов и состояний маршрутов Каталиста: problemTitle читает их как error.code.<code>.
addStrings({
  en: { dialogue: en, error: { code: en.codes } },
  ru: { dialogue: ru, error: { code: ru.codes } },
});
