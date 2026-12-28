// Somebody asks for access: the request on top of the page, the window with the rights it gets, and the code for its
// sign-in page. What stands in the window is what is given.
import { Button } from "@heroui/react";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { InfoTip } from "../../ui/InfoTip";
import { Window, WindowFoot } from "../../ui/Window";
import { allowSignIn, type CloudSignIn } from "../cloud/api";
import { RightsList } from "../rights/RightsList";
import { type Choice, chosen, type Rights } from "../rights/rights";
import { Group, Item, Row } from "../settings/Row";
import { useApps } from "./apps";
import { Guard, useLoss } from "./Guard";
import { AppMark } from "./Mark";
import { askerOf, isOdd, tooOld } from "./state";

/** Whether the request may take the focus: nobody types, and no window or menu stands over the page. */
function mayTakeFocus(el: HTMLElement): boolean {
  const now = document.activeElement;
  if (!now || now === document.body || now.closest("[inert]")) return true;
  if (now.matches('input, textarea, [contenteditable="true"]')) return false;
  const above = now.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]');
  return !above || above.contains(el);
}

export function Asks() {
  const { t } = useTranslation();
  const { requests } = useApps();
  const box = useRef<HTMLDivElement>(null);
  const [newest] = requests;
  const id = newest?.id;
  useEffect(() => {
    const el = box.current;
    if (!id || !el || !mayTakeFocus(el)) return;
    el.scrollIntoView?.({ block: "nearest" });
    el.focus({ preventScroll: true });
  }, [id]);
  return (
    <div ref={box} tabIndex={-1} className="apps__asks">
      <span className="sr-only" role="status">
        {newest && !tooOld(newest) && t("apps.ask.asks", { name: askerOf(newest) })}
      </span>
      {requests.map((r, i) => (
        <Ask key={r.id} request={r} first={i === 0} />
      ))}
    </div>
  );
}

function Ask({ request: r, first }: { request: CloudSignIn; first: boolean }) {
  const { t } = useTranslation();
  const { around, shown, show, deeds } = useApps();
  const name = askerOf(r);
  const mark = <AppMark host={r.redirect_host} />;
  const button = (word: string, press: () => void, main = false) => (
    <Button variant={main ? "primary" : "outline"} aria-label={`${word}, ${name}`} onPress={press}>
      {word}
    </Button>
  );
  // the code stands in one place: while a window shows it, the row only says who asks
  const inWindow = shown?.what === "ask" || shown?.what === "site";
  const code = inWindow ? undefined : around.visit.codes.get(r.id)?.code;
  const row = code ? (
    <Item
      mark={mark}
      name={t("apps.ask.code", { name })}
      state={t("apps.ask.secret")}
      action={<Code code={code} />}
    />
  ) : tooOld(r) ? (
    <Item
      mark={mark}
      name={t("apps.ask.asked", { name })}
      state={t("apps.ask.old")}
      action={button(t("apps.do.remove"), () => void deeds.refuse(r, true))}
    />
  ) : (
    <Item
      mark={mark}
      name={t("apps.ask.asks", { name })}
      info={isOdd(r) && t("apps.hint.unproved")}
      tone="warning"
      action={button(t("apps.do.see"), () => show({ what: "ask", id: r.id }), first && !isOdd(r))}
    />
  );
  return (
    <div className="apps__ask" data-ask={r.id}>
      <Group label={t("apps.ask.asks", { name })}>
        <ul className="setlist" data-tail="">
          {row}
        </ul>
        {code && <Row label="">{button(t("apps.do.cancel"), () => void deeds.refuse(r))}</Row>}
      </Group>
    </div>
  );
}

/** The code is typed on the page of the app: here it is only read. */
export function Code({ code }: { code: string }) {
  const { t } = useTranslation();
  return (
    <output className="apps__code" aria-label={t("apps.ask.code_is", { code })}>
      {code}
    </output>
  );
}

