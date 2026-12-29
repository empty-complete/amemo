// «Работа в фоне»: whether and when Catalyst works by himself, what he does now or did last, and what else he does
// besides finding links.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, type Ref, useState } from "react";
import { useTranslation } from "react-i18next";
import { q } from "../../api/queries";
import { dayText } from "../../ui/format";
import { Leaving } from "../../ui/Leaving";
import { Select } from "../../ui/Select";
import { useConnections } from "../chat/api";
import {
  heldOf,
  MAINTENANCE_KEY,
  type MaintenanceChange,
  type MaintenanceExecutor,
  type MaintenanceStatus,
  reasonBase,
  useMaintenance,
  useMaintenanceActions,
  usePassRequested,
} from "../maintenance/api";
import type { PageProps } from "../settings/places";
import { Gray, Group, PageRow, Row, Waiting } from "../settings/Row";
import { useUsage } from "../statusbar/limits";
import { wantsAccount } from "../talk/states";
import { Confirm } from "../team/Confirm";
import { type Provider, programOf, providerOf, usable, useAgent, useModelsOf } from "./api";
import { AwayWords, useAway } from "./away";
import { useDeed } from "./deed";
import { isOwn } from "./own";
import { comeIntoView, Failed, OneOf, Toggle } from "./parts";
import { type Power, useKeeper } from "./power";
import { type Pass, usePasses } from "./state";
import { momentText, outcome, reasonText, untilDay } from "./words";
import "./catalyst.css";

const WHEN = ["now", "day", "week", "button"] as const;
/** Why the found links wait: the fault is of the second model, not of the work. */
const OF_CHECKER = ["same_model", "model_unattested", "reviewer_unavailable"];
/** The clients that say which model has worked; without that a check by the second model does not count (OBSERVABLE of
 * the service), and every link he finds would wait for it. */
const CONFIRMED = ["claude-code", "codex-api"];

/** Two short things in one value: beside each other, on a phone under each other. */
const Two = ({ first, second }: { first: string; second?: string | false }) => (
  <span className="catalyst__two">
    <span>{first}</span>
    {second && <span>{second}</span>}
  </span>
);

/** Since when the work stands: the first of the last runs that all wanted an account. */
function standsSince(passes: Pass[] = []) {
  let at: string | undefined;
  for (const pass of passes) {
    if (pass.result !== "failed" || !wantsAccount(reasonBase(pass.reason ?? ""))) break;
    at = pass.finished_at;
  }
  return at;
}

