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

test("решения заданий видны в чате, а не только в настройках", async () => {
  server.use(
    http.get("*/api/v1/catalyst/jobs", () =>
      HttpResponse.json({
        jobs: [
          job(1, "research", "other", "Свойства меди"),
          job(2, "deep_revision", "rev"),
          job(3, "chat", "open", "Вопрос в открытом чате"),
          // stopped at the day's money: nothing to answer here, so it has no card
          {
            ...job(4, "chat", "other", "Без вопроса"),
            state: "waiting_budget",
            proposal: null,
          },
        ],
        active: 0,
        running: [],
      }),
    ),
  );
  await renderWithApp(
    <ol>
      <PendingDecisions scope={["pending"]} thread="open" />
    </ol>,
  );
  const list = await screen.findByRole("region", { name: "Ждут решения" });
  expect(within(list).getByText(/Свойства меди/)).toBeInTheDocument();
  expect(within(list).getAllByRole("button", { name: /^Продолжить за деньги/ })).toHaveLength(1);
  // the revision answers in its report, the open conversation shows its own job
  expect(within(list).queryByText(/Вопрос в открытом чате/)).toBeNull();
  expect(within(list).getAllByRole("article")).toHaveLength(1);
});
