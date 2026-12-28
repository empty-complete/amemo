// A connected team crystal in Settings → Кристаллы: a row like the local ones with the team mark, the role, the state
// of the exchange as one icon, the count of records not sent, and a menu — «О кристалле», «Агенты», exchange now,
// synchronisation on or off, connect again, disconnect. Under the row: what to do in an abnormal state, and the
// «Команда» section when opened.
import { Button, Dropdown, Label } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Suspense, useRef, useState } from "react";
import { Link } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { refreshTeam, remoteApi, stayed, teamQ } from "../../api/queries/team";
import { desktop, openLink } from "../../ui/desktop";
import { IconButton, Tip } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { recordPath } from "../records/RecordLinks";
import { Agents } from "../rights/AgentsButton";
import { useSetsRights } from "../rights/rights";
import { KindsButton } from "../team-work/KindsButton";
import { ConnectDialog, LeaveDialog, MovedLook, TeamSection } from "./lazy";
import { StateIcon, TeamMark } from "./marks";
import { RawDetails } from "./RawDetails";
import { type Crystal, linkState, STOPPED } from "./state";
import { nextStep, roleName, teamError } from "./words";
import "./team.css";
import { refusedOf, settingsWindow, teamOf, useSettingsWindow } from "../settings/store";
import { CrystalSummary } from "../versions/lazy";

/** The team server's own interface: the service serves it under /ui/ next to the API. */
export const serverPage = (url: string) => new URL("ui/", url.endsWith("/") ? url : `${url}/`).href;

/** The next step after this refusal of the login by key is a link from the administrator: the key is not taken there, or
 * the server is another one than the key signed for (made again from a bundle, it has a new crystal id). A wrong clock
 * is said in a line: a link does not set it. */
const wantsLink = (e: unknown) =>
  e instanceof ApiError &&
  (e.code === "proof_invalid"
    ? e.extra.reason !== "clock"
    : ["key_refused", "address_unknown", "no_key"].includes(e.code ?? ""));

