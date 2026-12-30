import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { i18n } from "../app/i18n";
import { watchPlays } from "../test/played";
import { RegionState } from "./RegionState";

test("загрузка — скелет с ролью status", () => {
  render(<RegionState state="loading" skeleton={<div data-testid="sk" />} />);
  expect(screen.getByRole("status")).toBeInTheDocument();
  expect(screen.getByTestId("sk")).toBeInTheDocument();
});

test("что пришло на место скелета, проявляется, только если скелет успели увидеть", async () => {
  const played = watchPlays();
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const page = (wait: boolean) => (
    <section>
      <h1>Записи</h1>
      {wait ? <RegionState state="loading" /> : <p>Стекло</p>}
    </section>
  );
  const { rerender } = render(page(true));
  now.mockReturnValue(100);
  rerender(page(false));
  await act(async () => {});
  expect(played).toEqual([]);
  rerender(page(true));
  now.mockReturnValue(400);
  rerender(page(false));
  await act(async () => {});
  expect(played.map((p) => [p.el, p.from])).toEqual([[screen.getByText("Стекло"), { opacity: 0 }]]);
  now.mockRestore();
});

test("пусто — одна строка и одно действие", async () => {
  const onPress = vi.fn();
  render(<RegionState state="empty" text="Очередь пуста" action={{ label: "Записать", onPress }} />);
  expect(screen.getByText("Очередь пуста")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Записать" }));
  expect(onPress).toHaveBeenCalled();
});

test("ошибка — что сломалось и «Повторить»", async () => {
  const retry = vi.fn();
  render(<RegionState state="error" message="Нет связи со службой" retry={retry} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Нет связи со службой");
  await userEvent.click(screen.getByRole("button", { name: "Повторить" }));
  expect(retry).toHaveBeenCalled();
});

test("«Повторить» стоит только там, где помогает: окну нужна «Обновить», праву — ничего", () => {
  const { rerender } = render(<RegionState state="error" message="Окно устарело." retry={vi.fn()} />);
  expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Обновить"]);
  for (const code of ["forbidden", "person_required", "role_forbidden"]) {
    rerender(<RegionState state="error" message={i18n.t(`error.code.${code}`)} retry={vi.fn()} />);
    expect(screen.getByRole("alert")).not.toHaveTextContent(/человек/);
    expect(screen.queryByRole("button")).toBeNull();
  }
});
