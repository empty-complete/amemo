// What the tests of «Приложения» share: the page with its messages, the row of a place, what was sent.
import { act, screen, waitFor } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import type { CloudGrant } from "../features/cloud/api";
import { AppsList } from "../features/connections/AppsList";
import { visit } from "../features/connections/visit";
import { resetQueue } from "../features/write/submitQueue";
import { UndoToasts } from "../features/write/UndoToast";
import { resetConnections } from "../mocks/connections";
import { MAIN_CRYSTAL } from "../mocks/db";
import { server } from "../mocks/node";
import { renderWithApp } from "./render";

/** For afterEach: what lives beside the page. */
export function resetApps() {
  act(() => {
    resetQueue();
    visit.reset();
  });
  resetConnections();
  localStorage.clear();
}

export async function appsPage() {
  const app = await renderWithApp(
    <>
      <AppsList />
      <UndoToasts />
    </>,
  );
  await waitFor(() => expect(document.querySelector("[data-place]")).not.toBeNull());
  /** What the page does by itself every three seconds. */
  const reread = () => act(() => app.client.invalidateQueries());
  return { ...app, reread };
}

/** The row of a place, as it stands now. */
export function row(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-place="${id}"]`);
  if (!found) throw new Error(`No row ${id}`);
  return found;
}
/** Waits until the row of a place says this. */
export const says = (id: string, words: string | RegExp) =>
  waitFor(() => expect(row(id)).toHaveTextContent(words));

export const button = (name: string | RegExp) => screen.getByRole("button", { name });
export const press = async (user: UserEvent, name: string) =>
  user.click(await screen.findByRole("button", { name }));
export async function menu(user: UserEvent, of: string, entry: string | RegExp) {
  await press(user, `Ещё: ${of}`);
  await user.click(await screen.findByRole("menuitem", { name: entry }));
}

/** What the page sends to the service from now on: the address after /api/v1/ and the body. */
export function sentFromHere(): [string, unknown][] {
  const all: [string, unknown][] = [];
  const seen = async ({ request }: { request: Request }) => {
    if (request.method === "GET") return;
    const at: [string, unknown] = [new URL(request.url).pathname.replace("/api/v1/", ""), null];
    all.push(at);
    const text = await request.clone().text();
    if (text) at[1] = JSON.parse(text);
  };
  server.events.on("request:start", seen);
  onTestFinished(() => server.events.removeListener("request:start", seen));
  return all;
}

/** An access of a site, by default of Claude, that has come already. */
export const signedIn = (n: number, over: Partial<CloudGrant> = {}): CloudGrant => ({
  id: `01900000-0000-7000-8000-0000000000d${n}`,
  kind: "sign_in",
  client_name: "Claude",
  redirect_host: "claude.ai",
  known: true,
  name_unverified: false,
  agent: `model:cloud-claude.ai-00d${n}`,
  write: true,
  crystals: [MAIN_CRYSTAL],
  key_tail: null,
  outside: true,
  outdated: false,
  created_at: "2026-11-03T10:00:00+00:00",
  last_used_at: "2026-12-20T10:00:00+00:00",
  ...over,
});
/** An access key. */
export const accessKey = (n: number, name: string, over: Partial<CloudGrant> = {}): CloudGrant => ({
  ...signedIn(n),
  id: `01900000-0000-7000-8000-0000000000e${n}`,
  kind: "key",
  client_name: name,
  redirect_host: null,
  known: false,
  agent: `model:cloud-key-${n}`,
  key_tail: "a1b2",
  outside: false,
  ...over,
});
