// A program is installed or an account signed in in another window: what is said until the person has done it, and how
// it is known that it is done. For the first page of «Каталист» and for «Работа в фоне».
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "../../ui/IconButton";
import { useCopy } from "../../ui/useCopy";
import { type Provider, usable, useAccounts, useWatch } from "./api";

/** asked — the program called itself signed in before that: that it is done is only known when the person comes back. */
type Away = { what: "install" | "signin"; provider: string; command?: string; asked?: boolean };

export function useAway(provider: Provider | undefined, done: (provider: Provider) => void) {
  const { login } = useAccounts();
  const [away, setAway] = useState<Away>();
  const told = useRef(done);
  told.current = done;
  useWatch(!!away);
  const asked = !!away?.asked;
  useEffect(() => {
    if (!asked) return;
    const back = () => setAway((now) => now && { ...now, asked: false });
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [asked]);
  useEffect(() => {
    if (!away || away.asked || away.provider !== provider?.id) return;
    if (away.what === "install" ? !provider.installed : !usable(provider)) return;
    setAway(undefined);
    if (usable(provider)) told.current(provider);
  }, [away, provider]);
  return {
    away,
    leave: () => setAway(undefined),
    install: (page: string) => {
      if (!provider) return;
      window.open(page, "_blank", "noopener,noreferrer");
      setAway({ what: "install", provider: provider.id });
    },
    signIn: async () => {
      if (!provider) return;
      const { opened, command } = await login.mutateAsync(provider.id);
      setAway({
        what: "signin",
        provider: provider.id,
        command: opened ? undefined : command,
        asked: usable(provider),
      });
    },
    opening: login.isPending,
  };
}

/** What is left to do there. */
export function AwayWords({ away }: { away: Away }) {
  const { t } = useTranslation();
  const copy = useCopy(t("signin.copy_failed"));
  if (away.what === "install") return t("keeper.installing");
  const { command } = away;
  if (!command) return t("keeper.signing");
  return (
    <>
      <span>{copy.message || t("keeper.login_command")}</span>
      <code>{command}</code>
      <IconButton
        icon="copy"
        label={t("signin.copy")}
        onPress={() => void copy.copy(command, t("signin.copied"))}
      />
    </>
  );
}
