// «Открыть в amemo» on the page of a server leads here with the invitation link, or the link to a crystal
// (/about#…), in the fragment (#open=<link>). The app reads it once at start, like setup-lang, opens «Подключить
// кристалл» and drops the fragment from the address and the history at once. Another page could have put the link
// there, so nothing goes anywhere before «Продолжить». At the first launch it waits for «Ваша Pass Card».
import { useQuery } from "@tanstack/react-query";
import { Suspense, useState } from "react";
import { q } from "../../api/queries";
import { useFirstShown } from "../../app/first/shown";
import { Leaving } from "../../ui/Leaving";
import { ConnectDialog } from "./lazy";

/** The link of #open=, taken once: the fragment leaves the address and the history. */
export function takeOffer(): string | null {
  if (typeof window === "undefined") return null;
  const offered = new URLSearchParams(window.location.hash.slice(1)).get("open");
  if (offered === null) return null;
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  return offered.trim() || null;
}

const first = takeOffer();

/** The dialog for the link of #open=, only on the person's own service (a server has no «Подключить»). */
export function OfferedConnect() {
  const [offered, setOffered] = useState(first);
  const session = useQuery({ ...q.session(), enabled: !!offered });
  const card = useFirstShown();
  return (
    <Suspense fallback={null}>
      <Leaving>
        {offered && session.data?.local && !card && (
          <ConnectDialog offered={offered} onClose={() => setOffered(null)} />
        )}
      </Leaving>
    </Suspense>
  );
}
