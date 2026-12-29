// «Приложения»: who may open the records. The requests of access, the families of Claude and ChatGPT with their places,
// the other apps and the keys, the address on the internet. The same list stands in the window of the first launch.
import { Button } from "@heroui/react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { Unfold } from "../../ui/Fold";
import { formatTime } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { MovingRows, shortOrder } from "../../ui/motion/RowsMove";
import { RegionState } from "../../ui/RegionState";
import { PageHead } from "../settings/PageHead";
import { Gray, Group, Item } from "../settings/Row";
import { intoView } from "../settings/turn";
import { remark } from "../write/submitQueue";
import { Asks, AskWindow } from "./Ask";
import { AppsContext, useApps } from "./apps";
import { copy } from "./clipboard";
import { type Family, familyWork, type Place, placesOf } from "./connections";
import { useDeeds } from "./deeds";
import { KeyWindow } from "./KeyWindow";
import { AppMark } from "./Mark";
import { whyClosed } from "./opening";
import { DistroRow, Do, Menu, PlaceRow, Works } from "./PlaceRow";
import { SiteWindow } from "./SiteWindow";
import { tooOld, useAppsState } from "./state";
import { fullName, isDistro, isProgramPlace, viewOf } from "./view";
import { AddressWindow, CrystalsWindow, OffWindow, ReplaceWindow, StepWindow } from "./windows";
import "./i18n/load";
import "../write/write.css";
import "./apps.css";

const HEADS = { claude: "Claude", chatgpt: "ChatGPT" } as const;
type Head = keyof typeof HEADS;
const isHead = (id: string): id is Head => id in HEADS;
const isFound = (p: Place) => isProgramPlace(p) && !isDistro(p);

/** toAddress — the page was asked for by the row of the address. */
export function AppsList({ toAddress }: { toAddress?: boolean }) {
  const state = useAppsState();
  const deeds = useDeeds(state);
  return (
    <AppsContext value={{ ...state, deeds }}>
      <div className="apps">
        <Page toAddress={toAddress} />
      </div>
      <Shown />
    </AppsContext>
  );
}

function Page({ toAddress }: { toAddress?: boolean }) {
  const { t } = useTranslation();
  const { list, families, places, cloud } = useApps();
  const none = !!list.data && !places.some(isFound);
  if (!list.data)
    return (
      <>
        <PageHead lead={t("apps.lead")} />
        <Asks />
        {list.error ? (
          <RegionState
            state="error"
            message={errorText(list.error, t("region.offline"))}
            retry={() => void list.refetch()}
          />
        ) : (
          <RegionState state="loading" skeleton={<GrayFamilies />} />
        )}
      </>
    );
  const heads = families.filter((f) => isHead(f.id));
  // nothing is found on this computer: one short list, no headings
  const short = heads.every((f) => f.places.length < 2);
  const others = families.filter((f) => !isHead(f.id)).flatMap((f) => f.places);
  const order = shortOrder(short ? places : others, (p) => p.id, cloud === null ? 0 : 1);
  const rest = (
    <>
      {others.map((p) =>
        isDistro(p) ? <DistroRow key={p.id} place={p} /> : <PlaceRow key={p.id} place={p} />,
      )}
      <Other />
    </>
  );
  return (
    <>
      <PageHead lead={t(none ? "apps.lead_none" : "apps.lead")}>{none && <LookAgain />}</PageHead>
      <Asks />
      <Heard />
      {short ? (
        <Group short label={t("apps.lead")}>
          <MovingRows order={order} className="setlist" data-tail="">
            {heads
              .flatMap((f) => f.places)
              .map((p) => (
                <PlaceRow key={p.id} place={p} />
              ))}
            {rest}
          </MovingRows>
        </Group>
      ) : (
        <>
          {heads.map((f) => (
            <FamilyRows key={f.id} family={f} />
          ))}
          <Group short title={t("apps.others")}>
            <MovingRows order={order} className="setlist" data-tail="">
              {rest}
            </MovingRows>
          </Group>
        </>
      )}
      <Address shown={toAddress} />
    </>
  );
}

