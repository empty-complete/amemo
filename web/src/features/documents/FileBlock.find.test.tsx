// lit-9: «Найти» binds a file that was not found; the block then reads «На месте», and the answer «Найдено 1 из 3»
// stays on the screen instead of going with the form.
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { useState } from "react";
import type { components } from "../../api/schema";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { FileBlock } from "./FileBlock";
import ru from "./i18n/ru.json";

type ObjectView = components["schemas"]["ObjectView"];

const view = (state: string) =>
  ({
    id: "0190a000-0000-7000-8000-00000000f1d0",
    kind: "file",
    versions: [
      {
        n: 1,
        digest: `sha256:${"b".repeat(64)}`,
        size: 400,
        recorded_at: "2026-12-21T10:00:00Z",
        cited_by: 0,
        state,
      },
    ],
    cited_by: [],
    logical_paths: [],
  }) as unknown as ObjectView;

/** The page of the file: the object is read again by bind, as after the find. */
let bind: (o: ObjectView) => void = () => {};
function Page() {
  const [o, setO] = useState(view("not_found"));
  bind = setO;
  return <FileBlock o={o} type="PDF" owner />;
}

test("the answer of «Найти» stays after the file it found is bound", async () => {
  server.use(http.post("*/api/v1/documents/find", () => HttpResponse.json({ bound: 1, found: 1, total: 3 })));
  await renderWithApp(<Page />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: ru.docs.file.do.find }));
  await user.type(screen.getByLabelText(ru.docs.path), "/home/me/far");
  await user.click(screen.getAllByRole("button", { name: ru.docs.file.do.find }).at(-1) as HTMLElement);
  await screen.findByText("Найдено 1 из 3");
  // the object is read again: the file is in its place now
  act(() => bind(view("in_place")));
  expect(screen.getByText("Найдено 1 из 3")).toBeTruthy();
});
