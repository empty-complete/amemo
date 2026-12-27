// Строка состояния внизу окна, как у Orca: слева Каталист (состояние, провайдер и модель) и расход лимитов
// провайдеров, справа то, что ждёт человека: обмен кристаллов команды, записи на проверке, обновление, перенос
// заметок. Каждый пункт — кнопка с подсказкой словами; пусто — пункта нет. Высота строки постоянная.
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import { migrationQuery } from "../../api/queries/migrations";
import type { components } from "../../api/schema";
import { agentTitle } from "../../ui/format";
import { Tip } from "../../ui/IconButton";
import { Icon, type IconName } from "../../ui/icons";
import { ProviderMark } from "../../ui/ProviderMark";
import { keeperOf, useConnections } from "../chat/api";
import { cloudAccess } from "../cloud/api";
import { useSavedRunId } from "../crystals/savedRun";
import { passRequest, useMaintenance, usePassRequested } from "../maintenance/api";
import { CLOUD_CHATS, settingsWindow } from "../settings/store";
import { linkState } from "../team/state";
import { useUpdates } from "../updates/updates";
import { AcceptedPoint, AsksPoint } from "./AskPoints";
import { MadeOnPoint, MinePoint, NewId, SaveKeyPoint } from "./NewId";
import { NewMember } from "./NewMember";
import { usePoint } from "./points";
import { fullest, type ProviderUsage, useUsage, windowShort, windowWords } from "./usage";
import "./statusbar.css";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import { useCatalystCrystalState } from "../../ui/crystal/useCatalystCrystalState";

