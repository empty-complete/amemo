// «Сведения» beside a record (FINAL 5.2): its kind, folder, crystal, who made it, its basis, what was joined into it.
// Only filled rows. A value with ⌄ opens a menu, and the change is done at once.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, LocalError } from "../../api/errors";
import { issueText } from "../../api/issues";
import { q } from "../../api/queries";
import { versionsQ } from "../../api/queries/versions";
import type { components } from "../../api/schema";
import { Writer } from "../../ui/Author";
import { formatDate, formatValue } from "../../ui/format";
import { Icon } from "../../ui/icons";
import { pickText, useText } from "../../ui/lang";
import { type MenuRow, StepMenu } from "../../ui/StepMenu";
import { useKindVocab } from "../crystals/kindVocab";
import { useGoneLinks } from "../linkreview/unlink";
import { kindLabel, recordPath } from "../records/RecordLinks";
import { useRecordTeam } from "../team/RecordSync";
import { ownLine } from "../versions/tree";
import { shortDate } from "../versions/words";
import { afterOwnSaves } from "../write/afterOwnSaves";
import { deed } from "../write/deed";
import { WRITTEN } from "../write/useSubmit";
import type { Value } from "./Facts";
import { groundOf } from "./ground";
import { kindQuery } from "./kindQuery";
import { titleOf } from "./RecordBody";
import "./i18n/load";

type S = components["schemas"];
type View = S["RecordView"];

