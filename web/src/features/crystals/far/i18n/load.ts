// Strings of «кратко» (net-9): they load with its lazy chunk, not with the app.
import { addStrings } from "../../../../app/i18n";
import en from "./en.json";
import ru from "./ru.json";

addStrings({ ru, en });
