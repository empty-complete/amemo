import { screen } from "@testing-library/react";
import { renderWithApp } from "../../test/render";
import { Result } from "./DialogueHistory";
import "./dialogue-i18n/CatalystTexts";

const step = (attempt: number, state: string, reason: string | null) => ({
  step: "dialectician",
  attempt_id: `0193b7c2-0000-7000-8000-00000000000${attempt}`,
  attempt,
  role: "dialectician",
  label: "Диалектик",
  state,
  result: state === "completed" ? { findings: [] } : null,
  reason,
  connection: { id: "x", client: "claude-code", model: "claude-opus-5-5", effort: null },
  observed_model: null,
  usage: { cost: 0, tokens: null, calls: 0 },
});

test("шаг выполнен через другое подключение: отказ первой попытки — тихая строка без совета", async () => {
  const job = {
    id: "0193b7c2-0000-7000-8000-0000000000e1",
    state: "completed",
    version: 5,
    proposal: null,
    steps: [step(1, "failed", "provider_limit"), step(2, "completed", null)],
  };
  // biome-ignore lint/suspicious/noExplicitAny: the history job is assembled by hand for this test
  await renderWithApp(<Result job={job as any} thread="t" refresh={() => {}} />);
  expect(await screen.findByText(/шаг выполнен через другое подключение/)).toHaveClass("muted");
  expect(screen.queryByText(/исчерпал лимит подписки/)).toBeNull();
});
