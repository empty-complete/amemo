// lit-31 (П7.8): who checked the quote at the source of a cloud crystal.
import { screen } from "@testing-library/react";
import { renderWithApp } from "../../test/render";
import { Witness } from "./Witness";

test("«Сверено у автора» with the name and the day", async () => {
  await renderWithApp(<Witness seen={{ by: "author", name: "Анна", at: "2026-12-21T10:00:00Z" }} />);
  expect(screen.getByTestId("witness")).toHaveTextContent("Сверено у автора · Анна, 21 декабря");
});

test("«Сверено у участника»; nothing without a witness", async () => {
  const { container } = await renderWithApp(
    <>
      <Witness seen={{ by: "member", name: null, at: "2026-12-21T10:00:00Z" }} />
      <Witness seen={null} />
    </>,
  );
  expect(container).toHaveTextContent("Сверено у участника · 21 декабря");
});
