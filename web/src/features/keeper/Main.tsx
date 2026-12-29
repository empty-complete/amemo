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
  const { faultOf, run } = useDeed();
  const [picked, setPicked] = useState<string>();
  const [asks, setAsks] = useState<"key" | "drop">();
  /** The account was put right after the refusal: what is left is to ask once more. */
  const [mended, setMended] = useState(false);
  const modelRow = useRef<HTMLDivElement>(null);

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

  /** An account came into use: he answers by it, also when another provider answered before. */
  const taken = (now: Provider | undefined) => {
    setMended(true);
    if (signedOut(save.error)) save.reset();
    if (!now || mine || !usable(now)) return;
    save.mutate({ provider: now });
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

  const choice = (id: string) => {
    save.reset();
    elsewhere.leave();
    setPicked(id === OTHER ? undefined : id);
    const next = providers?.find((p) => p.id === id);
    if (next && next !== his && usable(next)) save.mutate({ provider: next });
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
    if (!mine && usable(provider) && !signedOut(save.error)) return save.mutate({ provider });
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

  const line = ((): Said | null => {
    if (waits || !provider) return null;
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
    if (!usable(provider) || !keeper || signedOut(save.error) || (refused && !key)) {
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
    if (refused) return { is: "fault", words: t("keeper.key_refused"), tone: "bad" };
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
      const cause = late
        ? t("keeper.late", { name: programOf(provider) })
        : t(`maintenance.reason.${reason}`, { defaultValue: "" });
      return {
        is: "fault",
        words: t("keeper.no_answer"),
        tone: "bad",
        why: [cause, t("keeper.kept")].filter(Boolean).join("\n"),
        act: { word: t("keeper.retry"), run: () => void again() },
      };
    }
    if (spending.data?.enabled === false)
      return {
        is: "idle",
        words: t("keeper.idle"),
        tone: "warn",
        why: faultOf("line"),
        act: {
          word: t("keeper.turn_on"),
          run: () => void run("line", () => spend.mutateAsync({ enabled: true })),
          pending: spend.isPending,
        },
      };
    return null;
  })();

  // nobody answers yet: there is no model to choose, but a key needs no sign-in
  const out = line?.is === "signin" || line?.is === "signing";
  const bareline = out || line?.is === "missing" || line?.is === "installing";
  const locked = agent?.source === "env";
  const trying = save.isPending || save.error ? save.variables?.model : undefined;
  const chosen = trying ?? (mine ? keeper?.model : undefined);
  const known = models.some((m) => m.id === chosen);
  return (
    <>
      {line && <Line said={line} />}
      <Group>
        <Row label={t("keeper.who")} info={locked && t("keeper.locked")}>
          {!providers || waits ? (
            <Gray of="line" />
          ) : (
            <Select
              label={t("keeper.who")}
              line
              value={provider?.id ?? OTHER}
              disabled={locked}
              onChange={choice}
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id} data-note={p.installed ? undefined : t("keeper.missing")}>
                  {p.name}
                </option>
              ))}
              {/* a model of the person's own stands last, under its name */}
              {foreign && <option value={OTHER}>{keeper?.model}</option>}
            </Select>
          )}
        </Row>
        {(waits || (provider && !bareline)) && (
          <Row
            ref={modelRow}
            label={t("keeper.model")}
            fault={offered.error && bare(whyNot(t, offered.error))}
          >
            {waits || !chosen ? (
              <Gray of="line" />
            ) : (
              <Select label={t("keeper.model")} line value={chosen} disabled={locked} onChange={model}>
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
      </Group>
      <Ways go={go} provider={key ? undefined : provider?.id} />
      <Leaving>
        {asks === "key" && provider && (
          <KeyWindow
            provider={provider}
            onClose={() => setAsks(undefined)}
            onAdded={(all) => taken(all.find((p) => p.id === provider.id))}
          />
        )}
        {asks === "drop" && provider && key && (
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
        )}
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
