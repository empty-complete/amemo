// A rename into an existing tag needs a second, explicit choice of the spelling the service named.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { type TagRenameResult, tagApi } from "../../api/queries/tags";
import { Leaving } from "../../ui/Leaving";
import { More } from "../../ui/More";
import { MovingRows, shortOrder } from "../../ui/motion/RowsMove";
import { RegionState } from "../../ui/RegionState";
import { Window, WindowFoot } from "../../ui/Window";
import { Guard, useLoss } from "../connections/Guard";
import { rememberCrystal } from "../crystals/choice";
import { knownSpelling } from "../write/tagPool";
import { announce } from "./Message";
import { Fault, Item, None, Row, SearchField } from "./Row";
import { settingsWindow } from "./store";
import { TagMergeDialog } from "./TagMergeDialog";
import { followRename, renamed } from "./tagState";
import "../crystals/crystals.css";
import "./i18n/load";

const SHOWN = 500;
const MAX_NAME = 80;
const NAME = /^(?=[\p{N}_-]*\p{L})[\p{L}\p{N}_-]+$/u;
/** The typed name as the service reads it: no leading #, no spaces around, NFC. */
const clean = (name: string) => name.trim().replace(/^#+/, "").trim().normalize("NFC");

type Edit = { tag: string; name: string };
/** The merge the service named: change — records it rewrites, stay — records that keep from (409 tag_exists). */
type Merge = { from: string; target?: string; change?: number; stay?: number };

export function TagsSection() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const router = useRouter();
  const list = useQuery(q.tagsAll());
  const session = useQuery(q.session());
  // only the person of the app on this machine renames tags (POST /tags/rename answers 403 to anyone else)
  const editable = !!session.data?.local;
  const [query, setQuery] = useState("");
  const [edit, setEdit] = useState<Edit | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const [merge, setMerge] = useState<Merge | null>(null);
  const [partial, setPartial] = useState<TagRenameResult | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // where the focus goes once the list has the new names and no dialog holds it: a tag's button, or the search (null)
  const [focusTo, setFocusTo] = useState<string | null | undefined>(undefined);

  const collator = useMemo(
    () => new Intl.Collator(i18n.language, { sensitivity: "base", numeric: true }),
    [i18n.language],
  );
  const all = useMemo(
    () => [...(list.data ?? [])].sort((a, b) => collator.compare(a.tag, b.tag) || (a.tag < b.tag ? -1 : 1)),
    [list.data, collator],
  );
  const needle = query.trim().replace(/^#+/, "").toLocaleLowerCase();
  const found = needle ? all.filter((x) => x.tag.toLocaleLowerCase().includes(needle)) : all;
  const name = edit ? clean(edit.name) : "";
  // as the service decides: the spelling of another tag is a merge, the tag's own name is no change, else the rule
  const known =
    edit && name
      ? knownSpelling(
          all.filter((x) => x.tag !== edit.tag),
          name,
        )
      : undefined;
  const invalid =
    !!edit && !!name && name !== edit.tag && !known && (name.length > MAX_NAME || !NAME.test(name));
  const canSave = !!edit && !!name && !invalid && !busy;

  useEffect(() => {
    if (focusTo === undefined || busy || merge) return;
    // after the merge dialog is gone: the button of the tag (once the list brings its row), or the search field
    const rows = root.current?.querySelectorAll<HTMLElement>("[data-place]") ?? [];
    const button = Array.from(rows)
      .find((el) => el.dataset.place === focusTo)
      ?.querySelector("button");
    if (focusTo && !button && list.isFetching) return;
    (button || search.current)?.focus();
    setFocusTo(undefined);
  }, [focusTo, busy, merge, list.isFetching]);
  const focus = (tag: string | null) => setFocusTo(tag);
  const close = () => {
    const tag = edit?.tag ?? null;
    setEdit(null);
    setFailure("");
    focus(tag);
  };
  const loss = useLoss(!!name && name !== edit?.tag, close);
  const finish = (done: TagRenameResult, undo: boolean) => {
    setMerge(null);
    setEdit(null);
    setFailure("");
    setQuery("");
    const losses = done.skipped.length > 0 || done.links_retired > 0;
    setPartial(done.skipped.length ? done : null);
    // An imported name with spaces or a slash cannot be written back as a new tag.
    const writable = done.from.length <= MAX_NAME && NAME.test(done.from);
    const reversible = !undo && writable && done.changed > 0 && !done.merged && !losses;
    announce({
      text: done.changed ? t("tags.done", done) : t("tags.none_changed", done),
      button: reversible ? t("storage.undo") : undefined,
      press: reversible ? () => void send(done.to, done.from, false, true) : undefined,
    });
    if (done.changed > 0) {
      followRename(done.from, done.to);
      const at = router.state.location;
      const raw = (at.search as { tag?: unknown }).tag;
      const tags = typeof raw === "string" ? [raw] : Array.isArray(raw) ? (raw as string[]) : [];
      if ((at.pathname === "/" || at.pathname === "/records") && tags.includes(done.from))
        void router.navigate({
          to: ".",
          search: (s: object) => ({ ...s, tag: renamed(tags, done.from, done.to) }) as never,
          replace: true,
        });
    }
    focus(done.to);
  };
  const send = async (from: string, to: string, merging: boolean, undo = false) => {
    setBusy(true);
    setFailure("");
    try {
      const done = await tagApi.rename(from, to, merging);
      // the tag list holds the new name before the result shows; the rest of the screen is read again meanwhile
      await qc.invalidateQueries({ queryKey: ["tags"] });
      finish(done, undo);
      void qc.invalidateQueries();
    } catch (e) {
      const target =
        e instanceof ApiError
          ? (e.extra.target as { tag?: string; change?: number; stay?: number } | undefined)
          : undefined;
      if (undo) {
        // Undo is only a rename. Never merge if the old name was taken again.
        announce({ text: errorText(e, t("region.offline")), error: true });
      } else if (e instanceof ApiError && e.code === "tag_exists" && target?.tag) {
        // the merge the service names, or (asked again) the target that changed meanwhile
        setMerge({ from, target: target.tag, change: target.change ?? 0, stay: target.stay ?? 0 });
      } else if (e instanceof ApiError && e.code === "tag_unwritable" && target?.tag) {
        // a merge into «two words» would write #two into the texts: that tag is renamed first
        if (edit) setMerge(null);
        setFailure(t("tags.unwritable", { tag: target.tag }));
      } else if (e instanceof ApiError && e.code === "tag_not_found") {
        setMerge(null);
        setEdit(null);
        announce({ text: t("tags.gone", { tag: from }), error: true });
        focus(null);
      } else {
        setFailure(errorText(e, t("region.offline")));
      }
      // whatever the answer, records may have changed: read everything again
      void qc.invalidateQueries();
    } finally {
      setBusy(false);
    }
  };
  const save = () => {
    if (!edit || !canSave) return;
    if (name === edit.tag) return close();
    void send(edit.tag, name, false);
  };
  const actions = (tag: string, records: number, documents: number) => {
    const show = (cards: boolean) => ({
      id: cards ? "documents" : "show",
      label: t(cards ? "tags.show_documents" : "tags.show"),
      run: () => {
        rememberCrystal(null);
        settingsWindow.close();
        void router.navigate({
          to: "/records",
          search: { tag: [tag], kind: cards ? ["document"] : undefined },
        });
      },
    });
    const links = [];
    if (records) links.push(show(false));
    if (documents) links.push(show(true));
    if (!editable) return links;
    return [
      ...links,
      {
        id: "rename",
        label: t("crystals.rename"),
        run: () => setEdit({ tag, name: tag }),
      },
      {
        id: "merge",
        label: t("tags.merge_with"),
        disabled: all.length < 2,
        run: () => setMerge({ from: tag }),
      },
    ];
  };

  if (list.isPending) return <RegionState state="loading" />;
  // a failed refetch keeps the list, the dialog and its error text on screen
  if (list.isError && !list.data)
    return (
      <RegionState
        state="error"
        message={errorText(list.error, t("region.offline"))}
        retry={() => list.refetch()}
      />
    );
  const error = invalid ? t(/^[\p{N}_-]+$/u.test(name) ? "settings.tag_letter" : "tags.invalid") : failure;
  return (
    <div ref={root} className="crystals-set tags-set">
      {(all.length > 0 || partial) && (
        <div className="tags-set__head">
          {all.length > 0 && (
            <SearchField field={search} label={t("tags.search")} value={query} onChange={setQuery} />
          )}
          {partial && (
            <div className="tags-set__outcome" role="alert">
              {partial.skipped.map((s) => (
                <Fault key={`${s.why}-${s.crystal_id ?? ""}`}>
                  {s.why === "pending" ? (
                    <Link className="tags-set__skip" to="/news" onClick={settingsWindow.close}>
                      {t("tags.skip.pending", { count: s.count })}
                    </Link>
                  ) : (
                    <Link
                      className="tags-set__skip"
                      to="/records"
                      search={{ tag: [partial.from], crystal: s.crystal_id }}
                      onClick={() => {
                        rememberCrystal(s.crystal_id ?? null);
                        settingsWindow.close();
                      }}
                    >
                      {t(`tags.skip.${s.why}`, { count: s.count, crystal: s.crystal ?? "" })}
                    </Link>
                  )}
                </Fault>
              ))}
            </div>
          )}
        </div>
      )}
      {all.length === 0 ? (
        <>
          <None>{t("tags.empty")}</None>
          <Button
            size="sm"
            variant="outline"
            onPress={() => {
              settingsWindow.close();
              void router.navigate({ to: "/new" });
            }}
          >
            {t("shortcut.capture")}
          </Button>
        </>
      ) : found.length === 0 ? (
        <None>{t("settings.none")}</None>
      ) : (
        <MovingRows
          className="setlist"
          aria-label={t("tags.title")}
          order={needle ? null : shortOrder(found, (x) => x.tag)}
        >
          {found.slice(0, SHOWN).map(({ tag, count, documents = 0 }) => {
            const records = count - documents;
            const state = [
              records && t("records.count", { count: records }),
              documents && t("tags.documents", { count: documents }),
            ]
              .filter(Boolean)
              .join(", ");
            return (
              <Item
                key={tag}
                place={tag}
                name={`#${tag}`}
                state={state}
                menu={
                  <More
                    label={`${t("record.more")}, #${tag}`}
                    disabled={busy || session.isPending}
                    deeds={actions(tag, records, documents)}
                  />
                }
              />
            );
          })}
        </MovingRows>
      )}
      {found.length > SHOWN && (
        <p className="crystals-set__intro">{t("tags.more", { shown: SHOWN, total: found.length })}</p>
      )}
      <Leaving>
        {edit && (
          <Window title={t("tags.rename", edit)} busy={busy} onOpenChange={(open) => !open && loss.close()}>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!loss.asking) save();
              }}
            >
              <div className="setdraft" inert={loss.asking}>
                <Row label={t("storage.name")}>
                  <input
                    ref={field}
                    className="fld"
                    aria-label={t("tags.new_name", { tag: edit.tag })}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error && !merge ? "tag-name-error" : undefined}
                    maxLength={MAX_NAME}
                    readOnly={busy}
                    aria-busy={busy || undefined}
                    onFocus={(e) => e.currentTarget.select()}
                    onKeyDown={(e) => {
                      if (busy && e.key === "Escape") e.stopPropagation();
                    }}
                    value={edit.name}
                    onChange={(e) => {
                      setFailure("");
                      setEdit({ ...edit, name: e.target.value });
                    }}
                  />
                  {error && !merge && (
                    <span id="tag-name-error" className="fielderr" role="alert">
                      {error}
                    </span>
                  )}
                </Row>
              </div>
              <WindowFoot>
                {loss.asking ? (
                  <Guard
                    text={t("storage.lose_text")}
                    back={() => {
                      loss.back();
                      requestAnimationFrame(() => field.current?.focus());
                    }}
                    onClose={() => {
                      loss.back();
                      close();
                    }}
                  />
                ) : (
                  <>
                    <Button size="sm" variant="ghost" isDisabled={busy} onPress={loss.close}>
                      {t("crystals.cancel")}
                    </Button>
                    <Button type="submit" size="sm" isPending={busy} isDisabled={!busy && !canSave}>
                      {t("crystals.save")}
                    </Button>
                  </>
                )}
              </WindowFoot>
            </form>
          </Window>
        )}
      </Leaving>
      <Leaving>
        {merge && (
          <TagMergeDialog
            {...merge}
            choices={all.filter((x) => x.tag !== merge.from).map((x) => x.tag)}
            busy={busy}
            failure={failure}
            onCancel={() => {
              setMerge(null);
              setFailure("");
              if (edit) requestAnimationFrame(() => field.current?.focus());
              else focus(merge.from);
            }}
            onConfirm={(target) => void send(merge.from, target, !!merge.target)}
          />
        )}
      </Leaving>
    </div>
  );
}
