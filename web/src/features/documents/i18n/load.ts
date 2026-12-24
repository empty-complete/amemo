// Strings of the documents features of the literature work: they load with the module that shows them.
import { i18n } from "../../../app/i18n";
import en from "./en.json";
import ru from "./ru.json";

i18n.addResourceBundle("ru", "translation", ru, true, false);
i18n.addResourceBundle("en", "translation", en, true, false);
