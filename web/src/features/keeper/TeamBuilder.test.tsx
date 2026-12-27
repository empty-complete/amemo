import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { chooseValue } from "../../test/select";
import { TeamBuilder } from "./TeamBuilder";
import type { Change, Team } from "./teamTypes";

test("two reviewed style copies stay distinct, cancellation leaves the preset intact", async () => {
  const user = userEvent.setup();
  const base = {
    id: "scholar",
    builtin: true,
    focus: "sources",
    tone: "precise",
    initiative: "low",
    detail: "detailed",
  };
  const team: Team = {
    generation: 0,
    head: null,
    style: "scholar",
    language: "system",
    roles: [],
    styles: [base],
    choices: [],
    history: [],
  };
  const requests: Change[] = [];
  let change: Change;
  let id = "";
  const url = "/api/v1/catalyst/team";
  server.use(
    http.get(url, () => HttpResponse.json(team)),
    http.post(url + "/preview", async ({ request }) => {
      change = (await request.json()) as Change;
      requests.push(change);
      id = "preview-" + requests.length;
      return HttpResponse.json({
        id,
        fingerprint: id,
        generation: team.generation,
        summary: "Save custom work style",
        action: change.action,
        before: {},
        files: {},
        matches: [],
        local: {},
        control: null,
        remote: null,
        temporary: null,
      });
    }),
    http.post(url + "/apply", async ({ request }) => {
      expect(await request.json()).toEqual({ id, fingerprint: id, confirm: true });
      if (change.action === "style") {
        team.style = "copy-" + (team.generation + 1);
        team.styles.push({ ...base, ...change.data.patch, id: team.style, builtin: false });
      } else if (change.action === "select") team.style = change.data.style;
      team.generation++;
      return HttpResponse.json(team);
    }),
  );
  await renderWithApp(<TeamBuilder scope={["owner"]} />);
  for (const confirm of [true, true, false]) {
    await screen.findByRole("button", { name: /Характер$/ });
    await chooseValue(user, "Характер", "scholar");
    await user.click(screen.getByText("Настроить характер"));
    await chooseValue(user, "Инициатива", "medium");
    await user.click(screen.getByRole("button", { name: "Посмотреть изменение" }));
    // the change in Russian words, not the service's English summary
    expect(await screen.findByText("Сохранить свой стиль")).toBeInTheDocument();
    expect(screen.queryByText("Сохранён свой стиль")).toBeNull();
    expect(screen.queryByText("Save custom work style")).toBeNull();
    await user.click(
      await screen.findByRole("button", { name: confirm ? "Подтвердить изменение" : "Отменить" }),
    );
    await screen.findByRole("button", { name: /Характер$/ });
  }
  expect(team.generation).toBe(2);
  expect(team.styles.map((s) => s.id)).toEqual(["scholar", "copy-1", "copy-2"]);
  expect(team.styles.map((s) => s.initiative)).toEqual(["low", "medium", "medium"]);
  await chooseValue(user, "Характер", "copy-1");
  await user.click(screen.getByRole("button", { name: "Проверить выбор" }));
  await user.click(await screen.findByRole("button", { name: "Подтвердить изменение" }));
  await waitFor(() => expect(team.style).toBe("copy-1"));
  expect(requests.map((r) => r.action)).toEqual(["style", "style", "style", "select"]);
});

test("the page opened by itself says in words why a change is refused", async () => {
  const team: Team = {
    generation: 3,
    head: null,
    style: "scholar",
    language: "system",
    roles: [],
    styles: [
      { id: "scholar", builtin: true, focus: "sources", tone: "precise", initiative: "low", detail: "brief" },
    ],
    choices: [],
    history: [],
  };
  server.use(
    http.get("/api/v1/catalyst/team", () => HttpResponse.json(team)),
    http.post("/api/v1/catalyst/team/preview", () =>
      HttpResponse.json(
        { type: "about:blank", title: "team changed", status: 409, code: "team_changed" },
        { status: 409, headers: { "Content-Type": "application/problem+json" } },
      ),
    ),
  );
  await renderWithApp(<TeamBuilder scope={["refused"]} />);
  await userEvent.click(await screen.findByRole("button", { name: "Проверить выбор" }));
  const refusal = await screen.findByRole("alert");
  expect(refusal).toHaveTextContent("Команда изменилась. Проверьте роли и повторите.");
});