export function Background({ go, back }: Pick<PageProps, "go" | "back">) {
  const { t } = useTranslation();
  const { keeper, listed: accounts, save: mover, power } = useKeeper(true);
  const listed = accounts.data;
  const status = useMaintenance(usePassRequested() !== null);
  const actions = useMaintenanceActions();
  const checker = useAgent("reviewer");
  const { faultOf, run } = useDeed();
  const [came, setCame] = useState(false);
  if (!status.data && status.error) return <Failed error={status.error} again={status.refetch} />;

  const { change } = actions;
  // while a change is on its way its new value stands
  const s = status.data && { ...status.data, ...(change.isPending ? change.variables : undefined) };
  const off = s && !s.enabled;
  const worker = providerOf(listed?.providers, s?.executors.linker.client ?? "");
  const rest = (listed?.providers ?? []).filter((p) => usable(p) && p !== worker);
  const sure = CONFIRMED.includes(s?.executors.linker.client ?? "");
  const others = sure ? rest.filter((p) => CONFIRMED.includes(p.client)) : [];
  const reason = s?.publication.reason ?? "";
  const waits = s?.independent_review && !off && OF_CHECKER.includes(reason);
  const stuck = waits ? reasonText(t, reason) : undefined;
  // an own model only answers: then who works in the background is chosen here
  const apart = isOwn(keeper);
  const kept = s?.executors.linker.source === "env";
  const next = mover.isPending && "provider" in mover.variables ? mover.variables.provider : worker;
  const works = next?.id ?? "";
  const hands = (listed?.providers ?? []).filter((p) => usable(p) || p === worker);
  const nobody: [string, string][] = works ? [] : [["", t("keeper.background.who_none")]];
  const move = (id: string) => {
    const provider = hands.find((p) => p.id === id);
    if (provider && id !== works) void run("who", () => mover.mutateAsync({ provider, background: true }));
  };
  const set = (at: string, body: MaintenanceChange) => void run(at, () => change.mutateAsync(body));
  const second = async (on: boolean) => {
    const now = await change.mutateAsync({ independent_review: on });
    const [first] = others;
    setCame(on);
    if (!on || !first || providerOf(others, now.executors.reviewer.client)) return;
    await checker.mutateAsync({ provider: first }).catch(async (e) => {
      // a check by nobody would hold back every link he finds
      await change.mutateAsync({ independent_review: false });
      throw e;
    });
  };
  return (
    <>
      <Group>
        <Toggle
          label={t("keeper.background.on")}
          on={s?.enabled}
          fault={faultOf("on")}
          set={(enabled) => set("on", { enabled })}
        />
        {apart && (
          <OneOf
            label={t("keeper.background.who")}
            info={t(kept ? "keeper.locked" : "keeper.background.who_info")}
            value={s && listed && works}
            options={[...nobody, ...hands.map((p): [string, string] => [p.id, p.name])]}
            disabled={off || kept}
            fault={faultOf("who")}
            set={move}
          />
        )}
        <OneOf
          label={t("keeper.background.when")}
          info={t("keeper.background.when_info")}
          value={s?.when}
          options={WHEN.map((id) => [id, t(`keeper.background.when_${id}`)])}
          disabled={off}
          fault={faultOf("when")}
          set={(when) => set("when", { when: when as MaintenanceStatus["when"] })}
        />
        <Now status={s} worker={worker} power={power} apart={apart} back={back} />
        <PageRow
          label={t("settings.keeper.log")}
          to="keeper/background/log"
          onOpen={() => go("background/log")}
        />
      </Group>
      <Group title={t("keeper.background.besides")}>
        <Toggle
          label={t("keeper.background.compare")}
          on={s?.catalyst_verifies}
          disabled={off}
          fault={faultOf("compare")}
          set={(on) => set("compare", { catalyst_verifies: on })}
        />
        <Toggle
          label={t("keeper.background.typos")}
          on={s?.allow_clarity}
          disabled={off}
          fault={faultOf("typos")}
          set={(on) => set("typos", { allow_clarity: on })}
        />
        <Toggle
          label={t("keeper.background.merges")}
          on={s?.auto_merge}
          disabled={off}
          fault={faultOf("merges")}
          set={(on) => set("merges", { auto_merge: on })}
        />
        <Toggle
          label={t("keeper.background.tidies")}
          info={t("keeper.background.tidies_info")}
          on={s?.tidies}
          disabled={off}
          fault={faultOf("tidies")}
          set={(on) => set("tidies", { tidies: on })}
        />
        <Toggle
          label={t("keeper.background.second")}
          info={
            others.length || !listed
              ? t("keeper.background.second_info")
              : rest.length
                ? t("maintenance.reason.model_unattested")
                : t("keeper.background.second_none")
          }
          on={s && listed && s.independent_review}
          disabled={off || checker.isPending || (!others.length && !s?.independent_review)}
          fault={faultOf("second") ?? (others.length ? undefined : stuck)}
          set={(on) => void run("second", () => second(on))}
        />
        {s?.independent_review && !off && others.length > 0 && (
          <Checker
            ref={came ? comeIntoView : undefined}
            others={others}
            now={s.executors.reviewer}
            fault={faultOf("checker") ?? stuck}
            set={(provider, model) => void run("checker", () => checker.mutateAsync({ provider, model }))}
          />
        )}
      </Group>
    </>
  );
}

