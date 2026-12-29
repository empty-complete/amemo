// «Расходы»: how much of the limit is gone and which part of it was Catalyst's, what his work went to, and how he is
// to spend. What nobody has read is not guessed: it is said that it is not known.
import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { modelTitle } from "../../ui/format";
import { InfoTip } from "../../ui/InfoTip";
import { useConnections } from "../chat/api";
import { heldOf, useMaintenance, useMaintenanceActions } from "../maintenance/api";
import type { PageProps } from "../settings/places";
import { Fault, Gray, Group, None, PageRow, Row } from "../settings/Row";
import {
  LIMIT_WARNING,
  percent,
  usagePolling,
  useUsage,
  useUsagePolling,
  windowName,
} from "../statusbar/limits";
import { type Provider, providerOf, useProviders } from "./api";
import { useDeed } from "./deed";
import { Money } from "./Money";
import { noticeText, refusedText, useAnswers } from "./notices";
import { isOwn } from "./own";
import { Failed, OneOf, Toggle } from "./parts";
import { type Spent, useSpent } from "./state";
import { type Bar, barsOf, moneyText, partOf, partText, spentRows, sureText } from "./usage";
import { readText, resetText, tokensText, untilDay } from "./words";
import "./catalyst.css";

/** The limits are read every five minutes: an older number says when it was read. */
const OLD = 15 * 60_000;
const SHARES = [5, 10, 20, 50] as const;

export function Usage({ go }: Pick<PageProps, "go">) {
  const { query: connections, owner } = useConnections();
  const listed = useProviders(owner);
  const status = useMaintenance();
  const { query: spent } = useSpent();
  const read = [spent, status, connections, listed];
  const failed = read.find((query) => query.error && !query.data);
  if (failed)
    return (
      <Failed
        error={failed.error}
        again={() => {
          for (const query of read) if (query.error) void query.refetch();
        }}
      />
    );
  const agent = connections.data?.agents.find((a) => a.slot === "linker");
  // a model of the person's own has no limit: the one that goes on is of who works in the background
  const linker = isOwn(agent) ? status.data?.executors.linker : agent;
  // null — amemo knows of no limit of the model he works with
  const provider = linker && listed.data && (providerOf(listed.data.providers, linker.client) ?? null);
  const key = provider?.accounts.find((a) => a.active && a.kind === "api_key");
  return (
    <>
      {key ? (
        <Bill name={key.label} spent={spent.data} />
      ) : (
        <Limits provider={provider} spent={spent.data} />
      )}
      <Offer />
      <Went spent={spent.data} />
      <How go={go} byKey={!!key} spent={spent.data} provider={provider?.id} />
    </>
  );
}

/** A bar for each window the provider really has: the whole of it is what every program used, its bright end is his. */
function Limits({ provider, spent }: { provider: Provider | null | undefined; spent?: Spent }) {
  const { t, i18n } = useTranslation();
  const { query, enabled } = useUsage();
  if (provider === null) return null;
  if (!enabled)
    return (
      <Group title={t("keeper.usage.limit")}>
        <Row label={t("keeper.usage.hidden")}>
          <Button size="sm" variant="outline" onPress={() => usagePolling.set(true)}>
            {t("keeper.usage.show")}
          </Button>
        </Row>
      </Group>
    );
  const live = query.data?.providers.find((p) => p.provider === provider?.id);
  const bars = barsOf(spent, live, provider?.id);
  const title = provider ? t("keeper.usage.limit_of", { name: provider.name }) : t("keeper.usage.limit");
  if (!provider || !spent || query.isLoading || (!bars.length && live?.state === "reading"))
    return (
      <Group title={title}>
        <GrayBar name={t("statusbar.window_session")} />
        <GrayBar name={t("statusbar.window_week")} />
      </Group>
    );
  if (!bars.length)
    // of a program without a limit there is nothing to say
    return live?.state === "unsupported" ? null : (
      <Group title={title}>
        <None>{t("keeper.usage.unread")}</None>
      </Group>
    );
  const first = bars.map((b) => b.read_at ?? "").sort()[0];
  const old = !!first && Date.now() - Date.parse(first) > OLD;
  return (
    <Group
      title={title}
      info={sureText(t, bars)}
      action={old && <span className="catalyst__read">{readText(t, i18n.language, first)}</span>}
    >
      {bars.map((bar) => (
        <LimitBar key={`${bar.kind} ${bar.scope ?? ""}`} bar={bar} />
      ))}
    </Group>
  );
}

