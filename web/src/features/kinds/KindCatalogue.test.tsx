import { screen, within } from "@testing-library/react";
import { i18n } from "../../app/i18n";
import { db } from "../../mocks/db";
import vocab from "../../mocks/fixtures/vocab-kind.json";
import { renderWithApp } from "../../test/render";
import { KindCatalogue } from "./KindCatalogue";

test("the sample vault lists every atom kind with its own count, including kinds without a dedicated form", async () => {
  await renderWithApp(<KindCatalogue />);
  const region = screen.getByRole("region", { name: "Виды атомов" });
  await within(region).findByRole("link", { name: /Вопрос/ });
  const list = within(region).getByRole("list");
  expect(within(list).getAllByRole("link")[0]).toHaveAccessibleName(/^Заметка/);
  for (const { code, label } of vocab) {
    const count = db.records.filter((r) => r.target === "atom" && r.kind_or_class === code).length;
    const tile = within(list).getByRole("link", { name: new RegExp(`^${label.ru}`, "i") });
    expect(tile).toHaveTextContent(i18n.t("records.count", { count }));
  }
});