/** «Доступ для Claude»: × closes it without an answer, the request stays on the page. */
export function AskWindow({ request: r, onClose }: { request: CloudSignIn; onClose: () => void }) {
  const { t } = useTranslation();
  const { around, deeds } = useApps();
  const name = askerOf(r);
  const code = around.visit.codes.get(r.id)?.code;
  const guard = useChoices(onClose);
  const refuse = () => {
    onClose();
    void deeds.refuse(r);
  };
  return (
    <Window
      className="modal appwin"
      title={t("apps.ask.title", { name })}
      onOpenChange={(open) => !open && guard.close()}
    >
      {code ? (
        <>
          <ul className="setlist">
            <Item
              name={t("apps.ask.code", { name })}
              state={t("apps.ask.secret")}
              action={<Code code={code} />}
            />
          </ul>
          <WindowFoot>
            <Button variant="outline" onPress={refuse}>
              {t("apps.do.cancel")}
            </Button>
          </WindowFoot>
        </>
      ) : (
        <Give request={r} refuse={refuse} guard={guard} ready />
      )}
    </Window>
  );
}

/** The window with the rights of a request: what was chosen there is given by [Разрешить] only, so closing asks. */
export function useChoices(onClose: () => void) {
  const [made, note] = useState(false);
  const guard = useLoss(made, onClose);
  return { ...guard, note, leave: onClose };
}

/** The rights the app gets, and the two answers. ready — the window was opened for them: Enter allows. */
export function Give({
  request: r,
  refuse,
  guard,
  ready,
}: {
  request: CloudSignIn;
  refuse: () => void;
  guard: ReturnType<typeof useChoices>;
  ready?: boolean;
}) {
  const { t } = useTranslation();
  const { proposal, refresh } = useApps();
  // the choices are kept, not the list: a crystal that comes meanwhile stands in its group
  const [choices, setChoices] = useState<Choice[]>([]);
  const draft = proposal && choices.reduce(chosen, proposal);
  const allow = useMutation({
    mutationFn: (rights: Rights) => allowSignIn(r.id, rights),
    onSettled: refresh,
  });
  const { note } = guard;
  const held = choices.length > 0 && !allow.isPending && !allow.isSuccess && !tooOld(r);
  useEffect(() => {
    note(held);
    return () => note(false);
  }, [held, note]);
  const odd = isOdd(r);
  const nothing = !draft?.crystals.some((c) => c.effective !== "deny");
  const wrong = allow.error ? errorText(allow.error, t("region.offline")) : tooOld(r) && t("apps.ask.old");
  return (
    <>
      {odd && (
        <p className="apps__odd">
          {t("apps.ask.unproved")}
          <InfoTip tone="warning">{t("apps.ask.only")}</InfoTip>
        </p>
      )}
      {draft && (
        <div className="rights-window">
          <RightsList
            draft={draft}
            onChoose={(choice) => {
              setChoices((was) => [...was, choice]);
              guard.back();
            }}
          />
        </div>
      )}
      {wrong && (
        <p className="fielderr" role="alert">
          {wrong}
        </p>
      )}
      <WindowFoot>
        {guard.asking ? (
          <Guard text={t("apps.own.lose_choice")} back={guard.back} onClose={guard.leave} />
        ) : (
          <>
            <Button variant="outline" isDisabled={allow.isPending} onPress={refuse}>
              {t("apps.ask.refuse")}
            </Button>
            <Button
              autoFocus={ready && !odd}
              variant={odd ? "outline" : "primary"}
              isPending={allow.isPending}
              isDisabled={nothing || tooOld(r)}
              onPress={() => draft && allow.mutate(draft)}
            >
              {t("apps.ask.allow")}
              {allow.isPending && <span className="setwheel" aria-hidden="true" />}
            </Button>
          </>
        )}
      </WindowFoot>
    </>
  );
}
