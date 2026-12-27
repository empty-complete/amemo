// Общее у просьбы о входе и у выданного доступа: кто этот чат и галочки его кристаллов.
import { useTranslation } from "react-i18next";
import { Check } from "../../ui/Check";
import { Icon } from "../../ui/icons";
import { type CloudCrystal, type CloudGrant, type CloudSignIn, chatName } from "./api";

type Who = Pick<CloudSignIn | CloudGrant, "redirect_host" | "client_name" | "known" | "name_unverified">;

/** Знакомый чат — именем и адресом, незнакомый — только адресом: имя он дал себе сам. Ключ назвал человек. */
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

/** Имя, которым чат назвал себя, — только если оно не то, что уже сказано; и что в нём сомнительно. */
export function ChatClaims({ who }: { who: Who }) {
  const { t } = useTranslation();
  if (who.redirect_host === null) return null;
  return (
    <>
      {who.client_name !== chatName(who.redirect_host) && (
        <>{t("cloud.calls_itself", { name: who.client_name })} · </>
      )}
      {who.name_unverified && (
        <>
          <strong className="cloud-item__warn">{t("cloud.unverified")}</strong> ·{" "}
        </>
      )}
      {!who.known && <>{t("cloud.unknown_host")} · </>}
    </>
  );
}

/** Кристаллы чата галочками; у облачного — предупреждение о чужих записях. keepOne: последнюю галочку не снять. */
export function CrystalChecks({
  crystals,
  chosen,
  disabled,
  keepOne,
  onChange,
}: {
  crystals: CloudCrystal[];
  chosen: string[];
  disabled: boolean;
  keepOne?: boolean;
  onChange: (id: string, on: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <fieldset className="cloud-item__crystals">
      <legend className="cloud-item__code-label">{t("cloud.crystals_prompt")}</legend>
      {crystals.map((c) => {
        const on = chosen.includes(c.id);
        return (
          <Check
            key={c.id}
            className="cloud-item__crystal"
            checked={on}
            disabled={disabled || (keepOne && on && chosen.length === 1)}
            onChange={(next) => onChange(c.id, next)}
          >
            <span>
              {c.name}
              {c.team && <small className="muted cloud-item__team">{t("cloud.team_crystal")}</small>}
            </span>
          </Check>
        );
      })}
    </fieldset>
  );
}
