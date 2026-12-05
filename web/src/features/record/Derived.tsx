import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { formatDate } from "../../ui/format";
import { recordPath } from "../records/RecordList";
import { parts as makeParts, type Part, requestKey, segments } from "./segments";
import "./derived.css";

type S = components["schemas"];
type Derived = S["RecordDerived"];
type Rec = S["DerivedRecord"];
type Op = S["SplitOp"];
type Undo = S["SplitUndo"];
type Molecule = S["Molecule"];
export type DerivedDialog = "split" | "group" | null;

const KNOWN = new Set([
  "forbidden",
  "read_only",
  "stale_revision",
  "already_split",
  "parent_inactive",
  "version_conflict",
  "not_connected",
  "member_inactive",
  "too_few_members",
  "dissolved",
  "client_key_reused",
  "same_as_parent",
  "duplicate_part",
]);

function useFail() {
  const { t } = useTranslation();
  return (err: unknown) =>
    err instanceof ApiError && err.code && KNOWN.has(err.code)
      ? t(`derived.err.${err.code}`)
      : errorText(err, t("region.offline"));
}

function useRefresh() {
  const qc = useQueryClient();
  return (...refs: string[]) => {
    qc.invalidateQueries({ queryKey: ["derived"] });
    qc.invalidateQueries({ queryKey: ["molecule"] });
    for (const r of refs) {
      qc.invalidateQueries({ queryKey: ["record", r] });
      qc.invalidateQueries({ queryKey: ["links", r] });
    }
  };
}

function RecLink({ rec }: { rec: Rec | undefined }) {
  const { t } = useTranslation();
  if (!rec || rec.hidden) return <span className="muted">{t("derived.hidden")}</span>;
  return <Link {...recordPath(rec.ref)}>{rec.label ?? rec.ref}</Link>;
}

/** Map with the same centre and only the group's members highlighted (map side: ?molecule=…). */
export function mapLink(center: string, molecule: string) {
  return { to: "/", search: { center, molecule } as never } as const;
}

// --- section on the card -----------------------------------------------------------------------------------

/** «Parts and groups» on the record card: shown only when the record was split, is a part, or is in a group, or
 * when the owner opened one of the actions from the record menu — ordinary reading stays as it was. */