/** The two names stand from the start: nothing jumps when their places come. */
const GrayFamilies = () => (
  <>
    {Object.entries(HEADS).map(([id, name]) => (
      <Group key={id} short>
        <ul className="setlist" data-tail="">
          <Item mark={<AppMark program={id} name={name} />} name={name} state={<Gray of="text" />} />
        </ul>
      </Group>
    ))}
  </>
);

/** «Искать снова»: only where nothing at all was found. */
function LookAgain() {
  const { t } = useTranslation();
  const { list, deeds } = useApps();
  const [looks, setLooks] = useState(false);
  const look = async () => {
    setLooks(true);
    const { data, error } = await list.refetch();
    setLooks(false);
    if (error) return deeds.refused(error);
    const names = placesOf(data)
      .filter(isFound)
      .map((p) => fullName(t, p));
    remark(names.length ? t("apps.found", { name: names.join(", ") }) : t("apps.found_none"));
  };
  return (
    <Button variant="outline" isPending={looks} onPress={() => void look()}>
      {t("apps.look_again")}
      {looks && <span className="setwheel" aria-hidden="true" />}
    </Button>
  );
}

/** A program has called for the first time: its row turns green, a reader hears it. */
function Heard() {
  const { t } = useTranslation();
  const { places, shown } = useApps();
  const was = useRef(new Map<string, string>());
  const [said, say] = useState("");
  // a window that waits for it says it itself
  const open = useRef(false);
  open.current = !!shown;
  useEffect(() => {
    const came = places.filter((p) => p.state === "connected" && was.current.get(p.id) === "waiting");
    was.current = new Map(places.map((p) => [p.id, p.state]));
    if (came.length && !open.current)
      say(t("apps.said.connected", { name: came.map((p) => fullName(t, p)).join(", ") }));
  }, [places, t]);
  return (
    <span className="sr-only" role="status">
      {said}
    </span>
  );
}

/** Claude or ChatGPT: its name, how many of its places are connected, and the places under it. One place is one row. */
function FamilyRows({ family: { id, places } }: { family: Family }) {
  const { t } = useTranslation();
  const { around, requests, turned, turn, deeds, places: all } = useApps();
  const under = useId();
  const views = places.map((p) => viewOf(t, p, around));
  // decided as the page opens: all is connected — folded, something needs a hand — open. Then only a press turns it
  const [first] = useState(() => !views.every((v) => v.ok && !v.tone));
  const [alone] = places;
  if (!isHead(id) || !alone) return null;
  const name = HEADS[id];
  if (places.length < 2)
    return (
      <div className="apps__fam" data-fam={id} data-closed="">
        <Group short label={name}>
          <ul className="setlist" data-tail="">
            <PlaceRow place={alone} />
          </ul>
        </Group>
      </div>
    );
  const open = turned[id] ?? first;
  const here = places.filter((p) => p.state === "connected").length;
  const busy = around.visit.work.has(familyWork(id));
  // while somebody asks for access there is one thing to press on the page
  const quiet = requests.some((r) => !tooOld(r));
  const button = busy || (!quiet && views.filter((v) => v.loose).length > 1);
  const main = id === "claude" && !all.some((p) => p.state === "connected");
  return (
    <div className="apps__fam" data-fam={id} data-closed={open ? undefined : ""}>
      <Group short label={name}>
        <ul className="setlist apps__head" data-tail="">
          <Item
            mark={<AppMark program={id} name={name} />}
            name={name}
            state={t("apps.count", { here, all: places.length })}
            action={
              button && (
                <Do
                  word={t("apps.all")}
                  of={name}
                  main={main}
                  busy={busy}
                  onPress={() => void deeds.connectAll(id)}
                />
              )
            }
            open={open}
            onOpen={() => turn(id, !open)}
          />
        </ul>
        <Unfold open={open} id={under}>
          <MovingRows order={shortOrder(places, (p) => p.id)} className="setlist apps__places" data-tail="">
            {places.map((p) => (
              <PlaceRow key={p.id} place={p} inside />
            ))}
          </MovingRows>
        </Unfold>
      </Group>
    </div>
  );
}

