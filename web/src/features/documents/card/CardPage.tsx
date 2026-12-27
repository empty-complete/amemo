// The screen of a document card (literature, lit-18): the header, the form, the proposals, the file with its state and
// the records that cite it. A record of kind document opens here from the record page. The card comes from GET
// /documents/{id} (lit-15); a change goes by the ordinary address of records (POST /submit with the base revision), and
// the service writes the origin of each changed field and the title. In a note its own text may still wait for its time
// to undo: it goes first, and the card goes over it. «Верно» is POST /documents/status: a status, no revision.
// An old record of kind document without bib opens with its title from label; its first save makes it a card.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../../api/client";
import { errorText, LocalError } from "../../../api/errors";
import { q } from "../../../api/queries";
import type { components } from "../../../api/schema";
import { Icon } from "../../../ui/icons";
import { pickText } from "../../../ui/lang";
import { RegionState } from "../../../ui/RegionState";
import { same } from "../../live/fields";
import { MergedBar } from "../../record/MergedBar";
import { recordPath } from "../../record/ref";
import { fileType } from "../../source/SourcePanel";
import { useRemoteOf } from "../../team/state";
import { afterOwnSaves } from "../../write/afterOwnSaves";
import { FileBlock } from "../FileBlock";
import { ZoteroFile } from "../ZoteroFile";
import { AnotherFile } from "./AnotherFile";
import { type Bib, type CardType, openLink, typeOf } from "./bib";
import { CardForm } from "./CardForm";
import { CardHeader } from "./CardHeader";
import { Proposals, proposalsKey } from "./Proposals";
import { Records } from "./Records";
import { blockSlots, type CardInfo } from "./slots";
import "../i18n/load";
import "../documents.css";
import "./card.css";

type View = components["schemas"]["RecordView"];
type DocumentFile = components["schemas"]["DocumentFile"];
type Payload = { bib?: Bib; bib_en?: Bib | null; label?: unknown; [key: string]: unknown };

/** The titles of an old record without bib for its first save, from both slots of its label: the Russian one as the
 * title, the English one as bib_en, so the service names the card in both languages again (cards-zotero-6). */
function firstTitles(label: unknown, lang: string): { title?: string; language?: string; en?: string } {
  const slots = label && typeof label === "object" ? (label as Record<string, unknown>) : {};
  const ru = typeof slots.ru === "string" ? slots.ru.trim() : "";
  const en = typeof slots.en === "string" ? slots.en.trim() : "";
  if (ru) return { title: ru, language: "ru", ...(en ? { en } : {}) };
  if (en) return { title: en, language: "en" };
  const any = pickText(label as never, lang);
  return any ? { title: any } : {};
}

export const cardKey = (id: string) => ["document-card", id] as const;

function useTypes() {
  return useQuery({
    queryKey: ["document-types"],
    staleTime: Number.POSITIVE_INFINITY,
    queryFn: async () => data(await api.GET("/documents/types")).items as CardType[],
  });
}

/** One file of the card: the block «Файл» of lit-6 with its state; when the file is not here, the DOI or address. */
function CardFile({ file, owner, link }: { file: DocumentFile; owner: boolean; link: string | null }) {
  const { i18n } = useTranslation();
  const obj = useQuery(q.object(file.object));
  if (!obj.data) return null;
  return <FileBlock o={obj.data} type={fileType(obj.data, i18n.language)} owner={owner} link={link} viewer />;
}

/** No file at all (a record of a cloud crystal whose file was not sent, a card from a reference): the work's link, and
 * «Ещё файл» on a card that may receive one. */
function NoFile({ link, card }: { link: string | null; card: string | null }) {
  const { t } = useTranslation();
  if (!link && !card) return null;
  return (
    <section className="widget file-block" aria-label={t("docs.file.title")}>
      <h2>{t("docs.file.title")}</h2>
      <p className="file-block__info">
        <span className="muted">{t("docs.card.file_away")}</span>
      </p>
      {link && (
        <a className="file-block__link" href={link} target="_blank" rel="noreferrer noopener">
          {link}
        </a>
      )}
      {card && (
        <div className="file-block__do">
          <AnotherFile card={card} />
        </div>
      )}
    </section>
  );
}

