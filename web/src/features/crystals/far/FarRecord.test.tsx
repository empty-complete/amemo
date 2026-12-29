import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../../mocks/node";
import { picturesMock } from "../../../mocks/pictures";
import { dayOf } from "../../../test/day";
import { renderWithApp } from "../../../test/render";
import { FarRecord } from "./FarRecord";
import ru from "./i18n/ru.json";

const F = ru.far;
const OPENED = dayOf("2026-12-21T10:00:00Z");
const ID = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5b";
const WIRE = "0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5c";
const MINE = "atm:0190a4b2-7c3d-7e5f-8a9b-0c1d2e3f4a5d";
const shown = (state: string, page = true, own: string | null = null) => ({
  crystal: { id: ID, name: "Кухня" },
  wire: WIRE,
  page: page
    ? {
        payload: {
          kind: "note",
          label: { ru: "Нож из стекла" },
          summary_plain: { ru: "Режет хлеб" },
        },
      }
    : null,
  state,
  kept: page,
  opened_at: "2026-12-21T10:00:00Z",
  own,
});
const record = (body: ReturnType<typeof shown>) =>
  http.get(`/api/v1/crystals/${ID}/far/records/${WIRE}`, () => HttpResponse.json(body));

test("a record just read has no strip; a kept one without connection says the date", async () => {
  server.use(record(shown("fresh")));
  const first = await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  expect(await screen.findByRole("heading", { name: "Нож из стекла" })).toBeInTheDocument();
  expect(screen.getByText(F.crystal.replace("{{name}}", "Кухня"))).toBeInTheDocument();
  expect(screen.queryByText(/Нет связи|больше нет|Доступ закрыт/)).toBeNull();
  first.unmount();
  server.use(record(shown("no_connection")));
  await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  expect(await screen.findByText(`от ${OPENED} · Нет связи`)).toBeInTheDocument();
});

test("the page shows the text of the record once, its sources and its files", async () => {
  const D = `sha256:${"ab".repeat(32)}`;
  const S = `sha256:${"cd".repeat(32)}`;
  const note = shown("fresh");
  note.page = {
    payload: {
      kind: "note",
      label: { ru: "Нож из стекла" },
      summary_plain: { ru: "Нож из стекла" },
      body: { ru: "Режет хлеб и не тупится." },
    },
    sources: [
      { object: "x", object_name: "Каталог ножей.pdf", object_version: 1, verdict: null },
      {
        object: "z",
        object_name: "Руководство.pdf",
        object_version: 2,
        digest: S,
        selectors: [{ type: "page", value: 12, label: "10" }],
        quote: "Угол заточки 20 градусов.",
        verdict: "ok",
      },
      { object: "z", object_name: "Акт.pdf", object_version: 1, page: 3, verdict: "ok" },
    ],
    attachments: [{ object: "obj:y", object_version: 1, digest: D, label: "чертёж.png" }],
  } as never;
  server.use(record(note));
  await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  expect(await screen.findByText("Режет хлеб и не тупится.")).toBeInTheDocument();
  const title = screen.getByText("Нож из стекла");
  expect(title).toHaveClass("rec__title");
  expect(title.closest(".rec__page .rec__col")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: F.refresh }).closest(".rec__tools")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
  // the file of a source opens from the server while it holds it; an older server names none: the plain name stays
  expect(screen.getByText("Каталог ножей.pdf")).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Каталог ножей.pdf" })).toBeNull();
  const manual = screen.getByRole("link", { name: "Руководство.pdf" });
  expect(manual).toHaveAttribute("href", `/api/v1/crystals/${ID}/far/objects/${encodeURIComponent(S)}`);
  expect(manual).toHaveAttribute("download", "Руководство.pdf");
  expect(screen.getByText("с. 10")).toBeInTheDocument();
  expect(screen.getByText("«Угол заточки 20 градусов.»")).toHaveClass("rec__quote");
  expect(screen.getByText("стр. файла 3")).toBeInTheDocument();
  const file = screen.getByRole("link", { name: "чертёж.png" });
  expect(file).toHaveAttribute("href", `/api/v1/crystals/${ID}/far/objects/${encodeURIComponent(D)}`);
  for (const link of [manual, file]) {
    expect(link).toHaveClass("golink");
    expect(link.closest(".rec__sources .rec__from")).toBeInTheDocument();
  }
});

test("the heading of a network record keeps a number with its sign", async () => {
  const far = shown("fresh");
  if (!far.page) throw new Error("Missing page");
  far.page.payload.label.ru = "Погрешность ±2 %";
  server.use(record(far));
  await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  const heading = await screen.findByRole("heading", { level: 1 });
  expect(heading.textContent).toBe("Погрешность ±2\u00a0%");
  expect(screen.getByRole("article")).toHaveAttribute("aria-label", "Погрешность ±2 %");
});

