// The pictures of a text by their address (spec of the web interface, «Тело»). The page asks no site: its service says
// what stands in the place of each picture and gives the picture itself. What a program wrote waits for a press, and
// its row shows the whole address. Loaded with the first text that has a picture.
import { Button } from "@heroui/react";
import {
  keepPreviousData,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type SyntheticEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";
import { AuthedImg } from "../../ui/FileLink";
import { useHeld } from "../../ui/motion/useHeld";
import { addressWords, pictureAddresses } from "./markdownRenderer";

type Picture = components["schemas"]["Picture"];

/** Whose text it is. */
export type PicturePlace = {
  /** Its record: one press shows all pictures of a site in it. */
  id: string;
  /** The record is here: the service brings by itself what the person's own hand put into it. */
  own?: boolean;
  /** The stored record, when the text is newer than it: what is not in there the person has just typed. */
  stored?: unknown;
  /** What was pasted into that newer text, not typed: a picture in it waits for a press. */
  pasted?: readonly string[];
  /** Another version of the record: a picture is drawn when it is here already, and nothing is offered. */
  kept?: boolean;
  /** Its pages with scripts open here (true), name the computer (false), or stay code (absent). */
  runs?: boolean;
};

/** A place in the text: the element of the words, and the one before them for the picture. */
type Spot = { key: string; url: string; node: HTMLElement; at: Element };

const siteOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

/** Only https on its own port is ever asked (amemo/pictures.py, _target): for another address no press is of help. */
function askable(url: string) {
  if (url.startsWith("obj:")) return true;
  try {
    const { protocol, port, username, password } = new URL(url);
    return protocol === "https:" && !port && !username && !password;
  } catch {
    return false;
  }
}

/** By site: a slow one keeps back only its own pictures. Any other address stays its words, as does a document of
 * another crystal: what this base has under that number is not it. */
function bySite(nodes: readonly HTMLElement[], here: boolean) {
  const sites = new Map<string, Spot[]>();
  nodes.forEach((node, i) => {
    const url = node.dataset.src ?? "";
    const at = node.querySelector(".pic__at");
    if (!at || !(/^https?:\/\//i.test(url) || (here && url.startsWith("obj:")))) return;
    const site = siteOf(url);
    sites.set(site, [...(sites.get(site) ?? []), { key: `${i} ${url}`, url, node, at }]);
  });
  return [...sites];
}

/** Every address in the texts of a stored record, whatever its language. */
function addressesOf(payload: unknown): Set<string> {
  const { body, description } = (payload ?? {}) as { body?: unknown; description?: unknown };
  const texts = [body, description].flatMap((x) => (typeof x === "string" ? [x] : Object.values(x ?? {})));
  return new Set(texts.flatMap((x) => (typeof x === "string" ? pictureAddresses(x) : [])));
}

/** As many addresses as the service takes at once (amemo/limits.py, PICTURES_AT_ONCE). */
const AT_ONCE = 50;

type How = { ref?: string; typed?: readonly string[]; load?: true; broken?: readonly string[] };

async function ask(urls: readonly string[], how: How) {
  const parts: string[][] = [];
  for (let i = 0; i < urls.length; i += AT_ONCE) parts.push(urls.slice(i, i + AT_ONCE));
  const answers = await Promise.all(
    parts.map(async (part) => {
      const typed = how.typed?.filter((url) => part.includes(url));
      const broken = how.broken?.filter((url) => part.includes(url));
      return data(await api.POST("/pictures", { body: { ...how, urls: part, typed, broken } })).items;
    }),
  );
  return answers.flat();
}

/** `spots`: the .pic elements of a drawn text (markdownRenderer.ts). */
export function Pictures({ spots, place }: { spots: readonly HTMLElement[]; place: PicturePlace }) {
  const { id, own = false, stored, pasted, kept = false } = place;
  const sites = useMemo(() => bySite(spots, own || kept), [spots, own, kept]);
  const known = useMemo(() => {
    if (stored === undefined) return null;
    const found = addressesOf(stored);
    for (const piece of pasted ?? []) for (const url of pictureAddresses(piece)) found.add(url);
    return found;
  }, [stored, pasted]);
  return (
    <>
      {sites.map(([site, at]) => (
        <Site key={site} id={id} site={site} spots={at} own={own} known={known} kept={kept} />
      ))}
    </>
  );
}

function Site({
  id,
  site,
  spots,
  own,
  known,
  kept,
}: {
  id: string;
  site: string;
  spots: readonly Spot[];
  own: boolean;
  known: ReadonlySet<string> | null;
  kept: boolean;
}) {
  const qc = useQueryClient();
  const key = ["pictures", id, site];
  const ref = own ? id : undefined;
  const urls = [...new Set(spots.map((spot) => spot.url))];
  const typed = own && known ? urls.filter((url) => !known.has(url)) : [];
  const said = useQuery({
    queryKey: [...key, urls, typed, kept],
    queryFn: () => ask(urls, { ref, typed }),
    // asked once: a picture that did not open after a press does not go back to «Показать» by itself
    staleTime: Number.POSITIVE_INFINITY,
    // the service is on this computer: a kept picture is there without a net
    networkMode: "always",
    // the typed text has become a version: its pictures stay where they are
    placeholderData: keepPreviousData,
  });
  const put = (fresh: readonly Picture[]) => {
    const now = new Map(fresh.map((x) => [x.url, x]));
    qc.setQueriesData<Picture[]>({ queryKey: key }, (was) => was?.map((x) => now.get(x.url) ?? x));
  };
  // a copy that came and did not open keeps its src: by it the next press asks the site for another one
  const lose = (lost: readonly Picture[]) => put(lost.map((x): Picture => ({ ...x, state: "failed" })));
  const press = useMutation({
    mutationKey: key,
    mutationFn: (waiting: Picture[]) => {
      const named = waiting.map((x) => x.url);
      const broken = waiting.filter((x) => x.src).map((x) => x.url);
      return ask(named, { ref, load: true, broken });
    },
    networkMode: "always",
    onSuccess: put,
    onError: (_, waiting) => lose(waiting),
  });
  const busy = useIsMutating({ mutationKey: key }) > 0;
  // the other text of the record («Что не так» and «Решили») has pictures of the site too
  const show = () => {
    const others = qc.getQueriesData<Picture[]>({ queryKey: key, type: "active" });
    const all = [said.data, ...others.map(([, items]) => items)].flatMap((items) => items ?? []);
    press.mutate([...new Map(all.filter((x) => x.state !== "here").map((x) => [x.url, x])).values()]);
  };
  const items = new Map(said.data?.map((x) => [x.url, x]));
  return (
    <>
      {spots.map((spot) => {
        const item = items.get(spot.url);
        if (!item || (kept && item.state !== "here")) return null;
        return (
          <Place
            key={spot.key}
            spot={spot}
            item={item}
            busy={busy}
            onPress={show}
            onLost={() => lose([item])}
          />
        );
      })}
    </>
  );
}

/** Sizes of the pictures drawn since the page was opened: the next time their place is ready before they are. */
const drawn = new Map<string, { width: number; height: number }>();

/** One place: the row that waits, then the picture. The words of the text stay under it. */
function Place({
  spot,
  item,
  busy,
  onPress,
  onLost,
}: {
  spot: Spot;
  item: Picture;
  busy: boolean;
  onPress: () => void;
  onLost: () => void;
}) {
  const { t } = useTranslation();
  const { url, state } = item;
  const src = state === "here" ? item.src : null;
  // the picture that came while the person looks opens; one seen before just stands
  const [opened, setOpened] = useState("");
  const size = src ? drawn.get(src) : undefined;
  // the row stands until the picture itself has come; what needed no press keeps its words till then
  const row = useHeld(state, state !== "here");
  const waits = state !== "here" || (!size && row !== "here");
  const shown = waits ? row : size ? state : null;
  const box = useRef<HTMLSpanElement>(null);
  const focused = useRef(false);

  const { node } = spot;
  useLayoutEffect(() => {
    if (!shown) return;
    node.dataset.state = shown;
    return () => node.removeAttribute("data-state");
  }, [node, shown]);
  // the pressed button goes away: who came by the keyboard stays at this place
  useLayoutEffect(() => {
    if (opened && focused.current) box.current?.focus({ preventScroll: true });
  }, [opened]);

  const came = (e: SyntheticEvent<HTMLImageElement>) => {
    if (!src || size) return;
    drawn.set(src, { width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight });
    focused.current = node.contains(document.activeElement);
    setOpened(src);
  };
  const lost = () => {
    if (src) drawn.delete(src);
    setOpened("");
    onLost();
  };
  const address = t("text.picture_from", { address: addressWords(url) });
  return createPortal(
    <>
      {waits && (
        // the picture may be the words of a link: the button does not open it
        <span className="pic__row" data-drawn="" onClickCapture={(e) => e.preventDefault()}>
          <span className="pic__says" aria-live="polite">
            {row === "failed" ? t("text.picture_failed") : address}
          </span>
          {askable(url) && (
            <Button size="sm" variant="tertiary" isPending={busy || state === "here"} onPress={onPress}>
              {t(row === "failed" ? "region.retry" : "text.picture_show")}
            </Button>
          )}
        </span>
      )}
      {src && (
        <span
          ref={box}
          className="pic__box"
          hidden={!size}
          data-comes={opened === src ? "" : undefined}
          tabIndex={-1}
        >
          <span>
            <AuthedImg {...size} src={src} alt={node.dataset.words || address} onLoad={came} onLost={lost} />
          </span>
        </span>
      )}
    </>,
    spot.at,
  );
}
