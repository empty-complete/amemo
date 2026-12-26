// The addresses of «Люди» in the own service (net-4): only the person of their own app reaches them.
import { api, data } from "../../api/client";
import type { components } from "../../api/schema";

export type PersonRow = components["schemas"]["PersonRow"];
export type PeopleList = components["schemas"]["PeopleList"];

export const PEOPLE = ["people"] as const;

export const people = {
  list: () => ({
    queryKey: [...PEOPLE, "list"],
    queryFn: async () => data(await api.GET("/people", { params: { query: { group: "removed" } } })),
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

/** The page of one person as the service answers it (GET /people/{who}). */
export type PersonPage = Awaited<ReturnType<ReturnType<typeof people.one>["queryFn"]>>;

export type OwnCard = components["schemas"]["OwnCard"];
export type KeyOpener = components["schemas"]["KeyOpener"];
export const OWN_CARD = [...PEOPLE, "me"] as const;

export const ownCard = {
  queryKey: OWN_CARD,
  queryFn: async () => data(await api.GET("/people/me")),
};

export async function keepDraft(body: { about: string; where: string[]; was?: string[] }) {
  return data(await api.PUT("/people/me", { body }));
}
export async function showCard(opener?: KeyOpener) {
  return data(await api.POST("/people/me/show", { body: opener ? { opener } : {} }));
}
export async function removeCard(opener?: KeyOpener) {
  return data(await api.POST("/people/me/remove", opener ? { body: { opener } } : {}));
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
