// Заявки на доступ (net-14; spec «Доступ», «Заявки»). AskForm — «Имя», «Сообщение», «Попросить» under the page of a
// pasted crystal link in «Подключить кристалл». MyAsks — the own requests in Settings, Crystals: «ждёт ответа» ·
// «Отозвать», «вас приняли» · «Подключить», «отказ» and «заявка закрыта» · «Убрать». TeamAsks — «Заявки: N» of an
// administrator in «Команда»: who, by which link, the message as plain text (addresses in it are not links), the role,
// «Принять» · «Отклонить».
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { refreshTeam } from "../../api/queries/team";
import type { TeamPlace } from "../../api/queries/teamSection";
import type { components } from "../../api/schema";
import { Select } from "../../ui/Select";
import { useProfileName } from "../settings/profile";
import { roleName, teamError } from "./words";
import "./i18n/load";
import "./team-dialogs.css";

type Asked = components["schemas"]["Asked"];

/** «Попросить» under the page of a crystal link; the server without `ask` — «Сервер старее.». */
export function AskForm({ link, features }: { link: string; features: string[] | undefined }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const profile = useProfileName();
  const [name, setName] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [failure, setFailure] = useState("");
  if (!features?.includes("ask")) return <p className="teamdlg__note">{t("team.ask.old")}</p>;
  if (sent) return <p role="status">{t("team.ask.sent")}</p>;
  const shown = name ?? profile.saved ?? "";
  const send = async () => {
    setBusy(true);
    setFailure("");
    try {
      data(
        await api.POST("/asks", {
          body: { link, name: shown.trim(), ...(note.trim() ? { note: note.trim() } : {}) },
        }),
      );
      setSent(true);
      void qc.invalidateQueries({ queryKey: ["asks"] });
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      setFailure(
        code === "member"
          ? t("team.ask.member")
          : code === "asks_off"
            ? t("team.ask.off")
            : code === "server_old"
              ? t("team.ask.old")
              : teamError(e, t) || errorText(e, t("region.offline")),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="teamdlg__form">
      <label className="teamdlg__field">
        <span>{t("team.ask.name")}</span>
        <input className="fld" maxLength={200} value={shown} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="teamdlg__field">
        <span>{t("team.ask.note")}</span>
        <input className="fld" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
      <div className="crymerge__actions">
        <Button size="sm" isPending={busy} isDisabled={!shown.trim()} onPress={() => void send()}>
          {t("team.ask.do")}
        </Button>
      </div>
    </div>
  );
}

const STATE = {
  waiting: "team.ask.waiting",
  yes: "team.ask.accepted",
  no: "team.ask.declined",
  closed: "team.ask.closed",
};

/** The own requests; nothing when there are none. The list asks the servers of waiting requests whose time came. */
export function MyAsks() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ["asks"],
    queryFn: async () => data(await api.GET("/asks")).asks,
    refetchInterval: 5 * 60_000,
  });
  const [busy, setBusy] = useState("");
  const [failure, setFailure] = useState("");
  // «Это кристалл …, созданный заново?» — the server looks made again from a copy kept here; the answer goes again
  const [question, setQuestion] = useState<{ id: string; name: string } | null>(null);
  if (!list.data?.length) return null;
  const act = async (a: Asked, connect: boolean, rebuilt?: boolean) => {
    setBusy(a.id);
    setFailure("");
    setQuestion(null);
    try {
      if (connect) {
        data(
          await api.POST("/asks/{aid}/connect", {
            params: { path: { aid: a.id } },
            ...(rebuilt === undefined ? {} : { body: { rebuilt } }),
          }),
        );
        refreshTeam(qc);
      } else {
        const r = await api.DELETE("/asks/{aid}", { params: { path: { aid: a.id } } });
        if (r.error !== undefined) throw r.error;
      }
      void qc.invalidateQueries({ queryKey: ["asks"] });
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      if (code === "rebuilt_question" && e instanceof ApiError)
        setQuestion({ id: a.id, name: String(e.extra.name ?? a.name ?? a.url) });
      else if (code === "identity_taken" && e instanceof ApiError)
        // the server knows this id (an author of records, a removed member): only the administrator can let it in
        setFailure(
          t(e.extra.reason === "member" ? "team.error.identity_taken_member" : "team.error.identity_taken"),
        );
      else setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    } finally {
      setBusy("");
    }
  };
  return (
    <section className="teamsec__part" aria-label={t("team.ask.do")}>
      <ul className="teamsec__list">
        {list.data.map((a) => (
          <li key={a.id} className="teamsec__item teamrow">
            <span className="teamrow__main">{t(STATE[a.state], { crystal: a.name ?? a.url })}</span>
            <span className="cryrow__acts">
              {a.state === "yes" && (
                <Button size="sm" isPending={busy === a.id} onPress={() => void act(a, true)}>
                  {t("team.connect_do")}
                </Button>
              )}
              <Button size="sm" variant="ghost" isDisabled={busy === a.id} onPress={() => void act(a, false)}>
                {a.state === "waiting" ? t("team.ask.withdraw") : t("team.ask.drop")}
              </Button>
            </span>
            {question?.id === a.id && (
              <span className="teamrow__main" role="group" aria-label={t("team.rebuilt_question", question)}>
                {t("team.rebuilt_question", question)}
                <span className="cryrow__acts">
                  <Button size="sm" onPress={() => void act(a, true, true)}>
                    {t("team.yes")}
                  </Button>
                  <Button size="sm" variant="ghost" onPress={() => void act(a, true, false)}>
                    {t("team.no")}
                  </Button>
                </span>
              </span>
            )}
          </li>
        ))}
      </ul>
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}

