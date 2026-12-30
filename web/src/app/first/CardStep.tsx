// The first step «Ваша Pass Card»: the card itself is the form, only the name is asked for. «Готово» signs it (the
// first signature makes the key) and shows it to nobody. «Уже есть» takes the link of another computer, the key
// file or the 12 words. What fails never holds the person: the name is kept, one line says it, «Дальше» goes on.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, Suspense, useEffect, useRef, useState } from "react";
import { Dialog, Heading } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import { goOn, keepDraft, type OwnCard, ownCard, ownFace, PEOPLE, signCard } from "../../features/people/api";
import { PassCard } from "../../features/people/PassCard";
import { cardRefusal } from "../../features/people/refused";
import type { CardLine } from "../../features/people/words";
import { shownId } from "../../features/settings/identity/api";
import { DoorCode, EnterKey, SaveKey } from "../../features/settings/identity/lazy";
import { useProfileName } from "../../features/settings/profile";
import { InfoTip } from "../../ui/InfoTip";
import { Leaving } from "../../ui/Leaving";
import { Window } from "../../ui/Window";
import "./i18n/load";
import "../../features/write/write.css";
import "./first.css";

const identity = {
  queryKey: ["identity"],
  queryFn: async () => data(await api.GET("/identity")),
  retry: false,
};

