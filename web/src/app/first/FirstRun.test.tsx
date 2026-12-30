// The first launch: «Ваша Pass Card» once, then «Где пользоваться amemo». Whatever fails, the person goes on.
import { useQuery } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { holdSignIn } from "../../features/write/drafts";
import { resetConnections, SAMPLES } from "../../mocks/connections";
import { db } from "../../mocks/db";
import { keyMock, SAMPLE_IDS } from "../../mocks/keys";
import { server } from "../../mocks/node";
import { noKey, peopleMock } from "../../mocks/people";
import { sentFromHere } from "../../test/apps";
import { holdLeaving } from "../../test/leaving";
import { renderWithApp } from "../../test/render";
import { FirstRun } from "./FirstRun";
import { useFirstShown } from "./shown";

const APPS = { name: "Где пользоваться amemo" };

/** As in the shell: others load the session, and what opens by itself asks whether the first launch is on. */
function Shell() {
  useQuery(q.session());
  const waits = useFirstShown();
  return (
    <>
      <FirstRun />
      <output>{waits ? "ждёт" : "свободно"}</output>
    </>
  );
}
const card = () => screen.findByRole("dialog", { name: "Ваша Pass Card" });
const apps = () => screen.findByRole("dialog", APPS);
const served = async (): Promise<components["schemas"]["Connections"]> =>
  (await fetch(`${location.origin}/api/v1/connections`)).json();
const press = (dialog: HTMLElement, name: string) => within(dialog).getByRole("button", { name });

beforeEach(() => {
  noKey();
  db.session = { local: true };
  resetConnections({ wizard_due: true });
});
afterEach(() => {
  resetConnections();
  localStorage.clear();
});

test("only the name is asked: «Готово» signs the card, «Дальше» leads to the apps", async () => {
  const user = userEvent.setup();
  await renderWithApp(<Shell />);
  const step = await card();
  expect(screen.getByText("ждёт")).toBeInTheDocument();
  expect(screen.queryByRole("dialog", APPS)).toBeNull();
  const name = within(step).getByRole("textbox", { name: "Имя" });
  await user.clear(name);
  expect(press(step, "Готово")).toBeDisabled();
  await user.type(name, "Анна Петрова");
  await user.type(within(step).getByRole("textbox", { name: "Сайт" }), "lab.example.org");
  await user.click(press(step, "Готово"));
  expect(await within(step).findByRole("heading", { name: "Подписана" })).toBeInTheDocument();
  expect(peopleMock.own.card).toMatchObject({ name: "Анна Петрова", site: "lab.example.org" });
  expect(peopleMock.own.crystals.some((c) => c.want)).toBe(false); // shown to nobody
  expect(within(step).queryByRole("textbox")).toBeNull();
  expect(press(step, "Сохранить ключ")).toBeInTheDocument();
  await user.click(press(step, "Обратная сторона"));
  expect(within(step).getByText("Подпись верна")).toBeInTheDocument();
  const leave = holdLeaving();
  await user.click(press(step, "Дальше"));
  expect(await apps()).toBeInTheDocument();
  expect(step).not.toBeInTheDocument();
  await leave.done();
  // nothing else opens by itself over the second window
  expect(screen.getByText("ждёт")).toBeInTheDocument();
});

test("«Где пользоваться amemo» is the list of the settings; closed, it does not come again", async () => {
  const user = userEvent.setup();
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  const [nothing] = SAMPLES.empty();
  const lab = { name: "lab", inside: ["codex"], known: ["codex"] };
  resetConnections({ ...nothing, wizard_due: true }, { distros: [lab] });
  const sent = sentFromHere();
  await renderWithApp(<Shell />);
  const step = await apps();
  expect(await within(step).findByRole("button", { name: "Подключить, Claude Cloud" })).toBeInTheDocument();
  expect(step.querySelector(".apps [data-tail]")).toBeNull();
  expect(press(step, "Позже")).toBeInTheDocument();
  // what is connected here leaves the window open, and nothing is put off any more
  await user.click(press(step, "Подключить, Codex · lab"));
  const leave = holdLeaving();
  await user.click(await within(step).findByRole("button", { name: "Готово" }));
  expect(await screen.findByText("свободно")).toBeInTheDocument();
  expect(step.closest(".modal-overlay")).toHaveAttribute("inert");
  await leave.done();
  await waitFor(() => expect(screen.queryByRole("dialog", APPS)).toBeNull());
  // an answer, not only «seen»: without one the service offers the step again after every update
  await waitFor(() => expect(sent).toContainEqual(["connections/wizard", { steps: { apps: "accepted" } }]));
  await waitFor(async () => expect(await served()).toMatchObject({ wizard_due: false }));
});

test("all is connected already: no window, and it counts as seen", async () => {
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  const [claude] = (await served()).families;
  if (!claude) throw new Error("Missing Claude sample");
  resetConnections({ families: [{ ...claude, places: claude.places.slice(0, 1) }], wizard_due: true });
  const sent = sentFromHere();
  await renderWithApp(<Shell />);
  await waitFor(async () => expect(await served()).toMatchObject({ wizard_due: false }));
  await waitFor(() => expect(sent).toContainEqual(["connections/wizard", { steps: {} }]));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a person of 0.1.0a19 sees it once with the name and the words of the draft", async () => {
  peopleMock.own.draft = { about: "Инженер", where: [] };
  await renderWithApp(<Shell />);
  const step = await card();
  await waitFor(() => expect(within(step).getByRole("textbox", { name: "Имя" })).toHaveValue("anna"));
  await waitFor(() =>
    expect(within(step).getByRole("textbox", { name: "Чем занимаетесь" })).toHaveValue("Инженер"),
  );
});

