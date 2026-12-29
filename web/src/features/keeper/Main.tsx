// «Каталист»: who answers, by which model and which account, and the ways to his pages. Over them one line, only when
// there is something to say, with at most one button: when all is well he only stands before the title of the page.
import { Button } from "@heroui/react";
import type { TFunction } from "i18next";
import { type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { InfoTip, Sign } from "../../ui/InfoTip";
import { Leaving } from "../../ui/Leaving";
import { RegionState } from "../../ui/RegionState";
import { Select } from "../../ui/Select";
import { keeperOf, profileOf, useConnections } from "../chat/api";
import { askPanel, ownerKey, retryQuestion } from "../chat/results";
import { reasonBase, useMaintenance } from "../maintenance/api";
import { CATALYST, useRights } from "../rights/rights";
import type { PageProps } from "../settings/places";
import { Gray, Group, PageRow, Row, Waiting } from "../settings/Row";
import { settingsWindow } from "../settings/store";
import { intoView } from "../settings/turn";
import { type UsageWindow, useUsage } from "../statusbar/limits";
import { wantsAccount } from "../talk/states";
import { Confirm } from "../team/Confirm";
import { remark } from "../write/submitQueue";
import {
  type Provider,
  programOf,
  providerOf,
  usable,
  useAccounts,
  useAgent,
  useModels,
  useProviders,
} from "./api";
import { AwayWords, useAway } from "./away";
import { useDeed } from "./deed";
import { KeyWindow } from "./KeyWindow";
import { useMemory } from "./kept";
import { OwnWindow } from "./OwnWindow";
import { isOwn, shortOf, useOwn } from "./own";
import { weekText } from "./spent";
import { lengthOf, useSpending, useSpent, useTeam } from "./state";
import { helpersOf, works } from "./team";
import { bare, reasonText, resetText } from "./words";
import "../rights/i18n/load";
import "./catalyst.css";

/** The page that says how to install it. */
const SETUP: Record<string, string> = {
  claude: "https://code.claude.com/docs/en/setup",
  openai: "https://developers.openai.com/codex/cli",
  opencode: "https://opencode.ai/docs/",
};

/** Entries of the lists that are no choice. */
const OTHER = "other";
const NEW = "new";
const ADD = "add";
const DROP = "drop";

/** The refusals of a program that have words among the reasons of the background work. A 401 of the service itself
 * is about the sign-in to amemo. */
const PROGRAM_CODES = ["auth_required", "executor_missing", "models_unavailable", "model_unresolved"];
const codeOf = (e: unknown) => (e instanceof ApiError && e.status !== 401 && e.code) || "";
/** The program is signed out: that is one state, wherever it was found out. */
const signedOut = (e: unknown) =>
  ["auth_required", "agent_signed_out", "agent_key_ignored"].includes(codeOf(e));

/** Why the model was not taken: the reason in words, what the program said and its exit code. */
function whyNot(t: TFunction, e: unknown): string {
  const code = codeOf(e);
  const { client_output: said, exit_code: exit } = e instanceof ApiError ? e.extra : {};
  const cause = PROGRAM_CODES.includes(code)
    ? t(`maintenance.reason.${code}`)
    : e instanceof ApiError && code.startsWith("agent_")
      ? e.title
      : errorText(e, t("region.offline"));
  return [
    cause,
    typeof said === "string" && said,
    typeof exit === "number" && t("keeper.exit_code", { code: exit }),
  ]
    .filter(Boolean)
    .join("\n");
}

const isFull = (w: UsageWindow) => w.kind !== "model" && w.percent >= 100;

type Said = {
  /** for the look and for the tests */
  is: "missing" | "installing" | "signin" | "signing" | "checking" | "limit" | "failed" | "fault" | "idle";
  words: ReactNode;
  tone?: "bad" | "warn";
  why?: string;
  busy?: boolean;
  act?: { word: string; run: () => void; plain?: boolean; pending?: boolean };
};

function Line({ said: { is, words, tone, why, busy, act } }: { said: Said }) {
  return (
    <div className="settings__row catalyst__me" data-long data-state={is} data-tone={tone}>
      <div className="settings__label" role="status">
        {why ? (
          <InfoTip tone={tone === "bad" ? "error" : "warning"}>{why}</InfoTip>
        ) : (
          tone && <Sign tone={tone === "bad" ? "error" : "warning"} />
        )}
        {busy ? <Waiting>{words}</Waiting> : <span>{words}</span>}
      </div>
      {act && (
        <span className="settings__ctl">
          <Button
            size="sm"
            variant={act.plain ? "outline" : "primary"}
            isPending={act.pending}
            onPress={act.run}
          >
            {act.word}
          </Button>
        </span>
      )}
    </div>
  );
}

export function Main({ go, anchor }: Pick<PageProps, "go" | "anchor">) {
  const { t, i18n } = useTranslation();
  const { query, owner, session } = useConnections();
  const listed = useProviders(owner);
  const providers = listed.data?.providers;
  const { query: spending, save: spend } = useSpending();
  const { slots } = useUsage();
  const save = useAgent("linker");
  const { choose, remove } = useAccounts();
  const own = useOwn();
  const { data: status } = useMaintenance();
  const { faultOf, run } = useDeed();
  const [picked, setPicked] = useState<string>();
  const [asks, setAsks] = useState<"key" | "drop" | "own">();
  /** The account was put right after the refusal: what is left is to ask once more. */
  const [mended, setMended] = useState(false);
  const modelRow = useRef<HTMLDivElement>(null);
  const [above, setAbove] = useState(false);

  const agent = query.data?.agents.find((a) => a.slot === "linker");
  const keeper = keeperOf(query.data);
  const his = keeper && providerOf(providers, keeper.client);
  const foreign = !!keeper && !!providers && !his;
  const provider =
    providers?.find((p) => p.id === picked) ??
    (foreign ? undefined : (his ?? providers?.find((p) => p.id === "claude") ?? providers?.[0]));
  const offered = useModels(provider);
  const models = offered.data?.models ?? [];
  const active = provider?.accounts.find((a) => a.active);
  const key = active?.kind === "api_key" ? active : undefined;
  const mine = !!provider && provider === his;
  /** Who works in the background: while an own model answers that is still a provider. */
  const worker = status?.executors.linker;
  const behind = providerOf(providers, worker?.client ?? "");
  /** The environment of the service keeps the provider; an own model stands beside it. */
  const managed = agent?.source === "env" || worker?.source === "env";
  /** A provider begins with its first model, but the one that has worked in the background comes back as it is. */
  const start = (to: Provider) =>
    isOwn(keeper) && worker && to.id === behind?.id
      ? { provider: to, model: worker.model, effort: worker.effort, kept: managed }
      : { provider: to };

  /** An account came into use: he answers by it, also when another provider answered before. */
  const taken = (now: Provider | undefined) => {
    setMended(true);
    if (signedOut(save.error)) save.reset();
    if (!now || mine || !usable(now)) return;
    save.mutate(start(now));
    if (!keeper) return;
    // The same mutation scope puts Undo after the switch, even when it is still being checked.
    return async () => {
      await save.mutateAsync(keeper);
      setPicked(undefined);
      setMended(mended);
    };
  };
  const elsewhere = useAway(provider, taken);
  const { away } = elsewhere;

  if (!query.data || (owner && !providers)) {
    const error = query.error ?? listed.error;
    if (error)
      return (
        <RegionState
          state="error"
          message={errorText(error, t("region.offline"))}
          retry={() => {
            void query.refetch();
            void listed.refetch();
          }}
        />
      );
  }
  const waits = !query.data || !providers;

  /** The window goes on from the model that is saved, so that none is replaced unseen. */
  const change = () =>
    void run("who", async () => {
      if (!own.query.data) await own.query.refetch({ throwOnError: true });
      setAsks("own");
    });
  const settle = () => {
    save.reset();
    elsewhere.leave();
    setPicked(undefined);
  };
  const choice = (id: string) => {
    if (id === NEW) return change();
    settle();
    if (id === OTHER) {
      const { saved } = own;
      if (saved && !foreign) void run("who", () => own.take(saved.name));
      return;
    }
    setPicked(id);
    const next = providers?.find((p) => p.id === id);
    if (next && next !== his && usable(next)) save.mutate(start(next));
  };
  const model = (id: string) => {
    if (!provider) return;
    const levels = models.find((m) => m.id === id)?.efforts;
    // the effort stays where the new model has it too
    const effort = mine && keeper?.effort && levels?.includes(keeper.effort) ? keeper.effort : null;
    save.mutate({ provider, model: id, effort });
  };
  const account = (id: string) => {
    if (id === DROP) return setAsks("drop");
    if (!provider || id === active?.id) return;
    // another way than the sign-in that is waited for
    elsewhere.leave();
    if (id === ADD) return setAsks("key");
    void run("account", async () => {
      const now = await choose.mutateAsync({ provider: provider.id, active: id });
      taken(now.providers.find((p) => p.id === provider.id));
    });
  };
  const signIn = async () => {
    if (!provider) return;
    save.reset();
    await run("line", elsewhere.signIn);
  };
  const person = ownerKey(session.data?.base, session.data?.agent);
  const again = async () => {
    const repeat = keeper && retryQuestion(person, profileOf(keeper));
    if (repeat && (await repeat()) !== false) return;
    // the page was loaded anew since: the question stands in its talk
    settingsWindow.close();
    askPanel(person, activity?.thread);
    window.dispatchEvent(new Event("amemo:dialogue-context"));
  };

  const activity = query.data?.activity;
  const reason = reasonBase(activity?.reason ?? "");
  const wrong = activity?.state === "error" || activity?.state === "background_error";
  const full = !key && slots.find((s) => s.provider === provider?.id)?.windows.find(isFull);

  const silent = (cause: string): Said => ({
    is: "fault",
    words: t("keeper.no_answer"),
    tone: "bad",
    why: [cause, t("keeper.kept")].filter(Boolean).join("\n"),
    act: { word: t("keeper.retry"), run: () => void again() },
  });
  const idle = (): Said | null =>
    !keeper || spending.data?.enabled === false
      ? {
          is: "idle",
          words: t("keeper.idle"),
          tone: "warn",
          why: faultOf("line"),
          act: {
            word: t("keeper.turn_on"),
            run: () =>
              void run("line", async () => {
                if (!keeper && provider) await save.mutateAsync(start(provider));
                if (spending.data?.enabled === false) await spend.mutateAsync({ enabled: true });
              }),
            pending: spend.isPending,
          },
        }
      : null;

  const line = ((): Said | null => {
    if (waits) return null;
    const off = idle();
    // a model of the person's own: it has no account, no limit and no program
    if (!provider) {
      if (off) return off;
      return activity?.state === "error" ? silent(t(`error.code.${reason}`, { defaultValue: "" })) : null;
    }
    const cancel = (back?: () => void) => ({
      word: t("keeper.stop"),
      plain: true,
      run: () => {
        elsewhere.leave();
        back?.();
      },
    });
    if (away?.what === "install")
      return {
        is: "installing",
        words: <AwayWords away={away} />,
        busy: true,
        act: cancel(() => setPicked(undefined)),
      };
    if (!provider.installed) {
      const page = SETUP[provider.id];
      return {
        is: "missing",
        words: t("keeper.missing_line", { name: programOf(provider) }),
        tone: "bad",
        act: page ? { word: t("keeper.download"), run: () => elsewhere.install(page) } : undefined,
      };
    }
    if (away)
      return {
        is: "signing",
        words: <AwayWords away={away} />,
        busy: true,
        act: cancel(),
      };
    if (save.isPending || choose.isPending)
      return { is: "checking", words: t("keeper.checking"), busy: true };
    const refused = wrong && mine && !mended && wantsAccount(reason);
    if (!usable(provider) || signedOut(save.error) || (refused && !key)) {
      const note = provider.account.note;
      return {
        is: "signin",
        words: t("keeper.signed_out"),
        tone: "bad",
        why: faultOf("line") ?? (note && t(`keeper.note.${note}`)),
        act: { word: t("keeper.sign_in"), run: () => void signIn(), pending: elsewhere.opening },
      };
    }
    if (save.error) {
      const name = models.find((m) => m.id === save.variables?.model)?.label ?? save.variables?.model;
      return {
        is: "failed",
        words: name ? t("keeper.model_failed", { model: name }) : t("keeper.not_started"),
        tone: "bad",
        why: whyNot(t, save.error),
        act: {
          word: t("keeper.retry"),
          run: () => save.variables && save.mutate(save.variables),
        },
      };
    }
    if (refused)
      return {
        is: "fault",
        words: t("keeper.key_refused"),
        tone: "bad",
        act: { word: t("keeper.key.new"), run: () => setAsks("key") },
      };
    if (off) return off;
    if (mine && (full || (wrong && reason === "usage_limit"))) {
      const reset = full && resetText(t, i18n.language, full.resets_at);
      return {
        is: "limit",
        words: reset ? t("keeper.limit_until", { reset }) : t("keeper.limit"),
        tone: "warn",
        why: t("keeper.limit_info"),
        act: {
          word: t("keeper.other_model"),
          run: () => modelRow.current?.querySelector<HTMLElement>(".uisel button")?.click(),
        },
      };
    }
    if (mine && activity?.state === "offline")
      return {
        is: "fault",
        words: activity.reason ? reasonText(t, activity.reason) : t("keeper.not_started"),
        tone: "bad",
      };
    if (mine && activity?.state === "error") {
      const late = reason === "timeout" || reason === "agent_timeout";
      return silent(
        late
          ? t("keeper.late", { name: programOf(provider) })
          : t(`maintenance.reason.${reason}`, { defaultValue: "" }),
      );
    }
    return null;
  })();

  // A check takes the place of the line that was there, otherwise the first label.
  if (line?.is !== "checking" && above !== !!line) setAbove(!!line);
  const inline = line?.is === "checking" && !above;

  // nobody answers yet: there is no model to choose, but a key needs no sign-in
  const out = line?.is === "signin" || line?.is === "signing";
  const bareline = out || line?.is === "missing" || line?.is === "installing";
  const trying = save.isPending || save.error ? save.variables?.model : undefined;
  const chosen = trying ?? (mine ? keeper?.model : undefined);
  const known = models.some((m) => m.id === chosen);
  // the model of his own that answers, or the saved one that may answer again
  const other = foreign ? keeper?.model : own.saved?.name;
  const paid = provider ?? behind;
  const byKey = paid?.accounts.some((a) => a.active && a.kind === "api_key");
  return (
    <>
      {line && !inline && <Line said={line} />}
      <Group>
        <Row
          ref={anchor === "own" ? intoView : undefined}
          label={
            inline ? (
              <span className="catalyst__me" data-state="checking">
                <Waiting>{line.words}</Waiting>
              </span>
            ) : (
              t("keeper.who")
            )
          }
          info={managed && t("keeper.locked")}
          fault={faultOf("who")}
        >
          {!providers || waits ? (
            <Gray of="line" />
          ) : (
            <Select
              label={t("keeper.who")}
              line
              value={provider?.id ?? OTHER}
              disabled={managed && !own.open}
              onChange={choice}
            >
              {providers.map((p) => (
                <option
                  key={p.id}
                  value={p.id}
                  disabled={managed && p !== (his ?? behind)}
                  data-note={p.installed ? undefined : t("keeper.missing")}
                >
                  {p.name}
                </option>
              ))}
              {other && (
                <option value={OTHER} data-note={t("keeper.own.note")}>
                  {other}
                </option>
              )}
              {own.open && <option value={NEW}>{t("keeper.own.new")}</option>}
            </Select>
          )}
        </Row>
        {(waits || (provider && !bareline && (keeper || trying))) && (
          <Row
            ref={modelRow}
            label={t("keeper.model")}
            fault={offered.error && bare(whyNot(t, offered.error))}
          >
            {waits || !chosen ? (
              <Gray of="line" />
            ) : (
              <Select label={t("keeper.model")} line value={chosen} disabled={managed} onChange={model}>
                {!known && <option value={chosen}>{chosen}</option>}
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </Select>
            )}
          </Row>
        )}
        {(waits || (provider && (!bareline || (out && provider.api_keys)))) && (
          <Row
            ref={anchor === "accounts" ? intoView : undefined}
            label={t("keeper.account")}
            fault={faultOf("account")}
          >
            {waits || !provider ? (
              <Gray of="line" />
            ) : (
              <Select label={t("keeper.account")} line value={active?.id ?? ""} onChange={account}>
                {provider.accounts.map((a) => (
                  <option
                    key={a.id}
                    value={a.id}
                    data-note={
                      a.kind === "api_key" ? t("keeper.by_key", { hint: a.hint }) : t("keeper.by_sign")
                    }
                  >
                    {a.kind === "api_key"
                      ? a.label
                      : provider.account.label || t("keeper.sign_of", { program: programOf(provider) })}
                  </option>
                ))}
                {provider.api_keys && <option value={ADD}>{t("keeper.key.add")}</option>}
                {key && (
                  <option value={DROP} data-tone="bad">
                    {t("keeper.key.drop")}
                  </option>
                )}
              </Select>
            )}
          </Row>
        )}
        {foreign && !provider && own.open && (
          <Row
            label={t("keeper.own.address")}
            value={own.saved && shortOf(own.saved.address)}
            fault={own.query.error && bare(errorText(own.query.error, t("region.offline")))}
          >
            {own.query.isPending ? (
              <Gray />
            ) : (
              <Button size="sm" variant="outline" onPress={change}>
                {t("keeper.own.change")}
              </Button>
            )}
          </Row>
        )}
      </Group>
      <Ways go={go} provider={byKey ? undefined : paid?.id} />
      <Leaving>
        {asks === "key" && provider ? (
          <KeyWindow
            provider={provider}
            onClose={() => setAsks(undefined)}
            onAdded={(all) => taken(all.find((p) => p.id === provider.id))}
          />
        ) : asks === "drop" && provider && key ? (
          <Confirm
            title={t("keeper.key.drop_ask", { name: key.label ?? "" })}
            text={t("keeper.key.drop_text")}
            action={t("keeper.delete")}
            onClose={() => setAsks(undefined)}
            run={async () => {
              await remove.mutateAsync({ provider: provider.id, account: key.id });
              setMended(true);
              remark(t("keeper.key.dropped"));
            }}
          />
        ) : asks === "own" ? (
          <OwnWindow
            saved={own.saved}
            was={keeper}
            worker={behind?.name}
            onClose={() => setAsks(undefined)}
            onSaved={settle}
          />
        ) : null}
      </Leaving>
    </>
  );
}

/** The ways to his pages, each with what stands there now; what is still read is not said. */
function Ways({ go, provider }: Pick<PageProps, "go"> & { provider?: string }) {
  const { t, i18n } = useTranslation();
  const { data: team } = useTeam().query;
  const { data: status } = useMaintenance();
  const { lists } = useMemory();
  const { data: spent } = useSpent().query;
  const { rights } = useRights(CATALYST);
  const length = lengthOf(team);
  const crystals = rights?.crystals ?? [];
  const seen = crystals.filter((c) => c.effective !== "deny").length;
  const helpers = helpersOf(team?.roles ?? []);
  const busy = helpers.filter((r) => works(r, status?.catalyst_verifies ?? true)).length;
  const ways: [page: string, name: string, value: ReactNode][] = [
    ["answers", t("settings.keeper.answers"), length && t(`keeper.length_${length}`)],
    [
      "background",
      t("settings.keeper.background"),
      status && t(status.enabled ? `keeper.background.when_${status.when}` : "keeper.off"),
    ],
    ["memory", t("settings.keeper.memory"), lists && (lists.notes.length || t("keeper.nothing"))],
    ["usage", t("settings.keeper.usage"), weekText(t, i18n.language, spent, provider)],
    [
      "crystals",
      t("settings.s_storage"),
      rights &&
        t(seen === crystals.length && seen > 1 ? "rights.all" : "rights.some", {
          seen,
          total: crystals.length,
        }),
    ],
    [
      "team",
      t("settings.keeper.team"),
      team && (busy === helpers.length ? busy : t("keeper.some", { n: busy, total: helpers.length })),
    ],
  ];
  return (
    <Group>
      {ways.map(([page, name, value]) => (
        <PageRow key={page} label={name} value={value} to={`keeper/${page}`} onOpen={() => go(page)} />
      ))}
    </Group>
  );
}
