import { useTranslation } from "react-i18next";
import { dayText } from "./format";

const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["minute", 60],
  ["hour", 3600],
  ["day", 86400],
  ["week", 604800],
];

/** «2 ч назад» по языку интерфейса, старше месяца — день, у прошлых лет с годом; полная дата — в подсказке. */
export function RelativeTime({ at, now = Date.now() }: { at: string; now?: number }) {
  const { i18n } = useTranslation();
  const d = new Date(at);
  const diff = (d.getTime() - now) / 1000;
  const abs = Math.abs(diff);
  const fmt = new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto", style: "short" });
  let text: string;
  if (abs < 60) text = fmt.format(0, "minute");
  else if (abs >= 30 * 86400) text = dayText(d, i18n.language, { month: "short" });
  else {
    let unit: Intl.RelativeTimeFormatUnit = "minute";
    let size = 60;
    for (const [u, s] of STEPS) if (abs >= s) [unit, size] = [u, s];
    // «1 нед. назад»: «на прошлой нед.» длиннее столбца времени в списке (rows.css)
    const words = unit === "week" ? new Intl.RelativeTimeFormat(i18n.language, { style: "short" }) : fmt;
    text = words.format(Math.round(diff / size), unit);
  }
  return (
    <time dateTime={at} data-tip={d.toLocaleString(i18n.language)}>
      {text}
    </time>
  );
}
