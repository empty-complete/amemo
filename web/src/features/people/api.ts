// The addresses of «Люди» in the own service (net-4): only the person of their own app reaches them.
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";
import { shownId, withWindow } from "../settings/identity/api";
import type { PassCardProps } from "./PassCard";

export type PersonRow = components["schemas"]["PersonRow"];
export type PeopleList = components["schemas"]["PeopleList"];

export const PEOPLE = ["people"] as const;
/** Rows of each group in one answer; «Показать ещё» asks for as many again. */
export const PAGE = 200;

export const people = {
  /** The service searches the name, «Имя у меня» and «Чем занимаетесь» of everybody, not only the rows that came. */
  list: (q = "", limit = PAGE) => ({
    queryKey: [...PEOPLE, "list", q, limit],
    queryFn: async () =>
      data(await api.GET("/people", { params: { query: { group: "removed", limit, ...(q ? { q } : {}) } } })),
  }),
  one: (who: string) => ({
    queryKey: [...PEOPLE, "one", who],
    queryFn: async () => data(await api.GET("/people/{who}", { params: { path: { who } } })),
  }),
};

const path = (who: string) => ({ params: { path: { who } } });

/** An answer without a body (204): only a refusal throws. */
function done(r: { error?: unknown }): void {
  if (r.error !== undefined) throw r.error;
}

export async function setLabel(who: string, label: string | null) {
  return data(await api.PATCH("/people/{who}", { ...path(who), body: { label } }));
}
export async function remove(who: string) {
  done(await api.DELETE("/people/{who}", path(who)));
}
export async function restore(who: string) {
  done(await api.POST("/people/{who}/return", path(who)));
}
export async function same(who: string, other: string) {
  done(await api.POST("/people/{who}/one", { ...path(who), body: { with: other } }));
}
export async function separate(who: string) {
  done(await api.DELETE("/people/{who}/one", path(who)));
}
export async function apart(who: string, other: string) {
  done(await api.POST("/people/{who}/apart", { ...path(who), body: { from: other } }));
}

/** «Анна (2)»: the number is part of the name; «Имя у меня» wins. */
export function nameOf(p: { name?: string | null; num?: number | null; label?: string | null }): string {
  if (p.label) return p.label;
  const name = p.name ?? "";
  return p.num && p.num > 1 ? `${name} (${p.num})` : name;
}

/** «Лаборатория, Кухня»; a crystal whose name repeats gets its address: «Лаборатория (lab.example.org)». */
export function crystalsOf(met: PersonRow["met"]): string {
  return met.map((m) => (m.host ? `${m.crystal} (${m.host})` : m.crystal)).join(", ");
}

/** «K7QF»: the beginning of the id as the Profile and the person page show it (shownId). */
export const shortId = (id: string) => shownId(id).slice(0, 4);

/** The page of one person as the service answers it (GET /people/{who}). */
export type PersonPage = Awaited<ReturnType<ReturnType<typeof people.one>["queryFn"]>>;

export type OwnCard = components["schemas"]["OwnCard"];
export type KeyOpener = components["schemas"]["KeyOpener"];
export const OWN_CARD = [...PEOPLE, "me"] as const;

export const ownCard = {
  queryKey: OWN_CARD,
  queryFn: async () => data(await api.GET("/people/me")),
};

/** The own card that stands: signed here and not removed. */
export const signedCard = (own: OwnCard) => (own.card && !own.card.gone ? own.card : null);
/** It is shown in some cloud crystal; otherwise «Видите только вы». */
export const isShown = (own: OwnCard) => !!signedCard(own) && own.crystals.some((c) => c.want);

/** The own card as PassCard draws it: the signed one, else the words that still wait for «Готово». */
export function ownFace(own: OwnCard, name: string): PassCardProps {
  const { id, draft, card } = own;
  if (card && !card.gone)
    return { ...card, name: card.name ?? name, id, issued: card.at, verified: !!card.verified };
  const { about = card?.about, site = card?.site, link = card?.link } = draft;
  return { name, about, site, link, id, draft: true };
}

/** A line, and was, stay as they are when the body does not carry them. */
export async function keepDraft(body: {
  about?: string;
  site?: string;
  link?: string;
  where: string[];
  was?: string[];
}) {
  return data(await api.PUT("/people/me", { body }));
}
/** «Готово»: the card is signed and stays on this computer; the first signature makes the key. */
export async function signCard(opener?: KeyOpener) {
  return withWindow("card", async (win) =>
    data(await api.POST("/people/me/sign", { body: { window: win, ...(opener ? { opener } : {}) } })),
  );
}
/** The person goes on from the first step without a key: it cannot be made here, or not today. */
export async function goOn() {
  return data(await api.POST("/people/me/step"));
}
export async function showCard(opener?: KeyOpener) {
  return data(await api.POST("/people/me/show", { body: opener ? { opener } : {} }));
}
export async function removeCard(opener?: KeyOpener) {
  return data(await api.POST("/people/me/remove", opener ? { body: { opener } } : {}));
}
/** «Убрать» at «Старая карточка»: the card of a former id leaves this one crystal. */
export async function removeFormer(remote: string) {
  return data(await api.DELETE("/people/me/former", { body: { remote } }));
}

/** «Убрать с сервера» takes the card away and closes its id there; «Вернуть на сервер» opens the id again. */
export async function closeOnServer(crystal: string, card: string, close: boolean) {
  const at = { params: { path: { id: crystal, card } } };
  done(
    close
      ? await api.DELETE("/crystals/{id}/team/people/{card}", at)
      : await api.PUT("/crystals/{id}/team/people/{card}", { ...at, body: {} }),
  );
}

// net-13: «Передавать», «Получать», «Очистить»; «Это не я»; «Нет» у «Раньше вы были».
export async function peopleSettings(body: { pass?: boolean; get?: boolean }) {
  return data(await api.PUT("/people/settings", { body }));
}
export async function clearNotMet() {
  return data(await api.POST("/people/clear"));
}
export async function denyClaims(opener?: KeyOpener) {
  return data(await api.POST("/people/me/deny", { body: opener ? { opener } : {} }));
}
export async function notBefore(id: string) {
  done(await api.DELETE("/people/me/before", { body: { id } }));
}
