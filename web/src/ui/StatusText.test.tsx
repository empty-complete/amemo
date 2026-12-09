import { render, screen } from "@testing-library/react";
import { familyFrom } from "./families";
import { StatusText } from "./StatusText";

test("статус передаётся словом и значком, а не только цветом", () => {
  const { container } = render(<StatusText status="needs_review" />);
  expect(screen.getByText("Ждёт проверки")).toBeInTheDocument();
  expect(container.querySelector("svg[aria-hidden='true']")).not.toBeNull();
});

test("семьи знания: источники, работа, объекты — из словаря видов", () => {
  const kinds = [
    { code: "parameter", family: "source" as const },
    { code: "decision", family: "work" as const },
    { code: "artifact", family: "object" as const },
  ];
  expect(familyFrom(kinds, "parameter")).toBe("source");
  expect(familyFrom(kinds, "decision")).toBe("work");
  expect(familyFrom(kinds, "artifact")).toBe("object");
  expect(familyFrom(kinds, "something-new")).toBe("work");
});