const ROLES = ["reader", "member", "admin"] as const;

function asksApi(place: TeamPlace) {
  if (place.kind === "server")
    return {
      list: async () => data(await api.GET("/team/asks")).asks,
      answer: async (aid: string, accept: boolean, role: string) =>
        data(
          await api.POST("/team/asks/{aid}", {
            params: { path: { aid } },
            body: { accept, role: role as never },
          }),
        ),
    };
  const id = place.crystal;
  return {
    list: async () => data(await api.GET("/crystals/{id}/team/asks", { params: { path: { id } } })).asks,
    answer: async (aid: string, accept: boolean, role: string) =>
      data(
        await api.POST("/crystals/{id}/team/asks/{aid}", {
          params: { path: { id, aid } },
          body: { accept, role: role as never },
        }),
      ),
  };
}

/** «Заявки: N» of an administrator; only when there are some (an older server answers 404: nothing is shown). */
export function TeamAsks({ place }: { place: TeamPlace }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const a = asksApi(place);
  const key = ["team", place.kind === "server" ? "server" : place.crystal, "asks"];
  const list = useQuery({ queryKey: key, queryFn: a.list, retry: false });
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState("");
  if (!list.data?.length) return null;
  const answer = async (aid: string, accept: boolean) => {
    setFailure("");
    try {
      await a.answer(aid, accept, roles[aid] ?? "reader");
      void qc.invalidateQueries({ queryKey: ["team"] });
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    }
  };
  return (
    <section className="teamsec__part" aria-label={t("team.asks.title", { count: list.data.length })}>
      <h4 className="teamsec__head">{t("team.asks.title", { count: list.data.length })}</h4>
      <ul className="teamsec__list">
        {list.data.map((ask) => (
          <li key={ask.id} className="teamsec__item">
            <div className="teamrow">
              <span className="teamrow__main">
                <span className="teamrow__name">{t("team.asks.calls", { name: ask.name })}</span>
                <span className="teamrow__meta">
                  {ask.link
                    ? t("team.asks.by_link", { label: ask.link })
                    : new Date(ask.created_at).toLocaleDateString(i18n.language)}
                  {ask.no_address && <> · {t("team.asks.no_addresses")}</>}
                </span>
                {ask.note && <span className="teamrow__meta">{ask.note}</span>}
              </span>
              <span className="cryrow__acts">
                <Select
                  look="pill"
                  label={t("team.asks.role", { role: roleName(t, roles[ask.id] ?? "reader") })}
                  value={roles[ask.id] ?? "reader"}
                  onChange={(v) => setRoles((r) => ({ ...r, [ask.id]: v }))}
                >
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {roleName(t, r)}
                    </option>
                  ))}
                </Select>
                <Button size="sm" onPress={() => void answer(ask.id, true)}>
                  {t("team.asks.accept")}
                </Button>
                <Button size="sm" variant="ghost" onPress={() => void answer(ask.id, false)}>
                  {t("team.asks.decline")}
                </Button>
              </span>
            </div>
          </li>
        ))}
      </ul>
      {failure && (
        <p className="crymerge__error" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}
