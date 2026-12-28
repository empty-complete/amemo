import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { db, MAIN_CRYSTAL } from "../../mocks/db";
import { rightsMock } from "../../mocks/rights";
import { connectTeam, TEAM } from "../../mocks/team";
import { renderWithApp } from "../../test/render";
import { choose, selectTrigger } from "../../test/select";
import { SettingsView } from "../settings/SettingsView";

const { state } = rightsMock;

test("«Агенты» of a crystal: every agent stands there, and the right of the other apps moves with one choice", async () => {
  db.access.grants = [
    {
      id: "01900000-0000-7000-8000-0000000000dd",
      kind: "sign_in",
      client_name: "Claude",
      redirect_host: "claude.ai",
      known: true,
      name_unverified: false,
      agent: "model:cloud-claude.ai-00dd",
      write: true,
      crystals: [MAIN_CRYSTAL],
      key_tail: null,
      outside: true,
      outdated: false,
      created_at: "2026-12-27T10:00:00+00:00",
      last_used_at: null,
    },
  ];
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial={`storage/c-${MAIN_CRYSTAL}`} />);
  await user.click(await screen.findByRole("button", { name: "Агенты" }));
  const dialog = await screen.findByRole("region", { name: "Агенты" });
  await waitFor(() => expect(selectTrigger("Каталист", dialog)).toHaveTextContent("Читать и писать"));
  expect(within(dialog).getByText("Сайт · с 27.12.2026")).toBeInTheDocument();
  expect(within(dialog).queryByRole("searchbox")).toBeNull();
  expect(dialog.querySelector('[data-provider="openai"]')).toBeInTheDocument();
  expect(within(dialog).getAllByRole("listitem").at(-1)).toHaveTextContent("Остальные");

  await choose(user, "Codex", "Нет", dialog);
  await waitFor(() =>
    expect(state.puts).toEqual([{ version: 0, who: "codex", crystal: MAIN_CRYSTAL, mode: "deny" }]),
  );
  await choose(user, "Остальные", "Читать", dialog);
  // an app without a choice of its own goes along; a chosen one and a site keep theirs
  await waitFor(() => expect(selectTrigger("Claude Code", dialog)).toHaveTextContent(/^Читать$/));
  expect(selectTrigger("Codex", dialog)).toHaveTextContent("Нет");
  expect(selectTrigger("Claude", dialog)).toHaveTextContent("Читать и писать");
  await user.click(within(dialog).getByRole("button", { name: "Основной" }));
  expect(await screen.findByText("4 из 5")).toBeInTheDocument();
});

test("a cloud crystal: Catalyst writes where he is let, and what its server gives is said once", async () => {
  connectTeam({});
  const user = userEvent.setup();
  await renderWithApp(<SettingsView initial={`storage/c-${TEAM}`} />);
  const open = async () => {
    await user.click(await screen.findByRole("button", { name: "Агенты" }));
    const dialog = await screen.findByRole("region", { name: "Агенты" });
    await within(dialog).findByRole("button", { name: /Каталист$/ });
    return dialog;
  };
  const dialog = await open();
  expect(selectTrigger("Каталист", dialog)).toHaveTextContent(/^Читать$/);
  await choose(user, "Каталист", "Читать и писать", dialog);
  await waitFor(() =>
    expect(state.puts).toEqual([{ version: 0, who: "catalyst", crystal: TEAM, mode: "service" }]),
  );
  await waitFor(() => expect(selectTrigger("Каталист", dialog)).toHaveTextContent("Читать и писать"));
  expect(selectTrigger("Codex", dialog)).toHaveTextContent(/^Читать$/);
  await choose(user, "Codex", "Читать и писать", dialog);
  await waitFor(() => expect(state.puts).toHaveLength(2));
  await user.click(within(dialog).getByRole("button", { name: "Метеостанция" }));
  await screen.findByRole("heading", { name: "Метеостанция" });

  state.server.set(TEAM, "read");
  const again = await open();
  expect(await within(again).findByText("Сервер даёт только читать")).toBeInTheDocument();
  await waitFor(() => expect(selectTrigger("Codex", again)).toHaveTextContent(/^Читать$/));
  expect(selectTrigger("Каталист", again)).toHaveTextContent(/^Читать$/);
});