function LimitBar({ bar }: { bar: Bar }) {
  const { t, i18n } = useTranslation();
  // the name of a model alone is enough: its window is a week too
  const name = (bar.kind === "model" && bar.scope) || windowName(t, bar);
  const his = partText(t, i18n.language, bar);
  const reset = resetText(t, i18n.language, bar.resets_at);
  const used = Math.min(100, bar.percent);
  const part = Math.min(used, bar.share?.points ?? 0);
  return (
    <div
      className="catalyst__bar"
      data-level={bar.share?.level}
      data-over={bar.percent >= LIMIT_WARNING || undefined}
    >
      <meter
        className="sr-only"
        aria-label={name}
        aria-valuetext={[percent(bar.percent), his, reset].filter(Boolean).join(", ")}
        min={0}
        max={100}
        value={used}
      />
      <div className="catalyst__see" aria-hidden="true">
        <span>{name}</span>
        <span className="catalyst__track">
          <i style={{ width: `${used}%` }} />
          {part > 0 && <i style={{ width: `${part}%` }} />}
        </span>
        <b>{percent(bar.percent)}</b>
        {(his || reset) && (
          <span className="catalyst__sub">
            {his && <span data-of="his">{his}</span>}
            {reset && <span data-of="reset">{reset}</span>}
          </span>
        )}
      </div>
    </div>
  );
}

const GrayBar = ({ name }: { name: string }) => (
  <div className="catalyst__bar">
    <div className="catalyst__see" aria-hidden="true">
      <span>{name}</span>
      <span className="catalyst__track" />
      <span className="catalyst__sub">
        <Gray of="text" />
      </span>
    </div>
  </div>
);

/** With a key there is no limit but a price. */
function Bill({ name, spent }: { name: string | null; spent?: Spent }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const money = spent?.money;
  const pricesOf = money && new Date(`${money.prices_of}T12:00:00`).toLocaleDateString(lang);
  const least = (sum: string, partial: boolean) => (partial ? t("keeper.from", { tokens: sum }) : sum);
  const sums = spent?.runs
    ? [
        spent.tokens > 0 && least(tokensText(t, lang, spent.tokens), spent.partial),
        money && least(moneyText(lang, money.micros), money.partial),
      ]
    : [];
  return (
    <Group title={t("keeper.usage.days")}>
      <Row
        label={t("keeper.usage.key", { name: name || t("keeper.key.untitled") })}
        info={money && t("keeper.usage.prices", { day: pricesOf })}
        value={sums.filter(Boolean).join(" · ") || undefined}
      >
        {!spent && <Gray of="text" />}
      </Row>
    </Group>
  );
}

/** What he offers so that less is spent. An answer stays in the place of the question with the way back. */
function Offer() {
  const { t } = useTranslation();
  const { data: status } = useMaintenance();
  const { open, said, faultOf, say, back } = useAnswers();
  const row = useRef<HTMLDivElement>(null);
  const answered = said.at(-1);
  const word = answered?.word;
  // the pressed button is gone: the one in its place takes the cursor
  const stood = useRef(word);
  useEffect(() => {
    if (stood.current === word) return;
    stood.current = word;
    row.current?.querySelector<HTMLElement>(".button")?.focus();
  }, [word]);
  // the message about the new defaults is no offer, it is said in the panel
  const offered = open && open.kind !== "defaults" && status?.offers !== false ? open : null;
  const notice = answered?.notice ?? offered;
  if (!notice) return null;
  const words = noticeText(t, notice, modelTitle(status?.executors.linker.model));
  const fault = faultOf(notice.id);
  return (
    <Group>
      <div ref={row} className="settings__row" data-long>
        {word ? (
          <span className="settings__label">{word === "yes" ? words.done : refusedText(t, notice)}</span>
        ) : (
          <span className="settings__label catalyst__ask">
            <b>{words.ask}</b>
            <small>{words.why}</small>
          </span>
        )}
        <span className="settings__ctl">
          {word ? (
            <Button size="sm" variant="outline" onPress={() => void back(notice)}>
              {t(word === "yes" ? "keeper.notice.back" : "keeper.undo")}
            </Button>
          ) : (
            <>
              <Button size="sm" variant="outline" onPress={() => void say(notice, "no")}>
                {t("keeper.notice.no")}
              </Button>
              <Button size="sm" variant="outline" onPress={() => void say(notice, "yes")}>
                {t("keeper.notice.yes")}
              </Button>
            </>
          )}
        </span>
        {fault && <Fault role="alert">{fault}</Fault>}
      </div>
    </Group>
  );
}

