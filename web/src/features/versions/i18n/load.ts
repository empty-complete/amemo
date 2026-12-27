// The words of the versions screens travel with them in their lazy chunk (Versions-*.js): each screen imports this
// file, which merges them into the dictionary once.
import { addStrings } from "../../../app/i18n";
import en from "./en.json";
import ru from "./ru.json";

addStrings({ ru, en });