/** «Кто проверяет»: only whom the person has connected, never the maker that does the work itself. */
function Checker({
  ref,
  others,
  now,
  fault,
  set,
}: {
  ref?: Ref<HTMLDivElement>;
  others: Provider[];
  now: MaintenanceExecutor;
  fault?: string;
  set: (provider: Provider, model: string) => void;
}) {
  const { t } = useTranslation();
  const lists = useModelsOf(others);
  const his = providerOf(others, now.client);
  const value = his ? `${his.id}:${now.model}` : "";
  const known = lists.some(
    ({ provider, models }) => provider === his && models.some((m) => m.id === now.model),
  );
  return (
    <Row ref={ref} label={t("keeper.background.checker")} fault={fault}>
      <Select
        label={t("keeper.background.checker")}
        line
        value={value}
        onChange={(id) => {
          const cut = id.indexOf(":");
          const provider = others.find((p) => p.id === id.slice(0, cut));
          if (provider) set(provider, id.slice(cut + 1));
        }}
      >
        {!known && <option value={value}>{(his && now.model) || t("keeper.background.checker_none")}</option>}
        {lists.map(({ provider, models }) => (
          <optgroup key={provider.id} label={provider.name}>
            {models.map((m) => (
              <option key={m.id} value={`${provider.id}:${m.id}`}>
                {m.label}
              </option>
            ))}
          </optgroup>
        ))}
      </Select>
    </Row>
  );
}

