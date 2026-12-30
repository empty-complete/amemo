// Заявки на доступ (net-14, spec «Доступ», «Заявки»). AskForm goes under the pasted crystal link.
// MyAsks lists this person's requests. TeamAsks shows an administrator who asked to join, the plain
// message (addresses are not links), the role and the actions. The sign names the link.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { refreshTeam } from "../../api/queries/team";
import type { TeamPlace } from "../../api/queries/teamSection";
import type { components } from "../../api/schema";
import { dayText } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { Select } from "../../ui/Select";
import { told } from "../news/state";
import { shownId } from "../settings/identity/api";
import { useProfileName } from "../settings/profile";
import { Fault, Group, Item, Row } from "../settings/Row";
import { Confirm } from "./Confirm";
import { roleName, teamError } from "./words";
import "../settings/i18n/load";
import "./i18n/load";
import "./team-dialogs.css";

type Asked = components["schemas"]["Asked"];
type TeamAsk = components["schemas"]["TeamAsks"]["asks"][number];

/** The host that gets the name: shown before the click. */
function hostOf(link: string): string {
  try {
    return new URL(link).host;
  } catch {
    return "";
  }
}

/** A server without `ask` gets «Сервер старее.». When `features` is null, the local service checks
 * the neighbour's page and may refuse with server_old. `via` names the introducing crystal. */
export function AskForm({
  link,
  features,
  via,
  onSent,
  onCancel,
}: {
  link: string;
  features: string[] | undefined | null;
  via?: string;
  onSent?: () => void;
  /** Close the request in its window or neighbour row. */
  onCancel?: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const profile = useProfileName();
  const [name, setName] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [failure, setFailure] = useState("");
  if (features !== null && !features?.includes("ask"))
    return <p className="teamdlg__note">{t("team.ask.old")}</p>;
  if (sent) return <p role="status">{t("team.ask.sent")}</p>;
  const shown = name ?? profile.saved ?? "";
  const host = hostOf(link);
  const send = async () => {
    setBusy(true);
    setFailure("");
    try {
      data(
        await api.POST("/asks", {
          body: {
            link,
            name: shown.trim(),
            ...(note.trim() ? { note: note.trim() } : {}),
            ...(via ? { via } : {}),
          },
        }),
      );
      setSent(true);
      onSent?.();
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
      {host && <p className="teamdlg__note">{t("team.ask.to", { host })}</p>}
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
      <div className={onCancel ? "modal__foot" : "crymerge__actions"}>
        {onCancel && (
          <Button size="sm" variant="ghost" onPress={onCancel} isDisabled={busy}>
            {t("team.cancel")}
          </Button>
        )}
        <Button size="sm" isPending={busy} isDisabled={!shown.trim()} onPress={() => void send()}>
          {t("team.ask.do")}
        </Button>
      </div>
    </div>
  );
}

const STATE = {
  waiting: "team.ask.page.waiting",
  yes: "team.ask.page.accepted",
  no: "team.ask.page.declined",
  closed: "team.ask.page.closed",
};

/** The own requests, from the own service: it asks the server of a waiting one only when its time came (every 5
 * minutes the first day, then every hour), however many windows read this. */
export function useMyAsks() {
  return useQuery({
    queryKey: ["asks"],
    queryFn: async () => data(await api.GET("/asks")).asks,
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
    retry: false,
  });
}

/** «Подключить» and «Отозвать» / «Убрать» of an own request. */
function useAskActions() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState("");
  const [failure, setFailure] = useState("");
  // «Это кристалл …, созданный заново?» — the server looks made again from a copy kept here; the answer goes again
  const [question, setQuestion] = useState<{ id: string; name: string } | null>(null);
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
        const r = await api.DELETE("/asks/{aid}", {
          params: { path: { aid: a.id } },
        });
        if (r.error !== undefined) throw r.error;
      }
    } catch (e) {
      const code = e instanceof ApiError ? e.code : undefined;
      if (code === "rebuilt_question" && e instanceof ApiError)
        setQuestion({
          id: a.id,
          name: String(e.extra.name ?? a.name ?? a.url),
        });
      else if (code === "identity_taken" && e instanceof ApiError)
        // the server knows this id (an author of records, a removed member): only the administrator can let it in;
        // asked — the refusal waits as a request again, and the row says so after the refetch
        setFailure(
          t(
            e.extra.reason === "member"
              ? "team.error.identity_taken_member"
              : e.extra.asked === true
                ? "team.error.identity_taken_asked"
                : "team.error.identity_taken",
          ),
        );
      // the key changed since the request: its code admits nobody else, and the row says «Заявка закрыта»
      else if (code === "proof_invalid" && e instanceof ApiError && e.extra.reason === "other_id")
        setFailure(t("team.error.proof_other"));
      else setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    } finally {
      // after a refusal too: the row may have gone back to waiting
      void qc.invalidateQueries({ queryKey: ["asks"] });
      setBusy("");
    }
  };
  return { act, busy, failure, question };
}

