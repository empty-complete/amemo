import { screen } from "@testing-library/react";
import { renderWithApp } from "../../test/render";
import { PublishDocuments } from "./PublishDocuments";

type Stays = Parameters<typeof PublishDocuments>[0]["documents"][number]["stays"];

const doc = (ref: string, stays: Stays) => ({ ref, label: "СП 20.13330.2016", stays, chain: false });

describe("PublishDocuments", () => {
  it("counts the cards and names only the fields that stay at home, in their order", async () => {
    await renderWithApp(
      <PublishDocuments
        documents={[doc("atm:1", ["keyword", "accessed"]), doc("atm:2", ["URL", "keyword"])]}
        server={true}
      />,
    );
    expect(screen.getByText("Документы: 2")).toBeInTheDocument();
    expect(screen.getByText("Остаются дома: ключевые слова, дата доступа, адрес.")).toBeInTheDocument();
    expect(screen.getByText("Участникам нужен amemo 0.1.0a19.")).toBeInTheDocument();
  });

  it("asks to update the server that does not take cards", async () => {
    await renderWithApp(<PublishDocuments documents={[doc("atm:1", [])]} server={false} />);
    expect(screen.getByText("Обновите сервер.")).toBeInTheDocument();
    expect(screen.queryByText(/Остаются дома/)).toBeNull();
  });

  it("names each card and the file that leaves with it", async () => {
    const item = {
      record: "atm:1",
      revision: null,
      body: {},
      removed: [],
      refused: [],
      new_tags: [],
      files: [{ object: "obj:9", name: "sp20.pdf", kind: "source" }],
      links: [],
      mentions: [],
      mentions_total: 0,
      references: [],
      digest: "d",
      document: true,
    } as unknown as NonNullable<Parameters<typeof PublishDocuments>[0]["items"]>[number];
    await renderWithApp(<PublishDocuments documents={[doc("atm:1", [])]} server={true} items={[item]} />);
    expect(screen.getByText("СП 20.13330.2016")).toBeInTheDocument();
    expect(screen.getByText("sp20.pdf")).toBeInTheDocument();
  });

  it("says how many cards are already in the cloud crystal and do not leave (lit-32)", async () => {
    await renderWithApp(<PublishDocuments documents={[]} already={1} server={true} />);
    expect(screen.getByText("Уже есть в облаке: 1")).toBeInTheDocument();
    expect(screen.queryByText(/Документы:/)).toBeNull();
  });

  it("shows nothing without cards", async () => {
    await renderWithApp(<PublishDocuments documents={[]} />);
    expect(screen.queryByTestId("publish-documents")).toBeNull();
  });
});
