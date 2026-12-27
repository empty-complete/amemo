// Мастер подключения (решение владельца 15 декабря): при первом запуске и один раз после обновления; позже — из
// «Подключений». Каждый шаг — одно предложение и «Принять» / «Пропустить»; «Принять» выбрано заранее (фокус), но
// ничего не делается без нажатия. Шаги: (а) подключить найденные программы одним «Принять»; (б) доступ облачным
// чатам — только если служба его умеет (GET /cloud-access не 404); (в) итог: что подключено и что осталось.
import { Button } from "@heroui/react";
import { Fragment, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { Icon } from "../../ui/icons";
import { ProviderMark } from "../../ui/ProviderMark";
import { useCopy } from "../../ui/useCopy";
import {
  addressPending,
  CHECKING,
  claudeLink,
  detailKey,
  openedHere,
  policyPage,
  waitKey,
} from "../cloud/api";
import { LinkFallback, useChatPage, useOpenLink } from "../cloud/OpenLink";
import { ProfileConsent } from "../keeper/ProfileConsent";
import { CLOUD_CHATS, settingsWindow } from "../settings/store";
import {
  type ConnectionResult,
  type ConnectionRow,
  cloudStep,
  markOf,
  toConnect,
  toDecide,
  useCloudAccess,
  useCloudStart,
  useCloudStop,
  useCloudWindow,
  useConnectionActions,
  useConnections,
  useRowsFollowCloud,
} from "./connections";
import { Refusal } from "./Outcome";
import "../cloud/i18n/load";
import "./i18n/load";
import "../write/write.css";
import "./connections.css";
// the team builder at the last step shows Catalyst refusals (team_changed, remote_refused) by their texts
import "../chat/dialogue-i18n/CatalystTexts";

type Step = "connect" | "cloud" | "done";
type Answer = "accepted" | "skipped";

/** What «Принять» does with a found program: its settings are fixed, its old plugin is updated, or it is connected. */
const willBe = (p: ConnectionRow) =>
  p.actions.includes("update_plugin")
    ? "will_update"
    : p.actions.includes("fix")
      ? "will_fix"
      : "will_connect";

export function ConnectionWizard({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const list = useConnections();
  const act = useConnectionActions();
  const cloud = useCloudAccess(true);
  useRowsFollowCloud(cloud.data);
  const start = useCloudStart();
  const stop = useCloudStop();
  const chat = useCloudWindow();
  const link = useOpenLink();
  const page = useChatPage();
  const { copy, message } = useCopy(t("connections.copy_failed"));
  const programs = toConnect(list.data?.programs ?? []);
  const decide = toDecide(list.data?.programs ?? []);
  // every program found on this computer: those already connected are shown with a check and stay as they are
  // what «Принять» connects comes first and says so; the other found programs follow, dimmed
  const found = (list.data?.programs ?? [])
    .filter((p) => p.kind === "agent" && p.installed)
    .sort(
      (a, b) => Number(programs.some((x) => x.id === b.id)) - Number(programs.some((x) => x.id === a.id)),
    );
  const hasCloud = cloudStep(cloud.data);
  // the cloud check decides whether the cloud step exists: the buttons wait for it, so a quick press does not
  // skip the step or finish the wizard before the answer (opened by hand, the gate did not wait for it)
  const first: Step = programs.length ? "connect" : hasCloud ? "cloud" : "done";
  const [step, setStep] = useState<Step | null>(null);
  const [opened, setOpened] = useState(false);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [results, setResults] = useState<ConnectionResult[]>([]);
  /** Programs whose plugin was old at «Принять»: their failure is about the update. */
  const [old, setOld] = useState<string[]>([]);
  const current = step ?? first;

  const next = (from: Step, answer: Answer) => {
    setAnswers((a) => ({ ...a, [from]: answer }));
    setStep(from === "connect" && hasCloud ? "cloud" : "done");
  };
  const acceptConnect = () => {
    setOld(programs.filter((p) => p.actions.includes("update_plugin")).map((p) => p.id));
    act.connect.mutate("all", {
      onSuccess: (done) => {
        setResults(done.results);
        next("connect", "accepted");
      },
    });
  };
  const finish = () => {
    act.finishWizard.mutate(answers);
    onClose();
  };
  // the chat's sign-in request waits in «Облачные чаты»: close the wizard (access stays open) and go there
  const toSignIns = () => {
    act.finishWizard.mutate({ ...answers, cloud: "accepted" });
    onClose();
    settingsWindow.open(CLOUD_CHATS);
  };
  // «Добавить в Claude» at the last step: the page of Claude and the ten minutes for its sign-in in one press,
  // then the place where its request will wait, and the link itself if the page did not open
  const addToClaude = (url: string) => {
    page.open(claudeLink(url)); // first: a browser opens a page only inside the press itself
    chat.mutate(undefined, { onSuccess: toSignIns });
  };
  const s = cloud.data;
  // decided by the state, not by the address field: the service keeps a remembered address while the helper starts
  // again or asks to sign in (recheck F1). Only «starting» with the checking detail means the helper gave this
  // address now and the service checks it from the internet (minutes for a new name)
  const checking = !!s?.enabled && s.state === "starting" && s.detail === CHECKING;
  // access was opened by «Принять» in this wizard: only then may «Пропустить» or Escape close it again. Access that
  // was on before the wizard opened (a restart, a lost address coming back) is never closed here (recheck C2)
  const waiting = addressPending(s);
  const policy = s ? policyPage(s) : null;
  const keep = waiting && !opened;
  const accept = () => {
    // only access that was off at the press counts as opened here: enabled with an error (a busy port, a lost
    // address) was on before the wizard, and Escape or «Пропустить» must not close it
    if (!s?.enabled) setOpened(true);
    start.mutate();
  };
  // closed by Escape or a click outside while the address this wizard asked for is still being made: close access
  // too, as «Пропустить» does, so access never stays on without an address (recheck N3)
  const dismiss = () => {
    if (current === "cloud" && opened && (start.isPending || (waiting && !checking))) stop.mutate();
    finish();
  };
  const left = results.filter((r) => r.ok && r.left);
  const failed = results.filter((r) => !r.ok && r.left !== "decide");
  const connected = results.filter((r) => r.ok && !r.left);
  const nameOf = (id: string) => list.data?.programs.find((p) => p.id === id)?.name ?? id;
  // access for cloud chats is on (opened here or before): the summary says so, never «nothing was changed»
  const cloudOpened = !!s?.enabled;
  const claude = list.data?.programs.find((p) => p.id === "claude-web");
  const addClaude = s?.state === "on" && claude?.state !== "connected" ? s.connector_url : null;
  return (
    <ModalOverlay isOpen onOpenChange={(open) => !open && dismiss()} isDismissable className="modal-overlay">
      <Modal className="modal connwiz">
        <Dialog className="modal__in" aria-describedby="connwiz-text">
          <Heading slot="title">{t("connections.wizard.title")}</Heading>
          {current === "connect" && (
            <>
              <p id="connwiz-text">{t("connections.wizard.connect")}</p>
              <ul className="connwiz__marks" aria-label={t("connections.found")}>
                {found.map((p) => {
                  const will = programs.some((x) => x.id === p.id);
                  const ready =
                    (p.state === "connected" || p.state === "never_called") &&
                    !will &&
                    !decide.some((x) => x.id === p.id);
                  return (
                    <li key={p.id} className="connwiz__mark" data-will={will}>
                      <ProviderMark id={markOf(p.id)} size={20} />
                      <span>{p.name}</span>
                      {will ? (
                        <span className="connwiz__note connwiz__will">
                          {t(`connections.wizard.${willBe(p)}`)}
                        </span>
                      ) : ready ? (
                        <span className="connwiz__note muted">
                          <Icon name="check" size={13} />
                          {t("connections.wizard.already")}
                        </span>
                      ) : decide.some((x) => x.id === p.id) ? (
                        <span className="connwiz__note connwiz__ask">
                          <Icon name="warn" size={13} />
                          {t("connections.wizard.decide")}
                        </span>
                      ) : (
                        p.state === "manual_entry" && (
                          <span className="connwiz__note connwiz__ask">
                            <Icon name="warn" size={13} />
                            {t("connections.wizard.by_hand")}
                          </span>
                        )
                      )}
                    </li>
                  );
                })}
              </ul>
              {act.connect.error && (
                <p className="conn__error" role="alert">
                  {errorText(act.connect.error, t("region.offline"))}
                </p>
              )}
              <div className="connwiz__actions">
                <Button
                  variant="ghost"
                  onPress={() => next("connect", "skipped")}
                  isDisabled={act.connect.isPending || cloud.isPending}
                >
                  {t("connections.wizard.skip")}
                </Button>
                <Button
                  autoFocus
                  isPending={act.connect.isPending}
                  isDisabled={cloud.isPending}
                  onPress={acceptConnect}
                >
                  {t("connections.wizard.accept")}
                </Button>
              </div>
            </>
          )}
          {current === "cloud" && s && (
            <>
              {/* the text changes with the helper's state while the focused button keeps its place: announce it */}
              <p id="connwiz-text" aria-live="polite">
                {s.state === "on"
                  ? t("connections.wizard.cloud_on")
                  : waiting
                    ? t(waitKey(s, `connections.wizard.cloud_${s.state}`))
                    : s.detail
                      ? t(`cloud.detail.${detailKey(s.detail)}`)
                      : s.own_address
                        ? t("connections.wizard.cloud_own")
                        : t("connections.wizard.cloud")}
              </p>
              {s.state === "on" && s.connector_url && (
                <p className="connwiz__url">
                  <code>{s.connector_url}</code>
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={() => void copy(s.connector_url ?? "", t("connections.copied"))}
                    aria-label={t("connections.copy")}
                  >
                    <Icon name="copy" />
                  </Button>
                  <span aria-live="polite" className="muted">
                    {message}
                  </span>
                </p>
              )}
              {/* after «Подключить чат»: until when, and where the chat's sign-in waits for the person (the list lives
                  in «Облачные чаты», not in this dialog); before the press the button says it */}
              {s.state === "on" && s.window_until && (
                <p className="muted">
                  {t("cloud.window_open", {
                    time: new Date(s.window_until).toLocaleTimeString(i18n.language, {
                      hour: "2-digit",
                      minute: "2-digit",
                    }),
                  })}
                </p>
              )}
              {s.state === "on" && s.window_until && (
                <p className="connwiz__allow">
                  <span>{t("connections.wizard.chat_allow")}</span>
                  <Button size="sm" variant="outline" onPress={toSignIns}>
                    {t("connections.wizard.to_sign_ins")}
                  </Button>
                </p>
              )}
              {/* the consent page may say that all is set already: then the policy is left */}
              {waiting && policy && !policy.only && (
                <p className="connwiz__allow">
                  <Button size="sm" variant="outline" onPress={() => link.open(policy.url)}>
                    <Icon name="external" />
                    {t("cloud.policy")}
                  </Button>
                </p>
              )}
              {s.enabled && (s.state === "needs_sign_in" || s.state === "needs_approval") && (
                <LinkFallback url={openedHere(s, link.opened)} />
              )}
              {(start.error || chat.error) && (
                <p className="conn__error" role="alert">
                  {errorText(start.error || chat.error, t("region.offline"))}
                </p>
              )}
              <div className="connwiz__actions">
                {s.state === "on" ? (
                  <>
                    <Button
                      variant="ghost"
                      isPending={chat.isPending}
                      isDisabled={!!s.window_until}
                      onPress={() => {
                        page.forget();
                        chat.mutate();
                      }}
                    >
                      <Icon name={s.window_until ? "check" : "plus"} />
                      {t("cloud.connect")}
                    </Button>
                    <Button autoFocus onPress={() => next("cloud", "accepted")}>
                      {t("connections.wizard.next")}
                    </Button>
                  </>
                ) : s.enabled && (s.state === "needs_sign_in" || s.state === "needs_approval") ? (
                  <>
                    {keep ? (
                      <Button variant="ghost" onPress={() => next("cloud", "accepted")}>
                        {t("connections.wizard.next")}
                      </Button>
                    ) : (
                      <Button
                        variant="ghost"
                        onPress={() => {
                          stop.mutate();
                          next("cloud", "skipped");
                        }}
                      >
                        {t("connections.wizard.skip")}
                      </Button>
                    )}
                    <Button
                      autoFocus
                      isDisabled={!s.action_url}
                      onPress={() => s.action_url && link.open(s.action_url)}
                    >
                      <Icon name="external" />
                      {t(policy?.only ? "cloud.policy" : `connections.wizard.open_${s.state}`)}
                    </Button>
                  </>
                ) : checking || keep ? (
                  // the address exists and is being checked from the internet: going on leaves access open (the
                  // status-bar icon keeps reporting it)
                  <Button autoFocus onPress={() => next("cloud", "accepted")}>
                    {t("connections.wizard.next")}
                  </Button>
                ) : (
                  <>
                    <Button
                      variant="ghost"
                      onPress={() => {
                        if (opened && s.enabled && s.state === "starting") stop.mutate();
                        next("cloud", "skipped");
                      }}
                      isDisabled={start.isPending}
                    >
                      {t("connections.wizard.skip")}
                    </Button>
                    <Button
                      autoFocus
                      isPending={start.isPending || (s.enabled && s.state === "starting")}
                      onPress={accept}
                    >
                      {t("connections.wizard.accept")}
                    </Button>
                  </>
                )}
              </div>
            </>
          )}
          {current === "done" && (
            <>
              <p id="connwiz-text">
                {connected.length || left.length
                  ? t("connections.wizard.done")
                  : cloudOpened
                    ? t("connections.wizard.done_cloud")
                    : t("connections.wizard.done_none")}
              </p>
              {/* what was connected right under «Готово», then what is left; the Catalyst's team and Git stay in its
                  settings; «Цифровой портрет» closes the step */}
              {connected.length > 0 && (
                <ul className="connwiz__marks">
                  {connected.map((r) => (
                    <li key={r.program} className="connwiz__mark">
                      <Icon name="check" size={13} />
                      {nameOf(r.program)}
                    </li>
                  ))}
                </ul>
              )}
              {cloudOpened && (connected.length > 0 || left.length > 0) && (
                <p>{t("connections.wizard.done_cloud")}</p>
              )}
              {left.map((r) => (
                <Fragment key={r.program}>
                  <p className="conn__problem">
                    <Icon name="info" size={13} />
                    <span>{t(`connections.left.${r.left}`)}</span>
                  </p>
                  {/* the plugin file the person uploads: where it lies */}
                  {r.left === "upload_plugin" && r.notes[0] && (
                    <p className="conn__detail muted">{r.notes[0]}</p>
                  )}
                </Fragment>
              ))}
              {results
                .filter((r) => r.left === "decide" && r.program === "claude-desktop")
                .map((r) => (
                  <p key={r.program} className="conn__problem">
                    <Icon name="info" size={13} />
                    <span>{t("connections.left.one_app")}</span>
                  </p>
                ))}
              {decide.map((r) => (
                <p key={r.id} className="conn__problem">
                  <Icon name="warn" size={13} />
                  <span>{t("connections.left.decide", { name: r.name })}</span>
                </p>
              ))}
              {failed.map((r) => (
                <Fragment key={r.program}>
                  <p className="conn__error">{nameOf(r.program)}</p>
                  <Refusal
                    said={old.includes(r.program) ? "not_updated" : "not_connected"}
                    reason={r.error}
                  />
                </Fragment>
              ))}
              {chat.error && (
                <p className="conn__error" role="alert">
                  {errorText(chat.error, t("region.offline"))}
                </p>
              )}
              <ProfileConsent />
              <div className="connwiz__actions">
                {addClaude && (
                  <Button variant="outline" isPending={chat.isPending} onPress={() => addToClaude(addClaude)}>
                    <Icon name="external" />
                    {t("cloud.add_claude")}
                  </Button>
                )}
                <Button autoFocus isDisabled={cloud.isPending} onPress={finish}>
                  {t("connections.wizard.close")}
                </Button>
              </div>
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
