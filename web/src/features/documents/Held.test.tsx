import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { DeleteHeld } from "./Care";
import "./i18n/load";

test("the question names the files and never asks to delete a cited one", async () => {
  const calls: unknown[] = [];
  server.use(
    http.delete("*/api/v1/documents/held/:digest", ({ params }) => {
      calls.push(params.digest);
      return HttpResponse.json({ deleted: 1, left: 1 });
    }),
  );
  const files = [
    { name: "one.pdf", digest: "one", size: 42, cited: 0 },
    { name: "two.pdf", digest: "two", size: 23, cited: 14 },
  ];
  const close = vi.fn();
  const user = userEvent.setup();
  await renderWithApp(<DeleteHeld line={{ code: "no_place", count: 2, files }} close={close} />);
  expect(screen.getByText("one.pdf")).toBeInTheDocument();
  expect(screen.getByText("two.pdf")).toBeInTheDocument();
  expect(screen.getByText("1 файл останется: на него ссылаются записи.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Удалить" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(calls).toEqual(["one"]);
});
