// Страница человека (net-4): из «Людей» и по нажатию на имя у записи. Сверху его Pass Card, та же, что у него дома.
// «Знакомы» — где писал; «Имя у меня» — своё имя для него, только здесь; «Похожее имя» · «Разные люди»; меню «Один
// человек с…» и «Убрать»; убранный — «Вернуть». Строки «Id», «раньше», «по словам» стоят, только когда кристалл
// назвал id (net-6); карточки других его id — словами: чужой рисунок рядом сошёл бы за второго человека.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog, Heading, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import { type TeamPeople, teamApi } from "../../api/queries/teamSection";
import { dayText } from "../../ui/format";
import { IconButton } from "../../ui/IconButton";
import { RegionState } from "../../ui/RegionState";
import { Window } from "../../ui/Window";
import { shownId } from "../settings/identity/api";
import { settingsWindow, teamOf } from "../settings/store";
import {
  apart,
  closeOnServer,
  crystalsOf,
  isShown,
  keepDraft,
  nameOf,
  ownCard,
  type PersonPage as Page,
  PEOPLE,
  people,
  remove,
  restore,
  same,
  separate,
  setLabel,
  shortId,
  signedCard,
} from "./api";
import { Claim } from "./Claim";
import { CopyId } from "./CopyId";
import { PassCard } from "./lazy";
import { personPage, usePersonPage } from "./store";
import "./i18n/load";
import "./people.css";

const LINES = ["about", "site", "link"] as const;

const day = (iso: string | null | undefined, lang: string) => (iso ? dayText(`${iso}T00:00:00`, lang) : "");

