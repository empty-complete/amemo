// The mark of an app in a row: its own picture, and for the ones amemo has none of — the first letter of the name.
import { chatName } from "../../ui/format";
import { ProviderMark, providerOfAgent } from "../../ui/ProviderMark";
import { siteOf } from "./view";

/** host — the site a sign-in comes from: only a known one has a picture, whatever another calls itself. */
export function AppMark(props: { host: string } | { program: string | null; name: string }) {
  const name = "host" in props ? chatName(props.host) : props.name;
  const program = "host" in props ? siteOf(props.host) : props.program;
  const id = program && providerOfAgent(`model:${program}`);
  if (id) return <ProviderMark id={id} />;
  return (
    <span className="provmark apps__letter" aria-hidden="true">
      {[...name][0]?.toLocaleUpperCase()}
    </span>
  );
}
