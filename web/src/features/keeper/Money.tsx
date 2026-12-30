// «Задачам по ключу в сутки»: on «Расходы» of a person who works by a key, and among the connections. The answers and
// the background work are not held by it.
import { useTranslation } from "react-i18next";
import { useDeed } from "./deed";
import { OneOf } from "./parts";
import { useSpending } from "./spending";
import { moneyText } from "./spent";

/** Cents a day; the last one – no job is paid for by a key, as at first. */
const SUMS = [100, 200, 500, 1000, 0];

export function Money() {
  const { t, i18n } = useTranslation();
  const { query, save } = useSpending();
  const { faultOf, run } = useDeed();
  const cost = save.isPending ? save.variables.cost : query.data?.cost;
  const words = (cents: number) =>
    cents
      ? t("keeper.usage.money_to", { sum: moneyText(i18n.language, cents * 10_000) })
      : t("keeper.usage.money_none");
  // another sum was set before: it stays in the list until the person takes one of these
  const other = cost === undefined || SUMS.includes(cost) ? [] : [cost];
  return (
    <OneOf
      label={t("keeper.usage.money")}
      info={t("keeper.usage.money_info")}
      value={cost === undefined ? undefined : String(cost)}
      options={[...other, ...SUMS].map((cents) => [String(cents), words(cents)])}
      fault={faultOf("money")}
      set={(cents) => void run("money", () => save.mutateAsync({ cost: Number(cents) }))}
    />
  );
}
