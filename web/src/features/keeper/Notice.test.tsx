// The card of Catalyst over the talk: one thing at a time, an answer, and the way back.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { vi } from "vitest";
import { i18n } from "../../app/i18n";
import { sampleNotice } from "../../mocks/catalystNotices";
import { server } from "../../mocks/node";
import { catalyst, working } from "../../test/catalyst";
import { renderWithApp } from "../../test/render";
import { settingsWindow } from "../settings/store";
import { NoticeCard } from "./Notice";
import { noticeText } from "./notices";

const card = async () => within(await screen.findByRole("region", { name: "Сообщение Каталиста" }));

test("he is silent when he has nothing to say", async () => {
  catalyst();
  const { client } = await renderWithApp(<NoticeCard />);
  const read = () => client.getQueriesData({ queryKey: ["catalyst-notices"] }).map(([, list]) => list);
  await waitFor(() => expect(read()).toContainEqual({ open: null, agreed: [] }));
  expect(screen.queryByRole("region")).toBeNull();
});

test("the new defaults are told once: what is so now, [Как раньше] and [Хорошо]", async () => {
  const user = userEvent.setup();
  const sent = catalyst({ says: ["defaults"] });
  await renderWithApp(<NoticeCard />);
  const his = await card();
  expect(his.getByText("Работаю в фоне раз в день")).toBeInTheDocument();
  expect(his.getByText(/^И беру не больше 10 % недельного лимита/)).toHaveTextContent(
    "Сравнивать с документами Объединять явные повторы",
  );
  await user.click(his.getByRole("button", { name: "Хорошо" }));
  expect(await his.findByText("Так и оставим")).toBeInTheDocument();
  await user.click(his.getByRole("button", { name: "Вернуть" }));
  await user.click(await his.findByRole("button", { name: "Как раньше" }));
  expect(await his.findByText("Снова сразу и без предела")).toBeInTheDocument();
  expect(sent.map(([, body]) => body)).toEqual([
    { answer: "seen" },
    { answer: "yes" },
    { answer: "back" },
    { answer: "undo" },
  ]);
});

test("the limit stands before a question, «Ещё 1» goes on to the question", async () => {
  const user = userEvent.setup();
  const until = new Date();
  until.setHours(23, 59, 0, 0);
  working({ held: { reason: "week_full", until: until.toISOString() } });
  catalyst({ says: ["links"] });
  const open = vi.spyOn(settingsWindow, "open").mockImplementation(() => {});
  await renderWithApp(<NoticeCard />);
  const his = await card();
  expect(await his.findByText("Неделя: 33 %")).toBeInTheDocument();
  expect(his.getByText("Фоновая работа ждёт до 23:59")).toBeInTheDocument();
  await user.click(his.getByRole("button", { name: "Расходы" }));
  expect(open).toHaveBeenCalledWith("keeper/usage");
  await user.click(await his.findByRole("button", { name: /^Ещё\s1$/ }));
  expect(his.getByText("Искать связи раз в неделю?")).toBeInTheDocument();
  expect(his.queryByText("Неделя: 33 %")).toBeNull();
  open.mockRestore();
});

test("«Да» stays in the place of the question with the way back", async () => {
  const user = userEvent.setup();
  const sent = catalyst({ says: ["links"] });
  await renderWithApp(<NoticeCard />);
  const his = await card();
  await user.click(his.getByRole("button", { name: "Да" }));
  expect(await his.findByText("Связи ищу раз в неделю")).toBeInTheDocument();
  await user.click(his.getByRole("button", { name: "Как раньше" }));
  expect(await his.findByText("Искать связи раз в неделю?")).toBeInTheDocument();
  expect(sent.map(([, body]) => body)).toEqual([{ answer: "seen" }, { answer: "yes" }, { answer: "back" }]);
});

test("an answer that did not arrive gives the question back and says so", async () => {
  const user = userEvent.setup();
  catalyst({ says: ["links"] });
  server.use(http.post("*/api/v1/catalyst/notices/:id", () => HttpResponse.error()));
  await renderWithApp(<NoticeCard />);
  const his = await card();
  await user.click(his.getByRole("button", { name: "Нет" }));
  expect(await his.findByRole("alert")).toHaveTextContent("amemo не отвечает");
  expect(his.getByText("Искать связи раз в неделю?")).toBeInTheDocument();
});

test("a way back that did not arrive leaves the answer and says so", async () => {
  const user = userEvent.setup();
  catalyst({ says: ["links"] });
  await renderWithApp(<NoticeCard />);
  const his = await card();
  await user.click(his.getByRole("button", { name: "Да" }));
  await his.findByText("Связи ищу раз в неделю");
  server.use(http.post("*/api/v1/catalyst/notices/:id", () => HttpResponse.error()));
  await user.click(his.getByRole("button", { name: "Как раньше" }));
  expect(await his.findByRole("alert")).toHaveTextContent("amemo не отвечает");
  expect(his.getByText("Связи ищу раз в неделю")).toBeInTheDocument();
});

test("defaults that bring no day and no share say only what is switched on, a line for each", () => {
  const { from, to, ...notice } = sampleNotice("defaults");
  const { when: _when, week_share: _share, ...rest } = to;
  const said = noticeText(i18n.t, { ...notice, from, to: rest });
  expect(said.ask).toBe("Теперь делаю и это");
  expect(said.why).toBe("Сравнивать с документами\nОбъединять явные повторы");
});