/** The person's requests appear under «Не закончено» in settings while there are any. */
export function MyAsks() {
  const { t } = useTranslation();
  const list = useMyAsks();
  const { act, busy, failure, question } = useAskActions();
  if (!list.data?.length) return null;
  return (
    <>
      <ul className="setlist" aria-label={t("team.ask.do")}>
        {list.data.map((a) => (
          <Item
            key={a.id}
            mark={<Icon name="cloud" />}
            name={a.name ?? a.url}
            state={t(STATE[a.state])}
            action={
              <>
                <Button
                  size="sm"
                  variant="outline"
                  isDisabled={busy === a.id}
                  onPress={() => void act(a, false)}
                >
                  {a.state === "waiting" ? t("team.ask.withdraw") : t("team.ask.drop")}
                </Button>
                {a.state === "yes" && question?.id !== a.id && (
                  <Button
                    size="sm"
                    variant="outline"
                    isPending={busy === a.id}
                    onPress={() => void act(a, true)}
                  >
                    {t("team.connect_do")}
                  </Button>
                )}
              </>
            }
          >
            {question?.id === a.id && (
              <Row label={t("team.rebuilt_question", question)} long>
                <Button size="sm" variant="outline" onPress={() => void act(a, true, false)}>
                  {t("team.no")}
                </Button>
                <Button size="sm" variant="outline" onPress={() => void act(a, true, true)}>
                  {t("team.yes")}
                </Button>
              </Row>
            )}
          </Item>
        ))}
      </ul>
      {failure && <Fault role="alert">{failure}</Fault>}
    </>
  );
}

/** A neighbour's request (spec «Доступ», «Соседи») goes straight to its server only after the click
 * under its address. The page shows «Открыть» for a connected neighbour. */
export function NeighbourAsk({ crystal, link, via }: { crystal: string; link: string; via: string }) {
  const { t } = useTranslation();
  const list = useMyAsks();
  const { act, busy, failure, question } = useAskActions();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const mine = (list.data ?? []).find((a) => a.crystal === crystal);
  if (mine)
    return (
      <span className="cryrow__acts">
        <span>{t(STATE[mine.state])}</span>
        {mine.state === "yes" ? (
          <Button size="sm" isPending={busy === mine.id} onPress={() => void act(mine, true)}>
            {t("team.connect_do")}
          </Button>
        ) : (
          mine.state !== "waiting" && (
            <Button
              size="sm"
              variant="ghost"
              isDisabled={busy === mine.id}
              onPress={() => void act(mine, false)}
            >
              {t("team.ask.drop")}
            </Button>
          )
        )}
        {question?.id === mine.id && (
          <>
            <span>{t("team.rebuilt_question", question)}</span>
            <Button size="sm" variant="outline" onPress={() => void act(mine, true, false)}>
              {t("team.no")}
            </Button>
            <Button size="sm" variant="outline" onPress={() => void act(mine, true, true)}>
              {t("team.yes")}
            </Button>
          </>
        )}
        {failure && (
          <span className="crymerge__error" role="alert">
            {failure}
          </span>
        )}
      </span>
    );
  if (!open)
    return (
      <Button ref={opener} size="sm" variant="outline" onPress={() => setOpen(true)}>
        {t("team.ask.do")}
      </Button>
    );
  const cancel = () => {
    setOpen(false);
    requestAnimationFrame(() => opener.current?.focus());
  };
  return <AskForm link={link} features={null} via={via} onCancel={cancel} />;
}

