// Общее у просьбы о входе и у выданного доступа: кто это приложение и что в нём сомнительно.
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../ui/icons";
import { type CloudGrant, type CloudSignIn, chatName } from "./api";

type Who = Pick<CloudSignIn | CloudGrant, "redirect_host" | "client_name" | "known" | "name_unverified">;

/** Знакомое приложение — именем и адресом, незнакомое — только адресом: имя оно дало себе само. Ключ назвал человек. */
export function ChatTitle({ who }: { who: Who }) {
  if (who.redirect_host === null) return <span className="cloud-item__title">{who.client_name}</span>;
  const name = chatName(who.redirect_host);
  return (
    <span className="cloud-item__title">
      {!who.known && <Icon name="warn" />}
      {name === who.redirect_host ? name : `${name} (${who.redirect_host})`}
    </span>
  );
}

/** Одна строка о приложении: имя, которым оно назвало себя, — только если оно не то, что уже сказано; что в нём
 * сомнительно; и что добавляет сама строка. host — адрес стоит здесь: в заголовке его нет. */
export function ChatLine({ who, host, rest = [] }: { who: Who; host?: boolean; rest?: string[] }) {
  const { t } = useTranslation();
  const at = who.redirect_host;
  const parts: { key: string; words: ReactNode }[] = [];
  if (at !== null) {
    const name = chatName(at);
    if (host && name !== at) parts.push({ key: "host", words: at });
    if (who.client_name !== name)
      parts.push({ key: "calls_itself", words: t("cloud.calls_itself", { name: who.client_name }) });
    if (who.name_unverified)
      parts.push({
        key: "unverified",
        words: <strong className="cloud-item__warn">{t("cloud.unverified")}</strong>,
      });
    if (!who.known) parts.push({ key: "unknown_host", words: t("cloud.unknown_host") });
  }
  for (const words of rest) parts.push({ key: words, words });
  return parts.map(({ key, words }, i) => (
    <Fragment key={key}>
      {i > 0 && " · "}
      {words}
    </Fragment>
  ));
}
