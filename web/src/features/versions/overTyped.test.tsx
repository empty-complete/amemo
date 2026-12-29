// The first rule of the deeds (FINAL 6.6): one that puts another text in the record never throws away what was typed
// over the text of before. It waits on the page with a word of its own, and «Отменить» brings back both.
import { useRouterState } from "@tanstack/react-router";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import mainRu from "../../i18n/ru.json";
import { db } from "../../mocks/db";
import templates from "../../mocks/fixtures/templates.json";
import { server } from "../../mocks/node";
import { CLOUD_REF, ITEM, LAB, R, VERSIONED, versionsMock } from "../../mocks/versions";
import { renderWithApp } from "../../test/render";
import ui from "../../ui/i18n/ru.json";
import page from "../record/i18n/ru.json";
import { RecordPage } from "../record/RecordPage";
import { draftKey, loadDraft, saveDraft } from "../write/drafts";
import { fromPayload, type Template } from "../write/proposal";
import { touch } from "../write/session";
import { resetQueue } from "../write/submitQueue";
import { UndoToasts } from "../write/UndoToast";
import ru from "./i18n/ru.json";

type S = components["schemas"];

const V = ru.versions;
const TYPED = "Моё название";
const PUT = "Название из другого текста";

function Page({ of }: { of: string }) {
  const asked = useRouterState({ select: (s) => s.location.search }) as { view?: "versions"; at?: string };
  return (
    <>
      <RecordPage recordRef={of} {...asked} />
      <UndoToasts />
    </>
  );
}

/** The record with its texts one after another: a deed puts one there, its way back writes the first one anew. */
function service(ref: string) {
  const record = db.views[VERSIONED] as unknown as S["RecordView"];
  const first = record.payload;
  const texts = [first];
  const done = () => {
    texts.push({ ...first, label: { ru: PUT } } as unknown as typeof first);
    return HttpResponse.json({
      ref,
      revision: texts.length,
      revision_id: ref === VERSIONED ? R.mine3 : R.lab3,
      changeset_id: ITEM,
      answer: null,
      status: "needs_review",
    } satisfies Partial<S["VersionActionResult"]>);
  };
  const back = (answer: object) => () => {
    texts.push(first);
    return HttpResponse.json(answer);
  };
  const reverted = { changeset_id: ITEM, reverted: ITEM, retired: [], restored: [ref], declined: [] };
  server.use(
    http.get("/api/v1/records/:ref", ({ params, request }) => {
      const n = Number(new URL(request.url).searchParams.get("revision")) || texts.length;
      const payload = texts[n - 1];
      if (params.ref !== ref || !payload) return undefined;
      const now = { ref, version_count: 5, revision: n, revision_id: undefined, payload };
      return HttpResponse.json({ ...record, ...now });
    }),
    http.post("/api/v1/records/:ref/versions/take", done),
    http.post("/api/v1/records/:ref/versions/merge", done),
    http.post("/api/v1/records/:ref/versions/proposals/:id", done),
    http.post("/api/v1/versions/undo", back({ undone: 1, skipped: 0 })),
    http.post("/api/v1/changesets/:id/revert", back({ ...reverted, skipped: [], links: 0, reopened: [ref] })),
  );
  const form = (templates as Template[]).find((x) => x.code === (first as { kind?: string }).kind);
  saveDraft(draftKey("edit", ref), {
    ...fromPayload(first as never, form, "atom"),
    revision: 1,
    label: TYPED,
    session: touch(undefined, { by: "", crystal: null, base: null }, "held"),
  });
}

const press = async (name: string | RegExp) =>
  await userEvent.click(await screen.findByRole("button", { name }));
const title = (text: string) =>
  waitFor(() => expect(document.querySelector(".rec__title")).toHaveTextContent(text));

afterEach(() => {
  resetQueue();
  localStorage.clear();
});

const joined = async () => {
  await userEvent.click(await screen.findByRole("radio", { name: /^Анна/ }));
  await press(V.merge.save);
};
const accepted = V.done.accept_mine.replace("{{crystal}}", LAB.name);
test.each<[string, Partial<typeof versionsMock>, string, string, () => Promise<void>, string]>([
  ["taken", { state: "newer" }, VERSIONED, R.lab3, () => press(V.act.take), V.done.take],
  ["brought back", { state: "newer" }, VERSIONED, R.mine2, () => press(V.act.restore), V.done.restore],
  ["accepted", { state: "suggested_other" }, CLOUD_REF, R.proposal, () => press(V.act.accept), accepted],
  ["joined", { state: "apart_same", places: 1 }, VERSIONED, `${R.lab3}&step=merge`, joined, V.done.merge],
])(
  "a text is %s over a typed one: that one waits, and is as before when it is taken back",
  async (...way) => {
    const [, mock, ref, at, deed, toast] = way;
    Object.assign(versionsMock, mock);
    service(ref);
    const key = draftKey("edit", ref);
    await renderWithApp(<Page of={ref} />, `/atom/${ref}?view=versions&at=${at}`);
    await deed();
    const line = (await screen.findByText(toast)).closest(".undo") as HTMLElement;
    await waitFor(() => expect(loadDraft(key)?.session?.replaced).toBe(true));
    expect(loadDraft(key)).toMatchObject({ label: TYPED, revision: 1, session: { state: "held" } });
    // the history shows the text that is there now, and the line speaks of the other one
    await title(PUT);
    expect(await screen.findByText(mainRu.session.replaced)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Запись изменилась, пока вы писали/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: mainRu.session.compare })).toBeInTheDocument();
    await userEvent.click(within(line).getByRole("button", { name: mainRu.write.undo }));
    await waitFor(() => expect(loadDraft(key)?.session?.replaced).toBeUndefined());
    expect(loadDraft(key)).toMatchObject({ label: TYPED, revision: 3, session: { state: "held" } });
    // folded, the page has the typed text again
    await press(ui.panel.fold_named.replace("{{name}}", page.page.panel.versions));
    await title(TYPED);
    expect(await screen.findByText(mainRu.session.held)).toBeInTheDocument();
  },
);
