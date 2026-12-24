import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { ResearchOffer } from "./ResearchOffer";

const policy = { enabled: true, allowed: [], denied: [], generation: 0 };

async function address(dynamic: boolean | null) {
  server.use(
    http.get("*/api/v1/catalyst/research/browser", () =>
      HttpResponse.json({ ...policy, dynamic }),
    ),
  );
  renderWithApp(
    <ResearchOffer
      topic="Что результат MLP говорит о восприятии?"
      thread={null}
      onStart={() => {}}
    />,
  );
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "Литературный обзор" }),
  );
  await user.type(
    screen.getByLabelText("Адрес публичного документа (необязательно)"),
    "https://example.org/page",
  );
}

test("динамические страницы недоступны: одна строка до начала, без флажка", async () => {
  await address(false);
  expect(
    await screen.findByText(
      /Динамические страницы на этом устройстве недоступны/,
    ),
  ).toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).toBeNull();
});

test("динамические страницы доступны: флажок, без предупреждения", async () => {
  await address(true);
  expect(
    await screen.findByRole("checkbox", {
      name: "Исполнить встроенные скрипты в изоляции",
    }),
  ).toBeInTheDocument();
  expect(
    screen.queryByText(/Динамические страницы на этом устройстве недоступны/),
  ).toBeNull();
});

test("проверка ещё идёт: ни флажка, ни предупреждения", async () => {
  await address(null);
  expect(
    await screen.findByLabelText("Адрес публичного документа (необязательно)"),
  ).toHaveValue("https://example.org/page");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(
    screen.queryByText(/Динамические страницы на этом устройстве недоступны/),
  ).toBeNull();
});
