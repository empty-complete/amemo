// «Доступ выдан»: права приложения и ключа — в том же списке, что у Каталиста; на строке стоит только отличие.
import { useQuery } from "@tanstack/react-query";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { api, data } from "../../api/client";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import { rightsMock } from "../../mocks/rights";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { type CloudGrant, cloudGrants } from "./api";
import { Grants } from "./Grants";

const TEAM = "01900000-0000-7000-8000-0000000000cc";
const CLAUDE: CloudGrant = {
  id: "01900000-0000-7000-8000-0000000000dd",
  kind: "sign_in",
  client_name: "Claude",
  redirect_host: "claude.ai",
  known: true,
  name_unverified: false,
  agent: "model:cloud-claude.ai-00dd",
  write: true,
  crystals: [MAIN_CRYSTAL, TEAM],
  key_tail: null,
  outside: true,
  outdated: false,
  created_at: "2026-12-27T10:00:00+00:00",
  last_used_at: null,
};

function Live() {
  const grants = useQuery(cloudGrants);
  return <Grants items={grants.data ?? []} person />;
}

test("права приложения меняются в окне «Кристаллы» без нового входа, строка называет отличие", async () => {
  db.crystals.push({
    id: TEAM,
    name: "Метеостанция",
    main: false,
    created_at: "2026-01-10T09:00:00Z",
    remote: { sync: true },
  });
  db.access = { grants: [CLAUDE], restored: [] };
  const who = `grant:${CLAUDE.id}`;
  rightsMock.state.given.set(who, {
    own: "service",
    cloud: "read",
    crystals: { [MAIN_CRYSTAL]: "service", [TEAM]: "read" },
  });
  const user = userEvent.setup();
  await renderWithApp(<Live />);
  const row = (await screen.findByText("Claude (claude.ai)")).closest("li") as HTMLElement;
  await user.click(within(row).getByRole("button", { name: "Ещё: Claude" }));
  await user.click(await screen.findByRole("menuitem", { name: "Кристаллы" }));
  const dialog = await screen.findByRole("dialog", { name: "Кристаллы · Claude" });
  expect(await within(dialog).findByText("Метеостанция")).toBeInTheDocument();
  expect(selectTrigger("Свои", dialog)).toHaveTextContent("Читать и писать");
  // what is given by the rule is no difference
  expect(row).toHaveTextContent(/ещё не обращался$/);
  await choose(user, "Облачные", "Нет", dialog);
  await waitFor(() =>
    expect(rightsMock.state.puts).toEqual([{ version: 0, who, sort: "cloud", mode: "deny" }]),
  );
  await user.click(within(dialog).getByRole("button", { name: "Готово" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await within(row).findByText(/ещё не обращался · 1 из 2$/)).toBeInTheDocument();
});

test("ключ: название дал человек, самого ключа в списке нет, «Отозвать» его убирает", async () => {
  const body = { name: "Cursor", crystals: { [MAIN_CRYSTAL]: "read" as const } };
  const made = data(await api.POST("/cloud-access/keys", { body }));
  const user = userEvent.setup();
  const { client } = await renderWithApp(<Live />);
  const row = (await screen.findByText("Cursor")).closest("li") as HTMLElement;
  expect(await within(row).findByText(/ещё не обращался · только читает$/)).toBeInTheDocument();
  expect(screen.queryByText(/называет себя|имя не проверено|незнакомый адрес|чат/i)).toBeNull();
  expect(JSON.stringify(client.getQueryData(cloudGrants.queryKey))).not.toContain(made.key);
  await user.click(within(row).getByRole("button", { name: "Ещё: Cursor" }));
  await user.click(await screen.findByRole("menuitem", { name: "Отозвать" }));
  await waitFor(() => expect(screen.queryByText("Cursor")).toBeNull());
});
