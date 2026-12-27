// Страница человека (net-4): из «Людей» и по нажатию на имя у записи. «Знакомы» — где писал; «Имя у меня» — своё имя
// для него, только здесь; «Похожее имя» · «Разные люди»; меню «Один человек с…» и «Убрать»; убранный — «Вернуть».
// Строки «Id», «раньше», «по словам» стоят, только когда кристалл назвал id (net-6); визитка — с net-12.
import { Button } from "@heroui/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  Dialog,
  Heading,
  Menu,
  MenuItem,
  MenuTrigger,
  Modal,
  ModalOverlay,
  Popover,
} from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api } from "../../api/client";
import { ApiError } from "../../api/errors";
import { q } from "../../api/queries";
import { IconButton } from "../../ui/IconButton";
import { RegionState } from "../../ui/RegionState";
import {
  apart,
  crystalsOf,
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
} from "./api";
import { Claim } from "./Claim";
import { personPage, usePersonPage } from "./store";
import "./i18n/load";
import "./people.css";

const day = (iso: string | null | undefined, lang: string) =>
  iso ? new Date(`${iso}T00:00:00`).toLocaleDateString(lang, { day: "numeric", month: "long" }) : "";
const short = (id: string) => id.slice(0, 4).toUpperCase();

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
    await keepDraft({
      about: d.draft.about ?? d.card?.about ?? "",
      where: d.draft.where ?? [],
      was: [...was, id].slice(-3),
    });
    await qc.invalidateQueries({ queryKey: PEOPLE });
  };
  return (
    <Button size="sm" variant="ghost" onPress={() => void take()}>
      {t("people.my_old_id")}
    </Button>
  );
}

/** «Убрать с сервера»: only to an administrator of a cloud crystal; the card goes and its id is closed there. */
function FromServer({ page, onDone }: { page: Page; onDone: () => void }) {
  const { t } = useTranslation();
  const crystals = useQuery(q.crystals());
  const list = crystals.data && "crystals" in crystals.data ? crystals.data.crystals : [];
  const admin = list.filter((c) => c.remote?.role === "admin");
  const id = page.ids.find((i) => !i.until)?.id;
  if (!admin.length || !id) return null;
  const drop = async (crystal: string) => {
    const r = await api.DELETE("/crystals/{id}/team/people/{card}", {
      params: { path: { id: crystal, card: id } },
    });
    if (r.error === undefined) onDone();
  };
  return (
    <>
      {admin.map((c) => (
        <Button key={c.id} size="sm" variant="ghost" onPress={() => void drop(c.id)}>
          {admin.length > 1 ? `${t("people.from_server")} · ${c.name}` : t("people.from_server")}
        </Button>
      ))}
    </>
  );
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
  return (
    <>
      <Bar title={p.me ? t("people.you") : nameOf(p)} />
      <div className="people__page">
        {p.me && <p>{nameOf(p)}</p>}
        {p.me && !p.card && <p className="people__muted">{t("people.card_gone")}</p>}
        {p.label && <p className="people__muted">{nameOf({ ...p, label: null })}</p>}
        {/* about oneself «Не встречались» says nothing */}
        {(where || !p.me) && <p>{where ? t("people.met_in", { crystals: where }) : t("people.not_met")}</p>}
        {p.card &&
          (p.card.gone ? (
            <p className="people__muted">{t("people.card_gone")}</p>
          ) : (
            <div className="people__about">
              {p.card.name && p.card.name !== p.name && (
                <p className="people__muted">{t("people.on_card", { name: p.card.name })}</p>
              )}
              {p.card.about && <p className="people__abouttext">{p.card.about}</p>}
              <p className="people__muted">
                {t("people.of", { date: day(p.card.at, i18n.language) })}
                {p.card.others?.length && p.card.by ? ` · ${t("people.by", { crystal: p.card.by })}` : ""}
              </p>
            </div>
          ))}
        {p.card?.others?.map((o) => (
          <div key={`${o.by}-${o.at}`} className="people__about">
            {o.gone ? (
              <p className="people__muted">{t("people.card_gone")}</p>
            ) : (
              o.about && <p className="people__abouttext">{o.about}</p>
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
              {t("people.before", { id: short(id.id), date: day(id.until, i18n.language) })}
            </p>
          ) : (
            <p key={id.id} className="people__id">
              {t("people.id", { id: id.id })}
              {id.by && p.ids.filter((x) => !x.until).length > 1 && (
                <span className="people__muted"> · {t("people.by", { crystal: id.by })}</span>
              )}
            </p>
          ),
        )}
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
          <div className="crymerge__actions">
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
    <ModalOverlay
      isOpen={who != null}
      onOpenChange={(o) => !o && personPage.close()}
      isDismissable
      className="modal-overlay"
    >
      <Modal className="modal people__modal">
        <Dialog className="modal__in" aria-label={t("people.title")}>
          {who != null && <Body key={who} who={who} />}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
