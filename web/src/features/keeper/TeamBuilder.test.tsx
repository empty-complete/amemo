import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DialogueComposer } from "../chat/DialogueComposer";
import { TeamBuilder } from "./TeamBuilder";
import type { Change, Team } from "./teamTypes";

test("two reviewed style copies stay distinct, cancellation leaves the preset and chat selection intact", async () => {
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
        summary: "Review",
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
  const view = await renderWithApp(<TeamBuilder scope={["owner"]} />);
  for (const confirm of [true, true, false]) {
    await user.selectOptions(await screen.findByLabelText("Характер"), "scholar");
    await user.click(screen.getByText("Настроить характер"));
    await user.selectOptions(screen.getByLabelText("Инициатива"), "medium");
    await user.click(screen.getByRole("button", { name: "Посмотреть изменение" }));
    await user.click(
      await screen.findByRole("button", { name: confirm ? "Подтвердить изменение" : "Отменить" }),
    );
    await screen.findByLabelText("Характер");
  }
  expect(team.generation).toBe(2);
  expect(team.styles.map((s) => s.id)).toEqual(["scholar", "copy-1", "copy-2"]);
  expect(team.styles.map((s) => s.initiative)).toEqual(["low", "medium", "medium"]);
  view.unmount();
  await renderWithApp(
    <DialogueComposer
      owner="owner"
      thread={null}
      onThread={() => {}}
      legacyReady={false}
      threadsKey={["threads"]}
    />,
  );
  await user.type(await screen.findByRole("textbox"), "/team style copy-1{Enter}");
  expect(await screen.findByLabelText("Характер")).toHaveValue("copy-1");
  await user.click(screen.getByRole("button", { name: "Проверить выбор" }));
  await user.click(await screen.findByRole("button", { name: "Подтвердить изменение" }));
  await waitFor(() => expect(team.style).toBe("copy-1"));
  expect(requests.map((r) => r.action)).toEqual(["style", "style", "style", "select"]);
});
