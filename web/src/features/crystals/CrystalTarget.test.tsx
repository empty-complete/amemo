import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CrystalTarget, TargetGlyph } from "./CrystalTarget";

test("the glyph alone names the crystal for readers and shows the full sentence on keyboard focus", async () => {
  render(<TargetGlyph label="Запись пойдёт в кристалл Obsidian" />);
  const glyph = screen.getByRole("img", { name: "Запись пойдёт в кристалл Obsidian" });
  expect(glyph).toHaveTextContent("");
  await userEvent.tab();
  expect(glyph).toHaveFocus();
  expect(await screen.findByRole("tooltip")).toHaveTextContent("Запись пойдёт в кристалл Obsidian");
});

test("where the name fits it is shown whole, with the sentence as its title", () => {
  render(<CrystalTarget name="Obsidian" />);
  const label = screen.getByTitle("Запись пойдёт в кристалл Obsidian");
  expect(label).toHaveTextContent("Obsidian");
  expect(label.textContent).not.toContain("…");
});