function Row({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="details__row">
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** A value that opens a menu of what it may be. */
function Choice({ name, value, rows }: { name: string; value: string; rows: () => readonly MenuRow[] }) {
  return (
    <StepMenu label={name} rows={rows} className="details__choice" placement="bottom start">
      <span>{value}</span>
      <Icon name="down" size={14} />
    </StepMenu>
  );
}

/** «История вида»: a step of its menu. */
function KindHistory({ events, name }: { events: S["KindEvent"][]; name: (code: string) => string }) {
  const { t, i18n } = useTranslation();
  return (
    <ol className="details__history">
      {events.map((e) => (
        <li key={`${e.at}-${e.action}`}>
          {t(`kind.event.${e.action}`, { before: name(e.before), after: name(e.after) })}
          <span className="muted">
            {e.agent.startsWith("person:") ? t("kind.by_owner") : t("kind.by_agents")} ·{" "}
            {shortDate(e.at, i18n.language)}
          </span>
          {e.reason && <q>{e.reason}</q>}
        </li>
      ))}
    </ol>
  );
}

function Kind({ view, blocked }: { view: View; blocked: boolean }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const { ref } = view;
  const kinds = useKindVocab(view.crystal?.id);
  const state = useQuery(kindQuery(ref)).data;
  const own = String((view.payload as { kind?: string }).kind ?? "");
  const name = (code: string) => kindLabel(kinds.data, code, i18n.language);
  const now = state?.kind ?? own;
  if (!state?.can_change || blocked) return <>{name(now)}</>;
  const read = () => {
    for (const key of ["kind", ...WRITTEN]) void qc.invalidateQueries({ queryKey: [key] });
  };
  // a refusal says why in the words of a kind, and what the record lacks for it
  const worded = (act: () => Promise<void>) => () =>
    act().catch((e: unknown) => {
      if (!(e instanceof ApiError) || !e.code || !i18n.exists(`kind.err.${e.code}`)) throw e;
      throw new LocalError([t(`kind.err.${e.code}`), ...e.issues.map(issueText)].join(" "));
    });
  const change = (run: () => Promise<void>, back: () => Promise<void>) =>
    deed({ ref, toast: t("page.changed"), run: worded(run), back: worded(back), onDone: read });
  // over the revision of now: one's own text may have been saved a moment ago
  const put = (kind: string) => async () => {
    const { revision } = await afterOwnSaves(qc, ref);
    data(await api.PUT("/records/{ref}/kind", { params: { path: { ref } }, body: { kind, revision } }));
  };
  const pin = (on: boolean) => async () => {
    const to = { params: { path: { ref } }, body: {} };
    if (on) data(await api.POST("/records/{ref}/kind/pin", to));
    else data(await api.POST("/records/{ref}/kind/unpin", to));
  };
  // a chosen kind is pinned by the service: the way back leaves it as it was, pinned or not
  const back = async () => {
    await put(now)();
    if (!state.pin) await pin(false)();
  };
  const rows = (): MenuRow[] => [
    ...(kinds.data ?? []).map((k) => ({
      id: k.code,
      label: name(k.code),
      checked: k.code === now,
      run: () => k.code !== now && change(put(k.code), back),
    })),
    {
      id: "@pin",
      apart: true,
      label: t(state.pin ? "page.kind_unpin" : "page.kind_pin"),
      run: () => change(pin(!state.pin), pin(!!state.pin)),
    },
    ...(state.history.length
      ? [
          {
            id: "@history",
            label: t("page.kind_history"),
            step: () => <KindHistory events={state.history} name={name} />,
          },
        ]
      : []),
  ];
  return <Choice name={t("page.kind")} value={name(now)} rows={rows} />;
}

const flat = (folders: S["Folder"][], over = ""): { path: string; label: string }[] =>
  folders.flatMap((f) => {
    const label = over ? `${over} / ${f.name}` : f.name;
    return [{ path: f.path, label }, ...flat(f.children, label)];
  });

function Folder({ view, blocked }: { view: View; blocked: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { remote } = useRecordTeam(view.ref, view.crystal?.id);
  // a member of a cloud crystal files into the folders it has
  const only = remote && remote.role !== "admin" ? view.crystal?.id : undefined;
  const tree = useQuery({ ...q.folders(only ? { crystal: only } : {}), enabled: !blocked });
  const now = view.folder ?? null;
  const none = t("page.folder_none");
  if (blocked) return <>{now}</>;
  const put = (folder: string | null) => async () => {
    data(await api.PATCH("/records/{ref}/folder", { params: { path: { ref: view.ref } }, body: { folder } }));
  };
  const move = (to: string | null) => () =>
    to !== now &&
    deed({
      ref: view.ref,
      toast: t("page.changed"),
      run: put(to),
      back: put(now),
      onDone: () => {
        for (const key of ["record", "records", "records-about", "folders", "changes"])
          void qc.invalidateQueries({ queryKey: [key] });
      },
    });
  const rows = (): MenuRow[] => [
    ...flat(tree.data?.folders ?? []).map(({ path, label }) => ({
      id: path,
      label,
      checked: path === now,
      run: move(path),
    })),
    { id: "@none", label: none, apart: true, checked: !now, run: move(null) },
  ];
  return <Choice name={t("page.folder")} value={now ?? none} rows={rows} />;
}

/** Who wrote the first version, and when. */
function useCreated(view: View): { who: S["VersionPerson"]; at: string } | undefined {
  const graph = useQuery(versionsQ.graph(view.ref)).data;
  const line = graph && ownLine(graph, view.ref);
  const mine = graph?.nodes.filter((n) => n.line === line?.id && !n.technical);
  return mine?.reduce<S["VersionNode"] | undefined>(
    (first, n) => (!first || n.n < first.n ? n : first),
    undefined,
  );
}

/** A record named by its reference alone. */
function Name({ of }: { of: string }) {
  const { i18n } = useTranslation();
  const record = useQuery(q.record(of));
  return <Link {...recordPath(of)}>{(record.data && titleOf(record.data, i18n.language)) || "…"}</Link>;
}

export default function Details({
  view,
  blocked,
  onSource,
}: {
  view: View;
  /** Nothing of the record may be changed here now. */
  blocked: boolean;
  onSource: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const { text } = useText();
  const props = useQuery(q.vocab("property"));
  const created = useCreated(view);
  const gone = useGoneLinks(view.ref);
  const p = view.payload as { basis?: string | null; qualifiers?: Value[] | null };
  const ground = groundOf(t, p.basis, view.sources.length);
  const joined = view.merge?.merged ?? [];
  return (
    <>
      <dl className="details">
        <Row name={t("page.kind")}>
          <Kind view={view} blocked={blocked} />
        </Row>
        {(view.folder || !blocked) && (
          <Row name={t("page.folder")}>
            <Folder view={view} blocked={blocked} />
          </Row>
        )}
        {view.crystal && <Row name={t("page.crystal")}>{view.crystal.name}</Row>}
        {created && (
          <Row name={t("page.created")}>
            <Writer
              agent={created.who.agent ?? "person:"}
              person={{ ...created.who, uid: created.who.uid ?? undefined }}
            />
            , <time data-tip={formatDate(created.at, lang, true)}>{shortDate(created.at, lang)}</time>
          </Row>
        )}
        {ground && <Row name={t("page.basis")}>{ground}</Row>}
        {p.qualifiers?.map((v) => (
          <Row
            key={`${v.property} ${v.value_text ?? ""}`}
            name={
              pickText(v.label, lang) ||
              text(props.data?.find((x) => x.code === v.property)?.label) ||
              v.property.replaceAll("_", " ")
            }
          >
            {formatValue(v, lang)}
          </Row>
        ))}
        {joined.length > 0 && (
          <Row name={t("page.merged_in")}>
            {joined.map((m) => (
              <Link key={m.ref} {...recordPath(m.ref)}>
                {m.label || m.ref}
              </Link>
            ))}
          </Row>
        )}
      </dl>
      {gone.items.length > 0 && (
        <>
          <h3 className="beside__h3">{t("page.links_gone")}</h3>
          <ul className="near" aria-label={t("page.links_gone")}>
            {gone.items.map((v) => (
              <li key={v.veto_id}>
                <Name of={v.src === view.ref ? v.dst : v.src} />
                <button type="button" className="smallbtn" onClick={() => void gone.back(v)}>
                  {t("page.bring")}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="golink details__source" onClick={onSource}>
        <span>{t("page.source_text")}</span>
        <Icon name="chev" size={14} />
      </button>
    </>
  );
}
