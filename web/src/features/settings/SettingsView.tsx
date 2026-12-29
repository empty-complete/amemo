// Настройки: слева поиск и места, справа открытое место. Одна разметка — и в окне (кнопка внизу панели папок,
// Ctrl+,), и на странице /settings. Здесь только оболочка: какие места есть, говорит places.ts, что в них — pages/.
import { Button } from "@heroui/react";
import { useQuery } from "@tanstack/react-query";
import {
  type KeyboardEvent,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { loadLocale } from "../../app/i18n";
import { SelectionPill } from "../../ui/amorph/SelectionPill";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import { useCrystalDot } from "../../ui/crystal/signals";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { comeFrom, riseIn } from "../../ui/motion/slide";
import { RegionState } from "../../ui/RegionState";
import { KindName } from "../kinds/KindName";
import { useLost } from "./lost";
import { SettingsMessage } from "./Message";
import { useNeeds } from "./needs";
import { HeadPlace } from "./PageHead";
import { CONTROLS, PAGES, SEARCH } from "./pages";
import {
  above,
  addressOf,
  allows,
  answers,
  crystalOf,
  found,
  HOME,
  helperOf,
  kindOf,
  type Need,
  opens,
  PLACES,
  pageOf,
  placeOf,
  resolve,
  type Setting,
  type Spot,
} from "./places";
import { Gray, Item, None } from "./Row";
import { MENU } from "./store";
import { intoView, onPhone, usePhone, useTurn } from "./turn";
import "./settings.css";
// strings of the settings: a small bundle of the lazy settings chunk
import "./i18n/load";

// the helpers of Catalyst are named by his words, and those come with his pages
const HelperName = lazy(() => import("../keeper/KeeperSettings").then((m) => ({ default: m.HelperName })));

/** Where the new page comes from: the page of a row — from the right, the way back — from the left, another place —
 * from below. */
type Way = "beside" | "deeper" | "back";
/** focus — what takes the focus in the new place; none — it stays where it is (the menu). as — the address the open
 * page was opened by, when it goes on under another one: it is not drawn anew. */
type At = { spot: Spot; way?: Way; focus?: string; as?: string; row?: string };

const depth = (spot: Spot) => (spot.page ? spot.page.split("/").length : 0);

export function SettingsView({
  initial = MENU,
  takesFocus,
  close,
}: {
  initial?: string;
  /** the window: the focus goes to the search, or to the heading of the place asked for */
  takesFocus?: boolean;
  /** what × does; the page /settings has none */
  close?: () => void;
}) {
  const { t } = useTranslation();
  const { met, known } = useNeeds();
  const { lost, again } = useLost();
  const dot = useCrystalDot();
  const turn = useTurn(initial);
  const phone = usePhone();
  const [at, setAt] = useState<At>(() => ({ spot: resolve(initial) }));
  const [query, setQuery] = useState("");
  const [head, setHead] = useState<HTMLElement | null>(null);
  const title = useId();
  const field = useRef<HTMLInputElement>(null);
  const nav = useRef<HTMLElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  /** how far a page was scrolled when it was left: the way back finds it so */
  const left = useRef(new Map<string, number>());
  // a place closed to the person leads to «Профиль»; while the session is on its way the place waits for it
  const open = opens(met, at.spot);
  const spot = open || !known ? at.spot : HOME;
  const address = addressOf(spot);
  const drawn = at.as ?? address;
  const place = placeOf(spot.section);
  const page = pageOf(spot);
  const Page = PAGES[spot.section];
  const kind = kindOf(spot.page);
  const helper = spot.section === "keeper" ? helperOf(spot.page) : undefined;
  const finding = query.trim() !== "";
  const places = PLACES.filter((x) => !known || allows(met, x.needs));

  const go = (next: Spot, focus?: string, row?: string) => {
    const step = next.section === spot.section && !finding ? depth(next) - depth(spot) : 0;
    if (!finding) left.current.set(address, body.current?.scrollTop ?? 0);
    setAt({ spot: next, way: step > 0 ? "deeper" : step < 0 ? "back" : "beside", focus, row });
    setQuery("");
    turn.show(false);
  };
  const back = () => go(above(spot), `[data-to="${address}"]`);
  useLayoutEffect(() => {
    if (turn.back && onPhone() && nav.current) comeFrom(nav.current, -8, 300);
  }, [turn.back]);
  // a new place starts at its top; one asked for by its row (the version) is scrolled to the row by its page
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the shown place changes
  useLayoutEffect(() => {
    const kept = at.way === "back" && !finding ? left.current.get(address) : 0;
    if (body.current && (finding || !spot.anchor)) body.current.scrollTop = kept ?? 0;
  }, [drawn, finding]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a phone can reopen the same page
  useLayoutEffect(() => {
    if (finding || !at.way || (phone && turn.menu)) return;
    const next = body.current?.querySelector<HTMLElement>(".setview__page");
    if (!next) return;
    if (at.way === "beside" && !phone) riseIn(next);
    else comeFrom(next, at.way === "back" ? -8 : 8, 300);
  }, [drawn, finding, turn.menu]);
  // A result without a dedicated anchor may be in a lazy page, or arrive with the service's answer.
  useLayoutEffect(() => {
    const page = body.current;
    if (finding || !page || !at.row || at.spot.anchor) return;
    const label = at.row;
    const watch = new MutationObserver(look);
    function look() {
      const names = page?.querySelectorAll(
        ".settings__label, .setgroup__title, .setitem__name, .uifold__trigger",
      );
      const hit = [...(names ?? [])].find((el) => el.textContent?.trim().startsWith(label));
      if (!hit) return;
      intoView(hit.closest<HTMLElement>(".settings__row, .setitem, .setgroup__head") ?? (hit as HTMLElement));
      watch.disconnect();
    }
    watch.observe(page, { childList: true, subtree: true });
    look();
    return () => watch.disconnect();
  }, [at, finding]);
  // a page whose rows had both a button and «…» keeps the column of its buttons, also when the last «…» goes
  // biome-ignore lint/correctness/useExhaustiveDependencies: every page is a new element
  useLayoutEffect(() => {
    const shown = body.current?.querySelector<HTMLElement>(".setview__page");
    if (!shown) return;
    const look = () => {
      if (!shown.querySelector(".setitem__menu > *") || !shown.querySelector(".setitem__act > *")) return;
      shown.dataset.tail = "";
      rows.disconnect();
    };
    const rows = new MutationObserver(look);
    rows.observe(shown, { childList: true, subtree: true });
    look();
    return () => rows.disconnect();
  }, [drawn, finding]);
  useEffect(() => {
    if (!at.focus) return;
    const into =
      sheet.current?.querySelector<HTMLElement>(at.focus) ?? sheet.current?.querySelector<HTMLElement>("h2");
    into?.focus({ preventScroll: !!at.spot.anchor || !!at.row || at.way === "back" });
  }, [at]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the list comes back, not with every new place
  useEffect(() => {
    if (turn.back) menu.current?.querySelector<HTMLElement>(`[data-sec="${spot.section}"]`)?.focus();
  }, [turn.back]);
  useEffect(() => {
    if (!takesFocus) return;
    if (initial !== MENU) sheet.current?.querySelector("h2")?.focus({ preventScroll: true });
    // a phone would open its keyboard over the list
    else if (!onPhone()) field.current?.focus();
  }, [takesFocus, initial]);

  /** Esc and Alt+← on a page go where its «‹» goes; on a place of the menu Esc is left to the window: it closes. */
  const onKey = (e: KeyboardEvent) => {
    // a list or a question over the page has keys of its own
    if (!page || finding || (phone && turn.menu) || !e.currentTarget.contains(e.target as Node)) return;
    const esc = e.key === "Escape" && !e.defaultPrevented && !e.nativeEvent.isComposing;
    // the frame has taken Alt+← from the browser already (app/tabs/history.ts), so it comes here as prevented
    if (!esc && !(e.altKey && e.key === "ArrowLeft")) return;
    e.stopPropagation();
    // a search on the page: the first Esc empties it
    const input = esc && e.target instanceof HTMLInputElement ? e.target : null;
    if (input?.type === "search" && input.value) return;
    e.preventDefault();
    // a field in work is kept, as when «‹» takes the focus from it
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    back();
  };

  const crystal = crystalOf(spot.page);
  const list = useQuery({ ...q.crystals(), enabled: !!crystal });
  const name = list.data?.crystals.find((c) => c.id === crystal)?.name ?? t("storage.crystal");
  const up = page ? t(pageOf(above(spot))?.title ?? place.title) : t("settings.title");
  const parent = crystal && page?.title ? name : up;
  let words: ReactNode = t(page?.title ?? place.title);
  if (finding) words = t("settings.found");
  else if (crystal && !page?.title) words = name;
  else if (kind) words = <KindName code={kind} />;
  else if (helper)
    words = (
      <Suspense>
        <HelperName id={helper} />
      </Suspense>
    );
  const heading = (
    // the page of a kind draws its name itself, as a title one writes in
    <h2 id={title} tabIndex={-1} className={kind && !finding ? "sr-only" : undefined}>
      {/* he stands before his name, alive */}
      {!finding && !page && place.icon === "catalyst" && <CatalystCrystal size={32} decorative />}
      {words}
    </h2>
  );
  // the title stands in the line of ×, unless «‹» stands there
  const inBar = finding || (!page && !phone);
  const cross = close && (
    <IconButton icon="close" className="setview__close" label={t("window.close")} onPress={close} />
  );

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys of the way back, whose button is on the page
    <div
      className="setview"
      data-menu={turn.menu || undefined}
      data-find={finding || undefined}
      onKeyDown={onKey}
    >
      <nav ref={nav} className="setview__nav" aria-label={t("settings.sections")}>
        <div className="setview__top">
          <h1>{t("settings.title")}</h1>
          {phone && turn.menu && cross}
        </div>
        <div className="setview__find">
          <Icon name="search" />
          <input
            ref={field}
            className="fld"
            type="search"
            aria-label={t("settings.find")}
            placeholder={t("settings.find")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              turn.show(true);
            }}
            onKeyDown={(e) => {
              // the first Esc clears the search, the next one closes the window
              if (e.key !== "Escape" || !query) return;
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
            }}
          />
          {query && (
            <button
              type="button"
              aria-label={t("settings.clear")}
              onClick={() => {
                setQuery("");
                field.current?.focus();
              }}
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
        <div className="setview__menu" ref={menu}>
          <SelectionPill
            className="setview__mark chosen-mark"
            selected={finding ? null : spot.section}
            among={known ? places.map((x) => x.id).join(" ") : ""}
          />
          <ul>
            {places.map((x) =>
              !known && x.needs ? (
                <li key={x.id} className="setview__sec" aria-hidden="true">
                  <Gray of="text" />
                </li>
              ) : (
                <li key={x.id}>
                  <button
                    type="button"
                    className="setview__sec"
                    data-sec={x.id}
                    data-pill-key={x.id}
                    aria-current={!finding && x.id === spot.section ? "page" : undefined}
                    aria-label={x.icon === "catalyst" && dot ? t("settings.says") : undefined}
                    onClick={() => go({ section: x.id }, onPhone() ? "h2" : undefined)}
                  >
                    {x.icon === "catalyst" ? (
                      <CatalystCrystal state="idle" size={16} still decorative dot={dot} />
                    ) : (
                      <Icon name={x.icon} />
                    )}
                    <span>{t(x.title)}</span>
                    <Icon name="chev" className="setview__chev" />
                  </button>
                </li>
              ),
            )}
          </ul>
        </div>
      </nav>
      <section ref={sheet} className="setview__sheet" aria-labelledby={title}>
        <div className="setview__bar">
          {!finding && (page || (phone && !turn.menu)) && (
            <button type="button" className="setpage__back" onClick={page ? back : turn.up}>
              <Icon name="back" />
              {parent}
            </button>
          )}
          {inBar && heading}
          {!(phone && turn.menu) && cross}
        </div>
        <div
          className="setview__body"
          ref={body}
          onScroll={(e) => {
            const { scrollTop, parentElement } = e.currentTarget;
            parentElement?.toggleAttribute("data-scrolled", scrollTop > 2);
          }}
        >
          <div key={finding ? "search" : drawn} className="setview__page" data-lost={lost || undefined}>
            {!finding && (
              <div ref={setHead} className="setpage__head" data-named={inBar ? undefined : ""} inert={lost}>
                {!inBar && heading}
              </div>
            )}
            {lost && (
              <div className="setlost" role="status">
                {t("settings.lost")}
                <Button size="sm" variant="ghost" onPress={again}>
                  {t("region.retry")}
                </Button>
              </div>
            )}
            {/* without an answer nothing can be changed, and all of it can still be read */}
            <div className="setview__rows" inert={lost}>
              {finding ? (
                <Found
                  query={query}
                  met={met}
                  onOpen={(next, row) => go(next, next.page ? ".setpage__back" : "h2", row)}
                />
              ) : open || known ? (
                <HeadPlace value={head}>
                  <Page
                    page={spot.page}
                    anchor={spot.anchor}
                    go={(id, focus = ".setpage__back") => go({ section: spot.section, page: id }, focus)}
                    back={back}
                    become={(id) =>
                      setAt({ spot: { section: spot.section, page: id }, way: at.way, as: drawn })
                    }
                  />
                </HeadPlace>
              ) : (
                <RegionState state="loading" />
              )}
            </div>
          </div>
        </div>
        <SettingsMessage />
      </section>
    </div>
  );
}

/** What the search has found: the name of a setting and the way to it; what fits into a cell is changed right here. */
function Found({
  query,
  met,
  onOpen,
}: {
  query: string;
  met: ReadonlySet<Need>;
  onOpen: (spot: Spot, row?: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const other = i18n.language.startsWith("en") ? "ru" : "en";
  const [loaded, setLoaded] = useState("");
  useEffect(() => {
    void loadLocale(other)
      .then(() => setLoaded(other))
      .catch(() => setLoaded(""));
  }, [other]);
  const names = (x: Setting, lng?: string) => {
    const to = resolve(x.at);
    return [placeOf(to.section).title, pageOf(to)?.title, x.label].flatMap((key) =>
      key ? [t(key, { lng, defaultValue: "" })] : [],
    );
  };
  const hits = SEARCH.filter((x) => found(met, x) && !x.hidden?.())
    .map((x) => ({ ...x, names: names(x) }))
    .filter((x) => {
      const foreign = loaded === other ? names(x, other).join(" ") : "";
      return answers(query, `${x.names.join(" ")} ${foreign} ${x.words ?? ""}`);
    });
  const updates = useQuery({ ...q.updates(), enabled: hits.some((x) => x.id === "automatic") }).data;
  const rows = hits.filter(
    (x) => x.id !== "automatic" || (updates && !updates.auto_locked && updates.install !== "docker"),
  );
  if (!rows.length) return <None>{t("settings.none")}</None>;
  return (
    <ul className="setlist" aria-label={t("settings.found")}>
      {rows.map((x) => {
        const Control = x.control ?? CONTROLS[x.id];
        const Result = x.result;
        const way = x.names.slice(0, -1).join(" › ");
        const open = () => onOpen(resolve(x.at), x.label && t(x.label));
        if (Result) return <Result key={x.id} way={way} open={open} />;
        return (
          <Item
            key={x.id}
            name={x.names.at(-1)}
            state={way}
            action={Control && <Control />}
            onOpen={Control ? undefined : open}
          />
        );
      })}
    </ul>
  );
}