test("both texts of a deviation stand under their names", async () => {
  const far = shown("fresh");
  far.page = {
    payload: {
      kind: "deviation",
      label: { ru: "Анкер" },
      body: { ru: "М10 не держит." },
      description: { ru: "Поставили М12." },
    },
  } as never;
  server.use(record(far));
  await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  expect(await screen.findByText("М10 не держит.")).toBeInTheDocument();
  expect(await screen.findByText("Поставили М12.")).toBeInTheDocument();
  const text = document.querySelector(".prose");
  expect(text?.textContent).toMatch(/^Что не так\s*М10 не держит\.\s*Решили\s*Поставили М12\.\s*$/);
});

test("a picture by its address waits here, whoever wrote it, and names no record of this base", async () => {
  const far = shown("fresh");
  far.page = {
    payload: { kind: "note", label: { ru: "Нож" }, body: { ru: "![Вид](https://example.org/a.png)" } },
  } as never;
  server.use(record(far));
  await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  expect(await screen.findByText("Картинка: example.org/a.png")).toBeInTheDocument();
  expect(picturesMock.asked.map((x) => x.ref)).toEqual([undefined]);
});

test("a file the server does not give says so beside its name", async () => {
  const D = `sha256:${"ab".repeat(32)}`;
  const note = shown("fresh");
  note.page = {
    payload: { kind: "note", label: { ru: "Нож" }, summary_plain: { ru: "Режет хлеб" } },
    attachments: [{ object: "obj:y", object_version: 1, digest: D, label: "чертёж.png" }],
  } as never;
  server.use(
    record(note),
    http.get(`/api/v1/crystals/${ID}/far/objects/:digest`, () =>
      HttpResponse.json(
        { type: "about:blank", title: "Conflict", status: 409, code: "needs_connection" },
        { status: 409, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  await userEvent.click(await screen.findByRole("link", { name: "чертёж.png" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Нет связи с сервером.");
});

test("gone, closed and never opened say so", async () => {
  server.use(record(shown("gone")));
  const a = await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  expect(await screen.findByText(`Записи там больше нет · от ${OPENED}`)).toBeInTheDocument();
  a.unmount();
  server.use(record(shown("closed")));
  const b = await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  expect(await screen.findByText(`Доступ закрыт · от ${OPENED}`)).toBeInTheDocument();
  b.unmount();
  server.use(record(shown("no_connection", false)));
  await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  expect(await screen.findByText(F.no_link)).toBeInTheDocument();
});

test("«Сохранить у себя» names what is left out first, then takes the text", async () => {
  const sent: unknown[] = [];
  server.use(
    record(shown("fresh")),
    http.post(`/api/v1/crystals/${ID}/far/records/${WIRE}/own`, async ({ request }) => {
      const body = (await request.json()) as { sure?: boolean };
      sent.push(body);
      if (!body.sure)
        return HttpResponse.json(
          {
            type: "about:blank",
            title: "left_out",
            status: 409,
            code: "left_out",
            detail: "x",
            links: 3,
            sources: 2,
          },
          {
            status: 409,
            headers: { "content-type": "application/problem+json" },
          },
        );
      return HttpResponse.json({ ref: MINE, created: true }, { status: 201 });
    }),
  );
  await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  await userEvent.click(await screen.findByRole("button", { name: F.own }));
  expect(await screen.findByText("Не войдут: ссылки 3, источники 2")).toBeInTheDocument();
  expect(screen.getByRole("alertdialog", { name: "Сохранить у себя" })).toHaveTextContent(
    /Отмена\s*Сохранить/,
  );
  expect(sent).toEqual([{ sure: false }]);
  await userEvent.click(screen.getByRole("button", { name: F.save }));
  await waitFor(() => expect(sent).toEqual([{ sure: false }, { sure: true }]));
});

test("«Сохранить у себя» names the apps that can read the personal crystal", async () => {
  const sent: unknown[] = [];
  server.use(
    record({
      ...shown("fresh"),
      exposes: { chats: [{ id: "g", name: "Claude" }], catalyst: false },
    } as never),
    http.post(`/api/v1/crystals/${ID}/far/records/${WIRE}/own`, async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json({ ref: MINE, created: true }, { status: 201 });
    }),
  );
  await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  await userEvent.click(await screen.findByRole("button", { name: F.own }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Текст увидят и те, кому «Кухня» закрыт: Claude.",
  );
  expect(sent).toEqual([]);
  await userEvent.click(screen.getByRole("button", { name: "Взять" }));
  await waitFor(() => expect(sent).toEqual([{ sure: false }]));
});

test("a link of its text by address opens the record of the same crystal", async () => {
  const note = shown("fresh");
  const body = { ru: `Точить о [[${MINE}|камень]]` };
  note.page = { payload: { kind: "note", label: { ru: "Нож из стекла" }, body } } as never;
  server.use(record(note));
  await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  const link = await screen.findByRole("link", { name: "камень" });
  expect(link).toHaveAttribute("href", `/far/${ID}/${MINE.slice(4)}`);
});

test("an own version that exists opens with «Открыть мою»", async () => {
  server.use(record(shown("fresh", true, MINE)));
  await renderWithApp(<FarRecord crystal={ID} wire={WIRE} />);
  expect(await screen.findByRole("link", { name: F.open_mine })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: F.own })).toBeNull();
});
