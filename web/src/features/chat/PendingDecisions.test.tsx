import { screen, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { PendingDecisions } from "./PendingDecisions";

const question = {
  id: "0193b7c2-0000-7000-8000-0000000000d1",
  step: "researcher",
  switch: "provider_limit",
  clients: ["codex-api"],
  cost: 28,
};
const job = (n: number, intent: string, thread: string, message?: string) => ({
  id: `0193b7c2-0000-7000-8000-0000000000c${n}`,
  state: "waiting_user",
  version: 2,
  steps: [],
  proposal: { ...question, id: `0193b7c2-0000-7000-8000-0000000000d${n}` },
  intent,
  thread,
  ...(message ? { message } : {}),
});

test("решения заданий видны в разговоре, а не только в настройках", async () => {
  server.use(
    http.get("*/api/v1/catalyst/jobs", () =>
      HttpResponse.json({
        jobs: [
          job(1, "research", "other", "Свойства меди"),
          job(2, "deep_revision", "rev"),
          job(3, "chat", "open", "Вопрос в открытом разговоре"),
          // it waits for the key's sum for the day: nothing to answer, but it can be stopped
          {
            ...job(4, "chat", "other", "Без вопроса"),
            state: "waiting_budget",
            proposal: { ...question, switch: "key_budget", clients: [], waiting: "budget", retry: 1 },
          },
        ],
        active: 0,
        running: [],
      }),
    ),
  );
  await renderWithApp(<PendingDecisions scope={["pending"]} thread="open" />);
  const list = await screen.findByRole("region", { name: "Ждут решения" });
  expect(within(list).getByText(/Свойства меди/)).toBeInTheDocument();
  expect(within(list).getByRole("button", { description: /^Продолжить сейчас за деньги/ })).toBeVisible();
  // the revision answers in its report, the open conversation shows its own job
  expect(within(list).queryByText(/Вопрос в открытом разговоре/)).toBeNull();
  expect(within(list).getAllByRole("article")).toHaveLength(2);
  const waits = within(list).getByRole("group", { name: "Без вопроса" });
  expect(within(waits).getAllByRole("button")).toHaveLength(1);
});