const PROVIDER: Record<string, string> = {
  "claude-code": "claude",
  codex: "openai",
  "codex-api": "openai",
  opencode: "opencode",
  antigravity: "antigravity",
};
const NAME: Record<string, string> = {
  claude: "Claude",
  openai: "OpenAI",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

/** Пункт строки: кнопка с подсказкой; attention — остаётся на телефоне. */
function Item({
  label,
  tip,
  onPress,
  attention,
  tone,
  className,
  children,
}: {
  label: string;
  /** текст подсказки, если он короче подписи (подпись начинается с видимых цифр) */
  tip?: string;
  onPress: () => void;
  attention?: boolean;
  tone?: "accent" | "danger";
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tip text={tip ?? label} placement="top">
      <Button
        className={className ? `sbar__item ${className}` : "sbar__item"}
        aria-label={label}
        data-attention={attention || undefined}
        data-tone={tone}
        onPress={onPress}
      >
        {children}
      </Button>
    </Tip>
  );
}

const PASS_FRESH = 120_000;

/** Обход Каталиста словами: запрошен (ещё не начался), идёт и что делает; null — обхода нет. */
function usePass(): string | null {
  const { t } = useTranslation();
  const requested = usePassRequested();
  const [now, setNow] = useState(() => Date.now());
  const waiting = requested != null && now - requested < PASS_FRESH;
  const m = useMaintenance(waiting).data;
  const running = m?.state === "running";
  // сколько прочитано — общий запрос хода с кристаллом и строкой панели (GET /maintenance/progress)
  const progress = useQuery({ ...q.maintenanceProgress(), enabled: running }).data;
  const last = m?.last_run?.started_at ? Date.parse(m.last_run.started_at) : null;
  // обход начался или уже прошёл — запрос исполнен; дальше говорит состояние службы
  const settled = requested != null && (running || (last != null && last >= requested - 5_000));
  useEffect(() => {
    if (settled) passRequest.set(null);
  }, [settled]);
  useEffect(() => {
    if (requested == null) return;
    const id = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(id);
  }, [requested]);
  if (running) {
    const role = m?.runs.find((r) => r.state === "running")?.role;
    const what = t(role ? `statusbar.pass_${role}` : "statusbar.pass_running");
    return progress?.running && progress.phase !== "reviewing" && progress.total
      ? `${what} · ${t("crystal.pass.count", { seen: progress.seen, total: progress.total })}`
      : what;
  }
  return waiting && !settled ? t("statusbar.pass_requested") : null;
}

function Catalyst({ onChat }: { onChat: () => void }) {
  const { t } = useTranslation();
  const { query, session } = useConnections();
  const pass = usePass();
  const crystal = useCatalystCrystalState();
  const paused = session.fetchStatus === "paused" || query.fetchStatus === "paused";
  const keeper = keeperOf(query.data);
  const activity = query.data?.activity;
  const error = query.error ?? session.error;
  let state = activity?.state ?? (keeper ? "idle" : "disconnected");
  if (error) state = error instanceof ApiError && error.status === 0 ? "offline" : "error";
  if (paused) state = "offline";
  // идущий обход виден сразу и до конца: он важнее «свободен» и общего «разбирает записи»
  const passing = pass != null && ["idle", "organizing", "reviewing", "working"].includes(state);
  if (passing) state = "working";
  // the keeper is free, yet the crystal listens, thinks over a job, waits for the person, has just finished or
  // sleeps: the words say the same (all short single words)
  const own =
    state === "idle" && ["listening", "thinking", "attention", "done", "sleeping"].includes(crystal.state);
  const word = t(`crystal.state.${crystal.state}`);
  // not connected: the program the Catalyst is set to run (Claude Code, Codex), else no name at all
  const linker = query.data?.agents.find((a) => a.slot === "linker");
  const known = linker?.client && linker.source !== "default" ? linker : undefined;
  const program = known ? agentTitle(known.client === "codex-api" ? "codex" : known.client) : "";
  const disconnected = program
    ? t("chat.activity.disconnected_program", { name: program })
    : t("chat.activity.disconnected");
  const label = passing
    ? (pass as string)
    : !paused && !error && query.isPending
      ? t("chat.loading")
      : own
        ? word.charAt(0).toLocaleUpperCase() + word.slice(1)
        : state === "disconnected"
          ? disconnected
          : t(`chat.activity.${state}`);
  const reason = activity?.reason ? t(`maintenance.reason.${activity.reason}`, { defaultValue: "" }) : "";
  const provider = keeper ? (PROVIDER[keeper.client] ?? keeper.client) : null;
  const name = provider ? (NAME[provider] ?? provider) : "";
  return (
    <>
      <Item
        className="sbar__catalyst"
        label={[t("statusbar.catalyst_tip", { state: label }), reason].filter(Boolean).join(". ")}
        onPress={onChat}
        attention
        tone={state.endsWith("error") ? "danger" : undefined}
      >
        <CatalystCrystal state={crystal.state} level={crystal.level} size={16} decorative />
        <span className="sbar__name">{t("statusbar.catalyst")}</span>{" "}
        <span className="sbar__state">{label}</span>
      </Item>
      <span role="status" className="sr-only">
        {label}
      </span>
      {keeper && provider && (
        <Item
          className="sbar__model"
          label={t("statusbar.model_tip", { provider: name, model: keeper.model })}
          onPress={() => settingsWindow.open("keeper")}
        >
          <ProviderMark id={provider} size={20} className="sbar__mark" />
          <span className="sbar__text">{keeper.model}</span>
        </Item>
      )}
    </>
  );
}

function Usage() {
  const { t } = useTranslation();
  const { shown, refresh, reading } = useUsage();
  const [busy, setBusy] = useState(false);
  if (!shown.length) return null;
  const now = Date.now();
  return (
    <div className="sbar__usage">
      <span className="sbar__used" aria-hidden="true">
        {t("statusbar.used")}
      </span>
      {shown.map((p: ProviderUsage) => {
        const top = fullest(p);
        const short = p.windows.map((w) => windowShort(t, w, now)).join(" · ");
        // подпись начинается с видимого текста: чтец и голосовое управление называют пункт так же, как видно
        const words = [
          t("statusbar.usage_tip", { provider: p.name }),
          ...p.windows.map((w) => windowWords(t, w, now)),
          ...(p.state === "unavailable" ? [t("statusbar.usage_stale")] : []),
        ].join(". ");
        return (
          <Item
            key={p.provider}
            label={`${short}: ${words}`}
            tip={words}
            onPress={() => settingsWindow.open("keeper")}
          >
            <ProviderMark id={p.provider} size={20} className="sbar__mark" />
            <span className="sbar__meter" aria-hidden="true" data-high={top.percent >= 80 || undefined}>
              <span style={{ width: `${top.percent}%` }} />
            </span>
            <span className="sbar__text" data-stale={p.state === "unavailable" || undefined}>
              {short}
            </span>
          </Item>
        );
      })}
      <Tip text={t("statusbar.refresh")} placement="top">
        <Button
          className="sbar__item sbar__icon"
          aria-label={t("statusbar.refresh")}
          isDisabled={busy}
          onPress={async () => {
            setBusy(true);
            try {
              await refresh();
            } catch {
              // прежние цифры остаются; служба отметит клиента, который не ответил
            } finally {
              setBusy(false);
            }
          }}
        >
          <span className="sbar__spin" data-busy={busy || reading || undefined}>
            <Icon name="refresh" />
          </span>
        </Button>
      </Tip>
    </div>
  );
}

type Remote = NonNullable<components["schemas"]["CrystalRemote"]>;
type Exchange = { key: string; icon: IconName; attention: boolean; tone?: "danger"; count?: number };

/** Состояние обмена одного кристалла команды: слово, значок и нужно ли внимание. The state itself comes from
 * linkState, the one function the crystal list uses too (audit statusbar-in-sync-early): before the first exchange
 * it is «waiting», with held or lost records «partial», never a check mark. */
function exchangeOf(r: Remote): Exchange {
  const state = linkState(r);
  switch (state) {
    case "revoked":
      return { key: "revoked", icon: "shield", attention: true, tone: "danger" };
    // without a connection or with a part not received, the records still waiting to go out are counted too
    case "offline":
      return { key: "offline", icon: "warn", attention: true, count: r.unsent || undefined };
    case "partial":
      return { key: "partial", icon: "warn", attention: true, count: r.unsent || undefined };
    case "exchanging":
      return { key: "exchanging", icon: "refresh", attention: false };
    case "waiting":
      return { key: "waiting", icon: "clock", attention: false };
    case "pending":
    case "in_sync":
      if (r.diverged > 0) return { key: "diverged", icon: "warn", attention: true, count: r.diverged };
      if (r.unsent > 0) return { key: "unsent", icon: "clock", attention: false, count: r.unsent };
      return { key: "in_sync", icon: "check", attention: false };
    default:
      return { key: "stopped", icon: "warn", attention: true, tone: "danger" };
  }
}

const RANK = [
  "in_sync",
  "exchanging",
  "waiting",
  "unsent",
  "partial",
  "offline",
  "diverged",
  "stopped",
  "revoked",
];

function Crystals() {
  const { t } = useTranslation();
  const list = useQuery({ ...q.crystals(), refetchInterval: 30_000, retry: false });
  const teams = (list.data?.crystals ?? []).filter((c) => c.remote?.sync);
  if (!teams.length) return null;
  const rows = teams.map((c) => ({ name: c.name, ...exchangeOf(c.remote as Remote) }));
  const worst = rows.reduce((a, b) => (RANK.indexOf(b.key) > RANK.indexOf(a.key) ? b : a));
  const words = rows
    .map((r) =>
      t(
        `statusbar.crystal_${r.key}${r.count && (r.key === "offline" || r.key === "partial") ? "_unsent" : ""}`,
        {
          name: r.name,
          count: r.count ?? 0,
        },
      ),
    )
    .join(". ");
  return (
    <Item
      label={words}
      onPress={() => settingsWindow.open("storage")}
      attention={worst.attention}
      tone={worst.tone}
    >
      <Icon name="crystal" />
      <Icon name={worst.icon} />
      {worst.count ? <span className="sbar__count">{worst.count}</span> : null}
    </Item>
  );
}

function Review() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const base = useQuery({ ...q.base(), retry: false });
  const n = base.data?.review_open ?? 0;
  if (!n) return null;
  return (
    <Item label={t("statusbar.review", { count: n })} onPress={() => navigate({ to: "/review" })} attention>
      <Icon name="inbox" />
      <span className="sbar__count">{n}</span>
    </Item>
  );
}