export function DerivedWidget({
  recordRef,
  dialog,
  onDialog,
}: {
  recordRef: string;
  dialog: DerivedDialog;
  onDialog: (d: DerivedDialog) => void;
}) {
  const { t, i18n } = useTranslation();
  const d = useQuery(q.derived(recordRef));
  const [group, setGroup] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [error, setError] = useState("");
  const fail = useFail();
  const refresh = useRefresh();
  if (!d.data) return null;
  const v = d.data;
  const label = (r: string) => v.labels[r];
  const empty = !v.as_parent.length && !v.as_child && !v.molecules.length;
  const undoOp = async (op: Op) => {
    setError("");
    try {
      const r = data(await api.POST("/splits/{id}/undo", { params: { path: { id: op.op_id } }, body: {} }));
      setUndo(r);
      refresh(recordRef, ...op.children.map((c) => c.ref));
    } catch (e) {
      setError(fail(e));
    }
  };
  return (
    <>
      {!empty && (
        <section className="widget derived" aria-labelledby="w-derived">
          <h2 id="w-derived">{t("derived.title")}</h2>
          {v.as_child && (
            <p className="derived__from">
              {v.as_child.hidden ? (
                t("derived.part_of_hidden")
              ) : (
                <>
                  {t("derived.part_of")} <RecLink rec={label(v.as_child.parent)} />{" "}
                  <span className="muted">{t("derived.revision", { n: v.as_child.revision })}</span>
                  {v.as_child.quote && <q className="derived__quote">{v.as_child.quote}</q>}
                  {v.as_child.state === "undone" && (
                    <span className="derived__note">{t("derived.child_undone")}</span>
                  )}
                  {v.as_child.stale && v.as_child.state === "applied" && (
                    <span className="derived__note">{t("derived.parent_changed")}</span>
                  )}
                </>
              )}
            </p>
          )}
          {v.as_parent.map((op) => (
            <div key={op.op_id} className="derived__op">
              <p>
                {t(op.state === "undone" ? "derived.split_undone" : "derived.split_into", {
                  count: op.children.length,
                  n: op.revision,
                  date: formatDate(op.created_at, i18n.language),
                })}
              </p>
              <ol className="derived__parts">
                {op.children.map((c) => (
                  <li key={c.ref}>
                    <RecLink rec={label(c.ref)} />
                    {c.quote && <q className="derived__quote">{c.quote}</q>}
                    {(c.current_revision ?? 1) > 1 && (
                      <span className="derived__note">{t("derived.edited_after")}</span>
                    )}
                  </li>
                ))}
              </ol>
              {v.can_edit && op.state === "applied" && (
                <Button size="sm" variant="ghost" onPress={() => undoOp(op)}>
                  {t("derived.undo")}
                </Button>
              )}
            </div>
          ))}
          {undo && <UndoReport report={undo} labels={v.labels} />}
          {v.molecules.length > 0 && (
            <>
              <h3 className="derived__h3">{t("derived.groups")}</h3>
              <ul className="derived__groups">
                {v.molecules.map((m) => (
                  <li key={m.id}>
                    <button type="button" className="derived__group" onClick={() => setGroup(m.id)}>
                      <span className="name">{m.name}</span>
                      <span className="muted">{t("derived.members", { count: m.members.length })}</span>
                    </button>
                    <Link className="derived__map" {...mapLink(recordRef, m.id)}>
                      {t("derived.on_map")}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
          <span role="status" aria-live="polite" className={error ? "derived__error" : "sr-only"}>
            {error}
          </span>
        </section>
      )}
      {dialog === "split" && (
        <SplitDialog view={v} onClose={() => onDialog(null)} onDone={() => refresh(recordRef)} />
      )}
      {dialog === "group" && (
        <GroupDialog
          recordRef={recordRef}
          onClose={() => onDialog(null)}
          onDone={(id) => {
            refresh(recordRef);
            onDialog(null);
            setGroup(id);
          }}
        />
      )}
      {group && <MoleculeDialog id={group} recordRef={recordRef} onClose={() => setGroup(null)} />}
    </>
  );
}

function UndoReport({ report, labels }: { report: Undo; labels: Record<string, Rec> }) {
  const { t } = useTranslation();
  const name = (r: string) => labels[r]?.label ?? r;
  return (
    <div className="derived__report" role="status">
      <p>{t("derived.undone", { count: report.children.length })}</p>
      {report.modified.length > 0 && (
        <p>{t("derived.kept_edits", { names: report.modified.map((m) => name(m.ref)).join(", ") })}</p>
      )}
      {report.external_links.length > 0 && (
        <p>{t("derived.kept_links", { count: report.external_links.length })}</p>
      )}
      {report.molecules.length > 0 && <p>{t("derived.kept_groups", { count: report.molecules.length })}</p>}
    </div>
  );
}

// --- split -------------------------------------------------------------------------------------------------

function SplitDialog({ view, onClose, onDone }: { view: Derived; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const fail = useFail();
  const segs = useMemo(() => segments(view.text), [view.text]);
  const [cuts, setCuts] = useState<Set<number>>(() => new Set(segs.map((_, i) => i)));
  const [skipped, setSkipped] = useState<Set<number>>(new Set());
  const [texts, setTexts] = useState<Record<number, string>>({});
  const [preview, setPreview] = useState<S["SplitPreview"] | null>(null);
  const [done, setDone] = useState<Op | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [salt] = useState(() => crypto.randomUUID());
  const all = makeParts(view.text, segs, cuts);
  const chosen = all.map((p, i) => ({ ...p, i })).filter((p) => !skipped.has(p.i));
  const body = chosen.map((p: Part & { i: number }) => ({
    start: p.start,
    end: p.end,
    ...(texts[p.i] && texts[p.i] !== p.quote ? { text: texts[p.i] } : {}),
  }));
  const reset = () => {
    setPreview(null);
    setError("");
  };
  const toggleCut = (i: number) => {
    const next = new Set(cuts);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    setCuts(next);
    setSkipped(new Set());
    setTexts({});
    reset();
  };
  const run = async (apply: boolean) => {
    setBusy(true);
    setError("");
    try {
      if (!apply) {
        setPreview(
          data(
            await api.POST("/records/{ref}/split/preview", {
              params: { path: { ref: view.ref } },
              body: { parts: body, revision: view.revision },
            }),
          ),
        );
      } else {
        const payload = { parts: body, revision: view.revision };
        setDone(
          data(
            await api.POST("/records/{ref}/split", {
              params: { path: { ref: view.ref } },
              body: { ...payload, client_key: requestKey("split", payload, salt) },
            }),
          ),
        );
        onDone();
      }
    } catch (e) {
      setError(fail(e));
    } finally {
      setBusy(false);
    }
  };
  const title = t("derived.split_title");
  return (
    <ModalOverlay isOpen onOpenChange={(o) => !o && onClose()} isDismissable className="modal-overlay">
      <Modal className="modal derived-modal">
        <Dialog className="modal__in" aria-label={title}>
          <Heading slot="title">{title}</Heading>
          {done ? (
            <>
              <p>{t("derived.split_done", { count: done.children.length })}</p>
              <ol className="derived__parts">
                {done.children.map((c) => (
                  <li key={c.ref}>
                    <Link {...recordPath(c.ref)} onClick={onClose}>
                      {done.labels?.[c.ref]?.label ?? c.ref}
                    </Link>
                    <q className="derived__quote">{c.quote}</q>
                  </li>
                ))}
              </ol>
              <p className="muted">{t("derived.split_keeps")}</p>
              <div className="editor__foot">
                <Button className="pillbtn" onPress={onClose}>
                  {t("derived.close")}
                </Button>
              </div>
            </>
          ) : (
            <>
              <p className="muted">{t("derived.split_hint", { n: view.revision })}</p>
              {segs.length < 2 ? (
                <p>{t("derived.one_thought")}</p>
              ) : (
                <ol className="derived__segs" aria-label={t("derived.fragments")}>
                  {segs.map((s, i) => (
                    <li key={`${s.start}-${s.end}`}>
                      <span className="derived__seg">{s.quote}</span>
                      {i < segs.length - 1 && (
                        <button
                          type="button"
                          className="derived__cut"
                          aria-pressed={cuts.has(i)}
                          onClick={() => toggleCut(i)}
                        >
                          {cuts.has(i) ? t("derived.cut_on") : t("derived.cut_off")}
                        </button>
                      )}
                    </li>
                  ))}
                </ol>
              )}
              <h3 className="derived__h3">{t("derived.parts_count", { count: chosen.length })}</h3>
              <ol className="derived__edit">
                {all.map((p, i) => (
                  <li key={`${p.start}-${p.end}`} className={skipped.has(i) ? "is-skipped" : undefined}>
                    <label className="derived__field">
                      <span>{t("derived.part_n", { n: i + 1 })}</span>
                      <textarea
                        rows={2}
                        value={texts[i] ?? p.quote}
                        disabled={skipped.has(i)}
                        onChange={(e) => {
                          setTexts({ ...texts, [i]: e.target.value });
                          reset();
                        }}
                      />
                    </label>
                    <label className="derived__skip">
                      <input
                        type="checkbox"
                        checked={!skipped.has(i)}
                        onChange={() => {
                          const next = new Set(skipped);
                          if (next.has(i)) next.delete(i);
                          else next.add(i);
                          setSkipped(next);
                          reset();
                        }}
                      />
                      {t("derived.keep_part")}
                    </label>
                  </li>
                ))}
              </ol>
              <p className="muted">{t("derived.qualifiers")}</p>
              {preview && (
                <section className="derived__preview" aria-label={t("derived.preview")}>
                  <h3 className="derived__h3">{t("derived.preview")}</h3>
                  {preview.warnings.map((w) => (
                    <p key={w.code} className="derived__note">
                      {t(`derived.warn.${w.code}`)}
                    </p>
                  ))}
                  <ol className="derived__parts">
                    {preview.parts.map((p) => (
                      <li key={`${p.start}-${p.end}`}>
                        <span className="derived__label">{t("derived.fragment")}</span>
                        <q className="derived__quote">{p.quote}</q>
                        {p.text !== p.quote && (
                          <>
                            <span className="derived__label">{t("derived.child_text")}</span>
                            <span>{p.text}</span>
                          </>
                        )}
                      </li>
                    ))}
                  </ol>
                </section>
              )}
              <span role="status" aria-live="polite" className={error ? "derived__error" : "sr-only"}>
                {error}
              </span>
              <div className="editor__foot">
                {preview && !preview.warnings.length ? (
                  <Button className="pillbtn" isDisabled={busy} onPress={() => run(true)}>
                    {t("derived.apply")}
                  </Button>
                ) : (
                  <Button
                    className="pillbtn"
                    isDisabled={busy || chosen.length < 2}
                    onPress={() => run(false)}
                  >
                    {t("derived.check")}
                  </Button>
                )}
                <Button variant="ghost" onPress={onClose}>
                  {t("edit.cancel")}
                </Button>
              </div>
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

// --- groups ------------------------------------------------------------------------------------------------

/** Linked atoms of a record — the candidates for a group (a group only names records that are already connected). */
function useCandidates(ref: string, exclude: string[]) {
  const links = useQuery(q.links(ref));
  const seen = new Set(exclude);
  return (links.data ?? [])
    .map((l) => l.other)
    .filter((o) => {
      if (!o.ref.startsWith("atm:") || seen.has(o.ref)) return false;
      seen.add(o.ref);
      return true;
    });
}

function GroupDialog({
  recordRef,
  onClose,
  onDone,
}: {
  recordRef: string;
  onClose: () => void;
  onDone: (id: string) => void;
}) {
  const { t } = useTranslation();
  const fail = useFail();
  const candidates = useCandidates(recordRef, [recordRef]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [name, setName] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [salt] = useState(() => crypto.randomUUID());
  const members = [recordRef, ...[...picked].sort()];
  const create = async () => {
    setBusy(true);
    setError("");
    const payload = { name: name.trim(), rationale: why.trim(), members };
    try {
      const made = data(
        await api.POST("/molecules", {
          body: { ...payload, client_key: requestKey("group", payload, salt) },
        }),
      );
      onDone(made.id);
    } catch (e) {
      setError(fail(e));
    } finally {
      setBusy(false);
    }
  };
  const title = t("derived.group_title");
  return (
    <ModalOverlay isOpen onOpenChange={(o) => !o && onClose()} isDismissable className="modal-overlay">
      <Modal className="modal derived-modal">
        <Dialog className="modal__in" aria-label={title}>
          <Heading slot="title">{title}</Heading>
          <p className="muted">{t("derived.group_hint")}</p>
          <label className="derived__field">
            <span>{t("derived.name")}</span>
            <input value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="derived__field">
            <span>{t("derived.rationale")}</span>
            <textarea rows={2} value={why} onChange={(e) => setWhy(e.target.value)} />
          </label>
          <fieldset className="derived__pick">
            <legend>{t("derived.pick")}</legend>
            {candidates.length === 0 && <p className="muted">{t("derived.no_candidates")}</p>}
            {candidates.map((c) => (
              <label key={c.ref} className="derived__skip">
                <input
                  type="checkbox"
                  checked={picked.has(c.ref)}
                  onChange={() => {
                    const next = new Set(picked);
                    if (next.has(c.ref)) next.delete(c.ref);
                    else next.add(c.ref);
                    setPicked(next);
                  }}
                />
                {c.label}
              </label>
            ))}
          </fieldset>
          <span role="status" aria-live="polite" className={error ? "derived__error" : "sr-only"}>
            {error}
          </span>
          <div className="editor__foot">
            <Button
              className="pillbtn"
              isDisabled={busy || !name.trim() || !why.trim() || picked.size < 1}
              onPress={create}
            >
              {t("derived.create")}
            </Button>
            <Button variant="ghost" onPress={onClose}>
              {t("edit.cancel")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

function MoleculeDialog({ id, recordRef, onClose }: { id: string; recordRef: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const m = useQuery(q.molecule(id));
  const fail = useFail();
  const refresh = useRefresh();
  const [why, setWhy] = useState("");
  const [add, setAdd] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [salt] = useState(() => crypto.randomUUID());
  const v = m.data;
  const candidates = useCandidates(recordRef, v?.members.map((x) => x.ref) ?? []);
  const title = v?.name ?? t("derived.group");
  const name = (r: string) => {
    const rec = v?.members.find((x) => x.ref === r);
    return rec?.hidden ? t("derived.hidden") : (rec?.label ?? r);
  };
  const change = async (action: "add" | "remove" | "dissolve" | "restore", ref?: string) => {
    if (!v) return;
    setBusy(true);
    setError("");
    const client_key = requestKey(`group-${action}`, { id, v: v.version, why: why.trim(), ref }, salt);
    try {
      const params = { path: { id } };
      const member = { ref: ref as string, version: v.version, reason: why.trim(), client_key };
      const state = { version: v.version, reason: why.trim(), client_key };
      if (action === "add") data(await api.POST("/molecules/{id}/members/add", { params, body: member }));
      else if (action === "remove")
        data(await api.POST("/molecules/{id}/members/remove", { params, body: member }));
      else if (action === "dissolve")
        data(await api.POST("/molecules/{id}/dissolve", { params, body: state }));
      else data(await api.POST("/molecules/{id}/restore", { params, body: state }));
      setWhy("");
      setAdd("");
      refresh(recordRef, ...(ref ? [ref] : []));
    } catch (e) {
      setError(fail(e));
      if (e instanceof ApiError && e.code === "version_conflict") m.refetch();
    } finally {
      setBusy(false);
    }
  };
  return (
    <ModalOverlay isOpen onOpenChange={(o) => !o && onClose()} isDismissable className="modal-overlay">
      <Modal className="modal derived-modal">
        <Dialog className="modal__in" aria-label={title}>
          <Heading slot="title">{title}</Heading>
          {!v ? (
            <p className="muted">{m.isError ? fail(m.error) : t("derived.loading")}</p>
          ) : (
            <>
              <p className="muted">
                {v.state === "dissolved"
                  ? t("derived.dissolved")
                  : t("derived.members", { count: v.members.length })}
              </p>
              <h3 className="derived__h3">{t("derived.rationale")}</h3>
              <p>{v.rationale}</p>
              <h3 className="derived__h3">{t("derived.member_list")}</h3>
              <ul className="derived__parts">
                {v.members.map((x) => (
                  <li key={x.ref}>
                    <RecLink rec={x} />
                    {v.can_edit && v.state === "active" && v.members.length > 2 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        isDisabled={busy || !why.trim()}
                        aria-label={t("derived.remove_named", { name: name(x.ref) })}
                        onPress={() => change("remove", x.ref)}
                      >
                        {t("derived.remove")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
              <h3 className="derived__h3">{t("derived.why_connected")}</h3>
              <ul className="derived__links">
                {[...v.links, ...v.provenance].map((l) => (
                  <li key={`${l.src}-${l.rel}-${l.dst}`}>
                    {name(l.src)}{" "}
                    <span className="muted">→ {t(`derived.rel.${l.rel}`, { defaultValue: l.rel })} →</span>{" "}
                    {name(l.dst)}
                  </li>
                ))}
              </ul>
              <Link className="derived__map" {...mapLink(recordRef, v.id)} onClick={onClose}>
                {t("derived.on_map")}
              </Link>
              {v.can_edit && (
                <div className="derived__actions">
                  <label className="derived__field">
                    <span>{t("derived.reason")}</span>
                    <input value={why} onChange={(e) => setWhy(e.target.value)} />
                  </label>
                  {v.state === "active" && candidates.length > 0 && (
                    <div className="derived__row">
                      <select
                        aria-label={t("derived.add_pick")}
                        value={add}
                        onChange={(e) => setAdd(e.target.value)}
                      >
                        <option value="">{t("derived.add_pick")}</option>
                        {candidates.map((c) => (
                          <option key={c.ref} value={c.ref}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                      <Button
                        size="sm"
                        variant="ghost"
                        isDisabled={busy || !add || !why.trim()}
                        onPress={() => change("add", add)}
                      >
                        {t("derived.add")}
                      </Button>
                    </div>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    isDisabled={busy || !why.trim()}
                    onPress={() => change(v.state === "active" ? "dissolve" : "restore")}
                  >
                    {v.state === "active" ? t("derived.dissolve") : t("derived.restore")}
                  </Button>
                </div>
              )}
              <span role="status" aria-live="polite" className={error ? "derived__error" : "sr-only"}>
                {error}
              </span>
              <details className="derived__history">
                <summary>{t("derived.history")}</summary>
                <ol>
                  {v.history.map((h) => (
                    <li key={h.version}>
                      {t(`derived.action.${h.action}`)} · {formatDate(h.at, i18n.language)}
                      {typeof (h.detail as { reason?: string }).reason === "string" &&
                        ` — ${(h.detail as { reason: string }).reason}`}
                    </li>
                  ))}
                </ol>
              </details>
            </>
          )}
          <div className="editor__foot">
            <Button className="pillbtn" onPress={onClose}>
              {t("derived.close")}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

export type { Molecule };