export function CardStep({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useQuery(identity);
  const own = useQuery({ ...ownCard, retry: false });
  const profile = useProfileName();
  const clouds = useQuery(q.crystals()).data?.crystals.some((c) => c.remote);
  // what was typed here goes over what the service has: a name of 0.1.0a19, «Чем занимаетесь» written before
  const [typed, setTyped] = useState<Partial<Record<CardLine, string>>>({});
  const [signed, setSigned] = useState<OwnCard | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // signing failed for a reason the person cannot mend here
  const [stuck, setStuck] = useState(false);
  const [open, setOpen] = useState<null | "enter" | "save">(null);
  const [saved, setSaved] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const next = useRef<HTMLButtonElement>(null);

  /** The words on the card: what was typed here, else what the service has. */
  const words = (from: OwnCard | undefined) => {
    const kept = from && ownFace(from, "");
    const say = (line: CardLine) => typed[line] ?? kept?.[line] ?? "";
    return { about: say("about"), site: say("site"), link: say("link") };
  };
  const name = typed.name ?? profile.name;
  const cannot = me.data?.card_step === "cannot";
  const renamed = !!me.data && name.trim() !== me.data.name;

  useEffect(() => card.current?.querySelector("input")?.focus(), []);
  useEffect(() => {
    if (signed) next.current?.focus();
  }, [signed]);

  /** On without a key. The mark is for the next start only: a service that does not answer stops nobody. */
  const leave = async () => {
    await goOn().catch(() => undefined);
    void qc.invalidateQueries({ queryKey: identity.queryKey });
    onDone();
  };
  const refuse = (e: unknown) => {
    const code = e instanceof ApiError ? e.code : undefined;
    // the words on the card are refused: the person mends them here; anything else is no reason to stay
    const mend = e instanceof ApiError && e.status === 400;
    setStuck(!mend);
    if (code === "key_elsewhere") setError(t("first.elsewhere"));
    else if (code === "no_work") setError(t("first.cannot"));
    else setError(mend || code === "later" ? cardRefusal(e, t, false) : t("first.failed"));
  };
  /** The name goes to the service first and stays there when the signature fails; with no service, in the browser. */
  const keepName = async () => {
    if (me.data && !renamed) return true;
    try {
      await profile.setName(name.trim(), !!clouds);
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) {
        refuse(e);
        if (e.code !== "hidden_character") setError(t("join.bad_name"));
        return false;
      }
      profile.keep(name.trim());
      if (cannot) return true; // «Дальше» is the only way here: it holds nobody
      refuse(e);
      return false;
    }
  };
  const sign = async () => {
    if (!(await keepName())) return;
    if (cannot) return leave();
    try {
      // not read yet: «Чем занимаетесь» written earlier must not be lost under an empty line
      const from = own.data ?? (await qc.fetchQuery<OwnCard>(ownCard));
      await keepDraft({ ...words(from), where: from.draft.where ?? [], was: from.draft.was });
      const mine = await signCard();
      setSigned(mine);
      qc.setQueryData(ownCard.queryKey, mine);
      void qc.invalidateQueries({ queryKey: identity.queryKey });
      void qc.invalidateQueries({ queryKey: PEOPLE });
    } catch (e) {
      refuse(e);
    }
  };
  const write = (line: CardLine, value: string) => {
    if (!busy) setTyped((before) => ({ ...before, [line]: value }));
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (signed) return onDone();
    if (!name.trim() || busy || own.isPending) return;
    setBusy(true);
    setError("");
    await sign();
    setBusy(false);
  };
  /** After «Уже есть»: with a key here, or with the id of the link, the step is over. */
  const entered = async () => {
    setOpen(null);
    for (const key of [q.session().queryKey, PEOPLE, q.crystals().queryKey])
      void qc.invalidateQueries({ queryKey: key });
    const now = await qc.fetchQuery({ ...identity, staleTime: 0 }).catch(() => null);
    if (now?.card_step === "passed") onDone();
  };

  const shown = signed ? ownFace(signed, name) : { name, ...words(own.data), draft: true };
  return (
    <Window className="modal first" isDismissable={false} isKeyboardDismissDisabled>
      <Dialog className="first__in">
        <form className="first__stage" onSubmit={(e) => void submit(e)}>
          <div ref={card}>
            <PassCard {...shown} hang onChange={signed ? undefined : write} />
          </div>
          <div className="first__side" key={signed ? "signed" : "card"}>
            <Heading slot="title">{t(signed ? "first.signed" : "first.title")}</Heading>
            {(error || (cannot && !signed)) && (
              <p className={error ? "fielderr" : undefined} role={error ? "alert" : undefined}>
                {error || t("first.cannot")}
              </p>
            )}
            {!signed && renamed && clouds && !!name.trim() && <p>{t("first.everywhere")}</p>}
            <div className="first__acts" data-signed={!!signed || undefined}>
              <Button ref={next} type="submit" isPending={busy} isDisabled={!name.trim() || own.isPending}>
                {t(signed || cannot ? "first.next" : "first.done")}
              </Button>
              {signed && !saved && (
                <span className="first__key">
                  <Button variant="outline" onPress={() => setOpen("save")}>
                    {t("first.save")}
                  </Button>
                  <InfoTip tone="warning" label={t("first.why")} align="end">
                    {t("first.only_here")}
                  </InfoTip>
                </span>
              )}
              {!signed && !cannot && (
                <Button variant="ghost" isDisabled={busy} onPress={() => setOpen("enter")}>
                  {t("first.have")}
                </Button>
              )}
              {!signed && !cannot && stuck && (
                <Button variant="ghost" isDisabled={busy} onPress={() => void leave()}>
                  {t("first.next")}
                </Button>
              )}
            </div>
            {saved && <p role="status">{t("first.saved")}</p>}
          </div>
        </form>
        <Suspense fallback={null}>
          <DoorCode />
          <Leaving>
            {open === "enter" ? (
              <EnterKey
                link
                personal={me.data?.personal ?? 0}
                hasKey={false}
                onClose={() => setOpen(null)}
                onDone={() => void entered()}
              />
            ) : (
              open === "save" && (
                <SaveKey
                  shown={shownId(signed?.id)}
                  locked={false}
                  onClose={() => setOpen(null)}
                  onSaved={(now) => {
                    setOpen(null);
                    if (now) setSaved(true);
                    void qc.invalidateQueries({ queryKey: identity.queryKey });
                  }}
                />
              )
            )}
          </Leaving>
        </Suspense>
      </Dialog>
    </Window>
  );
}
