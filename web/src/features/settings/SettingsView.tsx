// Настройки: слева поиск и места, справа открытое место. Одна разметка — и в окне (кнопка внизу панели папок,
// Ctrl+,), и на странице /settings. Здесь только оболочка: какие места есть, говорит places.ts, что в них — pages/.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SelectionPill } from "../../ui/amorph/SelectionPill";
import { Icon } from "../../ui/icons";
import { RegionState } from "../../ui/RegionState";
import { useMigrationOpen } from "../crystals/migrationView";
import { KindName } from "../kinds/KindName";
import { useNeeds } from "./needs";
import { CONTROLS, PAGES } from "./pages";
import {
  above,
  addressOf,
  allows,
  answers,
  found,
  HOME,
  kindOf,
  type Need,
  opens,
  PLACES,
  pageOf,
  placeOf,
  resolve,
  SETTINGS,
  type Setting,
  type Spot,
} from "./places";
import { PageRow, Row } from "./Row";
import { MENU } from "./store";
import { onPhone, type Turn, useTurn } from "./turn";
import "./settings.css";
// strings of the settings: a small bundle of the lazy settings chunk
import "./i18n/load";

/** Where the new page comes from: the page of a row — from the right, the way back — from the left, another place —
 * from below. */
type Way = "beside" | "deeper" | "back";
/** focus — what takes the focus in the new place; none — it stays where it is (the menu). as — the address the open
 * page was opened by, when it goes on under another one: it is not drawn anew. */
type At = { spot: Spot; way?: Way; focus?: string; as?: string };

const depth = (spot: Spot) => (spot.page ? spot.page.split("/").length : 0);

