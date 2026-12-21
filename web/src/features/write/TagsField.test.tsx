import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { db } from "../../mocks/db";
import { renderWithApp } from "../../test/render";
import { emptyDraft } from "./proposal";
import { RecordEditor } from "./RecordEditor";

async function tagsField() {
  const [a, b, c] = db.records;
  if (!a || !b || !c) throw new Error("нет образцов");
  a.tags = ["работа-дом"];
  b.tags = ["работа-дом"];
  c.tags = ["Работа"];
  const user = userEvent.setup();
  await renderWithApp(
    <RecordEditor
      initial={emptyDraft("note")}
      draftKey="tags-field-test"
      onQueued={vi.fn()}
      onCancel={vi.fn()}
    />,
  );
  return { user, field: await screen.findByRole("combobox", { name: "Теги" }) };
}

test("the editor tag field: «работа» typed in full and Enter adds #Работа, not #работа-дом", async () => {
  const { user, field } = await tagsField();
  await user.type(field, "работа");
  await screen.findByRole("option", { name: /^#работа-дом/ });
  await user.keyboard("{Enter}");
  // the chosen tags are pills with a remove button each
  expect(screen.getByRole("button", { name: "Убрать Работа" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Убрать работа-дом" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Убрать работа" })).toBeNull();
});
