import { screen } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import type { components } from "../../api/schema";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { SourcePanel, VerdictText } from "./SourcePanel";

type Source = components["schemas"]["SourceView"];

const MANUAL = "0193b7c2-5e1a-7d40-9f2e-0000000000a1";

const source = (over: Partial<Source>): Source => ({
  object: MANUAL,
  object_name: "Руководство_МС-1.pdf",
  object_kind: "file",
  object_version: 1,
  selectors: [{ type: "page", value: 2 }] as unknown as Source["selectors"],
  quote: "В-2 завышает влажность при обмерзании",
  verdict: "ok",
  ...over,
});

test("no file here is quiet: a dash, «Файла здесь нет», «Не сверено», and the quote stays", async () => {
  await renderWithApp(
    <SourcePanel sources={[source({ verdict: "no_file" })]} active={0} onActive={() => {}} />,
  );
  const state = await screen.findByText("Файла здесь нет");
  expect(state.closest(".status")).toHaveAttribute("data-tone", "quiet");
  expect(screen.getByText("Не сверено")).toBeInTheDocument();
  expect(screen.getAllByText("В-2 завышает влажность при обмерзании").length).toBeGreaterThan(0);
  expect(document.querySelector('.status[data-tone="bad"]')).toBeNull();
});

test("a file without text reads «Только в файле», quietly", async () => {
  await renderWithApp(<VerdictText verdict="no_text" />);
  const state = screen.getByText("Только в файле");
  expect(state.closest(".status")).toHaveAttribute("data-tone", "quiet");
});

test("П6.32: without the file the panel reads the card and shows its DOI as a link; nothing is asked before", async () => {
  const CARD = "0193b7c2-5e1a-7d40-9f2e-0000000000c9";
  const asked: string[] = [];
  server.use(
    http.get(`/api/v1/records/:ref`, ({ params }) => {
      asked.push(decodeURIComponent(String(params.ref)));
      return HttpResponse.json({
        ref: `atm:${CARD}`,
        target: "atom",
        kind: "document",
        status: "draft",
        review_state: "none",
        recorded_at: "2026-12-26T10:00:00Z",
        agent: "person:ann",
        open_items: [],
        revision: 1,
        payload: {
          kind: "document",
          bib: {
            type: "article-journal",
            author: [{ family: "Иванов" }],
            issued: { "date-parts": [[2020]] },
            DOI: "10.1234/wind.7",
          },
        },
        sources: [],
      });
    }),
  );
  const open = vi.spyOn(window, "open");
  await renderWithApp(
    <SourcePanel
      sources={[
        source({
          verdict: "no_file",
          edition: `atm:${CARD}`,
          selectors: [{ type: "page", value: 3, label: "12" }] as unknown as Source["selectors"],
        }),
      ]}
      active={0}
      onActive={() => {}}
    />,
  );
  expect(await screen.findByText("Иванов, 2020, с. 12")).toBeInTheDocument();
  const link = screen.getByRole("link", { name: "https://doi.org/10.1234/wind.7" });
  expect(link).toHaveAttribute("target", "_blank");
  expect(asked).toEqual([`atm:${CARD}`]);
  expect(open).not.toHaveBeenCalled();
});
