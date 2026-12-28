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
  const { container } = await renderWithApp(<FileBlock o={back} type="PDF" owner />);
  await screen.findByRole("region", { name: ru.docs.file.title });
  expect(container.querySelector("[data-state]")?.getAttribute("data-state")).toBe("in_place");
});

test("an old copy does not stand for a lost last version: «Не найден» with «Указать» (documents-lookup-0)", async () => {
  const [first, second] = pdf.versions;
  const lost = {
    ...pdf,
    versions: [
      { ...first, state: "copy" },
      { ...second, state: "not_found" },
    ],
  } as components["schemas"]["ObjectView"];
  const { container } = await renderWithApp(<FileBlock o={lost} type="PDF" owner />);
  await screen.findByRole("button", { name: ru.docs.file.do.locate });
  expect(container.querySelector("[data-state]")?.getAttribute("data-state")).toBe("not_found");
});

test("«Не найден» keeps «Открыть»: the press looks for the file again (read-13 records-0)", async () => {
  const lost = {
    ...pdf,
    versions: pdf.versions.map((v) => ({ ...v, state: "not_found" })),
  } as components["schemas"]["ObjectView"];
  await renderWithApp(<FileBlock o={lost} type="PDF" owner />);
  expect(await screen.findByRole("link", { name: ru.docs.file.do.open })).toBeInTheDocument();
});
