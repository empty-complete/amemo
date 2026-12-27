import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithApp } from "../../test/render";
import { RecordText } from "./RecordText";

test("ссылка с другими словами ведёт туда, куда написано, и по нажатию", async () => {
  const payload = { kind: "note", body: { ru: "[[atm:0193|С-1]] и [[Мачта|верх]]" } };
  const { router } = await renderWithApp(<RecordText payload={payload} />);
  const part = await screen.findByRole("link", { name: "С-1" });
  const href = (link: HTMLElement) => decodeURIComponent(link.getAttribute("href") ?? "");
  expect(href(part)).toBe("/atom/atm:0193");
  expect(href(screen.getByRole("link", { name: "верх" }))).toBe("/search?q=Мачта");
  await userEvent.click(part);
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe("/atom/atm:0193"));
});
