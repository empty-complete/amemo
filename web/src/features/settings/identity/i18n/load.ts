// Strings of «Личный ключ» and «Компьютеры» (net-5): they load with the lazy settings chunk, not with the app.
import { addStrings } from "../../../../app/i18n";
import en from "./en.json";
import ru from "./ru.json";

addStrings({ ru, en });