export function SettingsView({
  initial = MENU,
  turn: given,
  takesFocus,
}: {
  initial?: string;
  turn?: Turn;
  /** the window: the focus goes to the search, or to the heading of the place asked for */
  takesFocus?: boolean;
}) {
  const { t } = useTranslation();
  const { met, known } = useNeeds();
  const own = useTurn(initial);
  const turn = given ?? own;
  const [at, setAt] = useState<At>(() => ({ spot: resolve(initial) }));
  const [query, setQuery] = useState("");
  const [acts, setActs] = useState<HTMLElement | null>(null);
  const title = useId();
  const field = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // a place closed to the person leads to «Профиль»; while the session is on its way the place waits for it
  const open = opens(met, at.spot);
  const spot = open || !known ? at.spot : HOME;
  const address = addressOf(spot);
  const drawn = at.as ?? address;
  const place = placeOf(spot.section);
  const page = pageOf(spot);
  const Page = PAGES[spot.section];
  const kind = kindOf(spot.page);
  const finding = query.trim() !== "";
  // while the migration is open its own heading «Переезд из …» heads the page; «Кристаллы» stays for the screen reader
  const migrating = useMigrationOpen() && spot.section === "storage";

  const go = (next: Spot, focus?: string) => {
    const step = next.section === spot.section && !finding ? depth(next) - depth(spot) : 0;
    setAt({ spot: next, way: step > 0 ? "deeper" : step < 0 ? "back" : "beside", focus });
    setQuery("");
    turn.show(false);
  };
  const back = () => go(above(spot), `[data-to="${address}"]`);
  // a new place starts at its top; one asked for by its row (the version) is scrolled to the row by its page
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the shown place changes
  useLayoutEffect(() => {
    if (body.current && (finding || !spot.anchor)) body.current.scrollTop = 0;
  }, [drawn, finding]);
  useEffect(() => {
    if (!at.focus) return;
    const into = body.current?.querySelector<HTMLElement>(at.focus) ?? body.current?.querySelector("h2");
    into?.focus({ preventScroll: !!at.spot.anchor });
  }, [at]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the list comes back, not with every new place
  useEffect(() => {
    if (turn.back) menu.current?.querySelector<HTMLElement>(`[data-sec="${spot.section}"]`)?.focus();
  }, [turn.back]);
  useEffect(() => {
    if (!takesFocus) return;
    if (initial !== MENU) body.current?.querySelector("h2")?.focus({ preventScroll: true });
    // a phone would open its keyboard over the list
    else if (!onPhone()) field.current?.focus();
  }, [takesFocus, initial]);

  return (
    <div
      className="setview"
      data-menu={turn.menu || undefined}
      data-back={turn.back || undefined}
      data-find={finding || undefined}
    >
      <nav className="setview__nav" aria-label={t("settings.sections")}>
        <input
          ref={field}
          className="fld"
          type="search"
          aria-label={t("settings.search")}
          // the full words are the name; the column is too narrow for them as a placeholder
          placeholder={t("settings.search_short")}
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
        <div className="setview__menu" ref={menu}>
          <SelectionPill className="setview__mark" selected={finding ? null : spot.section} />
          <ul>
            {PLACES.filter((x) => allows(met, x.needs)).map((x) => (
              <li key={x.id}>
                <button
                  type="button"
                  className="setview__sec"
                  data-sec={x.id}
                  data-pill-key={x.id}
                  aria-current={!finding && x.id === spot.section ? "page" : undefined}
                  onClick={() => go({ section: x.id }, onPhone() ? "h2" : undefined)}
                >
                  <Icon name={x.icon} />
                  <span>{t(x.title)}</span>
                  <Icon name="chev" size={13} className="setview__chev" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      </nav>
      <div className="setview__body" ref={body}>
        {finding ? (
          <Found query={query} met={met} onOpen={(next) => go(next, next.page ? ".setpage__back" : "h2")} />
        ) : (
          <section
            key={drawn}
            className="settings__group setview__page"
            data-way={at.way}
            aria-labelledby={title}
          >
            {page && (
              <button type="button" className="setpage__back" onClick={back}>
                <Icon name="back" size={14} />
                {t(pageOf(above(spot))?.title ?? place.title)}
              </button>
            )}
            {kind && <span ref={setActs} className="setpage__acts" />}
            {/* the page of a kind draws its name itself, as a title one writes in */}
            <h2 id={title} tabIndex={-1} className={migrating || kind ? "sr-only" : undefined}>
              {kind ? <KindName code={kind} /> : t(page?.title ?? place.title)}
            </h2>
            {page?.id === "kinds" && <span ref={setActs} className="setpage__acts" />}
            {open || known ? (
              <Page
                page={spot.page}
                anchor={spot.anchor}
                go={(id, focus = ".setpage__back") => go({ section: spot.section, page: id }, focus)}
                back={back}
                become={(id) => setAt({ spot: { section: spot.section, page: id }, way: at.way, as: drawn })}
                acts={acts}
              />
            ) : (
              <RegionState state="loading" />
            )}
          </section>
        )}
      </div>
    </div>
  );
}

/** What the search has found: every setting by its new place, a short control right here. */
function Found({
  query,
  met,
  onOpen,
}: {
  query: string;
  met: ReadonlySet<Need>;
  onOpen: (spot: Spot) => void;
}) {
  const { t } = useTranslation();
  const path = (x: Setting) => {
    const to = resolve(x.at);
    return [placeOf(to.section).title, pageOf(to)?.title, x.label]
      .flatMap((key) => (key ? [t(key)] : []))
      .join(" › ");
  };
  const rows = SETTINGS.filter((x) => found(met, x))
    .map((x) => ({ ...x, path: path(x) }))
    .filter((x) => answers(query, `${x.path} ${x.words ?? ""}`));
  return (
    <section className="settings__group" aria-label={t("settings.search")}>
      {!rows.length && (
        <p className="muted" role="status">
          {t("settings.nothing")}
        </p>
      )}
      <div className="setgroup__rows">
        {rows.map((x) => {
          const Control = CONTROLS[x.id];
          return Control ? (
            <Row key={x.id} label={x.path}>
              <Control />
            </Row>
          ) : (
            <PageRow key={x.id} label={x.path} onOpen={() => onOpen(resolve(x.at))} />
          );
        })}
      </div>
    </section>
  );
}