/** inNote: the card drawn inside the page of a record that has a text of its own; the note has the title and «Версии». */
export default function CardPage({
  view,
  inNote = false,
  onEditing,
}: {
  view: View;
  inNote?: boolean;
  /** The form opened or closed: the record page keeps this screen while it is open. */
  onEditing?: (on: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const id = view.ref.replace(/^(atm|ent):/, "");
  const payload = view.payload as Payload;
  const isCard = !!payload.bib && typeof payload.bib === "object";
  const first = isCard ? {} : firstTitles(payload.label, i18n.language);
  // a card joined into another has no card of its own any more: its page leads to the card that stays
  const joined = !!view.merge?.into;
  const asked = isCard && !joined;
  const session = useQuery(q.session());
  const owner = !!session.data?.owner && !session.data?.role;
  const types = useTypes();
  const card = useQuery({
    queryKey: cardKey(id),
    enabled: asked,
    queryFn: async () =>
      data(
        await api.GET("/documents/{id}", { params: { path: { id } } }),
      ) as components["schemas"]["DocumentCard"],
  });
  const { remote } = useRemoteOf(view.crystal?.id);
  // the list of references leads here to a field that is empty: the form opens, also when the card is on the screen
  const { field } = useSearch({ strict: false });
  const [editing, setEditing] = useState(!!field);
  useEffect(() => {
    if (field) setEditing(true);
  }, [field]);
  useEffect(() => onEditing?.(editing), [editing, onEditing]);
  const navigate = useNavigate();
  const closeForm = () => {
    setEditing(false);
    // the address asks for the form no more: a reload shows the card
    if (field) void navigate({ ...recordPath(view.ref), replace: true, resetScroll: false });
  };

  const refresh = () => {
    for (const key of [
      ["record", view.ref],
      cardKey(id),
      ["documents"],
      ["card-records", id],
      proposalsKey(id),
      ["highlights", id],
    ])
      void client.invalidateQueries({ queryKey: key });
  };
  const save = useMutation({
    mutationFn: async ({ bib, en }: { bib: Bib; en: Bib }) => {
      const now = await afterOwnSaves(client, view.ref);
      // the service writes the origin of each field (bib_by) itself: the body does not carry it
      const { bib_by: _origins, ...body } = now.payload as Payload;
      // the bibliography the fields were typed over is another one now: they go over the new one with the next press
      if (!same(body.bib, payload.bib) || !same(body.bib_en, payload.bib_en))
        throw new LocalError(t("live.new_edit_any"));
      const result = data(
        await api.POST("/submit", {
          body: {
            proposals: [
              {
                target: "atom",
                record_id: id,
                base_revision: now.revision,
                payload: { ...body, bib, bib_en: Object.keys(en).length ? en : undefined } as never,
              },
            ],
          },
        }),
      );
      if (!result.complete) throw new Error(t("edit.object_unconfirmed"));
      return result;
    },
    onSuccess: refresh,
    // a refusal (the card got a revision meanwhile): the record is read again, the form stays open with the text
    onError: () => void client.invalidateQueries({ queryKey: ["record", view.ref] }),
  });
  const correct = useMutation({
    mutationFn: async () => data(await api.POST("/documents/status", { body: { cards: [id] } })),
    onSuccess: refresh,
  });

  // inside a note the note draws the bar itself
  if (joined && !inNote)
    return (
      <article className="card-page" aria-labelledby="card-title">
        <nav className="crumbs" aria-label={t("docs.title")}>
          <Link to="/documents">{t("docs.title")}</Link>
        </nav>
        <h1 id="card-title" className="title">
          {pickText(payload.label as never, i18n.language) || view.ref}
        </h1>
        <MergedBar merge={view.merge} person={owner} recordRef={view.ref} />
      </article>
    );
  if (types.isPending || (asked && card.isPending)) return <RegionState state="loading" />;
  // the Zotero button asks under the same key: its refusal says nothing about a record that has no card yet
  const failed = types.error ?? (asked ? card.error : null);
  if (failed)
    return (
      <RegionState
        state="error"
        message={errorText(failed, t("region.offline"))}
        retry={() => {
          void types.refetch();
          void card.refetch();
        }}
      />
    );
  const all = types.data ?? [];
  // the bib of the record itself: it always belongs to view.revision, the base of a save
  // an old record without bib opens with its title from label, and that title goes with its first save (design 4.7)
  const bib: Bib = isCard
    ? (payload.bib as Bib)
    : {
        type: "document",
        ...(first.title ? { title: first.title } : {}),
        ...(first.language ? { language: first.language } : {}),
      };
  // the first save of an old record keeps its title in both languages (cards-zotero-6)
  const en: Bib = payload.bib_en ?? (first.en ? { title: first.en } : {});
  const files: DocumentFile[] =
    card.data?.files ??
    view.sources
      .filter((s) => !s.quote && s.object)
      .map((s) => ({
        object: s.object.replace(/^obj:/, ""),
        version: s.object_version,
        name: s.object_name ?? "",
        kind: s.object_kind ?? "file",
        size: null,
        pages: null,
        digest: null,
        state: null,
      }));
  const info: CardInfo = {
    id,
    ref: view.ref,
    revision: view.revision,
    bib,
    type: typeOf(bib, all),
    status: card.data?.status ?? (view.status === "verified" ? "checked" : "draft"),
    cloud: !!remote,
    files: files.map((f) => ({ object: f.object, version: f.version, name: f.name, state: f.state })),
    unread: card.data?.unread ?? false,
  };
  const label =
    card.data?.label ||
    pickText(payload.label as never, i18n.language) ||
    files[0]?.name.replace(/\.[a-z0-9]+$/i, "") ||
    "";
  const link = openLink(bib);
  const err = save.error ?? correct.error;
  const Root = inNote ? "section" : "article";
  return (
    <Root
      className="card-page"
      {...(inNote ? { "aria-label": t("docs.card.reference") } : { "aria-labelledby": "card-title" })}
    >
      {!inNote && (
        <nav className="crumbs" aria-label={t("docs.title")}>
          <Link to="/documents">{t("docs.title")}</Link>
        </nav>
      )}
      {!inNote && <MergedBar merge={view.merge} person={owner} recordRef={view.ref} />}
      <CardHeader
        card={info}
        label={inNote ? undefined : label}
        editing={editing}
        busy={save.isPending || correct.isPending}
        // «Верно» marks a card: a record without bib becomes one by its first save
        onCorrect={isCard ? () => correct.mutate() : undefined}
        onEdit={() => setEditing(true)}
      />
      {err && <p role="alert">{errorText(err, t("chat.offline"))}</p>}
      <CardForm
        // a saved revision is another form; while it is open, a new revision (an accepted proposal, another window)
        // keeps what is typed: only the touched fields go over the current bib
        key={editing ? "edit" : String(view.revision)}
        bib={bib}
        en={en}
        types={all}
        editing={editing}
        busy={save.isPending}
        cloud={info.cloud}
        focus={field}
        // the form closes only on this page: who has left it before the answer is not brought back
        onSave={(next, latin) => save.mutate({ bib: next, en: latin }, { onSuccess: closeForm })}
        onCancel={closeForm}
      />
      {isCard && <Proposals card={id} code={info.type} onChanged={refresh} />}
      {files.length ? (
        files.map((f) => <CardFile key={`${f.object}-${f.version}`} file={f} owner={owner} link={link} />)
      ) : info.unread ? (
        <ZoteroFile
          card={id}
          place={card.data?.zotero ?? null}
          owner={owner && !info.cloud}
          link={link}
          onRead={refresh}
        />
      ) : (
        <NoFile link={link} card={owner && isCard && !info.cloud ? id : null} />
      )}
      <Records card={id} object={files[0]?.object ?? null} count={card.data?.records ?? 0} />
      {blockSlots.map((Slot, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the slots are fixed when the module loads
        <Slot key={i} card={info} />
      ))}
      {!inNote && (
        <Link
          className="widget__row"
          to="/atom/$ref"
          params={{ ref: view.ref }}
          search={{ view: "versions" } as never}
        >
          <Icon name="history" />
          <span>{t("version.open")}</span>
          <span className="count">{view.revision}</span>
        </Link>
      )}
    </Root>
  );
}
