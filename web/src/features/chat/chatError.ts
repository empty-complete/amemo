import { ApiError, errorText } from "../../api/errors";
import { i18n } from "../../app/i18n";
import "./file-i18n/FileTexts";
import "./i18n/load";

export function chatError(error: unknown, size = 20) {
  const fallback = errorText(error, i18n.t("chat.offline"));
  if (!(error instanceof ApiError && error.code)) return fallback;
  return i18n.t([`chat.file.${error.code}`, `chat.errors.${error.code}`], { size, defaultValue: fallback });
}
