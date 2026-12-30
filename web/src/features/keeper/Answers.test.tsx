// «Ответы» of Catalyst: how long, in which language and with how much effort he answers.
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api } from "../../api/client";
import { catalyst, catalystPage } from "../../test/catalyst";
import { choose, selectTrigger } from "../../test/select";

test("each row is kept at once and the others stay as they were", async () => {
  const user = userEvent.setup();
  const sent = catalyst();
  await catalystPage("answers");
  await waitFor(() => expect(selectTrigger("Длина ответа")).toHaveTextContent("Коротко"));
  await waitFor(() => expect(selectTrigger("Усилие")).toHaveTextContent("Как решит модель"));
  await choose(user, "Длина ответа", "Подробно");
  await waitFor(() => expect(selectTrigger("Длина ответа")).toHaveTextContent("Подробно"));
  await choose(user, "Язык ответов", "English");
  await choose(user, "Усилие", "Высокое");
  await user.click(screen.getByRole("switch", { name: "Вопросы под ответом" }));
  const kept = [
    ["PUT /chat/agents", { slot: "linker", profile: "claude-code:claude-opus-5-5", effort: "high" }],
    ["PUT /catalyst/settings", { followups: false }],
  ];
  await waitFor(() => expect(sent).toEqual(expect.arrayContaining(kept)));
  await waitFor(() =>
    expect(sent.filter(([what]) => what.endsWith("/preview")).map(([, body]) => body)).toEqual([
      { generation: 0, action: "style", data: { base: "companion", patch: { detail: "detailed" } } },
      { generation: 1, action: "select", data: { style: "style-0", language: "en" } },
    ]),
  );
  expect(selectTrigger("Длина ответа")).toHaveTextContent("Подробно");
});

test("a model without levels has no row «Усилие»", async () => {
  catalyst();
  const profile = "claude-code:claude-haiku-4-5-20251001";
  await api.PUT("/chat/agents", { body: { slot: "linker", profile } });
  await catalystPage("answers");
  await screen.findByRole("switch", { name: "Вопросы под ответом" });
  await waitFor(() => expect(screen.queryByText("Усилие")).toBeNull());
});
