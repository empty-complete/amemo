// «Подключить кристалл»: one field takes an invitation link (or a bare server address, then «Код» appears); a pasted
// link is checked at once. Then what the server says — the crystal, the role, the line of this person there — and the
// field «Имя», then the first exchange with its progress. The code lives only in this dialog's state: it is never put
// in the address, in storage or in a log. A link from another page (#open=) goes nowhere before «Продолжить».
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { type RemotePreview, refreshTeam, remoteApi } from "../../api/queries/team";
import { Icon } from "../../ui/icons";
import { useProfileName } from "../settings/profile";
import { roleName } from "./words";
import "./i18n/load";
import "./team-dialogs.css";

const LINK = /^\s*(https?:\/\/[^/\s#?]+)\/join\/?#(\S+)\s*$/i;
const ADDRESS = /^\s*(https?:\/\/[^/\s#?]+)\/?\s*$/i;

/** An invitation link https://host/join#code → the address and the code; anything else — null. */
export function splitLink(text: string): { url: string; code: string } | null {
  const m = text.match(LINK);
  return m?.[1] && m[2] ? { url: m[1], code: m[2] } : null;
}

/** The host of a link or an address, for «Сервер: …»; null when it is not one. */
function hostOf(text: string): string | null {
  try {
    return new URL(text.trim()).host || null;
  } catch {
    return null;
  }
}

/** The refusal in the words of this dialog («Доступ», «Окно»); a case it does not name — the service's own text. */
export function connectError(e: unknown, t: (k: string, o?: Record<string, unknown>) => string): string {
  if (!(e instanceof ApiError) || !e.code) return errorText(e, t("region.offline"));
  if (e.code === "identity_taken")
    return t(e.extra.reason === "member" ? "team.error.identity_taken_member" : "team.error.identity_taken");
  if (e.code === "too_many_requests" || e.code === "too_many")
    return t(Number(e.extra.retry_after ?? 0) > 3600 ? "team.error.tomorrow" : "team.error.too_many");
  if (e.code === "bad_address" || e.code === "not_https") return t("team.error.not_https");
  // the window's own short word; the team section keeps the longer team.error.crystal_taken
  if (e.code === "crystal_taken") return t("team.error.crystal_not_its_own");
  const known = [
    "invitation_invalid",
    "identity_mismatch",
    "unreachable",
    "bad_answer",
    "server_old",
    "update_required",
    "crystal_exists",
    "already_connected",
    "connect_unfinished",
  ];
  if (known.includes(e.code)) return t(`team.error.${e.code}`);
  return errorText(e, t("region.offline"));
}

type Step =
  | { kind: "ask" }
  | { kind: "seen"; seen: RemotePreview }
  | { kind: "done"; id: string; name: string };

export function ConnectDialog({
  onClose,
  offered,
}: {
  onClose: (status?: string) => void;
  /** a link that another page put into #open=: shown as «Сервер: …» until «Продолжить» */
  offered?: string;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const ids = useId();
  const profile = useProfileName();
  const [text, setText] = useState("");
  const [code, setCode] = useState("");
  const [waiting, setWaiting] = useState(offered ?? null);
  const [name, setName] = useState<string | null>(null);
  const [rebuilt, setRebuilt] = useState<boolean | null>(null);
  const [step, setStep] = useState<Step>({ kind: "ask" });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ text: string; code?: string; info?: boolean } | null>(null);
  const [unfinished, setUnfinished] = useState<string | null>(null);
  // the first exchange: the crystal's record count grows while the service receives records
  const list = useQuery({ ...q.crystals(), refetchInterval: step.kind === "done" ? 1500 : false });
  const made = step.kind === "done" ? list.data?.crystals.find((c) => c.id === step.id) : undefined;
  const running = step.kind === "done" && (made?.remote?.busy ?? true);
  const seen = step.kind === "seen" ? step.seen : null;
  const bare = !splitLink(text) && ADDRESS.test(text) ? (text.match(ADDRESS)?.[1] ?? "") : "";
  // «Вы там: Анна» — the name on the server stands in the field; otherwise the name of the Profile
  const shownName = name ?? (seen?.member?.name || profile.saved || "");
  const everywhere = !!seen && !seen.connected && !!shownName.trim() && shownName.trim() !== profile.saved;

  const fail = (e: unknown) =>
    setFailure({
      text: connectError(e, t),
      code: e instanceof ApiError ? e.code : undefined,
      info: e instanceof ApiError && e.code === "identity_taken" && e.extra.reason !== "member",
    });

  const check = async (url: string, invitation: string) => {
    if (!url || !invitation) return;
    setBusy(true);
    setFailure(null);
    try {
      const got = await remoteApi.preview(url, invitation);
      setRebuilt(null);
      setName(null);
      setStep({ kind: "seen", seen: got });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  /** A pasted or typed link is checked at once; a bare address waits for «Код». */
  const take = (value: string) => {
    setText(value);
    setFailure(null);
    if (step.kind === "seen") setStep({ kind: "ask" });
    const link = splitLink(value);
    if (link) {
      if (
        !link.url.toLowerCase().startsWith("https://") &&
        !/^http:\/\/(127\.0\.0\.1|localhost)(:|$)/i.test(link.url)
      )
        return setFailure({ text: t("team.error.not_https") });
      setCode(link.code);
      void check(link.url, link.code);
    }
  };
  const target = () => splitLink(text) ?? { url: bare, code: code.trim() };

  const connect = async () => {
    const { url, code: invitation } = target();
    setBusy(true);
    setFailure(null);
    try {
      const done = await remoteApi.connect(url, invitation, {
        rebuilt: seen?.rebuilt ? rebuilt : null,
        name: shownName.trim() || null,
        everywhere,
      });
      setCode("");
      setText("");
      refreshTeam(qc);
      setStep({ kind: "done", id: done.crystal.id, name: done.crystal.name });
    } catch (e) {
      if (e instanceof ApiError && e.code === "connect_unfinished") setUnfinished(seen?.name ?? null);
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const finish = async () => {
    if (!unfinished) return;
    setBusy(true);
    setFailure(null);
    try {
      const done = await remoteApi.finish(unfinished);
      refreshTeam(qc);
      setUnfinished(null);
      setStep({ kind: "done", id: done.crystal.id, name: done.crystal.name });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (busy) return;
    onClose(step.kind === "done" ? t("team.received", { count: made?.atoms ?? 0 }) : undefined);
  };
  const open = () => {
    onClose();
  };

  const canConnect =
    !!seen && !seen.connected && !!shownName.trim() && !busy && (!seen.rebuilt || rebuilt !== null);
  const line = !seen
    ? null
    : seen.connected
      ? t("team.already")
      : seen.you
        ? t("team.you_author", { count: seen.you.author })
        : seen.member?.name
          ? t("team.you_there", { name: seen.member.name })
          : seen.detached
            ? t("team.detached")
            : null;

  return (
    <ModalOverlay isOpen onOpenChange={(o) => !o && close()} isDismissable className="modal-overlay">
      <Modal className="modal teamdlg">
        <Dialog className="modal__in">
          <Heading slot="title">{t("team.connect_title")}</Heading>
          {step.kind === "done" ? (
            <>
              <p className="teamdlg__progress" role="status">
                <Icon
                  name={running ? "refresh" : "check"}
                  className={running ? "teamdlg__spin" : undefined}
                />
                <span>{t(running ? "team.receiving" : "team.received", { count: made?.atoms ?? 0 })}</span>
              </p>
              <div className="crymerge__actions">
                <Button size="sm" onPress={close}>
                  {t("team.close")}
                </Button>
              </div>
            </>
          ) : waiting !== null ? (
            <>
              <p className="teamdlg__seen">{t("team.from_browser", { host: hostOf(waiting) ?? "?" })}</p>
              {failure && (
                <p className="crymerge__error" role="alert">
                  {failure.text}
                </p>
              )}
              <div className="crymerge__actions">
                <Button size="sm" variant="ghost" onPress={close}>
                  {t("team.cancel")}
                </Button>
                <Button
                  size="sm"
                  autoFocus
                  onPress={() => {
                    // a link from another page: only https — the http exception is for an address typed here
                    const link = splitLink(waiting);
                    if (!link?.url.toLowerCase().startsWith("https://"))
                      return setFailure({ text: t("team.error.not_https") });
                    setWaiting(null);
                    setText(waiting);
                    setCode(link.code);
                    void check(link.url, link.code);
                  }}
                >
                  {t("team.go_on")}
                </Button>
              </div>
            </>
          ) : (
            <form
              className="teamdlg__form"
              onSubmit={(e) => {
                e.preventDefault();
                if (seen) void connect();
                else if (bare && code.trim()) void check(bare, code.trim());
              }}
            >
              <label className="teamdlg__field">
                <span>{t("team.link")}</span>
                <input
                  className="fld"
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus
                  value={text}
                  onPaste={(e) => {
                    e.preventDefault();
                    take(e.clipboardData.getData("text"));
                  }}
                  onChange={(e) => take(e.target.value)}
                />
              </label>
              {bare && (
                <label className="teamdlg__field">
                  <span>{t("team.code")}</span>
                  <input
                    className="fld"
                    autoComplete="off"
                    spellCheck={false}
                    value={code}
                    onPaste={(e) => {
                      e.preventDefault();
                      const pasted = e.clipboardData.getData("text").trim();
                      setCode(pasted);
                      void check(bare, pasted);
                    }}
                    onChange={(e) => {
                      setFailure(null);
                      if (step.kind === "seen") setStep({ kind: "ask" });
                      setCode(e.target.value.trim());
                    }}
                  />
                </label>
              )}
              {seen && (
                <dl className="teamdlg__seen">
                  <dd>{t("join.crystal", { crystal: seen.crystal.name ?? "" })}</dd>
                  <dd>{t("join.role", { role: roleName(t, seen.role) })}</dd>
                </dl>
              )}
              {line && <p className="teamdlg__note">{line}</p>}
              {seen?.rebuilt && !seen.connected && (
                <fieldset className="teamdlg__field">
                  <legend>{t("team.rebuilt_question", { name: seen.rebuilt.name })}</legend>
                  <div className="crymerge__actions">
                    <Button
                      size="sm"
                      variant={rebuilt === true ? "primary" : "ghost"}
                      aria-pressed={rebuilt === true}
                      onPress={() => setRebuilt(true)}
                    >
                      {t("team.yes")}
                    </Button>
                    <Button
                      size="sm"
                      variant={rebuilt === false ? "primary" : "ghost"}
                      aria-pressed={rebuilt === false}
                      onPress={() => setRebuilt(false)}
                    >
                      {t("team.no")}
                    </Button>
                  </div>
                </fieldset>
              )}
              {seen && !seen.connected && (
                <label className="teamdlg__field">
                  <span>{t("team.name")}</span>
                  <input
                    className="fld"
                    maxLength={200}
                    autoComplete="name"
                    value={shownName}
                    aria-describedby={everywhere ? `${ids}-everywhere` : undefined}
                    onChange={(e) => {
                      setFailure(null);
                      setName(e.target.value);
                    }}
                  />
                </label>
              )}
              {everywhere && (
                <small id={`${ids}-everywhere`} className="teamdlg__note">
                  {t("team.everywhere")}
                </small>
              )}
              {failure && (
                <p className="crymerge__error" role="alert">
                  {failure.text}
                  {failure.info && (
                    <span className="teamdlg__info" title={t("team.error.taken_info")}>
                      <Icon name="info" size={14} />
                      <span className="sr-only">{t("team.error.taken_info")}</span>
                    </span>
                  )}
                </p>
              )}
              <div className="crymerge__actions">
                <Button size="sm" variant="ghost" onPress={close} isDisabled={busy}>
                  {t("team.cancel")}
                </Button>
                {unfinished ? (
                  <Button size="sm" isPending={busy} onPress={() => void finish()}>
                    {t("team.error.finish")}
                  </Button>
                ) : seen?.connected ? (
                  <Button size="sm" onPress={open}>
                    {t("team.open")}
                  </Button>
                ) : failure?.code === "unreachable" && seen ? (
                  <Button size="sm" type="submit" isPending={busy}>
                    {t("team.retry")}
                  </Button>
                ) : (
                  <Button size="sm" type="submit" isPending={busy} isDisabled={!canConnect}>
                    {t("team.connect_do")}
                  </Button>
                )}
              </div>
            </form>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
