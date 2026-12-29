import { screen } from "@testing-library/react";
import { renderWithApp } from "../../test/render";
import { PublishDocuments } from "./PublishDocuments";

type Props = Parameters<typeof PublishDocuments>[0];
const documents: Props["documents"] = [
  { ref: "atm:1", label: "СП 20.13330.2016", stays: ["keyword", "accessed"], chain: true },
];
const item = {
  record: "atm:1",
  body: {},
  refused: [],
  files: [
    { object: "obj:9", name: "sp20.pdf", kind: "file", send: true },
    { object: "obj:8", name: "local.pdf", kind: "file", send: false },
    { object: "obj:7", name: "ticked.pdf", kind: "file", send: true, digests: ["sha256:aa"] },
  ],
  document: true,
} as unknown as Props["items"][number];

describe("PublishDocuments", () => {
  it("names the card and the file that goes, without counters or an update notice", async () => {
    await renderWithApp(<PublishDocuments documents={documents} items={[item]} server ticks />);
    const list = screen.getByTestId("publish-documents");
    expect(list.children).toHaveLength(1);
    expect(screen.getByText("СП 20.13330.2016")).toBeVisible();
    expect(screen.getByText("sp20.pdf")).toBeVisible();
    expect(screen.queryByText("local.pdf")).toBeNull();
    // this one has a row with a tick of its own
    expect(screen.queryByText("ticked.pdf")).toBeNull();
  });

  it("names the reason for a refusal and warns when the server does not take cards", async () => {
    const refused = { ...item, refused: ["private_mark" as const] };
    await renderWithApp(<PublishDocuments documents={documents} items={[refused]} server={false} ticks />);
    expect(screen.getByText("Запись помечена как личная.")).toBeVisible();
    expect(screen.getByText(/Участникам нужен amemo 0.1.0a19.*Обновите сервер/)).toBeVisible();
  });

  it("shows nothing when no cards leave", async () => {
    await renderWithApp(<PublishDocuments documents={[]} items={[]} ticks />);
    expect(screen.queryByTestId("publish-documents")).toBeNull();
  });
});