/** Репозиторий просит писать записи агентов в кристалл — подтверждает человек в настройках (кристаллы, проекты). */
function Projects() {
  const { t } = useTranslation();
  const list = useQuery({ ...q.projects(), retry: false });
  const n = list.data?.projects.filter((p) => p.state === "pending").length ?? 0;
  if (!n) return null;
  return (
    <Item
      label={t("statusbar.projects", { count: n })}
      onPress={() => settingsWindow.open("storage")}
      attention
    >
      <Icon name="shield" />
      <span className="sbar__count">{n}</span>
    </Item>
  );
}

function Update() {
  const { t } = useTranslation();
  const s = useUpdates().data;
  if (!s) return null;
  const kind =
    s.state === "ready" || s.state === "restarting"
      ? "ready"
      : s.state === "failed"
        ? "failed"
        : s.latest
          ? "available"
          : null;
  if (!kind) return null;
  return (
    <Item
      label={t(`statusbar.update_${kind}`, { version: s.latest?.version ?? "" })}
      onPress={() => settingsWindow.open("profile")}
      attention
      tone={kind === "failed" ? "danger" : "accent"}
    >
      <Icon name={kind === "failed" ? "warn" : "down"} />
      {s.latest && kind !== "failed" ? (
        <span className="sbar__count sbar__version">{s.latest.version}</span>
      ) : null}
    </Item>
  );
}

