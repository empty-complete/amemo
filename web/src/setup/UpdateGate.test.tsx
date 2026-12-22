import { render, screen } from "@testing-library/react";
import { setupI18n } from "./i18n";
import { mockBridge } from "./mock";
import { UpdateGate } from "./UpdateGate";

vi.mock("./Carousel", () => ({ Carousel: () => null }));

const defaults = { version: "0.1.0a18" } as Parameters<typeof UpdateGate>[0]["defaults"];

beforeAll(async () => {
  await setupI18n("ru");
});

test("пока проверяется обновление, окно говорит об этом, мастера ещё нет", async () => {
  const bridge = mockBridge(new URLSearchParams("update=checking"));
  render(
    <UpdateGate bridge={bridge} defaults={defaults}>
      мастер
    </UpdateGate>,
  );
  expect(await screen.findByRole("heading", { name: "Проверяем обновление…" })).toBeInTheDocument();
  expect(screen.queryByText("мастер")).toBeNull();
});

test("нашлась новая версия — «Обновляем amemo…» и ход загрузки", async () => {
  const bridge = mockBridge(new URLSearchParams("update=updating"));
  render(
    <UpdateGate bridge={bridge} defaults={defaults}>
      мастер
    </UpdateGate>,
  );
  expect(await screen.findByRole("heading", { name: "Обновляем amemo…" })).toBeInTheDocument();
  const bar = screen.getByRole("progressbar");
  expect(bar).toHaveAttribute("max", "10835326");
  expect(bar).toHaveAttribute("value", "4200000");
});

test("обновления нет — сразу мастер", async () => {
  const bridge = mockBridge(new URLSearchParams(""));
  render(
    <UpdateGate bridge={bridge} defaults={defaults}>
      мастер
    </UpdateGate>,
  );
  expect(await screen.findByText("мастер")).toBeInTheDocument();
});
