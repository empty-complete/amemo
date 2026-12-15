// The words of the team dialogs (connect, turning off, publish, divergence, the team section) travel with the dialogs
// in their lazy chunk: each dialog module imports this file, which merges them into the dictionary once.
import { i18n } from "../../../app/i18n";
import en from "./en.json";
import ru from "./ru.json";

i18n.addResourceBundle("ru", "translation", ru, true, false);
i18n.addResourceBundle("en", "translation", en, true, false);
