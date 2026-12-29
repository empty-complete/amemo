// The page of one cloud crystal. An exchange that needs help keeps its own recovery actions.
import { Button, Dropdown, Label } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Suspense, useEffect, useRef, useState } from "react";
import { Link } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { refreshTeam, remoteApi, stayed, teamQ } from "../../api/queries/team";
import { desktop, openLink } from "../../ui/desktop";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { RelativeTime } from "../../ui/RelativeTime";
import { sentence } from "../kinds/shown";
import { recordPath } from "../records/RecordLinks";
import { useSetsRights } from "../rights/rights";
import { AgentRow, FolderRow, KindsRow, RecordsRow } from "../settings/CrystalRows";
import { PageHead } from "../settings/PageHead";
import { crystalPage, type PageProps } from "../settings/places";
import { Fault, Group, Item, PageRow, Row, Switch } from "../settings/Row";
import { refusedOf, settingsWindow, useSettingsAsks, useSettingsWindow } from "../settings/store";
import { intoView } from "../settings/turn";
import { CrystalSummary } from "../versions/lazy";
import { ConnectDialog, MovedLook } from "./lazy";
import { refusal, StateIcon } from "./marks";
import { RawDetails } from "./RawDetails";
import { type Crystal, linkState, STOPPED } from "./state";
import { accessKey, loginHint, nextStep, rawOf, teamError } from "./words";
import "../settings/i18n/load";
import "./i18n/load";
import "./team.css";

const MORE = ["conflict", "partial", "ontology_changed", "other_server", "history_changed", "format_newer"];

/** The team server's own interface: the service serves it under /ui/ next to the API. */
export const serverPage = (url: string) => new URL("ui/", url.endsWith("/") ? url : `${url}/`).href;

/** The address as people read it: without the protocol and the last slash. */
const hostOf = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** The next step after this refusal of the login by key is a link from the administrator: the key is not taken there, or
 * the server is another one than the key signed for (made again from a bundle, it has a new crystal id). A wrong clock
 * is said in a line: a link does not set it. */
const wantsLink = (e: unknown) =>
  e instanceof ApiError &&
  (e.code === "proof_invalid"
    ? e.extra.reason !== "clock"
    : ["key_refused", "address_unknown", "no_key"].includes(e.code ?? ""));

