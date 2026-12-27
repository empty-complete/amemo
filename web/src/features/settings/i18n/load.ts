// Strings of the settings added after the main bundle reached its budget (identity, project binding): they load
// with the lazy settings chunk, not with the app.
import { addStrings } from "../../../app/i18n";
import en from "./en.json";
import ru from "./ru.json";

addStrings({ ru, en });
