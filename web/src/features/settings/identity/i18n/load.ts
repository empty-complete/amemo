// Strings of «Мой id» and «Личный ключ» (net-5): they load with the lazy settings chunk, not with the app.
import { i18n } from "../../../../app/i18n";
import en from "./en.json";
import ru from "./ru.json";

i18n.addResourceBundle("ru", "translation", ru, true, false);
i18n.addResourceBundle("en", "translation", en, true, false);
