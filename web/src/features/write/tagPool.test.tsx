import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { renderWithApp } from "../../test/render";
import { TagFilter } from "../records/RecordFilters";
import { resetQueue, UNDO_MS } from "./submitQueue";
import { typedFirst } from "./tagPool";
import { useSubmit } from "./useSubmit";

afterEach(() => {
  resetQueue();
  vi.useRealTimers();
});

const payload = {
  ref: "@n0",
  kind: "note",
  basis: "author",
  label: { ru: "Свежая мысль" },
  summary_plain: { ru: "Свежая мысль" },
  body: { ru: "Свежая мысль #свежий" },
  tags: ["свежий"],
};

function WriteAndFilter() {
  const submit = useSubmit();
  const [tags, setTags] = useState<string[]>([]);
  return (
    <>
      <button
        type="button"
        onClick={() =>
          submit(
            { proposals: [{ target: "atom", payload } as never] },
            { label: "Свежая мысль", what: "заметка", kind: "note", about: [] },
          )
        }
      >
        Записать
      </button>
      <TagFilter value={tags} onChange={setTags} />
    </>
  );
}

test("a tag written a moment ago is first in the filter list, even with the list read just before", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  await renderWithApp(<WriteAndFilter />);
  const field = screen.getByRole("combobox", { name: "Теги" });
  await user.click(field);
  const before = await screen.findByRole("listbox");
  expect(within(before).queryByRole("option", { name: /#свежий/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Записать" }));
  await act(() => vi.advanceTimersByTimeAsync(UNDO_MS + 50));
  // well inside the 30 s the list stays fresh: only the write's invalidation brings the new tag
  await user.click(field);
  const after = await screen.findByRole("listbox");
  expect((await within(after).findAllByRole("option"))[0]).toHaveTextContent("#свежий");
});

test("the tag equal to what is typed, case aside, comes first in the body's # list", () => {
  expect(typedFirst(["обход-2", "Обход", "обходчик"], "обход")).toEqual(["Обход", "обход-2", "обходчик"]);
  expect(typedFirst(["обход-2", "обходчик"], "обход")).toEqual(["обход-2", "обходчик"]);
  expect(typedFirst(["a", "b"], "")).toEqual(["a", "b"]);
});