/** «Другое приложение»: an address and a key for whatever is not in the list. */
function Other() {
  const { t } = useTranslation();
  const { cloud, show } = useApps();
  if (cloud === null) return null;
  return (
    <Item
      mark={<Icon name="plus" />}
      name={t("apps.other")}
      state={t("apps.other_sub")}
      action={
        <Button variant="outline" aria-label={t("apps.other_add")} onPress={() => show({ what: "key" })}>
          {t("apps.add")}
        </Button>
      }
    />
  );
}

/** «Адрес MCP», while it is open: whole, as it is typed into a program. After its copy amemo waits for the sign-in of
 * another site, and the row says until when. */
function Address({ shown }: { shown?: boolean }) {
  const { t, i18n } = useTranslation();
  const { cloud, guest, show, deeds } = useApps();
  if (!cloud?.enabled) return null;
  const name = t("apps.mcp.name");
  const down = cloud.state === "error";
  const url = (cloud.state === "on" || down) && cloud.connector_url;
  const closed = whyClosed(cloud);
  const asks = cloud.state === "needs_sign_in" || cloud.state === "needs_approval";
  const time = url && guest !== null && formatTime(new Date(guest).toISOString(), i18n.language);
  return (
    <div className="apps__mcp" ref={shown ? intoView : undefined}>
      <Group short label={name}>
        <ul className="setlist" data-tail="">
          <Item
            mark={<Icon name="link" />}
            name={name}
            note={time && t("apps.mcp.until", { time })}
            state={url || <Works>{t("apps.state.getting")}</Works>}
            fault={down && t("apps.mcp.down")}
            after={url}
            why={t(closed.key, { port: closed.port })}
            action={
              url ? (
                <IconButton
                  icon="copy"
                  label={t("apps.mcp.copy")}
                  onPress={() => void (down ? copy(url, t("apps.said.address")) : deeds.share(url))}
                />
              ) : (
                asks && <Do word={t("apps.do.show")} of={name} onPress={() => deeds.site(null)} />
              )
            }
            menu={
              <Menu
                name={name}
                lines={[
                  { id: "own", word: t("apps.mcp.own"), run: () => show({ what: "address" }) },
                  ...(cloud.own_address && cloud.one_button
                    ? [{ id: "tailscale", word: t("apps.mcp.tailscale"), run: () => void deeds.tailscale() }]
                    : []),
                  { id: "close", word: t("apps.mcp.close"), bad: true, run: () => void deeds.close() },
                ]}
              />
            }
          />
        </ul>
      </Group>
    </div>
  );
}

/** The open window. */
function Shown() {
  const { shown, show, places, requests } = useApps();
  const close = useCallback(() => show(null), [show]);
  const dialog = () => {
    if (!shown) return null;
    switch (shown.what) {
      case "ask": {
        const request = requests.find((r) => r.id === shown.id);
        return request && <AskWindow request={request} onClose={close} />;
      }
      case "site":
        return <SiteWindow site={shown.site} onClose={close} />;
      case "address":
        return <AddressWindow back={shown.back} onClose={close} />;
      case "key":
        return <KeyWindow form={shown.form} go={shown.go} onClose={close} />;
      case "crystals":
        return <CrystalsWindow who={shown.who} name={shown.name} onClose={close} />;
    }
    const place = places.find((p) => p.id === shown.id);
    if (!place) return null;
    switch (shown.what) {
      case "step":
        return <StepWindow place={place} command={shown.command} onClose={close} />;
      case "replace":
        return <ReplaceWindow place={place} onClose={close} />;
      case "off":
        return <OffWindow place={place} onClose={close} />;
    }
  };
  return <Leaving>{dialog()}</Leaving>;
}
