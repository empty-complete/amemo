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
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName("Удалить 1 файл насовсем?");
  expect(screen.queryByText("two.pdf")).toBeNull();
  expect(screen.getByText("1 файл останется: на него ссылаются записи.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Удалить" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(calls).toEqual(["one"]);
});

test("when all files are cited there is no deletion question or action", async () => {
  const files = [{ name: "one.pdf", digest: "one", size: 42, cited: 1 }];
  await renderWithApp(<DeleteHeld line={{ code: "no_place", count: 1, files }} close={() => {}} />);
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(/1 файл останется/);
  expect(screen.queryByRole("button", { name: "Удалить" })).toBeNull();
});