const ROLES = ["reader", "member", "admin"] as const;

/** The answer about a known uid; `proven` — the row stood as signed: the server refuses when it is so no more. */
type Known = { as: "author" | "readmit"; proven?: true };

const knownAs = (ask: TeamAsk): Known => ({
  as: ask.known === "removed" ? "readmit" : "author",
  ...(ask.proven ? { proven: true } : {}),
});

function asksApi(place: TeamPlace) {
  if (place.kind === "server")
    return {
      list: async () => data(await api.GET("/team/asks")).asks,
      answer: async (aid: string, accept: boolean, role: string, as?: Known) =>
        data(
          await api.POST("/team/asks/{aid}", {
            params: { path: { aid } },
            body: { accept, role: role as never, ...as },
          }),
        ),
    };
  const id = place.crystal;
  return {
    list: async () => data(await api.GET("/crystals/{id}/team/asks", { params: { path: { id } } })).asks,
    answer: async (aid: string, accept: boolean, role: string, as?: Known) =>
      data(
        await api.POST("/crystals/{id}/team/asks/{aid}", {
          params: { path: { id, aid } },
          body: { accept, role: role as never, ...as },
        }),
      ),
  };
}

/** The requests of an administrator; only when there are some (an older server answers 404: nothing is shown). */
export function TeamAsks({ place }: { place: TeamPlace }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const a = asksApi(place);
  const key = ["team", place.kind === "server" ? "server" : place.crystal, "asks"];
  const list = useQuery({ queryKey: key, queryFn: a.list, retry: false });
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState("");
  // «Это автор» and «Вернуть» open a window with the numbers to check by voice; only its button answers
  const [sure, setSure] = useState<TeamAsk | null>(null);
  const day = (at: string) => dayText(at, i18n.language);
  // a signature proves the uid, never the name typed beside it: the row then has the name the server holds
  const held = (ask: TeamAsk) => (ask.proven && ask.known_name) || ask.name;
  // what the server knows of the person, and what they only say of themselves
  const facts = (ask: TeamAsk) =>
    [
      ask.known === "author" && !ask.proven && t("team.asks.claims", { count: ask.records ?? 0 }),
      ask.known === "removed" && t("team.asks.closed", { date: day(ask.removed_at ?? ask.created_at) }),
      (ask.proven ? held(ask) !== ask.name : ask.known === "removed") &&
        t("team.asks.calls", { name: ask.name }),
    ].filter((line): line is string => typeof line === "string");
  // where the request came from, behind the sign: the name in a request nobody signed is only typed
  const origin = (ask: TeamAsk) =>
    [
      !ask.known && t("team.asks.calls", { name: ask.name }),
      ask.link
        ? t("team.asks.by_link", { label: ask.link })
        : ask.invited_at && t("team.asks.by_invite", { date: day(ask.invited_at) }),
      ask.no_address && t("team.asks.no_addresses"),
    ]
      .filter(Boolean)
      .join("\n");
  const waits = (ask: TeamAsk) =>
    ask.known === "author" && ask.proven
      ? `${t("team.asks.waits")} · ${t("team.asks.author", { count: ask.records ?? 0 })}`
      : t("team.asks.waits");
  // the number that signed the request over the one accepted here; the same number stands once
  const numbers = sure
    ? [
        { word: "team.asks.number_asks", id: shownId(sure.person_id) },
        {
          word: "team.asks.number_was",
          id: sure.accepted_id !== sure.person_id && shownId(sure.accepted_id),
        },
      ].filter((n) => n.id)
    : [];
  // the role chosen in the row; a held invitation keeps its own one, which the server names (ask.role)
  const chosen = (ask: TeamAsk) => roles[ask.id] ?? "reader";
  // an author proven by the signature is accepted at once; a claimed one and a removed one — in the window
  const direct = (ask: TeamAsk) => !ask.known || (ask.known === "author" && ask.proven && !ask.role);
  const answer = async (ask: TeamAsk, accept: boolean) => {
    setFailure("");
    try {
      await a.answer(ask.id, accept, chosen(ask), accept && ask.known ? knownAs(ask) : undefined);
      told(qc, "ask", ask.id, accept);
    } catch (e) {
      setFailure(teamError(e, t) || errorText(e, t("region.offline")));
    } finally {
      // after a refusal too: the row may stand differently now
      void qc.invalidateQueries({ queryKey: ["team"] });
    }
  };
  const asWord = (ask: TeamAsk) =>
    ask.known === "removed" ? t("team.asks.readmit") : t("team.asks.is_author");
  const section = list.data?.length ? (
    <section className="teamsec__part" aria-label={t("team.asks.title", { count: list.data.length })}>
      <Group title={t("storage.waiting")}>
        {list.data.map((ask) => (
          <ul key={ask.id} className="setlist teamask" data-need={ask.id} tabIndex={-1}>
            <Item
              name={held(ask)}
              info={origin(ask) || undefined}
              state={waits(ask)}
              action={
                <>
                  {ask.role ? (
                    <span className="teamask__role">{roleName(t, ask.role)}</span>
                  ) : (
                    <Select
                      label={t("team.asks.role", { role: roleName(t, chosen(ask)) })}
                      value={chosen(ask)}
                      onChange={(v) => setRoles((r) => ({ ...r, [ask.id]: v }))}
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>
                          {roleName(t, r)}
                        </option>
                      ))}
                    </Select>
                  )}
                  <Button size="sm" variant="outline" onPress={() => void answer(ask, false)}>
                    {t("team.asks.decline")}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onPress={() => (direct(ask) ? void answer(ask, true) : setSure(ask))}
                  >
                    {direct(ask) ? t("team.asks.accept") : asWord(ask)}
                  </Button>
                </>
              }
            >
              {(facts(ask).length > 0 || ask.note) && (
                <>
                  {facts(ask).map((line) => (
                    <p key={line} className="teamdlg__note">
                      {line}
                    </p>
                  ))}
                  {ask.note && <p className="teamask__said">{ask.note}</p>}
                </>
              )}
            </Item>
          </ul>
        ))}
        {failure && <Fault role="alert">{failure}</Fault>}
      </Group>
    </section>
  ) : null;
  return (
    <>
      {section}
      <Leaving>
        {section && sure && (
          <Confirm
            title={sure.known === "author" && numbers.length === 2 ? t("team.asks.compare") : asWord(sure)}
            text={`${held(sure)} · ${roleName(t, sure.role ?? chosen(sure))}`}
            extra={facts(sure).join(" · ")}
            action={sure.known === "removed" ? t("team.asks.readmit") : t("team.asks.accept")}
            calm
            onClose={() => setSure(null)}
            run={async () => {
              try {
                await a.answer(sure.id, true, chosen(sure), knownAs(sure));
                told(qc, "ask", sure.id, true);
              } finally {
                void qc.invalidateQueries({ queryKey: ["team"] });
              }
            }}
          >
            {numbers.length > 0 && (
              <Group dense>
                {numbers.map(({ word, id }) => (
                  <Row key={word} label={t(word)} value={<code className="teamask__number">{id}</code>} />
                ))}
              </Group>
            )}
          </Confirm>
        )}
      </Leaving>
    </>
  );
}
