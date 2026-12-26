// «Подключить кристалл»: the server address and the invitation code (a pasted invitation link fills both), then what
// the server says — the crystal and the role — and the name the crystal gets here, then the first exchange with its
// progress. The code lives only in this dialog's state: it is never put in the address, in storage or in a log.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Suspense, useId, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { type RemotePreview, refreshTeam, remoteApi } from "../../api/queries/team";
import { formatDate } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { roleName } from "./words";
import "./i18n/load";
import "./team-dialogs.css";
import { CrystalSummary } from "../versions/lazy";

/** Where to read how to set up a team server: the app cannot create one. */
export const SERVER_HELP = "https://github.com/empty-complete/amemo/blob/main/docs/team-server.md";

/** The guide of the server for the amemo that runs here: the page of its own release tag, so its commands and sizes
 *  fit this version; main when the version is not known yet. */
export function serverHelp(version: string | null | undefined): string {
  return version && /^\d+\.\d+\.\d+((a|b|rc)\d+)?$/.test(version)
    ? SERVER_HELP.replace("/blob/main/", `/blob/v${version}/`)
    : SERVER_HELP;
}

const LINK = /^\s*(https?:\/\/[^/\s#?]+)\/join\/?#(\S+)\s*$/i;

/** An invitation link https://host/join#code → the address and the code; anything else — null. */
export function splitLink(text: string): { url: string; code: string } | null {
  const m = text.match(LINK);
  return m?.[1] && m[2] ? { url: m[1], code: m[2] } : null;
}

const CODES = [
  "bad_address",
  "not_https",
  "unreachable",
  "bad_answer",
  "invitation_invalid",
  "too_many_requests",
  "already_connected",
  "update_required",
  "server_old",
  "crystal_exists",
  "identity_taken",
  "identity_mismatch",
  "crystal_taken",
  "connect_unfinished",
  "connect_failed",
  "rebuilt_question",
];

/** The error in the words of this dialog when the service named its case; otherwise its own text. */
export function connectError(e: unknown, t: (k: string) => string): string {
  if (e instanceof ApiError && e.code && CODES.includes(e.code)) return t(`team.error.${e.code}`);
  return errorText(e, t("region.offline"));
}

type Step =
  | { kind: "ask" }
  | { kind: "seen"; seen: RemotePreview }
  | { kind: "done"; id: string; name: string };

export function ConnectDialog({ onClose }: { onClose: (status?: string) => void }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  const [url, setUrl] = useState("");
  const [code, setCode] = useState("");
  const [label, setLabel] = useState("");
  // «это тот же кристалл, созданный заново?» — asked when the preview names a copy kept here (scenario 4)
  const [rebuilt, setRebuilt] = useState<boolean | null>(null);
  const [step, setStep] = useState<Step>({ kind: "ask" });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  // the first exchange: the crystal's record count grows while the service receives records
  const list = useQuery({ ...q.crystals(), refetchInterval: step.kind === "done" ? 1500 : false });
  const session = useQuery(q.session());
  const made = step.kind === "done" ? list.data?.crystals.find((c) => c.id === step.id) : undefined;
  const running = step.kind === "done" && (made?.remote?.busy ?? true);

  const paste = (text: string, field: "url" | "code") => {
    const link = splitLink(text);
    if (link) {
      setUrl(link.url);
      setCode(link.code);
      return true;
    }
    if (field === "url") setUrl(text);
    else setCode(text.trim());
    return false;
  };
  const edited = () => {
    setFailure("");
    if (step.kind === "seen") setStep({ kind: "ask" });
  };

  const check = async () => {
    setBusy(true);
    setFailure("");
    try {
      const seen = await remoteApi.preview(url.trim(), code.trim());
      setLabel(seen.label);
      setRebuilt(null);
      setStep({ kind: "seen", seen });
      if (seen.connected) setFailure(t("team.error.already_connected"));
    } catch (e) {
      setFailure(connectError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const connect = async () => {
    setBusy(true);
    setFailure("");
    try {
      const done = await remoteApi.connect(
        url.trim(),
        code.trim(),
        label.trim(),
        seen?.rebuilt ? rebuilt : null,
      );
      setCode("");
      refreshTeam(qc);
      setStep({ kind: "done", id: done.crystal.id, name: done.crystal.name });
    } catch (e) {
      setFailure(connectError(e, t));
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (busy) return;
    onClose(
      step.kind === "done" ? t("team.received", { name: step.name, count: made?.atoms ?? 0 }) : undefined,
    );
  };

  const seen = step.kind === "seen" ? step.seen : null;
  const canCheck = !!url.trim() && !!code.trim() && !busy;
  const canConnect =
    !!seen &&
    !seen.connected &&
    !!label.trim() &&
    label.length <= 80 &&
    !busy &&
    (!seen.rebuilt || rebuilt !== null);

  return (
    <ModalOverlay isOpen onOpenChange={(open) => !open && close()} isDismissable className="modal-overlay">
      <Modal className="modal teamdlg">
        <Dialog className="modal__in" aria-describedby={`${ids}-intro`}>
          <Heading slot="title">{t("team.connect_title")}</Heading>
          {step.kind === "done" ? (
            <>
              <p id={`${ids}-intro`} className="teamdlg__progress" role="status">
                <Icon
                  name={running ? "refresh" : "check"}
                  className={running ? "teamdlg__spin" : undefined}
                />
                <span>
                  {t(running ? "team.receiving" : "team.received", {
                    name: step.name,
                    count: made?.atoms ?? 0,
                  })}
                </span>
              </p>
              {/* after the first exchange: what this crystal holds of my records; nothing was replaced */}
              {!running && (
                <Suspense fallback={null}>
                  <CrystalSummary crystal={{ id: step.id, name: step.name }} place="connect" />
                </Suspense>
              )}
              <div className="crymerge__actions">
                <Button size="sm" onPress={close}>
                  {t("team.close")}
                </Button>
              </div>
            </>
          ) : (
            <>
              <p id={`${ids}-intro`} className="teamdlg__muted">
                {t("team.connect_intro")}
              </p>
              <form
                className="teamdlg__form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (seen) void connect();
                  else if (canCheck) void check();
                }}
              >
                <label className="teamdlg__field">
                  <span>{t("team.address")}</span>
                  <input
                    className="fld"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="https://team.example.org"
                    autoFocus
                    value={url}
                    onPaste={(e) => {
                      if (paste(e.clipboardData.getData("text"), "url")) e.preventDefault();
                    }}
                    onChange={(e) => {
                      edited();
                      paste(e.target.value, "url");
                    }}
                  />
                </label>
                <label className="teamdlg__field">
                  <span>{t("team.code")}</span>
                  <input
                    className="fld"
                    autoComplete="off"
                    spellCheck={false}
                    value={code}
                    onPaste={(e) => {
                      if (paste(e.clipboardData.getData("text"), "code")) e.preventDefault();
                    }}
                    onChange={(e) => {
                      edited();
                      paste(e.target.value, "code");
                    }}
                  />
                </label>
                <p className="teamdlg__note">{t("team.link_hint")}</p>
                {seen && (
                  <dl className="teamdlg__seen">
                    <dt>{t("team.crystal")}</dt>
                    <dd>{seen.crystal.name}</dd>
                    <dt>{t("team.role")}</dt>
                    <dd>{roleName(t, seen.role)}</dd>
                  </dl>
                )}
                {seen?.device && <p className="teamdlg__note">{t("team.device")}</p>}
                {seen?.detached && <p className="teamdlg__note">{t("team.detached")}</p>}
                {seen?.rebuilt && !seen.connected && (
                  <fieldset className="teamdlg__field">
                    <legend>{t("team.rebuilt_question", { name: seen.rebuilt.name })}</legend>
                    <p className="teamdlg__note">
                      {t(
                        seen.rebuilt.by === "address" ? "team.rebuilt_by_address" : "team.rebuilt_by_records",
                        {
                          name: seen.rebuilt.name,
                        },
                      )}
                    </p>
                    <label>
                      <input
                        type="radio"
                        name={`${ids}-rebuilt`}
                        checked={rebuilt === true}
                        onChange={() => setRebuilt(true)}
                      />{" "}
                      {t("team.rebuilt_yes")}
                    </label>
                    <label>
                      <input
                        type="radio"
                        name={`${ids}-rebuilt`}
                        checked={rebuilt === false}
                        onChange={() => setRebuilt(false)}
                      />{" "}
                      {t("team.rebuilt_no")}
                    </label>
                  </fieldset>
                )}
                {seen?.expires_at && (
                  <p className="teamdlg__note">
                    {t("team.expires", { date: formatDate(seen.expires_at, i18n.language) })}
                  </p>
                )}
                {seen && !seen.connected && (
                  <label className="teamdlg__field">
                    <span>{t("team.label")}</span>
                    <input
                      className="fld"
                      maxLength={80}
                      value={label}
                      disabled={seen.detached}
                      aria-describedby={`${ids}-label`}
                      onChange={(e) => {
                        setFailure("");
                        setLabel(e.target.value);
                      }}
                    />
                  </label>
                )}
                {seen && !seen.connected && (
                  <small id={`${ids}-label`} className="teamdlg__note">
                    {t("team.label_hint")}
                  </small>
                )}
                {failure && (
                  <p className="crymerge__error" role="alert">
                    {failure}
                  </p>
                )}
                <p className="teamdlg__help">
                  <a href={serverHelp(session.data?.amem_version)} target="_blank" rel="noreferrer">
                    {t("team.server_help")}
                    <Icon name="external" size={12} />
                  </a>
                  <span>{t("team.server_help_note")}</span>
                </p>
                <div className="crymerge__actions">
                  <Button size="sm" variant="ghost" onPress={close} isDisabled={busy}>
                    {t("team.cancel")}
                  </Button>
                  {seen ? (
                    <Button size="sm" type="submit" isPending={busy} isDisabled={!canConnect}>
                      {t("team.connect_do")}
                    </Button>
                  ) : (
                    <Button size="sm" type="submit" isPending={busy} isDisabled={!canCheck}>
                      {t("team.check")}
                    </Button>
                  )}
                </div>
              </form>
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