/** «Последний раз», and the same row under the name «Сейчас» while something goes on or stands. */
function Now({
  status: s,
  worker,
  power,
  apart,
  back,
}: {
  status?: MaintenanceStatus;
  worker?: Provider;
  power: Power;
  apart: boolean;
  back: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const { query: connections } = useConnections();
  const { pause, run: start } = useMaintenanceActions();
  const { faultOf, run } = useDeed();
  /** The rest of the week would be spent: the words of the question. */
  const [asks, setAsks] = useState<string>();
  /** Signed in since the refusal: the next run will show. */
  const [mended, setMended] = useState(false);
  const asked = usePassRequested() !== null;
  const running = s?.state === "running" && !s.paused;
  const progress = useQuery({ ...q.maintenanceProgress(), enabled: running }).data;
  const passes = usePasses(s?.last_run?.finished_at);
  const { slots } = useUsage();
  const { away, signIn, leave, opening } = useAway(worker, () => {
    setMended(true);
    void qc.invalidateQueries({ queryKey: MAINTENANCE_KEY });
  });
  const fault = faultOf("now");
  const begin = () => run("now", () => start.mutateAsync());
  const button = (word: string, press: () => unknown, pending?: boolean) => (
    <Button size="sm" variant="outline" isPending={pending} onPress={() => void press()}>
      {word}
    </Button>
  );
  const runButton = (press: () => unknown = begin) =>
    button(t("keeper.background.run"), press, start.isPending || asked);

  const { linker } = s?.executors ?? {};
  const { state, reason } = connections.data?.activity ?? {};
  const off = power.state === "off" || (power.state === "none" && power.switchedOff);
  // An own model can answer alone. The row above already offers the choice of a background worker.
  const unassigned = power.state === "on" && linker?.reason === "agent_not_connected";
  const missing = linker?.reason === "executor_missing";
  const assigned = !unassigned && !missing;
  const refusals = [linker?.reason, state === "background_error" ? reason : null];
  const out =
    !mended &&
    ((power.state === "none" && (!worker || worker.installed)) ||
      refusals.some((code) => wantsAccount(reasonBase(code ?? ""))) ||
      (!!worker?.installed && !usable(worker)));
  const held = heldOf(s);

  const now = (): Said => {
    if (!s) return {};
    if (off)
      return {
        now: true,
        value: t("keeper.idle"),
        act: button(t("keeper.turn_on"), () => run("now", power.turnOn), power.pending),
      };
    if (running) {
      const role = s.runs.find((r) => r.state === "running")?.role ?? "running";
      const { total, seen: n } = (progress?.running && progress) || {};
      const words = t(`keeper.background.${role}`);
      return {
        now: true,
        value: <Two first={words} second={!!total && t("keeper.some", { n, total })} />,
        act: button(
          t("keeper.background.pause"),
          () => run("now", () => pause.mutateAsync()),
          pause.isPending,
        ),
      };
    }
    if (away)
      return {
        now: true,
        value: (
          <Waiting>
            <AwayWords away={away} />
          </Waiting>
        ),
        act: button(t("keeper.stop"), leave),
      };
    if (power.state === "reading") return {};
    if (assigned && out) {
      const since = standsSince(passes.data);
      const why = [
        worker && t("keeper.background.out", { name: programOf(worker) }),
        since && t("keeper.background.since", { day: dayText(since, lang) }),
      ];
      return {
        now: true,
        fault: t("keeper.signed_out"),
        why: why.filter(Boolean).join("\n") || undefined,
        // no program was chosen yet: that is done on the page above
        act: button(t("keeper.sign_in"), () => (worker ? run("now", signIn) : back()), opening),
      };
    }
    if (assigned && (s.paused || asked))
      return {
        now: true,
        value: t(asked ? "keeper.background.asked" : "keeper.background.paused"),
        act: runButton(),
      };
    if (assigned && held) {
      const share = held.reason === "week_share";
      const day = untilDay(t, lang, held.until);
      const week = slots.find((p) => p.provider === worker?.id)?.windows.find((w) => w.kind === "week");
      const info = t(share ? "keeper.background.share_info" : "keeper.background.wait_info");
      // how much is left was not read: then only what is known is said
      const n = week && Math.max(0, 100 - week.percent);
      const left = week ? t("keeper.background.spend_text", { day, n }) : info.replace("\n", " ");
      const remaining = week && t("keeper.background.wait_week", { n });
      return {
        now: true,
        info,
        value: (
          <Two
            first={t("keeper.background.wait", { day })}
            second={share ? t("keeper.background.wait_share") : remaining}
          />
        ),
        act: runButton(() => setAsks(share ? t("keeper.background.spend_share") : left)),
      };
    }
    if (passes.isPending) return {};
    const pass = passes.data?.[0];
    // an older service, or nothing kept so long: the state itself knows the time
    const at = pass?.finished_at ?? s.last_run?.finished_at;
    const failure = assigned && !linker?.available && linker?.reason;
    return {
      fault: missing ? t("keeper.background.missing") : failure ? reasonText(t, failure) : undefined,
      value: at ? (
        <Two first={momentText(t, lang, at)} second={pass && outcome(t, pass)} />
      ) : (
        t("keeper.background.never")
      ),
      act: missing && !apart ? button(t("keeper.background.choose"), back) : assigned && runButton(),
    };
  };
  const said = now();
  return (
    <>
      <Row
        label={t(said.now ? "keeper.background.now" : "keeper.background.last")}
        info={said.info}
        tone={said.info ? "warning" : undefined}
        value={said.value}
        fault={fault ?? said.fault}
        why={fault ? undefined : said.why}
      >
        {said.act ?? <Gray />}
      </Row>
      <Leaving>
        {asks && !off && !missing && (
          <Confirm
            calm
            title={t("keeper.background.spend")}
            text={asks}
            action={t("keeper.background.run")}
            onClose={() => setAsks(undefined)}
            // what goes wrong is said at the row, which stands there also when the window is closed
            run={async () => void begin()}
          />
        )}
      </Leaving>
    </>
  );
}

/** What the row says; without act it is still read. */
type Said = {
  now?: boolean;
  info?: string;
  value?: ReactNode;
  fault?: string;
  why?: string;
  act?: ReactNode;
};
