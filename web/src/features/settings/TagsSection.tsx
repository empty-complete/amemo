// «Атомы › Теги» (spec 2026-12-21-amemo-tag-management-design): every tag by name with its record count, a plain filter,
// and «Переименовать», which turns the row of the tag into a field. A name that another tag already has is a merge: the
// service names that tag (409 tag_exists) and the person confirms it. In the last cell — the list of references of the
// records with the tag.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { type TagRenameResult, tagApi } from "../../api/queries/tags";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { MovingRows, shortOrder } from "../../ui/motion/RowsMove";
import { RegionState } from "../../ui/RegionState";
import { rememberCrystal } from "../crystals/choice";
import { useReferenceWindow } from "../references/open";
import { knownSpelling } from "../write/tagPool";
import { Item, None } from "./Row";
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
type Merge = { from: string; target: string; change: number; stay: number };
type Outcome = { done: TagRenameResult } | { gone: string };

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
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement | null>());
  const references = useReferenceWindow();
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
  // the row being edited stays on screen whatever the search says
  const found = needle
    ? all.filter((x) => x.tag === edit?.tag || x.tag.toLocaleLowerCase().includes(needle))
    : all;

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
    const button = focusTo ? buttons.current.get(focusTo) : null;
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
  const finish = (done: TagRenameResult) => {
    setMerge(null);
    setEdit(null);
    setFailure("");
    setQuery("");
    setOutcome({ done });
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
  const send = async (from: string, to: string, merging: boolean) => {
    setBusy(true);
    setFailure("");
    try {
      const done = await tagApi.rename(from, to, merging);
      // the tag list holds the new name before the result shows; the rest of the screen is read again meanwhile
      await qc.invalidateQueries({ queryKey: ["tags"] });
      finish(done);
      void qc.invalidateQueries();
    } catch (e) {
      const target =
        e instanceof ApiError
          ? (e.extra.target as { tag?: string; change?: number; stay?: number } | undefined)
          : undefined;
      if (e instanceof ApiError && e.code === "tag_exists" && target?.tag) {
        // the merge the service names, or (asked again) the target that changed meanwhile
        setMerge({ from, target: target.tag, change: target.change ?? 0, stay: target.stay ?? 0 });
      } else if (e instanceof ApiError && e.code === "tag_unwritable" && target?.tag) {
        // a merge into «two words» would write #two into the texts: that tag is renamed first
        setMerge(null);
        setFailure(t("tags.unwritable", { tag: target.tag }));
      } else if (e instanceof ApiError && e.code === "tag_not_found") {
        setMerge(null);
        setEdit(null);
        setOutcome({ gone: from });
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
  const onEnter = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      save();
    }
  };
  // on the whole edit row (field, button, cross): Esc cancels the edit only, the settings window stays open; while
  // the request runs it does nothing
  const onEscape = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    if (!busy) close();
  };

  if (list.isPending) return <RegionState state="loading" />;
  // a failed refetch keeps the list, the edit row and its error text on screen
  if (list.isError && !list.data)
    return (
      <RegionState
        state="error"
        message={errorText(list.error, t("region.offline"))}
        retry={() => list.refetch()}
      />
    );
  const error = invalid ? t("tags.invalid") : failure;
  return (
    <div className="crystals-set tags-set">
      {(all.length > 0 || outcome) && (
        // the search and the outcome line stay in view while the list scrolls to the renamed tag
        <div className="tags-set__head">
          {all.length > 0 && (
            <input
              ref={search}
              className="fld"
              type="search"
              aria-label={t("tags.search")}
              placeholder={t("tags.search")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          {outcome && <RenameOutcome outcome={outcome} />}
        </div>
      )}
      {all.length === 0 ? (
        <None>{t("tags.empty")}</None>
      ) : found.length === 0 ? (
        <None>{t("settings.none")}</None>
      ) : (
        <MovingRows
          className="setlist"
          aria-label={t("tags.title")}
          order={needle ? null : shortOrder(found, (x) => x.tag)}
        >
          {found.slice(0, SHOWN).map((x) =>
            edit?.tag === x.tag ? (
              <li key={x.tag}>
                {/* biome-ignore lint/a11y/noStaticElementInteractions: Esc of the field and its two buttons */}
                <div className="setitem" onKeyDown={onEscape}>
                  <span className="setitem__text">
                    <input
                      ref={field}
                      className="fld"
                      aria-label={t("tags.new_name", { tag: x.tag })}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? "tag-name-error" : undefined}
                      maxLength={MAX_NAME}
                      // read-only, not disabled, while the request runs: the focus stays in the field
                      readOnly={busy}
                      aria-busy={busy || undefined}
                      // biome-ignore lint/a11y/noAutofocus: the field opens on the person's own click on the button
                      autoFocus
                      onFocus={(e) => e.currentTarget.select()}
                      value={edit.name}
                      onChange={(e) => {
                        setFailure("");
                        setEdit({ ...edit, name: e.target.value });
                      }}
                      onKeyDown={onEnter}
                    />
                    {error && (
                      <small id="tag-name-error" className="fielderr" role="alert">
                        {error}
                      </small>
                    )}
                  </span>
                  <span className="setitem__act">
                    <Button
                      size="sm"
                      variant="outline"
                      isPending={busy}
                      isDisabled={!busy && !canSave}
                      onPress={save}
                    >
                      {t("crystals.save")}
                    </Button>
                  </span>
                  <span className="setitem__menu">
                    <IconButton
                      icon="cross"
                      tipOnFocus
                      label={t("crystals.cancel")}
                      isDisabled={busy}
                      onPress={close}
                    />
                  </span>
                </div>
              </li>
            ) : (
              <Item
                key={x.tag}
                name={`#${x.tag}`}
                state={t("records.count", { count: x.count })}
                action={
                  editable && (
                    <Button
                      size="sm"
                      variant="outline"
                      aria-label={t("tags.rename", { tag: x.tag })}
                      ref={(el) => {
                        buttons.current.set(x.tag, el);
                      }}
                      isDisabled={busy}
                      onPress={() => {
                        setFailure("");
                        setOutcome(null);
                        setEdit({ tag: x.tag, name: x.tag });
                      }}
                    >
                      {t("crystals.rename")}
                    </Button>
                  )
                }
                menu={
                  <IconButton
                    icon="text"
                    label={`${t("refs.do.list")}: #${x.tag}`}
                    onPress={() => references.open({ tag: x.tag })}
                  />
                }
              />
            ),
          )}
        </MovingRows>
      )}
      {found.length > SHOWN && (
        <p className="crystals-set__intro">{t("tags.more", { shown: SHOWN, total: found.length })}</p>
      )}
      <Leaving>
        {merge && (
          <TagMergeDialog
            from={merge.from}
            change={merge.change}
            stay={merge.stay}
            target={merge.target}
            busy={busy}
            failure={failure}
            onCancel={() => {
              setMerge(null);
              setFailure("");
              // the edit stays open: back into its field
              requestAnimationFrame(() => field.current?.focus());
            }}
            onConfirm={() => void send(merge.from, merge.target, true)}
          />
        )}
      </Leaving>
      {references.window}
    </div>
  );
}

/** The line of what a rename did, and one line per reason a record kept the old tag (a link to those records). */
function RenameOutcome({ outcome }: { outcome: Outcome }) {
  const { t } = useTranslation();
  if ("gone" in outcome)
    return (
      <p className="crystals-set__status" role="status">
        <Icon name="warn" />
        {t("tags.gone", { tag: outcome.gone })}
      </p>
    );
  const { done } = outcome;
  return (
    <div className="tags-set__outcome" role="status">
      <p className="crystals-set__status">
        <Icon name="check" />
        {done.changed > 0
          ? t("tags.done", { from: done.from, to: done.to, count: done.changed })
          : t("tags.none_changed", { from: done.from })}
      </p>
      {done.skipped.map((s) => (
        // the records that kept the tag: a cloud crystal's own records there, the others in every crystal, whatever
        // the switcher said
        <Link
          key={`${s.why}-${s.crystal_id ?? ""}`}
          className="tags-set__skip"
          to="/records"
          search={{ tag: [done.from], crystal: s.crystal_id }}
          onClick={() => {
            rememberCrystal(s.crystal_id ?? null);
            settingsWindow.close();
          }}
        >
          {t(`tags.skip.${s.why}`, { count: s.count, crystal: s.crystal ?? "" })}
        </Link>
      ))}
      {done.links_retired > 0 && (
        <p className="tags-set__note">{t("tags.links", { count: done.links_retired })}</p>
      )}
    </div>
  );
}