/** Both entry points try the key at the known address before asking for another invitation. */
export function SignIn({ crystal, say }: { crystal: Crystal; say: (text: string) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [dialog, show] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const login = async () => {
    if (crystal.remote?.key === "closed") return show(true);
    setBusy(true);
    fail("");
    try {
      await remoteApi.key(crystal.id);
      say(t("team.synced"));
    } catch (e) {
      if (wantsLink(e)) show(true);
      else fail(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
      refreshTeam(qc);
    }
  };
  return (
    <>
      {error && <Fault role="alert">{error}</Fault>}
      <Button size="sm" variant="outline" isPending={busy} onPress={() => void login()}>
        {t("storage.login")}
      </Button>
      <Leaving>
        {dialog && (
          <Suspense fallback={null}>
            <ConnectDialog
              login={crystal}
              refused
              onClose={(message) => {
                show(false);
                if (message) say(message);
              }}
            />
          </Suspense>
        )}
      </Leaving>
    </>
  );
}

// Going back from Members mounts the row again, but the settings request is still the same.
let lastRefusedAsk = -1;

export function RemoteRow({
  crystal,
  person,
  onStatus,
  onRename,
  goPage,
  onLeave,
}: {
  crystal: Crystal;
  onRename?: () => void;
  goPage: PageProps["go"];
  onLeave: (action: "disable" | "disconnect") => void;
  /** Only a person changes synchronisation and disconnects (a model gets 403). */
  person: boolean;
  onStatus: (text: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const remote = crystal.remote;
  const place = useSettingsWindow();
  const ask = useSettingsAsks();
  const refused = place === refusedOf(crystal.id);
  const records = useQuery({ ...teamQ.records(crystal.id), enabled: refused });
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!refused || records.isPending || ask === lastRefusedAsk) return;
    const frame = requestAnimationFrame(() => {
      lastRefusedAsk = ask;
      if (list.current?.contains(document.activeElement)) return;
      list.current?.focus({ preventScroll: true });
      intoView(list.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [ask, refused, records.isPending]);
  const setsRights = useSetsRights();
  const [reconnecting, setReconnecting] = useState(false);
  // «Перейти» (net-17): the connect window on the address of the owner's checked statement
  const [going, setGoing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  if (!remote) return null;
  const state = linkState(remote);
  const stopped = STOPPED.includes(state);
  const steps = nextStep(t, state, remote);

  // «Перейти» (net-17): a person whose key the new server knows goes with one press; otherwise (no key, a server
  // without the login by key, any refusal) the connect window asks for an invitation code, as before. Only no
  // connection and a connection kept unfinished stay a line: the window is the one road to the new address
  // (keys-cards-3)
  const go = async (url: string) => {
    setBusy(true);
    setFailure("");
    try {
      await remoteApi.key(crystal.id, true);
      onStatus(t("team.synced"));
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      const offline =
        !(e instanceof ApiError) ||
        e.status === 0 ||
        e.status >= 500 ||
        ["unreachable", "bad_answer", "connect_unfinished", "server_old"].includes(code ?? "");
      if (offline || !wantsLink(e)) setFailure(errorText(e, t("region.offline")));
      if (!offline) setGoing(url);
    } finally {
      setBusy(false);
      refreshTeam(qc);
    }
  };
  const needsLogin = state === "revoked" || state === "detached";
  // while the exchange runs there is nothing to connect again
  const again = stopped && !needsLogin;
  const line = [t(`team.state.${state}`), ...steps].join(" ");

  const run = async (body: Parameters<typeof remoteApi.sync>[1], done: string) => {
    setBusy(true);
    setFailure("");
    try {
      const answer = await remoteApi.sync(crystal.id, body);
      if (body.action === "adopt_ontology")
        // the crystal's kinds and forms come from the schema just taken
        for (const key of ["ontology", "templates", "vocab"]) void qc.invalidateQueries({ queryKey: [key] });
      onStatus(body.action === "resend_lost" && stayed(answer).length > 0 ? t("team.do.stayed") : done);
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
      refreshTeam(qc);
    }
  };

  const members = `${crystalPage(crystal.id)}/members`;
  const lead =
    remote.role && t("storage.cloud_lead", { access: t(accessKey(remote.role)).toLocaleLowerCase() });
  const attention = [
    remote.unsent > 0 && t("team.unsent", { count: remote.unsent }),
    remote.reading &&
      t("team.reading", { percent: Math.floor((100 * remote.reading.done) / remote.reading.of) }),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div data-team-crystal={crystal.id}>
      <PageHead lead={lead}>
        {person && (onRename || again) && (
          <Dropdown>
            <Button isIconOnly size="sm" variant="ghost" aria-label={t("team.menu", { name: crystal.name })}>
              <Icon name="more" />
            </Button>
            <Dropdown.Popover placement="bottom end">
              <Dropdown.Menu
                onAction={(key) => {
                  if (key === "rename") onRename?.();
                  if (key === "reconnect") setReconnecting(true);
                }}
              >
                {onRename && (
                  <Dropdown.Item id="rename" textValue={t("crystals.rename")}>
                    <Label>{t("crystals.rename")}</Label>
                  </Dropdown.Item>
                )}
                {again && (
                  <Dropdown.Item id="reconnect" textValue={t("team.reconnect")}>
                    <Label>{t("team.reconnect")}</Label>
                  </Dropdown.Item>
                )}
              </Dropdown.Menu>
            </Dropdown.Popover>
          </Dropdown>
        )}
      </PageHead>
      <Group>
        <Row
          label={t("storage.exchange")}
          why={state === "revoked" && loginHint(t, remote.key)}
          fault={state === "offline" ? t("storage.offline") : state === "revoked" && t("storage.expired")}
          hint={
            remote.rejected > 0 ? (
              <>
                <Link
                  className="teamrow__rejected"
                  data-attention={remote.rejected}
                  onPress={() => settingsWindow.open(refusedOf(crystal.id))}
                >
                  {sentence(t("team.rejected", { count: remote.rejected }), i18n.language)}
                </Link>
                {attention && ` · ${attention}`}
              </>
            ) : (
              attention
            )
          }
          value={
            <>
              {(state !== "in_sync" || !remote.rejected) && <StateIcon state={state} />}
              {state === "detached"
                ? t("team.not_connected")
                : state === "exchanging"
                  ? t("team.state.exchanging")
                  : remote.synced_at && <RelativeTime at={remote.synced_at} />}
            </>
          }
        >
          {person && needsLogin && <SignIn crystal={crystal} say={onStatus} />}
          {person && remote.sync && !stopped && (
            <Button
              size="sm"
              variant="outline"
              isPending={busy || !!remote.busy}
              onPress={() => void run({ action: "now" }, t("team.synced"))}
            >
              {t(state === "offline" ? "storage.again" : "storage.now")}
            </Button>
          )}
        </Row>
        <RecordsRow crystal={crystal} />
        {state !== "detached" && (
          <PageRow label={t("storage.members")} to={`storage/${members}`} onOpen={() => goPage(members)} />
        )}
        {person && <FolderRow crystal={crystal} go={goPage} />}
        {setsRights && person && <AgentRow crystal={crystal} go={goPage} />}
        {state !== "detached" && <KindsRow crystal={crystal} editable={person && remote.role === "admin"} />}
        {person && state !== "detached" && (
          <Row label={t("team.local_copy")} info={t("team.copy_info")}>
            <Switch
              label={t("team.local_copy")}
              checked={remote.sync}
              disabled={busy || !!remote.busy}
              onChange={(on) => {
                if (on) void run({ action: "enable" }, t("team.synced"));
                else onLeave("disable");
              }}
            />
          </Row>
        )}
      </Group>
      {/* the versions of this crystal against my records: one line, «Открыть» shows the rows */}
      {person && remote.state && (
        <Suspense fallback={null}>
          <CrystalSummary
            crystal={{ id: crystal.id, name: crystal.name }}
            onLeave={() => settingsWindow.close()}
          />
        </Suspense>
      )}
      {remote.moved && (
        <div className="teamrow__do" data-state="moved">
          <p>{t("team.moved", { host: remote.moved.host })}</p>
          {person && (
            <Button
              size="sm"
              variant="ghost"
              isPending={busy}
              onPress={() => remote.moved && void go(remote.moved.url)}
            >
              <Icon name="link" />
              {t("team.go")}
            </Button>
          )}
        </div>
      )}
      {refused && (
        <div ref={list} className="teamsec__part" data-need={crystal.id} tabIndex={-1}>
          {records.isError && <p role="alert">{t("region.offline")}</p>}
          <ul className="setlist">
            {records.data?.records
              .filter((r) => r.state === "rejected")
              .map((r) => (
                <Item
                  key={r.ref}
                  name={r.label || r.ref}
                  fault={refusal(t, r).words || t("team.record.rejected_plain")}
                  onOpen={() => {
                    settingsWindow.close();
                    void navigate(recordPath(r.ref));
                  }}
                />
              ))}
          </ul>
        </div>
      )}
      {MORE.includes(state) && (
        <div className="teamrow__do" data-state={state}>
          <p>{line}</p>
          <RawDetails text={rawOf(state, remote)} />
          {person && state === "partial" && remote.lost > 0 && (
            <Button
              size="sm"
              variant="ghost"
              isPending={busy}
              onPress={() => void run({ action: "resend_lost" }, t("team.do.resent"))}
            >
              <Icon name="upload" />
              {t("team.do.resend_lost")}
            </Button>
          )}
          {person && state === "ontology_changed" && (
            <Button
              size="sm"
              variant="ghost"
              isPending={busy}
              onPress={() => void run({ action: "adopt_ontology" }, t("team.do.adopted"))}
            >
              <Icon name="check" />
              {t("team.do.adopt_ontology")}
            </Button>
          )}
          {person && ["other_server", "history_changed"].includes(state) && (
            <Button size="sm" variant="ghost" onPress={() => setReconnecting(true)}>
              <Icon name="link" />
              {t("team.reconnect")}
            </Button>
          )}
        </div>
      )}
      {person && (state === "offline" || state === "off") && (!remote.moved || failure) && (
        <Suspense fallback={null}>
          <MovedLook crystal={crystal.id} onFound={(url) => void go(url)} />
        </Suspense>
      )}
      {failure && (
        <p className="cryrow__error" role="alert">
          {failure}
        </p>
      )}
      <Group title={t("storage.rare")}>
        <PageRow
          label={t("crystals.about_page")}
          onOpen={() => {
            void navigate({ to: "/crystal/$id", params: { id: crystal.id } });
            settingsWindow.close();
          }}
        />
        <Row label={t("team.open_server")} value={hostOf(remote.url)}>
          {desktop() ? (
            <Button
              isIconOnly
              size="sm"
              variant="ghost"
              aria-label={t("team.open_server")}
              onPress={() => {
                const url = serverPage(remote.url);
                setFailure("");
                void openLink(url).catch(() => setFailure(t("team.open_server_failed", { url })));
              }}
            >
              <Icon name="external" />
            </Button>
          ) : (
            <Link
              className="iconbtn"
              href={serverPage(remote.url)}
              target="_blank"
              rel="noreferrer"
              aria-label={t("team.open_server")}
            >
              <Icon name="external" />
            </Link>
          )}
        </Row>
        {person && state !== "detached" && (
          <Row label={t("storage.disconnect")}>
            <Button
              size="sm"
              variant="outline"
              className="teambad"
              isDisabled={busy}
              onPress={() => onLeave("disconnect")}
            >
              {t("team.disconnect")}
            </Button>
          </Row>
        )}
      </Group>
      <Suspense fallback={null}>
        <Leaving>
          {going ? (
            <ConnectDialog
              offered={going}
              moved
              brief={state === "off"}
              onClose={(text) => {
                setGoing(null);
                if (text) {
                  setFailure("");
                  onStatus(text);
                }
              }}
            />
          ) : reconnecting ? (
            <ConnectDialog
              login={crystal}
              onClose={(text) => {
                setReconnecting(false);
                if (text) onStatus(text);
              }}
            />
          ) : null}
        </Leaving>
      </Suspense>
    </div>
  );
}