/** «На что ушло»: a table one only reads. */
function Went({ spent }: { spent?: Spent }) {
  const { t } = useTranslation();
  if (spent && !spent.runs)
    return (
      <Group title={t("keeper.usage.spent_bare")}>
        <None>{t("keeper.usage.never")}</None>
      </Group>
    );
  const rows = spent && spentRows(spent);
  const judged = !rows || rows.some((r) => r.useful);
  return (
    <div className="setgroup">
      <table className="catalyst__table" aria-busy={!rows}>
        <thead>
          <tr>
            <th scope="col">
              <span>
                {t("keeper.usage.spent")}
                {judged && <InfoTip>{t("keeper.usage.useful_info")}</InfoTip>}
              </span>
            </th>
            <th scope="col">{t("keeper.usage.col_share")}</th>
            {judged && <th scope="col">{t("keeper.usage.col_useful")}</th>}
          </tr>
        </thead>
        <tbody>
          {rows
            ? rows.map(({ name, percent: part, useful }) => (
                <tr key={name}>
                  <td>
                    {t(`keeper.usage.of.${name}`)}
                    {useful && <small>{t("keeper.usage.useful", useful)}</small>}
                  </td>
                  <td>{part !== null && partOf(part)}</td>
                  {judged && <td>{useful && t("keeper.some", useful)}</td>}
                </tr>
              ))
            : ["a", "b", "c", "d"].map((row) => (
                <tr key={row}>
                  <td>
                    <Gray of="text" />
                  </td>
                  <td>
                    <Gray of="text" />
                  </td>
                  <td />
                </tr>
              ))}
        </tbody>
      </table>
    </div>
  );
}

function How({
  go,
  byKey,
  spent,
  provider,
}: Pick<PageProps, "go"> & { byKey: boolean; spent?: Spent; provider?: string }) {
  const { t, i18n } = useTranslation();
  const status = useMaintenance();
  const { change } = useMaintenanceActions();
  const { faultOf, run } = useDeed();
  const reads = useUsagePolling();
  // switched off here the row stays under the finger until the page is left
  const [read] = useState(reads);
  // while a change is on its way its new value stands
  const s = status.data && { ...status.data, ...(change.isPending ? change.variables : undefined) };
  const held = heldOf(s);
  const week = barsOf(spent, undefined, provider).find((b) => b.kind === "week");
  // a part nobody knows yet cannot stop him: then it is said
  const unknown = !!s?.week_share && week?.share?.level === "tokens";
  const beside = held
    ? t("keeper.usage.cap_waits", { day: untilDay(t, i18n.language, held.until) })
    : unknown
      ? t("keeper.usage.cap_unknown")
      : undefined;
  return (
    <Group title={t("keeper.usage.how")}>
      {byKey ? (
        <Money />
      ) : (
        <OneOf
          label={t("keeper.usage.cap")}
          info={t("keeper.usage.cap_info")}
          beside={beside}
          value={s && String(s.week_share ?? "")}
          options={[
            ...SHARES.map((n) => [String(n), t("keeper.usage.cap_to", { n })] as const),
            ["", t("keeper.usage.cap_none")],
          ]}
          fault={faultOf("cap")}
          set={(n) => {
            const week_share = SHARES.find((share) => String(share) === n) ?? null;
            void run("cap", () => change.mutateAsync({ week_share }));
          }}
        />
      )}
      {!byKey && (reads || read) && (
        <Toggle label={t("settings.keeper.below")} on={reads} set={(on) => usagePolling.set(on)} />
      )}
      <Toggle
        label={t("keeper.usage.advise")}
        on={s?.offers}
        fault={faultOf("offers")}
        set={(offers) => void run("offers", () => change.mutateAsync({ offers }))}
      />
      <PageRow label={t("settings.keeper.more")} to="keeper/usage/more" onOpen={() => go("usage/more")} />
    </Group>
  );
}
