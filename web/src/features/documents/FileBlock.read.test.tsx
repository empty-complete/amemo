// The state of a file on its page.
import { screen } from "@testing-library/react";
import type { components } from "../../api/schema";
import objects from "../../mocks/fixtures/objects-b.json";
import { renderWithApp } from "../../test/render";
import { FileBlock } from "./FileBlock";
import ru from "./i18n/ru.json";

const pdf = (
  Array.isArray(objects) ? objects[0] : Object.values(objects)[0]
) as components["schemas"]["ObjectView"];

test("a file put back to earlier bytes shows the version that is here, not «not found» (documents-pages-6)", async () => {
  const [first, second] = pdf.versions;
  const back = {
    ...pdf,
    back: 1,
    versions: [
      { ...first, state: "in_place" },
      { ...second, state: "not_found" },
    ],
  } as components["schemas"]["ObjectView"];
  const { container } = await renderWithApp(<FileBlock o={back} owner />);
  await screen.findByRole("region", { name: ru.docs.file.title });
  expect(container.querySelector("[data-state]")?.getAttribute("data-state")).toBe("in_place");
});

test("a lost last version has «Файл не найден» and «Указать файл» despite an older copy", async () => {
  const [first, second] = pdf.versions;
  const lost = {
    ...pdf,
    versions: [
      { ...first, state: "copy" },
      { ...second, state: "not_found" },
    ],
  } as components["schemas"]["ObjectView"];
  const { container } = await renderWithApp(<FileBlock o={lost} owner />);
  await screen.findByRole("button", { name: ru.docs.file.choose });
  expect(screen.getAllByText(ru.docs.file.missing)).toHaveLength(1);
  expect(screen.queryByRole("button", { name: ru.docs.file.do.locate })).toBeNull();
  expect(container.querySelector("[data-state]")?.getAttribute("data-state")).toBe("not_found");
});

test("a missing file offers the file and folder pickers on the same line at once", async () => {
  const lost = {
    ...pdf,
    versions: pdf.versions.map((v) => ({ ...v, state: "not_found" })),
  } as components["schemas"]["ObjectView"];
  await renderWithApp(<FileBlock o={lost} owner />);
  const choose = await screen.findByRole("button", { name: ru.docs.file.choose });
  expect(screen.queryByRole("link", { name: ru.docs.file.do.open })).toBeNull();
  expect(screen.getByRole("button", { name: ru.docs.file.do.find }).parentElement).toBe(choose.parentElement);
  expect(screen.queryByLabelText(ru.docs.path)).toBeNull();
});
