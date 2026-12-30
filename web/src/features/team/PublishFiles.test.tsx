// The tick «Отправить файл» of a file in a publishing (lit-31, П10.28): off for a document, and it names the file by its
// cited versions.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { components } from "../../api/schema";
import { renderWithApp } from "../../test/render";
import { PublishFiles } from "./PublishFiles";

type Out = components["schemas"]["OutgoingRecord"];

const item = (send: boolean, url: string | null = null) =>
  ({
    record: "atm:1",
    revision: null,
    body: {},
    removed: [],
    refused: [],
    new_tags: [],
    files: [
      {
        object: "obj:9",
        name: "sp20.pdf",
        kind: "file",
        media_type: "application/pdf",
        url,
        retrieved_at: null,
        send,
        digests: ["sha256:aa"],
      },
    ],
    links: [],
    mentions: [],
    mentions_total: 0,
    references: [],
    digest: "d",
  }) as unknown as Out;

describe("PublishFiles", () => {
  it("shows each file with its tick off and turns it on by its digests", async () => {
    const changes: [string[], boolean][] = [];
    await renderWithApp(
      <PublishFiles items={[item(false), item(false)]} shown onChange={(d, on) => changes.push([d, on])} />,
    );
    const row = screen.getByText("sp20.pdf").closest(".settings__row");
    expect(row).toHaveTextContent(/^sp20\.pdfОтправить файл$/);
    const tick = screen.getByRole("checkbox", { name: "Отправить файл sp20.pdf" });
    expect(tick).not.toBeChecked();
    await userEvent.click(tick);
    expect(changes).toEqual([[["sha256:aa"], true]]);
  });

  it("names the address of a page: it leaves without the file too", async () => {
    const page = item(false, "https://example.org/sp20");
    await renderWithApp(<PublishFiles items={[page]} shown onChange={() => {}} />);
    expect(screen.getByText("https://example.org/sp20")).toBeVisible();
  });

  it("shows nothing for an older server", async () => {
    await renderWithApp(<PublishFiles items={[item(true)]} shown={false} onChange={() => {}} />);
    expect(screen.queryByTestId("publish-files")).toBeNull();
  });
});
