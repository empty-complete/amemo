// The page of a kind: its name, its lines and the text a new record begins with, drawn with the parts of a record.
// What is typed, how it is kept and when it is sent is in kindStore.ts.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  type FocusEvent,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { q } from "../../api/queries";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { MovingRows } from "../../ui/motion/RowsMove";
import { RegionState } from "../../ui/RegionState";
import { Window, WindowFoot } from "../../ui/Window";
import { Body } from "../record/Body";
import { wikiTarget } from "../record/ref";
import { useNeeds } from "../settings/needs";
import { KIND_NEW, kindPage, type PageProps } from "../settings/places";
import { settingsWindow } from "../settings/store";
import type { BodyEditorApi, Suggest } from "../write/BodyEditor";
import type { Template } from "../write/proposal";
import { type Line, linesOf, NAME, nameOf, type OpenKind, openKind, startOf, TEXT, TOP } from "./kindStore";
import { useKindList } from "./useKindList";
import "../record/record.css";
import "../write/write.css";
import "./kindpage.css";

const BodyEditor = lazy(() => import("../write/BodyEditor"));

const none: Suggest = { records: async () => [], objects: async () => [], tags: async () => [] };
type Ways = Pick<PageProps, "go" | "back" | "become">;

export function KindPage({ code, go, ...ways }: { code: string } & Ways) {
  const { t } = useTranslation();
  const list = useKindList();
  const view = list.data?.find((x) => x.code === code);
  // once open, the page stays: a kind deleted in another window does not take what is typed here along
  const [open, setOpen] = useState(code === KIND_NEW);
  if (view && !open) setOpen(true);
  const nobody = !open && !view && !!list.data && !list.isFetching;
  useEffect(() => {
    if (nobody) go("kinds");
  }, [nobody, go]);

  if (open || view) return <Open code={code} view={view} {...ways} />;
  return list.error && !list.data ? (
    <RegionState
      state="error"
      message={errorText(list.error, t("region.offline"))}
      retry={() => void list.refetch()}
    />
  ) : (
    <RegionState state="loading" />
  );
}

function Open({ code, view, back, become }: { code: string; view?: Template } & Omit<Ways, "go">) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { met } = useNeeds();
  const [page] = useState(() => openKind(code, qc, view));
  const sheet = useSyncExternalStore(page.watch, page.read);
  const box = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLTextAreaElement>(null);
  const editor = useRef<BodyEditorApi>(null);
  const [fresh] = useState(code === KIND_NEW);

  useEffect(() => page.hold(), [page]);
  useEffect(() => {
    if (view) page.meet(view);
  }, [page, view]);
  useEffect(() => {
    if (fresh) title.current?.focus();
  }, [fresh]);
  // the kind has its code now: the page goes on under it
  useEffect(() => {
    if (sheet.code !== code) become(kindPage(sheet.code));
  }, [sheet.code, code, become]);
  useEffect(() => {
    const save = () => void page.save();
    const hidden = () => document.visibilityState === "hidden" && save();
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", save);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", save);
    };
  }, [page]);

  const { view: kind, typed, said, asks } = sheet;
  // a stamp comes only to those who may change the kind
  const own = met.has("kinds") && (!kind || (kind.editable && !!kind.stamp));
  const adds = own || (met.has("own") && !!kind?.added && !!kind.stamp);
  // a deviation has a form of its own instead of a text
  const writes = own || (adds && kind?.code !== "deviation" && kind?.body !== "none");
  const lines = linesOf(sheet);
  const name = typed.name ?? nameOf(kind, typed.lang);
  // A fresh library read before deletion also catches a record that arrived after the page opened.
  const counted = view ?? (typeof asks === "object" ? asks : kind);
  const count = counted?.records ?? 0;
  const away = !count && own ? (counted?.away ?? 0) : 0;
  const at = [NAME, TEXT, ...lines.map((x) => x.id)].find((x) => x === said?.at) ?? TOP;
  const under = (field: string) =>
    said &&
    at === field && (
      <p className="fielderr" role="alert">
        {said.words}
      </p>
    );
  const left = (e: FocusEvent<HTMLElement>) => {
    const field = e.target.closest<HTMLElement>("[data-at]");
    const to = e.relatedTarget;
    if (!field || field.contains(to)) return;
    const from = field.dataset.at;
    // when the whole window loses the focus, an empty line stays for the one who comes back
    if (document.activeElement !== e.target) page.tidy(from);
    void page.save({ at: from, held: to?.closest<HTMLElement>("[data-at]")?.dataset.at });
  };
  const toAdd = () => box.current?.querySelector<HTMLElement>(".addprop")?.focus();
  const add = () => {
    let id = "";
    flushSync(() => {
      id = page.add();
    });
    box.current?.querySelector<HTMLElement>(`[data-at="${id}"] input`)?.focus();
  };
  const remove = async () => {
    // the page may have been left while the service was deleting
    if ((await page.remove()) && box.current) back();
  };
  const text = writes ? sheet.text : startOf(kind, typed.lang);
  const read = text && <Body text={text} target={wikiTarget} />;

  return (
    <div ref={box} className="kindpage editor" onBlurCapture={left}>
      {under(TOP)}
      <div className="kindpage__head">
        {own ? (
          <div data-at={NAME}>
            <textarea
              ref={title}
              className="title title--edit"
              rows={1}
              aria-label={t("kindpage.name")}
              placeholder={t("kindpage.name")}
              value={name}
              aria-invalid={at === NAME || undefined}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                e.preventDefault();
                if (editor.current) editor.current.focus();
                else e.currentTarget.blur();
              }}
              onChange={(e) => page.call(e.target.value.replace(/\n+/g, " "))}
            />
            {under(NAME)}
          </div>
        ) : (
          // the heading over the page says it to a reader
          <div className="title title--edit kindpage__title" aria-hidden="true">
            {name}
          </div>
        )}
        <div className="setpage__acts">
          {count || away ? (
            <Records
              words={t(own ? "kindpage.show" : "kindpage.records", { count: count || away })}
              code={sheet.code}
              away={away ? true : undefined}
            />
          ) : own && kind ? (
            <Button size="sm" variant="outline" onPress={() => void page.ask()}>
              {t("kindpage.delete_kind")}
            </Button>
          ) : null}
        </div>
      </div>
      <div className="kindpage__props">
        <MovingRows order={lines.map((line) => line.id).join(" ")}>
          {lines.map((line) => (
            <Property key={line.id} line={line} page={page} edit={adds && !line.fixed} next={toAdd}>
              {under(line.id)}
            </Property>
          ))}
        </MovingRows>
        {adds && (
          <button type="button" className="addprop" onClick={add}>
            <Icon name="plus" size={14} />
            {t("kindpage.add")}
          </button>
        )}
      </div>
      {writes ? (
        <div data-at={TEXT}>
          <Suspense
            fallback={<div inert>{read || <p className="kindpage__empty">{t("kindpage.text")}</p>}</div>}
          >
            <BodyEditor
              ref={editor}
              value={sheet.text}
              onChange={page.write}
              label={t("kindpage.text")}
              placeholder={t("kindpage.text")}
              suggest={none}
              live
            />
          </Suspense>
          {under(TEXT)}
        </div>
      ) : (
        read
      )}
      <Window
        title={t("kindpage.delete_title", { name })}
        role="alertdialog"
        isOpen={asks === "sure"}
        onOpenChange={(open) => !open && page.calm()}
      >
        <WindowFoot>
          {/* the safe choice takes the focus in a confirmation that cannot be undone */}
          <Button size="sm" variant="ghost" autoFocus onPress={page.calm}>
            {t("edit.cancel")}
          </Button>
          <Button size="sm" variant="danger" onPress={() => void remove()}>
            {t("kindpage.delete")}
          </Button>
        </WindowFoot>
      </Window>
    </div>
  );
}

