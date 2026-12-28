import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import type { components } from "../../api/schema";
import { formatDate } from "../../ui/format";
import { recordPath } from "../records/RecordLinks";
import { failed, remark } from "../write/submitQueue";
import { parts as makeParts, type Part, requestKey, segments } from "./segments";
import "./derived.css";
import { Check } from "../../ui/Check";
import { Fold } from "../../ui/Fold";
import { Leaving } from "../../ui/Leaving";
import { Select } from "../../ui/Select";
import { Window, WindowFoot } from "../../ui/Window";

type S = components["schemas"];
type Derived = S["RecordDerived"];
type Rec = S["DerivedRecord"];
type Op = S["SplitOp"];
type LinkView = S["LinkView"];
export type DerivedDialog = "split" | "group" | { group: string } | null;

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

// --- on the page of the record ------------------------------------------------------------------------------

/** What a split made of a record, as links of its page: its parts, or the record it is a part of. No link of the base
 * says it, so none can be taken away here (the id begins with @). */
export function splitLinks(d: Derived | undefined): LinkView[] {
  if (!d) return [];
  const link = (ref: string, direction: "in" | "out", at?: string): LinkView[] => {
    const rec = d.labels[ref];
    if (rec?.hidden) return [];
    const other = { ref, label: rec?.label ?? ref, kind: rec?.kind };
    return [{ id: `@split ${ref}`, rel: "part_of", direction, other, created_at: at }];
  };
  const child = d.as_child;
  return [
    ...d.as_parent
      .filter((op) => op.state === "applied")
      .flatMap((op) => op.children.flatMap((c) => link(c.ref, "in", op.created_at))),
    ...(child && !child.hidden && child.state === "applied" ? link(child.parent, "out") : []),
  ];
}

/** «Отменить разделение»: the parts leave, what was written in them stays in the history. */
export function useUndoSplit(recordRef: string) {
  const { t } = useTranslation();
  const fail = useFail();
  const refresh = useRefresh();
  return async (op: Op, labels: Record<string, Rec>) => {
    try {
      const r = data(await api.POST("/splits/{id}/undo", { params: { path: { id: op.op_id } }, body: {} }));
      refresh(recordRef, ...op.children.map((c) => c.ref));
      const names = r.modified.map((m) => labels[m.ref]?.label ?? m.ref).join(", ");
      const kept = names ? `. ${t("derived.kept_edits", { names })}` : "";
      remark(t("derived.undone", { count: r.children.length }) + kept);
    } catch (e) {
      failed(fail(e));
    }
  };
}

/** The windows of «Состоит из»: cutting a record into parts, a new group, one group. */
export function DerivedWindows({
  recordRef,
  dialog,
  onDialog,
}: {
  recordRef: string;
  dialog: DerivedDialog;
  onDialog: (d: DerivedDialog) => void;
}) {
  const d = useQuery(q.derived(recordRef));
  const refresh = useRefresh();
  const close = () => onDialog(null);
  const window = () => {
    if (!d.data || !dialog) return null;
    if (dialog === "split")
      return <SplitDialog view={d.data} onClose={close} onDone={() => refresh(recordRef)} />;
    if (dialog === "group")
      return (
        <GroupDialog
          recordRef={recordRef}
          onClose={close}
          onDone={(id) => {
            refresh(recordRef);
            onDialog({ group: id });
          }}
        />
      );
    return <MoleculeDialog id={dialog.group} recordRef={recordRef} onClose={close} />;
  };
  return <Leaving>{window()}</Leaving>;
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
  return (
    <Window title={t("derived.split_title")} onOpenChange={(o) => !o && onClose()}>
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
              <li key={`${p.start}-${p.end}`}>
                <label className="derived__field">
                  <span>{t("derived.part_n", { n: i + 1 })}</span>
                  <textarea
                    className="fld"
                    rows={2}
                    value={texts[i] ?? p.quote}
                    disabled={skipped.has(i)}
                    onChange={(e) => {
                      setTexts({ ...texts, [i]: e.target.value });
                      reset();
                    }}
                  />
                </label>
                <Check
                  className="derived__skip"
                  checked={!skipped.has(i)}
                  onChange={() => {
                    const next = new Set(skipped);
                    if (next.has(i)) next.delete(i);
                    else next.add(i);
                    setSkipped(next);
                    reset();
                  }}
                >
                  {t("derived.keep_part")}
                </Check>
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
          <WindowFoot>
            <Button variant="ghost" onPress={onClose}>
              {t("edit.cancel")}
            </Button>
            {preview && !preview.warnings.length ? (
              <Button className="pillbtn" isDisabled={busy} onPress={() => run(true)}>
                {t("derived.apply")}
              </Button>
            ) : (
              <Button className="pillbtn" isDisabled={busy || chosen.length < 2} onPress={() => run(false)}>
                {t("derived.check")}
              </Button>
            )}
          </WindowFoot>
        </>
      )}
    </Window>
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
  return (
    <Window title={t("derived.group_title")} onOpenChange={(o) => !o && onClose()}>
      <p className="muted">{t("derived.group_hint")}</p>
      <label className="derived__field">
        <span>{t("derived.name")}</span>
        <input className="fld" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="derived__field">
        <span>{t("derived.rationale")}</span>
        <textarea className="fld" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} />
      </label>
      <fieldset className="derived__pick">
        <legend>{t("derived.pick")}</legend>
        {candidates.length === 0 && <p className="muted">{t("derived.no_candidates")}</p>}
        {candidates.map((c) => (
          <Check
            key={c.ref}
            className="derived__skip"
            checked={picked.has(c.ref)}
            onChange={() => {
              const next = new Set(picked);
              if (next.has(c.ref)) next.delete(c.ref);
              else next.add(c.ref);
              setPicked(next);
            }}
          >
            {c.label}
          </Check>
        ))}
      </fieldset>
      <span role="status" aria-live="polite" className={error ? "derived__error" : "sr-only"}>
        {error}
      </span>
      <WindowFoot>
        <Button variant="ghost" onPress={onClose}>
          {t("edit.cancel")}
        </Button>
        <Button
          className="pillbtn"
          isDisabled={busy || !name.trim() || !why.trim() || picked.size < 1}
          onPress={create}
        >
          {t("derived.create")}
        </Button>
      </WindowFoot>
    </Window>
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
    <Window title={v?.name ?? t("derived.group")} onOpenChange={(o) => !o && onClose()}>
      {!v ? (
        <p className={m.isError ? "muted" : "muted waits"}>
          {m.isError ? fail(m.error) : t("derived.loading")}
        </p>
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
                <input className="fld" value={why} onChange={(e) => setWhy(e.target.value)} />
              </label>
              {v.state === "active" && candidates.length > 0 && (
                <div className="derived__row">
                  <Select label={t("derived.add_pick")} value={add} onChange={(v) => setAdd(v)}>
                    <option value="">{t("derived.add_pick")}</option>
                    {candidates.map((c) => (
                      <option key={c.ref} value={c.ref}>
                        {c.label}
                      </option>
                    ))}
                  </Select>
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
          <Fold className="derived__history" summary={t("derived.history")}>
            <ol>
              {v.history.map((h) => (
                <li key={h.version}>
                  {t(`derived.action.${h.action}`)} · {formatDate(h.at, i18n.language)}
                  {typeof (h.detail as { reason?: string }).reason === "string" &&
                    ` — ${(h.detail as { reason: string }).reason}`}
                </li>
              ))}
            </ol>
          </Fold>
        </>
      )}
    </Window>
  );
}
