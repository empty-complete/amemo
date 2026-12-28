import { useQuery } from "@tanstack/react-query";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { RegionState } from "../../ui/RegionState";
import { useValues } from "./Facts";
import { Frame } from "./Frame";
import { RecordBody, RecordTitle } from "./RecordBody";

const NOTHING = () => {};

/** The record of today without a deed: it stands while its versions come, so that nothing jumps. */
function Drawn({ view }: { view: components["schemas"]["RecordView"] }) {
  const values = useValues(view, false);
  return (
    <Frame of={view.ref} label="rec-title">
      <RecordTitle view={view} id="rec-title" />
      <div className="rec__meta" />
      <RecordBody view={view} values={values} onSource={NOTHING} onFile={NOTHING} />
    </Frame>
  );
}

export function Still({ recordRef }: { recordRef: string }) {
  const { data } = useQuery(q.record(recordRef));
  return data ? <Drawn view={data} /> : <RegionState state="loading" />;
}
