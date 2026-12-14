import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import session from "../../mocks/fixtures/session.json";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { CrystalsSection } from "../settings/CrystalsSection";
import { migrationView } from "./MigrationFlow";

const asLocalOwner = () =>
  server.use(http.get("*/api/v1/session", () => HttpResponse.json({ ...session, local: true })));

afterEach(() => {
  migrationView.set(false);
  localStorage.clear();
});

async function openFlow() {
  const user = userEvent.setup();
  await renderWithApp(<CrystalsSection />);
  await user.click(await screen.findByRole("button", { name: "Переехать из Obsidian" }));
  expect(await screen.findByRole("heading", { name: "Переезд из Obsidian" })).toBeInTheDocument();
  return user;
}

test("the folder path is offered only to the owner of the local service; a .zip to everyone", async () => {
  await openFlow();
  expect(screen.getByText("Шаг 1 из 3 · Источник")).toBeInTheDocument();
  expect(screen.queryByLabelText("Папка на этом компьютере")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Выбрать файл" })).toBeInTheDocument();
});

test("preview with the service's numbers, the name of the new crystal, the run and «Остановить»", async () => {
  asLocalOwner();
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Vault");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
  expect(await screen.findByText("Шаг 2 из 3 · Просмотр")).toBeInTheDocument();
  const notes = screen.getByText("Заметки").closest(".migr__line") as HTMLElement;
  expect(notes).toHaveTextContent("208 из 212");
  expect(screen.getByText("2 заметки не пройдут проверку и останутся в Obsidian")).toBeInTheDocument();
  expect(screen.getByText("Холсты .canvas")).toBeInTheDocument();
  expect(screen.getByLabelText("Имя нового кристалла")).toHaveValue("Vault");
  await user.clear(screen.getByLabelText("Имя нового кристалла"));
  await user.type(screen.getByLabelText("Имя нового кристалла"), "основной");
  expect(screen.getByRole("alert")).toHaveTextContent("Кристалл «Основной» уже есть.");
  expect(screen.getByRole("button", { name: "Перенести 208 заметок" })).toBeDisabled();
  await user.clear(screen.getByLabelText("Имя нового кристалла"));
  await user.type(screen.getByLabelText("Имя нового кристалла"), "Vault");
  await user.click(screen.getByRole("button", { name: "Перенести 208 заметок" }));
  expect(await screen.findByText("Переносим в кристалл «Vault»")).toBeInTheDocument();
  expect(screen.getByRole("progressbar")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Остановить" }));
  expect(await screen.findByText("Перенос в «Vault» остановлен")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Продолжить перенос" })).toBeInTheDocument();
});

test("an error says the service's message and offers «Повторить»", async () => {
  asLocalOwner();
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/нет");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Не получилось");
  expect(within(alert).getByRole("button", { name: "Повторить" })).toBeInTheDocument();
});

test("a vault without notes: nothing to start, other sources offered", async () => {
  asLocalOwner();
  const user = await openFlow();
  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/пусто");
  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
  expect(await screen.findByText("В этой папке нет заметок Markdown")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Выбрать другую папку" })).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Перенести/ })).not.toBeInTheDocument());
});
