import { screen, within } from "@testing-library/react";
import { i18n } from "../../app/i18n";
import { db } from "../../mocks/db";
import vocab from "../../mocks/fixtures/vocab-kind.json";
import { renderWithApp } from "../../test/render";
import { KindCatalogue } from "./KindCatalogue";

test("the sample vault lists every atom kind with its own count, including kinds without a dedicated form", async () => {
  await renderWithApp(<KindCatalogue />);
  const region = screen.getByRole("region", { name: "Виды записей" });
  await within(region).findByRole("link", { name: /Вопрос/ });
  const list = within(region).getByRole("list");
  expect(within(list).getAllByRole("link")[0]).toHaveAccessibleName(/^Заметка/);
  for (const { code, label } of vocab) {
    const count = db.records.filter((r) => r.target === "atom" && r.kind_or_class === code).length;
    const tile = within(list).getByRole("link", { name: new RegExp(`^${label.ru}`, "i") });
    expect(tile).toHaveTextContent(i18n.t("records.count", { count }));
  }
});

test("a pack kind written in lower case is shown in sentence case like the core kinds", async () => {
  const sensor = db.templates.find((x) => x.code === "sensor_reading");
  if (!sensor) throw new Error("templates.json has no sensor_reading");
  sensor.label = { ru: "показание датчика", en: "sensor reading" };
  await renderWithApp(<KindCatalogue />);
  const region = screen.getByRole("region", { name: "Виды записей" });
  expect(await within(region).findByRole("link", { name: /^Показание датчика/ })).toBeInTheDocument();
});
