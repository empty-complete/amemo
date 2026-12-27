import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DuplicateScan } from "./DuplicateScan";

const pair = { id: "i1", record: "atm:b", pair: "atm:a", rule: "same_name", clear: true };

test("«Найти дубликаты» запускает обход и пишет итог одной строкой", async () => {
  let calls = 0;
  const answers = [
    { pairs: 2, merged: [], queued: [pair, { ...pair, id: "i2" }], clear: 1, skipped: 0, stopped: false },
    { pairs: 0, merged: [], queued: [], clear: 0, skipped: 0, stopped: false },
  ];
  server.use(
    http.post("*/api/v1/duplicates/scan", () => {
      calls += 1;
      return HttpResponse.json(answers[calls - 1]);
    }),
  );
  const user = userEvent.setup();
  await renderWithApp(<DuplicateScan />);
  await user.click(screen.getByRole("button", { name: "Найти дубликаты" }));
  // пары ждут молча, во вкладке «Вам» их нет: итог сам их открывает
  const found = await screen.findByRole("link", { name: "Новые пары: 2" });
  expect(found).toHaveAttribute("href", "/review?reason=duplicate");
  await user.click(screen.getByRole("button", { name: "Найти дубликаты" }));
  expect(await screen.findByText("Новых дубликатов нет")).toBeInTheDocument();
  expect(calls).toBe(2);
});

test("a scan cut by time says part of the records was checked, never that there are no duplicates", async () => {
  server.use(
    http.post("*/api/v1/duplicates/scan", () =>
      HttpResponse.json({ pairs: 0, merged: [], queued: [], clear: 0, skipped: 0, stopped: true }),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<DuplicateScan />);
  await user.click(screen.getByRole("button", { name: "Найти дубликаты" }));
  expect(await screen.findByText("Проверена часть записей — найдите снова")).toBeInTheDocument();
  expect(screen.queryByText(/Новых дубликатов нет/)).toBeNull();
});

test("ошибка обхода видна у кнопки", async () => {
  server.use(
    http.post("*/api/v1/duplicates/scan", () =>
      HttpResponse.json(
        { type: "about:blank", title: "only a person starts the duplicate scan", status: 403 },
        { status: 403, headers: { "Content-Type": "application/problem+json" } },
      ),
    ),
  );
  const user = userEvent.setup();
  await renderWithApp(<DuplicateScan />);
  await user.click(screen.getByRole("button", { name: "Найти дубликаты" }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
});
