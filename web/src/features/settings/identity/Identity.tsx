// «Личный ключ» in Settings, Profile (net-5; spec 2026-12-24-amemo-person-keys-design, «Профиль»): its state, one
// button and the rest under «…». The number itself stands on the Pass Card above and is copied from «…». Only the
// person of their own amemo has it; the page of a server says one line: the key is entered in your own amemo.
import { Button, Dropdown, Label } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { ApiError, errorText } from "../../../api/errors";
import { q } from "../../../api/queries";
import { Cure } from "../../../ui/Cure";
import { dayText } from "../../../ui/format";
import { InfoTip } from "../../../ui/InfoTip";
import { Icon } from "../../../ui/icons";
import { useCopy } from "../../../ui/useCopy";
import { AddComputer } from "./AddComputer";
import { IDENTITY, isStale, type KeyState, keyError, type Identity as Shown, withDoor } from "./api";
import { Computers } from "./Computers";
import { DoorCode, EnterKey, SaveKey } from "./KeyWindows";
import { NewKey } from "./NewKey";
import { Words } from "./Words";
import "./i18n/load";
import "./identity.css";

type Open = null | "save" | "words" | "enter" | "new";
type Ask = NonNullable<Shown["asks"]>[number];

/** «Это вы?» — the id of another computer and «Да». Crystals that name different ids get no «Да»: a wrong one would be
 *  accepted there in place of the right one; each id stands with its crystal, and «Ввести» settles it. */
function MadeOn({ asks, busy, onYes }: { asks: Ask[]; busy: boolean; onYes: (ask: Ask) => void }) {
  const { t } = useTranslation();
  const [one, ...more] = asks;
  if (more.length > 0)
    return (
      <>
        <span className="muted">{t("identity.other_ids")}</span>
        {asks.map((a) => (
          <span key={a.crystal} className="keycomp__code">
            <code>{a.shown}</code>
            <span className="muted">{a.crystal_name}</span>
          </span>
        ))}
      </>
    );
  return (
    <>
      <span className="muted">
        {one?.name ? t("statusbar.point.made_on", { name: one.name }) : t("identity.elsewhere")}
      </span>
      {one && (
        <>
          <span className="keycomp__code">
            <code>{one.shown}</code>
            {one.crystal_name && <span className="muted">{one.crystal_name}</span>}
          </span>
          <Button size="sm" isPending={busy} onPress={() => onYes(one)}>
            {t("identity.yes")}
          </Button>
        </>
      )}
    </>
  );
}

