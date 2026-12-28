// Картинки текста по адресу: чужое ждёт одного нажатия, своё рисуется сразу, прочитанное второй раз никого не
// спрашивает. Сам текст и его слова стоят, что бы ни ответил сайт.
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import ru from "../../i18n/ru.json";
import views from "../../mocks/fixtures/records-b.json";
import { server } from "../../mocks/node";
import { picturesMock } from "../../mocks/pictures";
import { renderWithApp } from "../../test/render";
import { WholeText } from "../versions/Pane";
import type { PicturePlace } from "./Pictures";
import { RecordText } from "./RecordText";

const PLAN = "https://example.org/%D0%BF%D0%BB%D0%B0%D0%BD.png";
const VIEW = "https://example.org/view.png?q=%D0%BF%D0%B0%D1%80%D0%BE%D0%BB%D1%8C%20%D0%BE%D1%82&n=1";
const OTHER = "https://maps.example/a.png";
const GONE = "https://gone.example/a.png";
const PAGE: PicturePlace = { id: "atm:0193", own: true };

const note = (...lines: string[]) => ({ kind: "note", body: { ru: lines.join("\n\n") } });
const show = (payload: unknown, pictures?: PicturePlace) =>
  renderWithApp(<RecordText payload={payload} pictures={pictures} />);
const rows = () => [...document.querySelectorAll(".pic__says")].map((x) => x.textContent);
const images = () => [...document.querySelectorAll<HTMLImageElement>(".pic img")];
const states = () => [...document.querySelectorAll<HTMLElement>(".pic")].map((x) => x.dataset.state);
const loaded = () => {
  for (const image of images()) fireEvent.load(image);
};

test("чужая картинка ждёт, строка — весь её адрес; одно нажатие приносит все картинки сайта", async () => {
  await show(note(`![План участка](${PLAN})`, `![](${VIEW})`, `![](${OTHER})`), PAGE);
  const waiting = [
    "Картинка: example.org/план.png",
    "Картинка: example.org/view.png?q=пароль%20от&n=1",
    "Картинка: maps.example/a.png",
  ];
  await waitFor(() => expect(rows()).toEqual(waiting));
  expect(images()).toEqual([]);
  expect(picturesMock.asked.map((x) => [x.ref, x.load])).toEqual([
    [PAGE.id, false],
    [PAGE.id, false],
  ]);

  await userEvent.click(screen.getAllByRole("button", { name: ru.text.picture_show })[0] as HTMLElement);
  await waitFor(() => expect(images()).toHaveLength(2));
  expect(picturesMock.asked.at(-1)).toMatchObject({ urls: [PLAN, VIEW], load: true });
  // the rows stand until the pictures themselves have come
  expect(rows()).toEqual(waiting);
  loaded();
  await waitFor(() => expect(states()).toEqual(["here", "here", "ask"]));
  expect(rows()).toEqual(["Картинка: maps.example/a.png"]);
  expect(images().map((x) => x.alt)).toEqual(["План участка", waiting[1]]);
  expect(screen.getByText("План участка")).toBeVisible();
});

test("у записи два текста: одно нажатие приносит картинки сайта в обоих", async () => {
  const [failed, decided] = [`![План](${PLAN})`, `![Вид](${VIEW})`].map((words) => ({ ru: words }));
  await show({ kind: "deviation", body: failed, description: decided }, PAGE);
  await waitFor(() => expect(rows()).toHaveLength(2));
  await userEvent.click(screen.getAllByRole("button", { name: ru.text.picture_show })[0] as HTMLElement);
  await waitFor(() => expect(images()).toHaveLength(2));
});

