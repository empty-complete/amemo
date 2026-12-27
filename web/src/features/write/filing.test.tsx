import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setNewNoteFolder } from "../../app/shell/folderTree";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { resetQueue, UNDO_MS } from "./submitQueue";
import { UndoToasts } from "./UndoToast";
import { useSubmit } from "./useSubmit";

afterEach(() => {
  setNewNoteFolder("");
  resetQueue();
  vi.useRealTimers();
});

const payload = {
  ref: "@n0",
  kind: "note",
  basis: "author",
  label: { ru: "Мысль" },
  summary_plain: { ru: "Мысль" },
  body: { ru: "Мысль" },
};

function Write() {
  const submit = useSubmit();
  return (
    <>
      <button
        type="button"
        onClick={() =>
          submit(
            { proposals: [{ target: "atom", payload } as never] },
            { label: "Мысль", what: "заметка", kind: "note", about: [] },
          )
        }
      >
        Записать
      </button>
      <UndoToasts />
    </>
  );
}

test("a record whose folder refused it says so: the crystal has no such folder", async () => {
  setNewNoteFolder("Мои мысли");
  const sent: unknown[] = [];
  server.use(
    http.post("*/api/v1/records/move", async ({ request }) => {
      sent.push(await request.json());
      return HttpResponse.json(
        {
          type: "about:blank",
          title: "Not found",
          status: 404,
          code: "folder_not_found",
          detail: "no folder 'Мои мысли' in the cloud crystal 'team'",
        },
        { status: 404, headers: { "content-type": "application/problem+json" } },
      );
    }),
  );
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await renderWithApp(<Write />);
  await user.click(screen.getByRole("button", { name: "Записать" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  expect(await screen.findByRole("alert")).toHaveTextContent("Запись осталась без папки. Такой папки нет.");
  // the folder comes from the setting: a cloud crystal is not told to make it
  expect(sent).toEqual([expect.objectContaining({ folder: "Мои мысли", create: false })]);
});