export function Identity() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: IDENTITY,
    queryFn: async () => data(await api.GET("/identity")),
    retry: false,
  });
  const copy = useCopy(t("identity.copy_failed"));
  const [open, setOpen] = useState<Open>(null);
  const [stolen, setStolen] = useState(false);
  const [note, setNote] = useState("");
  const settle = (next: Shown | null, line: string) => {
    if (next) qc.setQueryData(IDENTITY, next);
    else void qc.invalidateQueries({ queryKey: IDENTITY });
    // «Ввести ключ» may take the uid of the file: who the records belong to changes with it
    void qc.invalidateQueries({ queryKey: q.session().queryKey });
    // a found former key: my card names the former id now (net-13)
    void qc.invalidateQueries({ queryKey: ["people"] });
    setOpen(null);
    setNote(line);
  };
  // repairs-net-1: a server already names an id of this person — the key is on another computer; «Сделать новый»
  // (anyway) only for a person who has lost everything: a second id bars the real one at the server
  const make = useMutation({
    mutationFn: (anyway: boolean) =>
      withDoor(async () => data(await api.POST("/identity/make", anyway ? { body: { anyway: true } } : {}))),
    onSuccess: (next) => settle(next, ""),
    // a key made in another tab: the row was out of date — read it again, say nothing
    onError: (e) => {
      if (isStale(e)) void qc.invalidateQueries({ queryKey: IDENTITY });
    },
  });
  // «Это вы?» — «Да» (net-6): the id the question showed becomes the id of this computer without its secret, and the
  // computer with the key asks «Ноутбук ваш?»
  const take = useMutation({
    mutationFn: (ask: Ask) =>
      withDoor(async () =>
        data(await api.POST("/identity/id", { body: { crystal: ask.crystal, id: ask.id ?? "", yes: true } })),
      ),
    onSuccess: (next) => settle(next, ""),
    onError: () => void qc.invalidateQueries({ queryKey: IDENTITY }),
  });
  if (me.isError) {
    const why = errorText(me.error, t("region.offline"));
    return (
      <span className="fielderr" role="alert">
        {why}
        <Cure text={why} retry={() => void me.refetch()} />
      </span>
    );
  }
  if (!me.data) return null;
  const state: KeyState = me.data.key?.state ?? "none";
  const shown = me.data.shown ?? "";
  const was = me.data.was ?? [];
  const savedAt = me.data.key?.saved ? new Date(me.data.key.saved) : null;
  // a date that is not a date (a key file made by another tool) shows nothing rather than failing the Profile
  const saved = savedAt && !Number.isNaN(savedAt.getTime()) ? dayText(savedAt, i18n.language) : "";
  const words: Record<KeyState, string> = {
    none: t("identity.none"),
    open: t("identity.open"),
    locked: t("identity.saved_at", { when: saved }),
    absent: t("identity.absent"),
    missing: t("identity.missing"),
    no_work: t("identity.no_work"),
  };
  // what is not needed every day; «Ввести» of a lost or absent key has its own button
  const menu = [
    ...(state === "locked"
      ? [
          ["words", t("identity.words")],
          ["save", t("identity.save_again")],
        ]
      : []),
    ...(shown ? [["copy", t("identity.copy_number")]] : []),
    ...(state === "open" || state === "locked" ? [["enter", t("identity.enter_other")]] : []),
    ["new", t("identity.new_key")],
  ];
  // a server that names no id to say «Да» to (declined there, an older record) leaves «Ввести» and «Сделать новый»
  const named = (me.data.asks ?? []).filter((a) => a.id && a.shown);
  const asked = named.filter((a, i) => named.findIndex((b) => b.id === a.id) === i);
  const failed = state === "none" ? (take.error ?? make.error) : take.error;
  const elsewhere =
    (me.data.asks ?? []).length > 0 ||
    (make.error instanceof ApiError && make.error.code === "key_elsewhere");
  return (
    <>
      {shown && (me.data.waiting ?? []).length > 0 && (
        <span className="muted settings__note">
          {(me.data.waiting ?? []).map((w) => t("identity.waiting", { crystal: w.name ?? "" })).join(" · ")}
        </span>
      )}
      {was.length > 0 && (
        <span className="muted settings__note">
          {t("identity.before", { id: was.map((w) => w.shown.slice(0, 4)).join(", ") })}
        </span>
      )}
      <div className="settings__row">
        <span>
          <span className="settings__label">
            {t("identity.key")}
            {state === "open" && (
              <InfoTip tone="warning" label={t("identity.why_save")}>
                {t("identity.only_here")}
              </InfoTip>
            )}
            {state === "missing" && (
              <InfoTip tone="warning" label={t("identity.missing")}>
                {t("identity.bring_key")}
              </InfoTip>
            )}
            {state === "no_work" && <InfoTip>{t("identity.cannot_sign")}</InfoTip>}
          </span>
        </span>
        <span className="settings__ctl">
          <span className="settings__key-state" data-state={state}>
            {words[state]}
          </span>
          {state === "none" && !elsewhere && (
            <>
              <Button size="sm" isPending={make.isPending} onPress={() => make.mutate(false)}>
                {t("identity.make")}
              </Button>
              <Button size="sm" variant="ghost" onPress={() => setOpen("enter")}>
                {t("identity.enter")}
              </Button>
            </>
          )}
          {state === "none" && elsewhere && (
            <>
              <MadeOn asks={asked} busy={take.isPending} onYes={(ask) => take.mutate(ask)} />
              <Button
                size="sm"
                variant={asked.length === 1 ? "ghost" : "primary"}
                onPress={() => setOpen("enter")}
              >
                {t("identity.enter")}
              </Button>
              <Button size="sm" variant="ghost" isPending={make.isPending} onPress={() => make.mutate(true)}>
                {t("identity.make_new")}
              </Button>
            </>
          )}
          {/* absent: a new key was made on the computer that holds the key, the id here is declined there.
              open, locked: the key made here is known to nobody yet and gives way */}
          {state !== "none" && asked.length > 0 && (
            <MadeOn asks={asked} busy={take.isPending} onYes={(ask) => take.mutate(ask)} />
          )}
          {state === "open" && (
            <Button size="sm" onPress={() => setOpen("save")}>
              {t("identity.save")}
            </Button>
          )}
          {(state === "missing" || state === "absent") && (
            <Button
              size="sm"
              variant={asked.length === 1 ? "ghost" : "primary"}
              onPress={() => setOpen("enter")}
            >
              {t("identity.enter")}
            </Button>
          )}
          {state !== "none" && state !== "no_work" && (
            <Dropdown>
              <Button isIconOnly size="sm" variant="ghost" aria-label={t("identity.menu")}>
                <Icon name="more" />
              </Button>
              <Dropdown.Popover>
                <Dropdown.Menu
                  onAction={(key) => {
                    if (key === "copy") void copy.copy(shown, t("identity.copied"));
                    else setOpen(key as Open);
                  }}
                >
                  {menu.map(([id, name]) => (
                    <Dropdown.Item key={id} id={id} textValue={name}>
                      <Label>{name}</Label>
                    </Dropdown.Item>
                  ))}
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
          )}
        </span>
      </div>
      <span role="status" className="muted settings__note">
        {copy.message || note || (failed ? keyError(failed, t) : "")}
      </span>
      <Computers
        me={me.data}
        onChange={() => void qc.invalidateQueries({ queryKey: IDENTITY })}
        onNewKey={(was) => {
          setStolen(was);
          setOpen("new");
        }}
      />
      <AddComputer keyState={state} />
      <DoorCode />
      {open === "save" && (
        <SaveKey shown={shown} locked={state === "locked"} onClose={() => setOpen(null)} onSaved={settle} />
      )}
      {open === "words" && <Words onClose={() => setOpen(null)} />}
      {open === "enter" && (
        <EnterKey
          personal={me.data.personal ?? 0}
          hasKey={!!shown}
          onClose={() => setOpen(null)}
          onDone={settle}
        />
      )}
      {open === "new" && (
        <NewKey
          stolen={stolen}
          onClose={() => {
            setStolen(false);
            setOpen(null);
          }}
          onDone={(next) => {
            setStolen(false);
            settle(next, "");
          }}
        />
      )}
    </>
  );
}

/** The page of a server: no field for a password, the words or a file anywhere. */
export function ServerKeyLine() {
  const { t } = useTranslation();
  return <span className="muted">{t("identity.own_amemo")}</span>;
}
