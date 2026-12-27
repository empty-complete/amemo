// «Профиль»: кто я — имя, личный ключ, компьютеры, Pass Card, люди. Язык и версия — в «Общих».
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuthToken } from "../../../api/auth";
import { ApiError, errorText } from "../../../api/errors";
import { q } from "../../../api/queries";
import { agentName } from "../../../ui/format";
import { PAGE, people } from "../../people/api";
import Card from "../../people/Card";
import People from "../../people/People";
import { Identity, ServerKeyLine } from "../identity/Identity";
import { Leave } from "../Leave";
import { useNeeds } from "../needs";
import type { PageProps } from "../places";
import { useProfileName } from "../profile";
import { Group, PageRow, Row } from "../Row";

export function ProfilePage({ page, go }: PageProps) {
  return page === "people" ? <People /> : <Me go={go} />;
}

function Me({ go }: Pick<PageProps, "go">) {
  const { t, i18n } = useTranslation();
  const session = useQuery(q.session()).data;
  const token = useAuthToken();
  const { met } = useNeeds();
  // the id, the key and the card are here only for the person of their own amemo; a team server says one line
  const mine = !!session?.agent.startsWith("person:") && !!session.local;
  return (
    <>
      <Group>
        <Row
          label={t("settings.displayName")}
          // the name signs records only where the service keeps it; with a token it only greets, in this browser
          info={t(session?.local || session?.role ? "settings.name_info" : "settings.name_info_browser")}
        >
          <DisplayName />
        </Row>
        {mine && (
          <div className="setblock">
            <Identity />
          </div>
        )}
        {mine && (
          <Row label={t("settings.card")}>
            <Card name={session?.person?.name ?? ""} />
          </Row>
        )}
        {!mine && session?.role && (
          <Row label={t("identity.key")}>
            <ServerKeyLine />
          </Row>
        )}
        {met.has("own") && <PeopleRow go={go} />}
      </Group>
      <Group>
        {session ? (
          <>
            <Row label={t("settings.who")}>
              <span className="setvalue">
                {agentName(
                  session.agent,
                  i18n.language,
                  // Session.person is the reader's own only on their local service or on a team server
                  session.local || session.role ? session.person : undefined,
                )}
              </span>
              {token && <Leave onServer={!session.local && !!session.role} />}
            </Row>
            <Row label={t("settings.service")}>
              <span className="setvalue">{session.base_name || t("settings.base_unnamed")}</span>
            </Row>
          </>
        ) : (
          // a token the service does not take: the way out stays
          token && <Leave onServer={false} />
        )}
      </Group>
    </>
  );
}

/** «Люди»: no row while there is nobody and nothing to set there; a list that did not load keeps it — its page says
 * why. */
function PeopleRow({ go }: Pick<PageProps, "go">) {
  const { t } = useTranslation();
  const { data: list, isError } = useQuery(people.list("", PAGE));
  const some =
    !!list &&
    (list.met_count > 0 ||
      list.removed > 0 ||
      (list.not_met_count ?? 0) > 0 ||
      (list.servers ?? 0) > 0 ||
      list.get === false);
  if (!some && !isError) return null;
  return (
    <PageRow
      label={t("settings.s_people")}
      value={list?.met_count || undefined}
      to="profile/people"
      onOpen={() => go("people")}
    />
  );
}

/** «Имя»: the name that signs the person's records (PATCH /identity), or the name of this browser where the service
 * does not keep it. Saved on Enter and on leaving an edited field; a name of this browser not yet saved is shown with
 * a hint and becomes the signature only on Enter. Esc cancels the edit and leaves the window open. */
export function DisplayName() {
  const { t } = useTranslation();
  const profile = useProfileName();
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState("");
  const shown = text ?? profile.value;
  // a cloud crystal is connected: a changed name goes there too, and the line says so before it is saved
  const crystals = useQuery({ ...q.crystals(), enabled: profile.editable && !profile.server });
  const cloud = !!crystals.data?.crystals.some((c) => c.remote);
  const everywhere = cloud && text !== null && !!text.trim() && text.trim() !== profile.saved;
  const save = async (explicit: boolean) => {
    const draft = text ?? (explicit && profile.pending ? profile.pending : null);
    if (draft === null) return;
    const next = draft.trim();
    if (!next || (next === profile.saved && !profile.pending)) {
      setText(null);
      setError("");
      return;
    }
    try {
      await profile.setName(next, everywhere);
      setText(null);
      setError("");
    } catch (e) {
      // a hidden character: one short line without its code (the code stays in the service log); another refusal
      // of the name itself (400): in the words of the field, not a common error
      setError(
        e instanceof ApiError && e.code === "hidden_character"
          ? t("join.hidden")
          : e instanceof ApiError && e.status === 400
            ? t("join.bad_name")
            : errorText(e, t("region.offline")),
      );
    }
  };
  const note =
    error ||
    (everywhere ? t("settings.name_everywhere") : "") ||
    (profile.pending && text === null ? t("settings.name_pending") : "");
  return (
    <span className="settings__name">
      <input
        className="fld"
        aria-label={t("settings.displayName")}
        maxLength={200}
        autoComplete="name"
        placeholder={t("settings.namePlaceholder")}
        disabled={!profile.ready || (!profile.editable && !profile.browser) || profile.saving}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? "settings-name-note" : undefined}
        value={shown}
        onChange={(e) => {
          setError("");
          setText(e.target.value);
        }}
        onBlur={() => void save(false)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void save(true);
          }
          if (e.key === "Escape" && (text !== null || error)) {
            // the settings window stays open: Esc cancels the edit only
            e.preventDefault();
            e.stopPropagation();
            setText(null);
            setError("");
          }
        }}
      />
      {note && (
        <small
          id="settings-name-note"
          className={error ? "fielderr" : "muted"}
          role={error ? "alert" : undefined}
        >
          {note}
        </small>
      )}
    </span>
  );
}