function Background() {
  const { t } = useTranslation();
  const id = useSavedRunId();
  const run = useQuery({ ...migrationQuery(id ?? ""), enabled: !!id, retry: false });
  const r = run.data;
  if (r?.state !== "running") return null;
  const { done, total } = r.progress;
  const percent = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return (
    <Item
      label={t("statusbar.migration", { name: r.crystal.name, done, total, percent })}
      onPress={() => settingsWindow.open("storage")}
      attention
    >
      <span className="sbar__spin" data-busy>
        <Icon name="refresh" />
      </span>
      <span className="sbar__meter" aria-hidden="true">
        <span style={{ width: `${percent}%` }} />
      </span>
      <span className="sbar__count">{percent}%</span>
    </Item>
  );
}

/** Доступ облачным чатам включён: значок облака виден на любой ширине, пока доступ включён; адрес ещё не готов —
 * акцентный тон, адрес не работает — тон тревоги. Открывает «Подключения» сразу на блоке «Облачные чаты». */
function Cloud() {
  const { t } = useTranslation();
  // only the owner of the local service can have cloud access; elsewhere the route answers 404 — not asked at all
  const local = !!useQuery(q.session()).data?.local;
  const s = useQuery({
    ...cloudAccess,
    enabled: local,
    staleTime: 60_000,
    // not ready yet — often; on — calmly, so a lost address turns the icon to the danger tone (recheck N2)
    refetchInterval: (query) =>
      !query.state.data?.enabled ? false : query.state.data.state !== "on" ? 5_000 : 30_000,
  }).data;
  if (!s?.enabled) return null;
  const ok = s.state === "on";
  return (
    <Item
      label={t(ok ? "statusbar.cloud_on" : "statusbar.cloud_wait")}
      onPress={() => settingsWindow.open(CLOUD_CHATS)}
      attention
      tone={ok ? undefined : s.state === "error" ? "danger" : "accent"}
    >
      <Icon name="cloud" />
    </Item>
  );
}

/** The one point of the parts (points.ts): the smallest number of the shared table. */
function PointItem() {
  const point = usePoint();
  if (!point) return null;
  return (
    <>
      <Item label={point.label} onPress={point.onPress} attention tone="accent">
        <span className="sbar__point" aria-hidden="true" />
        <span className="sbar__text">{point.label}</span>
      </Item>
      {point.aside && (
        <Item label={point.aside.label} onPress={point.aside.onPress}>
          <span className="sbar__text">{point.aside.label}</span>
        </Item>
      )}
    </>
  );
}

export function StatusBar({ onChat }: { onChat: () => void }) {
  const { owner, session, query } = useConnections();
  const paused = session.fetchStatus === "paused" || query.fetchStatus === "paused";
  // a refused session keeps the bar while it is asked again: a bar that left meanwhile asked anew on each return,
  // three requests a second from a page waiting for the sign-in
  const failed = session.isError || (!session.data && session.errorUpdateCount > 0);
  if (!owner && !failed && !paused) return null;
  return (
    <footer className="keeper-status sbar">
      <div className="sbar__left">
        <Catalyst onChat={onChat} />
        {owner && <Usage />}
      </div>
      {owner && (
        <div className="sbar__right">
          <NewMember />
          <NewId />
          <SaveKeyPoint />
          <MinePoint />
          <MadeOnPoint />
          <AcceptedPoint />
          <AsksPoint />
          <PointItem />
          <Background />
          <Cloud />
          <Crystals />
          <Review />
          <Projects />
          <Update />
        </div>
      )}
    </footer>
  );
}
