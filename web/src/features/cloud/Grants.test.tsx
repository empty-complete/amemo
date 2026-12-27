// «Доступ выдан»: права подключённого чата меняются на месте, без нового входа.
import { useQuery } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { api, data } from "../../api/client";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { type CloudGrant, cloudGrants, type GrantRights } from "./api";
import { Grants } from "./Grants";

const MAIN = { id: "01900000-0000-7000-8000-0000000000aa", name: "Основной", main: true, team: false };
const TEAM = { id: "01900000-0000-7000-8000-0000000000cc", name: "Метеостанция", main: false, team: true };

function Live() {
  const grants = useQuery(cloudGrants);
  return <Grants items={grants.data ?? []} crystals={[MAIN, TEAM]} person />;
}

/** One grant as the service keeps it; sent — the bodies of the changes. */
function serve(over: Partial<CloudGrant>) {
  let grant: CloudGrant = {
    id: "01900000-0000-7000-8000-0000000000dd",
    kind: "sign_in",
    client_name: "Claude",
    redirect_host: "claude.ai",
    known: true,
    name_unverified: false,
    agent: "model:cloud-claude.ai-00dd",
    write: false,
    crystals: [MAIN.id],
    key_tail: null,
    outside: true,
    outdated: false,
    created_at: "2026-12-27T10:00:00+00:00",
    last_used_at: null,
    ...over,
  };
  const sent: GrantRights[] = [];
  server.use(
    http.get("/api/v1/cloud-access/grants", () => HttpResponse.json({ grants: [grant], restored: [] })),
    http.patch("/api/v1/cloud-access/grants/:id", async ({ request }) => {
      const body = (await request.json()) as GrantRights;
      sent.push(body);
      grant = { ...grant, ...body };
      return HttpResponse.json(grant);
    }),
  );
  return sent;
}

test("чат, пущенный прежней версией: «Разрешить всё» даёт ему запись и все кристаллы одним нажатием", async () => {
  const sent = serve({});
  const user = userEvent.setup();
  await renderWithApp(<Live />);
  expect(await screen.findByText("Claude (claude.ai)")).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "Чтение и запись: Claude" })).not.toBeChecked();
  expect(screen.getByText("Сейчас только читает.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Кристаллы: 1 из 2" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Разрешить всё" }));
  await waitFor(() => expect(sent).toEqual([{ write: true, crystals: [MAIN.id, TEAM.id] }]));
  expect(await screen.findByRole("button", { name: "Все кристаллы" })).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "Чтение и запись: Claude" })).toBeChecked();
  expect(screen.queryByRole("button", { name: "Разрешить всё" })).toBeNull();
});

test("права уже, чем были: переключатель оставляет чтение, галочка убирает кристалл, последняя не снимается", async () => {
  const sent = serve({ write: true, crystals: [MAIN.id, TEAM.id] });
  const user = userEvent.setup();
  const { client } = await renderWithApp(<Live />);
  await user.click(await screen.findByRole("switch", { name: "Чтение и запись: Claude" }));
  expect(await screen.findByText("Сейчас только читает.")).toBeInTheDocument();
  await waitFor(() => expect(sent).toEqual([{ write: false }]));
  await waitFor(() => expect(client.isMutating()).toBe(0)); // a press while one is being saved does nothing
  await user.click(screen.getByRole("button", { name: "Все кристаллы" }));
  await user.click(await screen.findByRole("checkbox", { name: /Метеостанция/ }));
  await waitFor(() => expect(sent).toEqual([{ write: false }, { crystals: [MAIN.id] }]));
  await waitFor(() => expect(screen.getByRole("checkbox", { name: "Основной" })).toBeDisabled());
  expect(screen.getByRole("button", { name: "Кристаллы: 1 из 2" })).toBeInTheDocument();
});

test("ключ доступа: название дал человек, права меняются так же, самого ключа в списке нет", async () => {
  const made = data(await api.POST("/cloud-access/keys", { body: { name: "Cursor", crystals: [MAIN.id] } }));
  const user = userEvent.setup();
  const { client } = await renderWithApp(<Live />);
  expect(await screen.findByText("Cursor")).toBeInTheDocument();
  expect(screen.queryByText(/называет себя|имя не проверено|незнакомый адрес/i)).toBeNull();
  expect(JSON.stringify(client.getQueryData(cloudGrants.queryKey))).not.toContain(made.key);
  await user.click(screen.getByRole("switch", { name: "Чтение и запись: Cursor" }));
  expect(await screen.findByText("Сейчас только читает.")).toBeInTheDocument();
  expect(screen.queryByText(/чат/i)).toBeNull(); // an app with a key is no chat
});