export function RemoteRow({
  crystal,
  crystals,
  person,
  onStatus,
  onRename,
}: {
  crystal: Crystal;
  /** Open the inline name field (the same as a local row's); the menu's button gets the focus back after it. */
  onRename?: (menu: HTMLButtonElement | null) => void;
  crystals: Crystal[];
  /** Only a person changes synchronisation and disconnects (a model gets 403). */
  person: boolean;
  onStatus: (text: string) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const remote = crystal.remote;
  // «Тот же id» on the page of a person leads straight to «Команда» of this crystal
  const place = useSettingsWindow();
  const asked = place === teamOf(crystal.id);
  const refused = place === refusedOf(crystal.id);
  const records = useQuery({ ...teamQ.records(crystal.id), enabled: refused });
  const [open, setOpen] = useState(asked);
  const setsRights = useSetsRights();
  const [agents, setAgents] = useState(false);
  const [leaving, setLeaving] = useState<"disable" | "disconnect" | null>(null);
  // the connect window: opened from the row or the menu, or by a refusal of the key («Попросите новую ссылку»)
  const [reconnecting, setReconnecting] = useState<"asked" | "refused" | null>(null);
  // «Перейти» (net-17): the connect window on the address of the owner's checked statement
  const [going, setGoing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const menu = useRef<HTMLButtonElement>(null);
  if (!remote) return null;
  const state = linkState(remote);
  const stopped = STOPPED.includes(state);
  const steps = nextStep(t, state, remote);

  // «Подключить» (net-10): the login by key at the remembered address; a refusal opens the connect window — a link
  // from the administrator is needed then
  const byKey = async () => {
    setBusy(true);
    setFailure("");
    try {
      await remoteApi.key(crystal.id);
      onStatus(t("team.synced"));
    } catch (e) {
      if (wantsLink(e)) setReconnecting("refused");
      else setFailure(errorText(e, t("region.offline")));
    } finally {
      setBusy(false);
      refreshTeam(qc);
    }
  };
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
  const keyed = person && (state === "detached" || state === "revoked") && remote.key !== "closed";
  const line =
    remote.key === "restored" && state === "revoked"
      ? t("team.restored")
      : remote.key === "closed" && state === "revoked"
        ? t("team.access_closed")
        : state === "detached"
          ? t("team.not_connected")
          : [t(`team.state.${state}`), ...steps].join(" ");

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

  return (
    <li className="cryrow__item" data-team-crystal={crystal.id}>
      <div className="cryrow">
        <span className="cryrow__main">
          <Icon name="crystal" />
          <span className="cryrow__name" data-tip="">
            {crystal.name}
          </span>
          <TeamMark url={remote.url} />
          {remote.role && <span className="cryrow__badge">{roleName(t, remote.role)}</span>}
        </span>
        <span className="cryrow__acts">
          {remote.unsent > 0 && (
            <span className="cryrow__count teamrow__unsent">
              {t("team.unsent", { count: remote.unsent })}
            </span>
          )}
          {remote.rejected > 0 && (
            // the server refused records: attention, the records page lists them with the server's reason
            <span className="cryrow__count teamrow__rejected" data-attention>
              <Icon name="warn" />
              {t("team.rejected", { count: remote.rejected })}
            </span>
          )}
          {/* in brief nothing is copied here: no «0 записей» next to «Кратко» */}
          {(state !== "off" || crystal.atoms > 0) && (
            <span className="cryrow__count">{t("crystals.atoms", { count: crystal.atoms })}</span>
          )}
          {remote.reading && (
            <span className="cryrow__count">
              {t("team.reading", { percent: Math.floor((100 * remote.reading.done) / remote.reading.of) })}
            </span>
          )}
          <StateIcon state={state} />
          {desktop() ? (
            // the desktop app's webview keeps target=_blank links: the app opens the page in the browser
            <IconButton
              icon="external"
              label={t("team.open_server")}
              onPress={() => {
                const url = serverPage(remote.url);
                setFailure("");
                // a failed open says so and shows the address to copy
                void openLink(url).catch(() => setFailure(t("team.open_server_failed", { url })));
              }}
            />
          ) : (
            <Tip text={t("team.open_server")}>
              <Link
                className="iconbtn"
                href={serverPage(remote.url)}
                target="_blank"
                rel="noreferrer"
                aria-label={t("team.open_server")}
              >
                <Icon name="external" />
              </Link>
            </Tip>
          )}
          <KindsButton crystal={crystal} person={person} />
          {state !== "detached" && (
            <IconButton
              icon="team"
              label={t("team.team_open")}
              aria-expanded={open}
              onPress={() => setOpen((x) => !x)}
            />
          )}
          {person && (
            <Dropdown>
              <Button
                ref={menu}
                isIconOnly
                size="sm"
                variant="ghost"
                aria-label={t("team.menu", { name: crystal.name })}
              >
                <Icon name="more" />
              </Button>
              <Dropdown.Popover>
                <Dropdown.Menu
                  disabledKeys={[
                    ...(stopped || !remote.sync || busy || remote.busy ? ["now"] : []),
                    ...(state === "detached" ? ["sync", "disconnect"] : []),
                  ]}
                  onAction={(key) => {
                    if (key === "about") {
                      void navigate({ to: "/crystal/$id", params: { id: crystal.id } });
                      settingsWindow.close();
                    }
                    if (key === "agents") setAgents(true);
                    if (key === "now") void run({ action: "now" }, t("team.synced"));
                    if (key === "sync") {
                      if (remote.sync) setLeaving("disable");
                      else void run({ action: "enable" }, t("team.synced"));
                    }
                    if (key === "reconnect") setReconnecting("asked");
                    if (key === "disconnect") setLeaving("disconnect");
                    if (key === "rename") onRename?.(menu.current);
                  }}
                >
                  <Dropdown.Item id="about" textValue={t("crystals.about_page")}>
                    <Label>{t("crystals.about_page")}</Label>
                  </Dropdown.Item>
                  {setsRights && (
                    <Dropdown.Item id="agents" textValue={t("rights.agents")}>
                      <Label>{t("rights.agents")}</Label>
                    </Dropdown.Item>
                  )}
                  {remote.sync ? (
                    <Dropdown.Item id="now" textValue={t("team.now")}>
                      <Label>{t("team.now")}</Label>
                    </Dropdown.Item>
                  ) : null}
                  <Dropdown.Item id="sync" textValue={remote.sync ? t("team.sync_off") : t("team.sync_on")}>
                    <Label>{remote.sync ? t("team.sync_off") : t("team.sync_on")}</Label>
                  </Dropdown.Item>
                  {onRename && (
                    <Dropdown.Item id="rename" textValue={t("crystals.rename")}>
                      <Label>{t("crystals.rename")}</Label>
                    </Dropdown.Item>
                  )}
                  <Dropdown.Item id="reconnect" textValue={t("team.reconnect")}>
                    <Label>{t("team.reconnect")}</Label>
                  </Dropdown.Item>
                  <Dropdown.Item id="disconnect" textValue={t("team.disconnect")}>
                    <Label>{t("team.disconnect")}</Label>
                  </Dropdown.Item>
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
          )}
        </span>
      </div>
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
        <div className="teamsec__part" data-need={crystal.id} tabIndex={-1}>
          {records.isError && <p role="alert">{t("region.offline")}</p>}
          {records.data?.records
            .filter((r) => r.state === "rejected")
            .map((r) => (
              <div key={r.ref} className="teamrow">
                <button
                  type="button"
                  className="linkbtn"
                  onClick={() => {
                    settingsWindow.close();
                    void navigate(recordPath(r.ref));
                  }}
                >
                  {r.label || r.ref}
                </button>
                <span className="teamrow__meta">{r.reason}</span>
              </div>
            ))}
        </div>
      )}
      {/* «pending»: the row already says «N записей не отправлены» */}
      {(steps.length > 0 || (state !== "in_sync" && state !== "pending")) && (
        <div className="teamrow__do" data-state={state}>
          <p>{line}</p>
          {state === "conflict" && <RawDetails text={remote.error} />}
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
          {keyed && (
            <Button size="sm" variant="ghost" isPending={busy} onPress={() => void byKey()}>
              <Icon name="link" />
              {t("team.connect_do")}
            </Button>
          )}
          {person && !keyed && ["other_server", "history_changed", "revoked", "detached"].includes(state) && (
            <Button size="sm" variant="ghost" onPress={() => setReconnecting("asked")}>
              <Icon name="link" />
              {t("team.reconnect")}
            </Button>
          )}
          {person && state === "off" && (
            <Button
              size="sm"
              variant="ghost"
              isPending={busy}
              onPress={() => void run({ action: "enable" }, t("team.synced"))}
            >
              {t("team.sync_on")}
            </Button>
          )}
          {/* in brief no exchange would say «no connection»: the address is offered at once. An address that did not
              answer «Перейти» can be a mistyped one: the next statement goes into the same field */}
          {person && (state === "offline" || state === "off") && (!remote.moved || failure) && (
            <Suspense fallback={null}>
              <MovedLook crystal={crystal.id} onFound={(url) => void go(url)} />
            </Suspense>
          )}
        </div>
      )}
      {failure && (
        <p className="cryrow__error" role="alert">
          {failure}
        </p>
      )}
      <Agents of={crystal} open={agents} onClose={() => setAgents(false)} />
      <Suspense fallback={null}>
        {open && (
          <TeamSection
            place={{ kind: "remote", crystal: crystal.id }}
            teamRole={remote.role as "reader" | "member" | "admin" | null}
            me={remote.member ?? null}
            device={remote.device ?? null}
          />
        )}
        {leaving && (
          <LeaveDialog
            crystal={crystal}
            action={leaving}
            crystals={crystals}
            onClose={() => setLeaving(null)}
            onDone={(text) => {
              setLeaving(null);
              onStatus(text);
            }}
          />
        )}
        {going && (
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
        )}
        {reconnecting && (
          <ConnectDialog
            refused={reconnecting === "refused"}
            onClose={(text) => {
              setReconnecting(null);
              if (text) onStatus(text);
            }}
          />
        )}
      </Suspense>
    </li>
  );
}