test("не открылась: так и сказано, «Повторить» спрашивает ещё раз", async () => {
  await show(note(`![Вид](${GONE})`, `![План](${PLAN})`), PAGE);
  await waitFor(() => expect(rows()).toHaveLength(2));
  for (const button of screen.getAllByRole("button", { name: ru.text.picture_show }))
    await userEvent.click(button);
  // the site does not answer; the other one gave what is no picture
  await waitFor(() => expect(images()).toHaveLength(1));
  const broken = images()[0] as HTMLImageElement;
  const src = broken.getAttribute("src");
  fireEvent.error(broken);
  await waitFor(() => expect(rows()).toEqual([ru.text.picture_failed, ru.text.picture_failed]));
  expect(images()).toEqual([]);

  // the copy that did not open is named: the service brings another one, and it stands at another address
  await userEvent.click(screen.getAllByRole("button", { name: ru.region.retry })[1] as HTMLElement);
  await waitFor(() => expect(images()).toHaveLength(1));
  expect(picturesMock.asked.at(-1)).toMatchObject({ urls: [PLAN], load: true, broken: [PLAN] });
  expect(images()[0]?.getAttribute("src")).not.toBe(src);
  loaded();
  await waitFor(() => expect(states()).toEqual(["failed", "here"]));
});

test("http служба не спрашивает: картинка не открылась, и «Повторить» не предложено", async () => {
  await show(note("![План](http://example.org/plan.png)"), PAGE);
  await waitFor(() => expect(rows()).toEqual([ru.text.picture_failed]));
  expect(screen.queryByRole("button", { name: ru.region.retry })).toBeNull();
});

test("набранное сейчас названо службе и рисуется без нажатия, то, что уже было в записи, ждёт", async () => {
  await show(note(`![План](${PLAN})`, `![Вид](${VIEW})`), { ...PAGE, stored: note(`![План](${PLAN})`) });
  await waitFor(() => expect(images()).toHaveLength(1));
  expect(picturesMock.asked).toEqual([{ ref: PAGE.id, urls: [PLAN, VIEW], typed: [VIEW], load: false }]);
  loaded();
  await waitFor(() => expect(states()).toEqual(["ask", "here"]));
});

test("картинка из вставленного куска ждёт, хотя её в записи ещё не было", async () => {
  const piece = `Из письма.\n\n![План](${PLAN})`;
  await show(note(`![Вид](${VIEW})`, piece), { ...PAGE, stored: note(""), pasted: [piece] });
  await waitFor(() => expect(images()).toHaveLength(1));
  expect(picturesMock.asked).toEqual([{ ref: PAGE.id, urls: [VIEW, PLAN], typed: [VIEW], load: false }]);
  expect(rows()).toContain("Картинка: example.org/план.png");
});

test("другая версия рисует то, что здесь; документы чужого кристалла в этой базе не ищут", async () => {
  picturesMock.here.add(PLAN);
  const text = note(`![План](${PLAN})`, `![Вид](${OTHER})`, "![Скан](obj:0193)");
  const view = views["atm:0193b7c2-5e1a-7d40-9f2e-00000000001e"];
  const old = { ...view, payload: { ...view.payload, body: text.body } };
  server.use(http.get("/api/v1/records/:ref", () => HttpResponse.json(old)));
  const version = await renderWithApp(<WholeText recordRef={view.ref} n={1} open />);
  await waitFor(() => expect(picturesMock.asked).toHaveLength(3));
  await waitFor(() => expect(images()).toHaveLength(1));
  expect(rows()).toEqual([]);
  expect(picturesMock.asked.some((x) => x.ref || x.load)).toBe(false);
  expect(screen.getByText("Скан")).toBeInTheDocument();
  version.unmount();

  picturesMock.asked.length = 0;
  await show(text, { id: "crystal/wire" });
  await waitFor(() => expect(rows()).toEqual(["Картинка: maps.example/a.png"]));
  await waitFor(() => expect(images()).toHaveLength(1));
  expect(picturesMock.asked.map((x) => x.ref)).toEqual([undefined, undefined]);
  expect(new Set(picturesMock.asked.flatMap((x) => x.urls))).toEqual(new Set([PLAN, OTHER]));
});

test("в остальных местах картинка — её слова, и служба не спрошена", async () => {
  await show(note(`![План](${PLAN})`));
  expect(await screen.findByText("План")).toBeVisible();
  expect(states()).toEqual([undefined]);
  expect(picturesMock.asked).toEqual([]);
});

test("картинка в ссылке: «Показать» не открывает ссылку", async () => {
  await show(note(`[![План](${PLAN})](https://example.org/)`), PAGE);
  const button = await screen.findByRole("button", { name: ru.text.picture_show });
  expect(fireEvent.click(button)).toBe(false);
  await waitFor(() => expect(images()).toHaveLength(1));
});
