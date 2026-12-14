// The drafts list and the home capture field in one test app: «Продолжить» in the list opens the home field.
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { q } from "../api/queries";
import { DraftsPage } from "../features/drafts/DraftsPage";
import { captureScope } from "../features/drafts/drafts";
import { QuickWrite } from "../features/write/QuickWrite";
import { renderWithApp } from "./render";

export function DraftsOrHome() {
  const path = useRouterState({ select: (s) => s.location.pathname });
  const session = useQuery(q.session());
  if (path === "/drafts") return <DraftsPage />;
  if (!session.data) return null;
  return (
    <QuickWrite
      about={null}
      focusSearch={() => {}}
      home={{ scope: captureScope(session.data), onSaved: () => {}, dictation: () => null }}
    />
  );
}

/** The row of the drafts list that shows this text. */
export async function draftRow(text: string) {
  const row = (await screen.findByText(text, { selector: ".ttl" })).closest("li");
  if (!row) throw new Error(`no draft row ${text}`);
  return row;
}

/** Open the drafts list, press «Продолжить» on the row and return the home capture field. */
export async function continueFromList(text: string) {
  const app = await renderWithApp(<DraftsOrHome />, "/drafts");
  await userEvent.click(within(await draftRow(text)).getByRole("button", { name: "Продолжить" }));
  const field = await screen.findByRole("textbox", { name: "Записать мысль" });
  return { ...app, field };
}