test("with a key here the step is not due: the apps come at once", async () => {
  Object.assign(db.key, { state: "open", id: SAMPLE_IDS.made });
  await renderWithApp(<Shell />);
  expect(await apps()).toBeInTheDocument();
  expect(screen.queryByRole("dialog", { name: "Ваша Pass Card" })).toBeNull();
});

test("a service that does not answer about the person holds nobody", async () => {
  server.use(http.get("*/api/v1/identity", () => HttpResponse.error()));
  await renderWithApp(<Shell />);
  expect(await apps()).toBeInTheDocument();
});

test("the signature fails: the name is kept, one line says it and «Дальше» goes on", async () => {
  const user = userEvent.setup();
  keyMock.refuse.card = { status: 500, code: "internal" };
  await renderWithApp(<Shell />);
  const step = await card();
  const name = within(step).getByRole("textbox", { name: "Имя" });
  await user.clear(name);
  await user.type(name, "Анна Петрова");
  expect(within(step).queryByRole("button", { name: "Дальше" })).toBeNull();
  await user.click(press(step, "Готово"));
  expect(await within(step).findByRole("alert")).toHaveTextContent("Подписать не вышло.");
  await user.click(press(step, "Дальше"));
  expect(await apps()).toBeInTheDocument();
  expect(db.person.name).toBe("Анна Петрова");
  expect(db.key).toMatchObject({ state: "none", skipped: true });
});

test("a computer that cannot sign: one line, the name is kept, «Дальше» goes on", async () => {
  const user = userEvent.setup();
  Object.assign(db.key, { state: "no_work" });
  await renderWithApp(<Shell />);
  const step = await card();
  expect(within(step).getByText("Этот компьютер не умеет такую подпись.")).toBeInTheDocument();
  await user.type(within(step).getByRole("textbox", { name: "Имя" }), " П.");
  await user.click(press(step, "Дальше"));
  expect(await apps()).toBeInTheDocument();
  expect(db.person.name).toBe("anna П.");
});

test("a computer that cannot sign, a name the service does not take: «Дальше» goes on too", async () => {
  const user = userEvent.setup();
  Object.assign(db.key, { state: "no_work" });
  server.use(
    http.patch("*/api/v1/identity", () =>
      HttpResponse.json(
        { type: "about:blank", title: "internal", status: 500, code: "internal" },
        { status: 500, headers: { "content-type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<Shell />);
  const step = await card();
  await user.type(within(step).getByRole("textbox", { name: "Имя" }), " П.");
  await user.click(press(step, "Дальше"));
  expect(await apps()).toBeInTheDocument();
});

test("«Уже есть» takes the link of another computer: its id comes here and no key is made", async () => {
  const user = userEvent.setup();
  const doc = { v: 1, uid: db.person.uid, name: "Anna", crystals: [{ url: "https://lab.example" }] };
  const link = `amemo-add:${btoa(JSON.stringify(doc)).replace(/=+$/, "")}`;
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/remotes/pair", async ({ request }) => {
      sent.push(await request.json());
      Object.assign(db.key, { state: "absent", id: SAMPLE_IDS.file });
      const crystal = "0193b000-0000-7000-8000-00000000c001";
      return HttpResponse.json({
        name: "Anna",
        crystals: [{ crystal, name: "Лаборатория", state: "connected" }],
      });
    }),
  );
  await renderWithApp(<Shell />);
  await user.click(press(await card(), "Уже есть"));
  const enter = await screen.findByRole("dialog", { name: "Уже есть Pass Card" });
  for (const way of ["Ссылка", "Файл", "12 слов"]) expect(press(enter, way)).toBeInTheDocument();
  await user.click(within(enter).getByRole("textbox", { name: "Ссылка с другого компьютера" }));
  await user.paste(`Вот она: ${link}`);
  expect(within(enter).getByText("Anna · кристаллов: 1")).toBeInTheDocument();
  expect(sent).toEqual([]);
  await user.click(press(enter, "Подключить"));
  expect(await within(enter).findByText("Подключён: Лаборатория")).toBeInTheDocument();
  await user.click(press(enter, "Готово"));
  expect(await apps()).toBeInTheDocument();
  expect(sent).toEqual([{ link }]);
  expect(db.key).toMatchObject({ state: "absent", id: SAMPLE_IDS.file });
});

test("a text nobody saved comes first: the step waits for it", async () => {
  let dirty = true;
  const forget = holdSignIn(() => dirty);
  try {
    const { router } = await renderWithApp(<Shell />);
    await waitFor(() => expect(screen.getByText("ждёт")).toBeInTheDocument());
    expect(screen.queryByRole("dialog")).toBeNull();
    dirty = false;
    await act(() => router.navigate({ to: "/records" }));
    expect(await card()).toBeInTheDocument();
  } finally {
    forget();
  }
});
