// read-5 pages-0: a card leads to the page of its PDF, where a passage goes «В запись» and the highlights are.
import { screen } from "@testing-library/react";
import type { components } from "../../api/schema";
import objects from "../../mocks/fixtures/objects-b.json";
import { renderWithApp } from "../../test/render";
import { FileBlock } from "./FileBlock";
import ru from "./i18n/ru.json";

const pdf = (
  Array.isArray(objects) ? objects[0] : Object.values(objects)[0]
) as components["schemas"]["ObjectView"];

test("on a card the PDF has «Читать» to the page of the file", async () => {
  await renderWithApp(<FileBlock o={pdf} type="PDF" owner viewer />);
  const read = await screen.findByRole("link", { name: ru.docs.file.do.read });
  expect(read.getAttribute("href")).toContain(`/object/${pdf.id}`);
});

test("the page of the file itself does not lead to itself", async () => {
  await renderWithApp(<FileBlock o={pdf} type="PDF" owner />);
  await screen.findByRole("region", { name: ru.docs.file.title });
  expect(screen.queryByRole("link", { name: ru.docs.file.do.read })).toBeNull();
});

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
