import { render } from "@testing-library/react";
import BodyEditor from "./BodyEditor";

const none = { records: async () => [], objects: async () => [], tags: async () => [] };

test("the hint of an empty editor follows its words: the name of the @ kind may come later", () => {
  const editor = (placeholder: string) => (
    <BodyEditor value="" onChange={() => {}} label="Текст" placeholder={placeholder} suggest={none} />
  );
  const { container, rerender } = render(editor("Текст. @ — person"));
  const hint = () => container.querySelector(".cm-placeholder")?.textContent;
  expect(hint()).toBe("Текст. @ — person");
  rerender(editor("Текст. @ — человек"));
  expect(hint()).toBe("Текст. @ — человек");
});