/** A property is a name and nothing more. After × its line says so and stays, until the kind is saved without it. */
function Property({
  line,
  page,
  edit,
  next,
  children,
}: {
  line: Line;
  page: OpenKind;
  edit: boolean;
  /** the focus goes to «+ Свойство» */
  next: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const row = useRef<HTMLLIElement>(null);
  if (!edit)
    return (
      <li className="prop">
        <span>{line.name}</span>
      </li>
    );
  // the pressed button goes with its press: the focus is for what stands in its place
  const turn = (change: () => void) => {
    flushSync(change);
    const to = row.current?.querySelector<HTMLElement>("input, button");
    if (to) to.focus();
    else next();
  };
  return (
    <li ref={row} className="prop" data-at={line.id} data-invalid={children ? true : undefined}>
      {line.gone ? (
        <span className="kindpage__gone">
          {`${t("kindpage.removed")} · `}
          <button
            type="button"
            className="linkbtn"
            aria-label={`${t("kindpage.back")}: ${line.name}`}
            onClick={() => turn(() => page.bring(line))}
          >
            {t("kindpage.back")}
          </button>
        </span>
      ) : (
        <>
          <input
            className="fld"
            aria-label={t("kindpage.prop")}
            placeholder={t("kindpage.prop")}
            value={line.name}
            aria-invalid={children ? true : undefined}
            onChange={(e) => page.rename(line, e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              next();
            }}
          />
          <IconButton
            icon="cross"
            label={t("kindpage.remove", { name: line.name || t("kindpage.prop") })}
            onPress={() => turn(() => page.take(line))}
          />
        </>
      )}
      {children}
    </li>
  );
}

/** Only the records counted here, including the ones put away when those alone hold the kind. */
function Records({ words, code, away }: { words: string; code: string; away?: true }) {
  const { met } = useNeeds();
  const home = met.has("home");
  const crystals = useQuery({ ...q.crystals(), enabled: home });
  // those the number counts: not the copies of a cloud, not the memory of Catalyst
  const own = crystals.data?.crystals.filter((c) => !c.remote && c.purpose !== "catalyst").map((c) => c.id);
  if (home && !own) return words;
  return (
    <Link
      className="linkbtn"
      to="/records"
      search={{ target: "atom", kind: [code], crystals: home ? own : undefined, away }}
      onClick={() => settingsWindow.close()}
    >
      {words}
    </Link>
  );
}