test("a GitHub mode says in one line what gh needs, and two saved versions can be compared", async () => {
  const user = userEvent.setup();
  const team: Team = {
    generation: 2,
    head: "b".repeat(40),
    style: "scholar",
    language: "system",
    roles: [],
    styles: [],
    choices: [],
    history: [
      { commit: "b".repeat(40), summary: "Select Catalyst work style", action: "select", at: 1_798_000_000 },
      { commit: "a".repeat(40), summary: "Restore factory behavior", action: "reset", at: 1_797_000_000 },
    ],
  };
  let cli = "missing";
  let compared: unknown;
  const url = "/api/v1/catalyst/team";
  server.use(
    http.get(url, () => HttpResponse.json(team)),
    http.get(url + "/github", () => HttpResponse.json({ cli })),
    http.post(url + "/compare", async ({ request }) => {
      compared = await request.json();
      return HttpResponse.json({
        changes: [
          {
            section: "roles",
            id: "observer",
            change: "changed",
            previous: null,
            fields: [
              { field: "name", before: "Observer", after: "Watcher" },
              {
                field: "instruction",
                before:
                  "Read the selected notes first. Then list every claim with its source and a short reason.",
                after:
                  "Read the selected notes first. Then list every claim with its source and a clear reason.",
              },
              { field: "sources", before: ["selection"], after: ["selection", "draft"] },
            ],
          },
          {
            section: "preferences",
            id: "style",
            change: "changed",
            previous: null,
            fields: [{ field: "style", before: "scholar", after: "curator" }],
          },
        ],
      });
    }),
  );
  renderWithApp(<TeamBuilder scope={["gh"]} />);
  await user.click(await screen.findByRole("tab", { name: "Git" }));
  const repository = "Репозиторий команды";
  await screen.findByRole("button", { name: /Репозиторий команды$/ });
  await chooseValue(user, repository, "private");
  expect(await screen.findByRole("status")).toHaveTextContent(
    /^(Для публикации нужен GitHub CLI: установите gh\.|Publishing needs GitHub CLI: install gh\.)$/,
  );
  await chooseValue(user, repository, "package");
  expect(screen.getByRole("status")).toHaveTextContent(
    /^(Для закрытого репозитория установите gh\.|For a private repository, install gh\.)$/,
  );
  cli = "signed_out";
  await chooseValue(user, repository, "local");
  expect(screen.queryByRole("status")).toBeNull();
  await user.click(screen.getByText(/Local history|Локальная история/));
  // one row per entry: a reason in words, never the bare hash
  expect(screen.getByText("Выбран стиль работы")).toBeVisible();
  expect(screen.getByText("Возврат к заводским")).toBeVisible();
  expect(screen.queryByText(/bbbbbbbbbb|aaaaaaaaaa/)).toBeNull();
  const boxes = screen.getAllByRole("checkbox");
  await user.click(boxes[0]!);
  await user.click(boxes[1]!);
  await user.click(screen.getByRole("button", { name: /^(Compare|Сравнить)$/ }));
  // each changed field is a row: its name, then the old and the new value
  expect(await screen.findByText("Observer → Watcher")).toBeVisible();
  expect(screen.getByText("Выбранные фрагменты → Выбранные фрагменты, Приложенный черновик")).toBeVisible();
  // a preference names its field once, with the texts of the values
  expect(screen.getByText("Учёный → Куратор")).toBeVisible();
  // a long text shows only the changed part with a few words around it, under «Подробнее»
  await user.click(screen.getByRole("button", { name: "Подробнее" }));
  const excerpt = document.querySelector("section[aria-label] pre");
  expect(excerpt?.textContent).toMatch(
    /− …its source and a short reason\.\n\+ …its source and a clear reason\./,
  );
  expect(excerpt?.textContent).not.toMatch(/Read the selected/);
  // rows, not whole files: no raw settings document on the page
  expect(screen.queryByText(/"format"/)).toBeNull();
  expect(compared).toEqual({ from: "a".repeat(40), to: "b".repeat(40) });
});
