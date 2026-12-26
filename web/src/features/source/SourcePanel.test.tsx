import { screen } from "@testing-library/react";
import type { components } from "../../api/schema";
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
