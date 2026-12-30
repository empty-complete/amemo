import type { ReactNode } from "react";
import { Focusable } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { cure, errorText } from "../../api/errors";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import { useCrystalDot } from "../../ui/crystal/signals";
import type { CrystalState } from "../../ui/crystal/state";
import { IconButton, Tip } from "../../ui/IconButton";
import { Icon, type IconName } from "../../ui/icons";
import { Swap } from "../../ui/motion/Swap";
import { clientName } from "../chat/api";
import { chatError } from "../chat/chatError";
import { modelLimit } from "../chat/jobState";
import type { Power } from "../keeper/power";
import { reasonBase } from "../maintenance/api";
import { settingsWindow } from "../settings/store";
import { remark } from "../write/submitQueue";
import { doing, type State, wantsAccount } from "./states";
import { Reload } from "./Trouble";
import { useTools } from "./tools";
import type { Wait } from "./wait";
import { hourOf } from "./when";

export type Look = {
  /** null — nothing was asked yet. */
  state: State | null;
  /** There are words of the answer that comes. */
  writes: boolean;
  /** What he does, as the service calls it. */
  stage?: string | null;
  /** The question waits for the end of a limit. */
  wait?: Wait;
  /** No answer can come at all. */
  off: boolean;
  /** The work has a card of its own, which tells how far it is. */
  told?: boolean;
};

export function figure({ state, writes, wait, off }: Look): CrystalState {
  if (wait || off) return "sleeping";
  if (state?.is === "thinks") return writes ? "answering" : "thinking";
  return state?.is === "failed" ? "error" : "idle";
}

/** The settings where an account and a model are chosen. */
const toSettings = () => settingsWindow.open("keeper");

/** A deed no icon says. */
function WordButton({ children, main }: { children: ReactNode; main?: boolean }) {
  return (
    <button type="button" className="tbtn" data-main={main || undefined} onClick={toSettings}>
      {children}
    </button>
  );
}

/** «Войти»: to whom, says its hint. */
function SignIn({ client, main }: { client?: string; main?: boolean }) {
  const { t } = useTranslation();
  const to = client && t("talk.sign_in_to", { name: clientName(client) });
  return (
    <Tip text={to ?? ""} placement="top" isDisabled={!to}>
      <Focusable>
        <button
          type="button"
          className="tbtn"
          data-main={main || undefined}
          aria-label={to}
          onClick={toSettings}
        >
          {t("talk.sign_in")}
        </button>
      </Focusable>
    </Tip>
  );
}

/** He is not there: why, and the one way to have him. reason: he is signed in, and something else is wrong. */
export function Off({ power, reason, client }: { power: Power; reason?: string | null; client?: string }) {
  const { t } = useTranslation();
  if (power.state === "reading") return null;
  if (power.state === "off") {
    const start = () => power.turnOn().catch((e) => remark(errorText(e, t("region.offline")), true));
    return (
      <div className="talk__off">
        <p>{t("keeper.idle")}</p>
        <button type="button" className="tbtn" data-main disabled={power.pending} onClick={start}>
          {t("keeper.turn_on")}
        </button>
      </div>
    );
  }
  const other = reason && !wantsAccount(reasonBase(reason));
  return (
    <div className="talk__off">
      <p>
        {other
          ? t(`maintenance.reason.${reasonBase(reason)}`, { defaultValue: t("chat.offline") })
          : t("talk.off")}
      </p>
      {other ? <WordButton main>{t("keeper.settings_link")}</WordButton> : <SignIn client={client} main />}
    </div>
  );
}

function Cloud({ children }: { children: ReactNode }) {
  return (
    <span className="tcloud">
      <i aria-hidden="true" />
      <i aria-hidden="true" />
      <span>{children}</span>
    </span>
  );
}

/** He under the last bubble, and beside him what he does or what became of the question. One figure: from the middle of
 * an empty talk it goes to its place. */
export function Him({
  look,
  tell,
  rest,
  again,
  client,
}: {
  look: Look;
  /** What to do in an empty talk; null — somebody else says it. */
  tell: ReactNode;
  /** The deeds of a ready answer; one that is done already is a sign. */
  rest: { icon: IconName; label: string; press?: () => void }[];
  /** The last question once more, where that can be done. */
  again?: () => void;
  /** The program his last question went to. */
  client?: string;
}) {
  const { t, i18n } = useTranslation();
  const tools = useTools();
  const dot = useCrystalDot();
  const { state, wait } = look;
  const empty = !state;
  const thinks = state?.is === "thinks" && !look.writes && !look.told;
  const bad = state?.is === "failed" && !wait ? state : null;
  const reason = bad ? reasonBase(bad.reason) : "";
  const account = wantsAccount(reason);
  const said = !wait && (state?.is === "stopped" || state?.is === "interrupted") ? state.is : null;
  const words = () => {
    if (wait)
      return (
        <Cloud>
          {t("talk.limit", { name: wait.name })}{" "}
          <span className="tcloud__line">
            {t("talk.limit_until", { time: hourOf(wait.until, i18n.language) })}
          </span>
        </Cloud>
      );
    if (thinks)
      return (
        <Cloud>
          <Swap>{t(`talk.${doing(look.stage)}`)}</Swap>
        </Cloud>
      );
    return said && t(`talk.${said}`);
  };
  const sorry =
    bad &&
    (reason === "usage_limit"
      ? modelLimit(t, client)
      : bad.error
        ? chatError(bad.error)
        : t([`chat.errors.${reason}`, `maintenance.reason.${reason}`], { defaultValue: t("talk.failed") }));
  const help = cure(sorry ?? "");
  return (
    // biome-ignore lint/a11y/useSemanticElements: he and his words belong together, it is no field of a form
    <div
      className="him"
      role="group"
      aria-label={t("talk.he")}
      data-is={empty ? "empty" : thinks || wait ? "cloud" : bad || said ? "said" : "rest"}
    >
      <span className="him__cat">
        <CatalystCrystal state={figure(look)} size={empty ? 128 : 40} dot={dot} decorative />
      </span>
      {empty && tell}
      <div className="him__say">
        <span role="status">{words()}</span>
        {bad && (
          <span className="him__bad" role="alert">
            {sorry}
          </span>
        )}
        {again && (said || (bad && !account && help === "retry")) && (
          <IconButton
            className="tic"
            icon="refresh"
            label={t("talk.retry")}
            placement="top"
            isDisabled={!tools.free}
            onPress={again}
          />
        )}
        {!said &&
          !bad &&
          rest.map(({ icon, label, press }) =>
            press ? (
              <IconButton
                key={icon}
                className="him__act"
                icon={icon}
                label={label}
                placement="top"
                isDisabled={icon === "refresh" && !tools.free}
                onPress={press}
              />
            ) : (
              <span key={icon} className="him__done" role="img" aria-label={label} data-tip={label}>
                <Icon name={icon} />
              </span>
            ),
          )}
      </div>
      {wait && <WordButton>{t(wait.model ? "talk.model" : "talk.account")}</WordButton>}
      {bad && help === "reload" && <Reload />}
      {bad && account && !look.off && <SignIn client={client || tools.profile.split(":")[0]} />}
      {bad && reason === "model_unavailable" && <WordButton>{t("talk.model")}</WordButton>}
    </div>
  );
}