function Label({ page }: { page: Page }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState("");
  const save = async () => {
    if (text === null || text.trim() === (page.label ?? "")) return setText(null);
    try {
      await setLabel(page.who, text.trim() || null);
      setText(null);
      setError("");
      await qc.invalidateQueries({ queryKey: PEOPLE });
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === "hidden_character" ? t("join.hidden") : t("people.failed"),
      );
    }
  };
  return (
    <label className="people__label">
      <span>{t("people.my_name")}</span>
      <input
        className="fld"
        maxLength={80}
        value={text ?? page.label ?? ""}
        aria-invalid={error ? true : undefined}
        onChange={(e) => {
          setError("");
          setText(e.target.value);
        }}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void save();
          }
          if (e.key === "Escape" && text !== null) {
            e.preventDefault();
            e.stopPropagation();
            setText(null);
          }
        }}
      />
      {error && (
        <span className="fielderr" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

/** «Один человек с…»: a short list of the other people here to choose from. */
function SameAs({ page, onDone }: { page: Page; onDone: () => void }) {
  const { t } = useTranslation();
  const list = useQuery(people.list());
  const others = [...(list.data?.met ?? []), ...(list.data?.removed_rows ?? [])].filter(
    (r) => r.who !== page.who && !page.also.some((a) => a.who === r.who),
  );
  return (
    <MenuTrigger>
      <Button size="sm" variant="ghost">
        {t("people.one")}
      </Button>
      <Popover className="palette ctxmenu" placement="bottom start">
        <Menu
          className="palette__list"
          aria-label={t("people.one")}
          onAction={(key) => void same(page.who, String(key)).then(onDone)}
        >
          {others.map((r) => (
            <MenuItem key={r.who} id={r.who} textValue={nameOf(r)} className="palette__opt ctxmenu__opt">
              <span className="palette__label">{nameOf(r)}</span>
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

/** «Мой прежний id» (net-13): on a card of nobody here, its id goes into `was` of the own draft; it leaves the
 * computer only with «Показать» or «Готово». */
function OldId({ page }: { page: Page }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const own = useQuery(ownCard);
  const id = page.card && /^[A-Za-z0-9_-]{43}$/.test(page.who) ? page.who : null;
  const was = own.data?.draft.was ?? [];
  if (!id || !own.data || was.includes(id)) return null;
  const take = async () => {
    const d = own.data;
    if (!d) return;
    await keepDraft({ where: d.draft.where ?? [], was: [...was, id].slice(-3) });
    await qc.invalidateQueries({ queryKey: PEOPLE });
  };
  return (
    <Button size="sm" variant="ghost" onPress={() => void take()}>
      {t("people.my_old_id")}
    </Button>
  );
}

/** «Убрать с сервера»: the card goes and its id is closed there; «Вернуть на сервер» opens it again in the same
 * place, also after a reload: the server lists the ids it closed. It is asked for the whole list, not for this id. No
 * answer (no connection, an older server without cards) — no button. A crystal kept in brief is not asked by a look at
 * a person: its button stands with its name, and only the press goes there. It looks first, so an id closed there
 * before gets «Вернуть на сервер». */
function OnServer({
  crystal,
  id,
  named,
  brief,
  onDone,
}: {
  crystal: { id: string; name: string };
  id: string;
  /** Several crystals: each button says which. */
  named: boolean;
  brief: boolean;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const queryKey = ["team", crystal.id, "people"];
  const read = teamApi({ kind: "remote", crystal: crystal.id }).people;
  const server = useQuery({
    queryKey,
    queryFn: read,
    enabled: !brief,
    retry: false,
  });
  // in brief: what this window did there, since the list is not read
  const [did, setDid] = useState<boolean | null>(null);
  const closed = did ?? !!server.data?.closed?.includes(id);
  const turn = useMutation({
    mutationFn: async (close: boolean) => {
      if (brief && did === null && close) {
        const now = await qc.fetchQuery({ queryKey, queryFn: read, staleTime: 0, retry: false });
        if (now.closed?.includes(id)) return;
      }
      await closeOnServer(crystal.id, id, close);
    },
    onSuccess: (_, close) => {
      if (brief) setDid(close);
      qc.setQueryData<TeamPeople>(queryKey, (old) => {
        const rest = (old?.closed ?? []).filter((x) => x !== id);
        return old && { ...old, closed: close ? [...rest, id] : rest };
      });
      // the number of cards beside it in «Команда» is read anew there
      void qc.invalidateQueries({ queryKey, refetchType: "none" });
      onDone();
    },
  });
  if (!server.data && !brief) return null;
  const word = closed ? t("people.to_server") : t("people.from_server");
  return (
    <>
      <Button size="sm" variant="ghost" isPending={turn.isPending} onPress={() => turn.mutate(!closed)}>
        {named ? `${word} · ${crystal.name}` : word}
      </Button>
      {turn.isError && (
        <span className="fielderr" role="alert">
          {t("people.failed")}
        </span>
      )}
    </>
  );
}

/** Only to an administrator of a cloud crystal that is connected, a button for each. */
function FromServer({ page, onDone }: { page: Page; onDone: () => void }) {
  const crystals = useQuery(q.crystals());
  const list = crystals.data && "crystals" in crystals.data ? crystals.data.crystals : [];
  const admin = list.filter((c) => c.remote?.role === "admin" && c.remote.state !== "detached");
  const now = page.ids.filter((i) => !i.until);
  // crystals can name different ids of one person: each server is asked about the id it named itself
  const idOn = (crystal: string) => (now.find((i) => i.crystal_id === crystal) ?? now[0])?.id;
  if (!now.length) return null;
  return (
    <>
      {admin.map((c) => (
        <OnServer
          key={c.id}
          crystal={c}
          id={idOn(c.id) ?? ""}
          named={admin.length > 1 || !c.remote?.sync}
          brief={!c.remote?.sync}
          onDone={onDone}
        />
      ))}
    </>
  );
}

/** «Тот же id: Анна (2)»: the service says it only to an administrator of the crystal. Who has left is known to the
 * server alone, so the line stands while both are members; a press opens «Команда», where the extra one is removed. */
function SameId({ who, twin }: { who: string; twin: NonNullable<Page["same_id"]> }) {
  const { t } = useTranslation();
  const crystals = useQuery(q.crystals());
  const list = crystals.data && "crystals" in crystals.data ? crystals.data.crystals : [];
  const members = useQuery({
    queryKey: ["team", twin.crystal_id, "members"],
    queryFn: teamApi({ kind: "remote", crystal: twin.crystal_id }).members,
    // a crystal in brief is not asked by a look at a person: the line stands
    enabled: !!list.find((c) => c.id === twin.crystal_id)?.remote?.sync,
    retry: false,
  });
  if (crystals.isPending || members.isLoading) return null;
  const here = members.data?.members.filter((m) => !m.removed_at).map((m) => m.uid);
  // without an answer the line stays: what this computer knows says there are two
  if (here && !(here.includes(who) && here.includes(twin.uid))) return null;
  return (
    <p>
      <button
        type="button"
        className="people__link"
        onClick={() => {
          personPage.close();
          settingsWindow.open(teamOf(twin.crystal_id));
        }}
      >
        {t("people.same_id", { name: nameOf(twin) })}
      </button>
    </p>
  );
}

/** «Видите только вы»: the own card is signed and no crystal has it. */
function OnlyYou() {
  const { t } = useTranslation();
  const own = useQuery(ownCard).data;
  if (!own || !signedCard(own) || isShown(own)) return null;
  return <p className="people__muted">{t("people.card.only_you")}</p>;
}

/** The title and the cross: they stand while the answer is on its way and when it did not come, too. */
function Bar({ title }: { title: string }) {
  const { t } = useTranslation();
  return (
    <div className="setwin__bar">
      <Heading slot="title" className="setwin__title">
        {title}
      </Heading>
      <IconButton icon="cross" label={t("window.close")} onPress={() => personPage.close()} />
    </div>
  );
}

function Body({ who }: { who: string }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const page = useQuery(people.one(who));
  const refresh = () => qc.invalidateQueries({ queryKey: PEOPLE });
  const act = useMutation({ mutationFn: (run: () => Promise<void>) => run(), onSuccess: refresh });
  const p = page.data;
  if (!p)
    return (
      <>
        <Bar title={t("people.title")} />
        {page.isError ? (
          <RegionState state="error" message={t("people.failed")} retry={() => void page.refetch()} />
        ) : (
          <RegionState state="loading" />
        )}
      </>
    );
  const where = crystalsOf(p.met);
  const card = p.card && !p.card.gone ? p.card : null;
  return (
    <>
      <Bar title={p.me ? t("people.you") : nameOf(p)} />
      <div className="people__page">
        {card && (
          <div className="people__own">
            <PassCard
              name={card.name ?? p.name ?? ""}
              about={card.about}
              site={card.site}
              link={card.link}
              id={card.id}
              issued={card.at}
              verified={!!card.verified}
              sig={card.sig}
            />
          </div>
        )}
        {p.me && !card && <p>{nameOf(p)}</p>}
        {!card && (p.me || p.card) && <p className="people__muted">{t("people.card_gone")}</p>}
        {p.me && card && <OnlyYou />}
        {p.label && <p className="people__muted">{nameOf({ ...p, label: null })}</p>}
        {/* about oneself «Не встречались» says nothing */}
        {(where || !p.me) && <p>{where ? t("people.met_in", { crystals: where }) : t("people.not_met")}</p>}
        {card?.by && !!card.others?.length && (
          <p className="people__muted">{t("people.by", { crystal: card.by })}</p>
        )}
        {p.card?.others?.map((o) => (
          <div key={`${o.by}-${o.at}`} className="people__about">
            {o.gone ? (
              <p className="people__muted">{t("people.card_gone")}</p>
            ) : (
              LINES.map(
                (line) =>
                  o[line] && (
                    <p key={line} className="people__abouttext">
                      {o[line]}
                    </p>
                  ),
              )
            )}
            <p className="people__muted">
              {o.at ? `${t("people.of", { date: day(o.at, i18n.language) })} · ` : ""}
              {t("people.by", { crystal: o.by ?? "" })}
            </p>
          </div>
        ))}
        {p.claim && (
          <Claim
            page={p}
            onSame={(old) => act.mutate(() => same(p.who, old))}
            onNo={(old) => act.mutate(() => apart(p.who, old))}
          />
        )}
        {p.claims > 0 && <p className="people__muted">{t("people.claim.count", { count: p.claims })}</p>}
        {p.ids.map((id) =>
          id.until ? (
            <p key={id.id} className="people__muted">
              {t("people.before", { id: shortId(id.id), date: day(id.until, i18n.language) })}
              {id.both && !p.me && (
                <Button size="sm" variant="ghost" onPress={() => act.mutate(() => separate(p.who))}>
                  {t("people.separate")}
                </Button>
              )}
            </p>
          ) : (
            <p key={id.id} className="people__id">
              <CopyId id={id.id}>{t("people.id", { id: shownId(id.id) })}</CopyId>
              {id.by && p.ids.filter((x) => !x.until).length > 1 && (
                <span className="people__muted"> · {t("people.by", { crystal: id.by })}</span>
              )}
            </p>
          ),
        )}
        {p.same_id && <SameId who={p.who} twin={p.same_id} />}
        {p.signed && (
          <p className="people__muted">{t("people.signed", { n: p.signed.n, all: p.signed.all })}</p>
        )}
        {p.also.map((a) => (
          <p key={a.who} className="people__muted">
            {nameOf(a)}{" "}
            <Button size="sm" variant="ghost" onPress={() => act.mutate(() => separate(a.who))}>
              {t("people.separate")}
            </Button>
          </p>
        ))}
        {!p.me && <Label page={p} />}
        {p.like && (
          <p className="people__like">
            <button
              type="button"
              className="people__link"
              onClick={() => p.like && personPage.open(p.like.who)}
            >
              {p.like.why === "address"
                ? t("people.same_address", { name: nameOf(p.like), crystal: p.like.crystal ?? "" })
                : t("people.similar", {
                    name: nameOf(p.like),
                    crystal: p.like.crystal ?? "",
                    date: day(p.like.since, i18n.language),
                  })}
            </button>{" "}
            <Button
              size="sm"
              variant="ghost"
              onPress={() => p.like && act.mutate(() => apart(p.who, p.like?.who ?? ""))}
            >
              {t("people.different")}
            </Button>
          </p>
        )}
        {!p.me && (
          <div className="people__acts">
            {p.removed ? (
              <>
                <span className="people__muted">{t("people.removed")}</span>
                <Button size="sm" variant="outline" onPress={() => act.mutate(() => restore(p.who))}>
                  {t("people.return")}
                </Button>
              </>
            ) : (
              <>
                <SameAs page={p} onDone={() => void refresh()} />
                <FromServer page={p} onDone={() => void refresh()} />
                <OldId page={p} />
                <Button size="sm" variant="ghost" onPress={() => act.mutate(() => remove(p.who))}>
                  {t("people.remove")}
                </Button>
              </>
            )}
          </div>
        )}
        {act.isError && (
          <p className="fielderr" role="alert">
            {t("people.failed")}
          </p>
        )}
      </div>
    </>
  );
}

export default function PersonPage() {
  const { t } = useTranslation();
  const who = usePersonPage();
  return (
    <Window
      isOpen={who != null}
      onOpenChange={(o) => !o && personPage.close()}
      isDismissable
      className="modal people__modal"
    >
      <Dialog className="modal__in" aria-label={t("people.title")}>
        {who != null && <Body key={who} who={who} />}
      </Dialog>
    </Window>
  );
}
