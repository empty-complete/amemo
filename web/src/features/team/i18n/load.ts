// The words of the team dialogs (connect, turning off, publish, divergence, the team section) travel with the dialogs
// in their lazy chunk: each dialog module imports this file, which merges them into the dictionary once.
import { addStrings } from "../../../app/i18n";
import en from "./en.json";
import ru from "./ru.json";

addStrings({ ru, en });
