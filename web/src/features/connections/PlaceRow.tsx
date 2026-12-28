// One row of «Приложения»: a program, a site or a key, and a WSL distribution nobody has looked into. What it says is
// in view.ts, what its button and «…» do — in deeds.ts.
import { Button, Dropdown, Label } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { formatTime } from "../../ui/format";
import { Tip } from "../../ui/IconButton";
import type { InfoTone } from "../../ui/InfoTip";
import { Icon } from "../../ui/icons";
import { useSeen } from "../rights/useSeen";
import { Item } from "../settings/Row";
import { useApps } from "./apps";
import type { Place } from "./connections";
import { AppMark } from "./Mark";
import { dayWord, type Entry, fullName, holders, isProgramPlace, nameOf, viewOf } from "./view";

interface Line {
  id: string;
  word: string;
  bad?: boolean;
  run: () => void;
}

/** «…» of a row. */
export function Menu({ name, lines }: { name: string; lines: Line[] }) {
  const { t } = useTranslation();
  return (
    <Dropdown>
      <Tip text={t("record.more")}>
        <Button isIconOnly size="sm" variant="ghost" aria-label={t("apps.more", { name })}>
          <Icon name="more" />
        </Button>
      </Tip>
      <Dropdown.Popover>
        <Dropdown.Menu onAction={(id) => lines.find((x) => x.id === id)?.run()}>
          {lines.map(({ id, word, bad }) => (
            <Dropdown.Item key={id} id={id} textValue={word} variant={bad ? "danger" : undefined}>
              <Label>{word}</Label>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

/** The button of a row; busy — a wheel beside its words, and it takes no press. */
export function Do({
  word,
  of,
  main,
  busy,
  onPress,
}: {
  word: string;
  /** what it is about, for a reader: one word stands in many rows */
  of: string;
  main?: boolean;
  busy?: boolean;
  onPress?: () => void;
}) {
  return (
    <Button
      variant={main ? "primary" : "outline"}
      aria-label={`${word}, ${of}`}
      isPending={busy}
      onPress={onPress}
    >
      <span>{word}</span>
      {busy && <span className="setwheel" aria-hidden="true" />}
    </Button>
  );
}

/** The state with a wheel after it. */
export const Works = ({ children }: { children?: string }) => (
  <span className="apps__work">
    <span>{children}</span>
    <span className="setwheel" aria-hidden="true" />
  </span>
);

/** Where it is, after the name. */
function Where({ place: p }: { place: Place }) {
  const { t } = useTranslation();
  if (isProgramPlace(p)) return p.where && <span className="apps__os">{p.where}</span>;
  if (p.kind === "site") return null;
  return <span className="apps__os apps__os--at">{t(p.outside ? "apps.at.net" : "apps.at.here")}</span>;
}

/** «Подключено · только читает · вчера»: a right is named only where it is not the usual one. */
function Connected({ place: p, word }: { place: Place; word?: string }) {
  const { i18n } = useTranslation();
  const seen = useSeen();
  // two accesses of one site are told apart in «…»; here a right stands when both have it
  const [first, ...more] = holders(p).map((who) => seen(who)?.join(" · ") ?? "");
  const rights = more.every((x) => x === first) && first;
  return (
    <>
      <span className="apps__ok">{word}</span>
      {rights && ` · ${rights}`}
      {p.last_seen && (
        <span className={rights ? "apps__when" : undefined}>
          {` · ${dayWord(p.last_seen, i18n.language)}`}
        </span>
      )}
    </>
  );
}

/** inside — under the name of its family: without a mark. */
export function PlaceRow({ place: p, inside }: { place: Place; inside?: boolean }) {
  const { t, i18n } = useTranslation();
  const { around, grants, deeds } = useApps();
  const view = viewOf(t, p, around);
  const { button } = view;
  const name = fullName(t, p);

  /** One access — one line; of several each by the day it was given, and those of one day by the hour too. */
  const crystals = (): Line[] => {
    const word = t("apps.do.crystals");
    if (p.grants.length < 2) return [{ id: "crystals", word, run: () => deeds.run(p, "crystals") }];
    const given = p.grants.flatMap((id) => grants?.find((g) => g.id === id) ?? []);
    const days = given.map((g) => dayWord(g.created_at, i18n.language));
    return given.map((g, i) => {
      const alone = days.filter((x) => x === days[i]).length === 1;
      const day = `${days[i]}${alone ? "" : `, ${formatTime(g.created_at, i18n.language)}`}`;
      const run = () => deeds.run(p, "crystals", { id: g.id, day });
      return { id: `crystals ${g.id}`, word: t("apps.do.crystals_of", { day }), run };
    });
  };
  const lines = view.menu.flatMap((entry: Entry): Line[] => {
    if (entry === "crystals") return crystals();
    return [{ id: entry, word: t(`apps.do.${entry}`), bad: entry === "off", run: () => deeds.run(p, entry) }];
  });

  const mark =
    p.kind === "sign_in" && p.where ? { host: p.where } : { program: p.program, name: nameOf(t, p) };
  return (
    <Item
      place={p.id}
      mark={!inside && <AppMark {...mark} />}
      name={nameOf(t, p)}
      note={<Where place={p} />}
      info={view.info}
      tone={view.tone}
      state={
        view.ok ? (
          <Connected place={p} word={view.state} />
        ) : view.works ? (
          <Works>{view.state}</Works>
        ) : (
          view.state
        )
      }
      fault={view.fault}
      why={view.why}
      action={
        button && (
          <Do word={button.word} of={name} busy={button.busy} onPress={() => deeds.press(p, button.deed)} />
        )
      }
      menu={lines.length > 0 && <Menu name={name} lines={lines} />}
    />
  );
}

/** «lab · WSL»: it sleeps, or no program was found in it. */
export function DistroRow({ place: p }: { place: Place }) {
  const { t } = useTranslation();
  const { around, deeds } = useApps();
  const { work, shut } = around.visit;
  const why = shut.get(p.id);
  const hint: { info: string; tone?: InfoTone } = why
    ? { info: t(`apps.why.${why}`), tone: "warning" }
    : { info: t(p.reason === "nothing_found" ? "apps.hint.nothing" : "apps.hint.asleep") };
  const busy = work.has(p.id) || p.reason === "looking";
  return (
    <Item
      place={p.id}
      mark={<Icon name="device" />}
      name={p.name}
      note={<span className="apps__os">WSL</span>}
      {...hint}
      action={
        <Do word={t("apps.do.check")} of={p.name} busy={busy} onPress={() => void deeds.look(p.id)} />
      }
    />
  );
}
