import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { ApiError } from "../../api/errors";
import { CatalystCrystal } from "../../ui/crystal/CatalystCrystal";
import { Unfold } from "../../ui/Fold";
import { isCatalyst } from "../../ui/format";
import { Icon, type IconName } from "../../ui/icons";
import { Leaving } from "../../ui/Leaving";
import { ProviderMark, providerOfAgent } from "../../ui/ProviderMark";
import { cloudGrants, cloudSignIns } from "../cloud/api";
import { PROVIDERS_KEY } from "../keeper/api";
import { recordPath } from "../records/RecordLinks";
import { backupFault } from "../settings/backup/words";
import { IDENTITY } from "../settings/identity/api";
import { SaveKey } from "../settings/identity/KeyWindows";
import { refusedOf, settingsWindow, teamOf } from "../settings/store";
import { Access } from "./Access";
import { backup, decide, refresh } from "./actions";
import { Citation, Document } from "./Document";
import { useGuard } from "./guard";
import {
  type Action,
  type Button,
  cut,
  describeNeed,
  type Fact,
  joins,
  minutes,
  type Need,
  outcome,
  type Place,
  recordOf,
  together,
  values,
  versionOf,
  when,
} from "./kinds";
import { More, ReloadQuestion, Word } from "./parts";
import { activeSheet, useReading } from "./reading";
import { ShortName } from "./ShortName";
import { type Answer, isValueQuestion, needId, openItems, type Visit } from "./state";

const MARK: Record<string, IconName> = {
  backup: "archive",
  folder: "folder",
  file: "file",
  import: "file",
  key: "lock",
  mine: "device",
  made_on: "device",
  accepted: "cloud",
  refused: "cloud",
};

function Sign({ row }: { row: Need }) {
  const who = row.who;
  const agent = who?.agent || (who?.client && `model:${who.client}`);
  const his =
    ["login", "paid", "tidy", "refuted", "two_values"].includes(row.kind) ||
    (row.kind !== "versions" && isCatalyst(agent));
  if (agent && !his && row.kind !== "versions") return <ProviderMark id={providerOfAgent(agent) ?? ""} />;
  return (
    <span className="need-sign" aria-hidden="true">
      {his ? (
        <CatalystCrystal state="idle" size={20} still decorative />
      ) : row.items.length && row.kind === "ask" ? (
        <Icon name="team" />
      ) : who?.name && row.kind !== "versions" ? (
        who.name.charAt(0)
      ) : (
        <Icon name={MARK[row.kind] ?? "copy"} />
      )}
    </span>
  );
}

function Facts({
  facts,
  error,
  open,
  brief,
}: {
  facts: Fact[];
  error: string;
  open: (place: Place, button: HTMLElement) => void;
  brief: boolean;
}) {
  return (
    <div
      className="need-facts"
      data-failed={!!error || undefined}
      onTouchEnd={(e) => {
        // A browser can snap the compatibility click to a nearby button after a tap on plain text.
        const point = e.changedTouches[0];
        if (!point || !e.cancelable || e.touches.length || !e.currentTarget.closest("[data-cited]")) return;
        const hit = document.elementFromPoint(point.clientX, point.clientY);
        if (hit?.matches(".need-fact > [data-name]")) e.preventDefault();
      }}
    >
      {error && (
        <span className="need-error" role="alert" tabIndex={-1}>
          {error}
        </span>
      )}
      {facts.map(({ text, ref, path, place, rest, files, as }, i) => {
        const last = path ? Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\")) : -1;
        return (
          <span
            key={ref ?? `${text}-${place?.object ?? i}`}
            className="need-fact"
            data-as={as}
            data-tip={path ? "" : undefined}
          >
            {files ? (
              <span className="news-files">
                {files.names.map(({ key, name }, index) => {
                  const dot = name.lastIndexOf(".");
                  const stem = dot > 0 ? name.slice(0, dot) : name;
                  return (
                    <ShortName
                      key={key}
                      name={index > 0 ? `, ${stem}` : stem}
                      extension={name.slice(stem.length)}
                    />
                  );
                })}
              </span>
            ) : (
              <span data-name="">{together(last >= 0 ? text.slice(0, last) : text)}</span>
            )}
            {last >= 0 && <span data-tail="">{text.slice(last)}</span>}
            {rest && <span>{rest}</span>}
            {files?.phoneRest && <span className="news-phone-rest">{files.phoneRest}</span>}
            {place && <Citation place={place} onOpen={open} brief={brief} />}
          </span>
        );
      })}
    </div>
  );
}

export type RowProps = {
  row: Need;
  visit: Visit;
  id: string;
  inside?: boolean;
  atRecord?: boolean;
  shownField?: string;
  onFailure?: (delta: number) => void;
  retry?: boolean;
};

export function openSettings(row: Need) {
  const crystal = row.crystal?.id;
  const place =
    row.kind === "backup" ? "autobackup" : crystal && row.key.startsWith("cloud.") ? teamOf(crystal) : "team";
  settingsWindow.open(row.kind === "refused" && crystal ? refusedOf(crystal) : place);
  const mark = row.kind === "backup" ? "autobackup" : needId(row);
  const until = Date.now() + 2_000;
  const focus = () => {
    const target = Array.from(document.querySelectorAll<HTMLElement>("[data-need]")).find(
      (el) => el.dataset.need === mark,
    );
    if (!target) {
      if (Date.now() < until) requestAnimationFrame(focus);
      return;
    }
    target.focus();
    target.scrollIntoView?.({ block: "nearest" });
    target.classList.add("news-lit");
    setTimeout(() => target.classList.remove("news-lit"), 900);
  };
  requestAnimationFrame(focus);
}

export function NeedRow({
  row,
  visit,
  id,
  inside,
  atRecord,
  shownField,
  onFailure,
  retry = false,
}: RowProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { key, kind, items } = row;
  const group = items.length > 0;
  const left = openItems(row, visit.answers);
  const said = visit.answers[key];
  const open = visit.open.has(key);
  const guard = useGuard();
  const [failedChildren, setFailedChildren] = useState(0);
  const countFailure = useCallback((delta: number) => setFailedChildren((n) => n + delta), []);
  useEffect(() => {
    if (!onFailure || guard.error !== "news.failed") return;
    onFailure(1);
    return () => onFailure(-1);
  }, [guard.error, onFailure]);
  const [dialog, setDialog] = useState<HTMLElement | null>(null);
  const [code, setCode] = useState<{ text: string; host: string; until: string }>();
  const [copied, setCopied] = useState(false);
  const [again, setAgain] = useState("");
  const [aim, setAim] = useState<"copy" | "back">();
  const box = useRef<HTMLLIElement>(null);
  const reading = useReading(row, visit, box, retry);
  const { doc, inDocument } = reading;
  const first = left[0] ?? items[0] ?? row;
  const view = group && left.length ? { ...row, items: left, n: left.length } : row;
  const v = describeNeed(view, t, lang, inside, atRecord);
  const save = useQuery({
    queryKey: IDENTITY,
    queryFn: async () => data(await api.GET("/identity")),
    enabled: !!dialog && kind === "key",
  });
  const waiting = kind === "login" && said?.action === "waiting";
  const provider = useQuery({
    queryKey: PROVIDERS_KEY,
    enabled: waiting,
    queryFn: async ({ signal }) => data(await api.GET("/chat/providers", { signal })),
    refetchInterval: waiting ? 3_000 : false,
    retry: false,
  });
  useEffect(() => {
    if (!waiting || !provider.isSuccess) return;
    const client = values(row, "login").id;
    const account = provider.data.providers.find((p) => p.client === client)?.account;
    if (account?.state === "signed_in" || account?.state === "api_key") {
      visit.answer(row, { action: "right" });
      refresh(qc);
    }
  }, [provider.data, provider.isSuccess, qc, row, visit, waiting]);
  const sign = kind === "signin" ? values(row, "signin") : null;
  const until = code?.until ?? sign?.until ?? "";
  const [, tick] = useState(0);
  useEffect(() => {
    if (!sign || said) return;
    visit.holding.add(key);
    const timer = setInterval(() => tick((n) => n + 1), 1_000);
    return () => {
      clearInterval(timer);
      visit.holding.delete(key);
    };
  }, [sign, said, key, visit]);
  const expired = !!until && !said && minutes(until) === 0;
  useEffect(() => {
    if (expired) setDialog(null);
  }, [expired]);
  const remote = useQuery({
    ...cloudSignIns,
    enabled: !!code && !said,
    refetchInterval: code && !said ? 3000 : false,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: dataUpdatedAt — the same answer once more asks for the grant again
  useEffect(() => {
    if (!code || !sign || said || !remote.data || remote.data.requests.some((r) => r.id === sign.id)) return;
    void qc.fetchQuery({ ...cloudGrants, staleTime: 0 }).then(
      (grants) => {
        const grant = grants.find((g) => g.request_id === sign.id);
        if (!grant || visit.answers[key]) return;
        visit.answer(row, { action: "right", undo: "grant", grant: grant.id });
        setCode(undefined);
        refresh(qc);
      },
      () => undefined,
    );
  }, [code, key, qc, remote.data, remote.dataUpdatedAt, row, said, sign, visit]);
  const valueQuestion = isValueQuestion(row);
  // the focus goes to the new button in the same drawing that shows it, once the window over the page is gone
  useEffect(() => {
    if (!aim) return;
    setAim(undefined);
    const el = box.current;
    if (!el || el.closest("[inert]") || (valueQuestion && !activeSheet(el))) return;
    const last = aim === "copy" ? "button:last-child" : '[aria-keyshortcuts="Control+Z"]';
    (el.querySelector<HTMLElement>(`:scope > .need-actions ${last}`) ?? el).focus({ preventScroll: true });
  }, [aim, valueQuestion]);
  const done = !!said || (group && !left.length) || expired;
  // A pair with a citation takes one line on a wide sheet and two on a phone. Keep its error
  // outside the pair so neither a retry nor a change of width can clip the second choice.
  const citedValues = !inside && !group && v.facts.some((fact) => fact.as === "value" && fact.place);
  useLayoutEffect(() => {
    // Keep the row still during the press, but a failed retry must not pin the phone layout on a wide sheet.
    if (!reading.revised && !(citedValues && guard.error)) return;
    box.current?.style.removeProperty("--question");
    box.current?.style.removeProperty("--facts");
    box.current?.style.removeProperty("min-height");
  }, [citedValues, guard.error, reading.revised]);
  const lock = () => {
    const el = box.current;
    if (!el) return;
    const facts = el.querySelector<HTMLElement>(".need-facts");
    const title = el.querySelector<HTMLElement>(".need-title");
    if (!citedValues && facts?.offsetHeight) el.style.setProperty("--facts", `${facts.offsetHeight}px`);
    if (title?.offsetHeight) el.style.setProperty("--question", `${title.offsetHeight}px`);
    if (!open && el.offsetHeight) el.style.minHeight = `${el.offsetHeight}px`;
  };
  const path = (one: Need) => {
    const search = { fromNews: id, question: one.key };
    if (kind === "two_values") return { to: "/news/$key" as const, params: { key: one.key }, search };
    if (kind === "file") return { to: "/documents" as const, search };
    const version = versionOf(one);
    return {
      ...recordPath(recordOf(one)),
      search: { ...search, view: version ? ("versions" as const) : undefined, at: version },
    };
  };
  const settings = v.target === "team" || v.target === "autobackup";
  const go = () => {
    visit.focus = first.key;
    if (settings) openSettings(first);
    else void navigate(path(first));
  };
  const restore = () => {
    reading.clear();
    setAim("back");
  };
  const act = (action: Action, el: HTMLElement) => {
    if (guard.busy || el.closest("[inert]")) return;
    if (action === "open") return go();
    if (action === "copy") {
      if (code)
        void navigator.clipboard.writeText(code.text).then(
          () => setCopied(true),
          () => guard.setError("news.failed"),
        );
      return;
    }
    if ((kind === "signin" || kind === "key") && action === "right") {
      setDialog(el);
      return;
    }
    if (action === "show" && !open) visit.toggle(key);
    submit(action);
  };
  const submit = (action: Action) => {
    void guard.run(
      action,
      async (signal) => {
        reading.reviewed();
        lock();
        if (kind === "backup") {
          setAgain("");
          visit.holding.add(key);
          try {
            const result = await backup(qc);
            if (result.state === "failed" && result.reason) {
              setAgain(backupFault(t, result.reason, result.name));
            } else if (result.last) visit.answer(row, { action, when: result.last });
          } catch (e) {
            if (e instanceof ApiError && e.code === "folder_needed") return openSettings(row);
            throw e;
          } finally {
            visit.holding.delete(key);
            refresh(qc);
          }
        } else {
          await decide(qc, visit, row, action, signal);
          if (signal.aborted) return;
          if (kind === "signin") setCode(undefined);
          if (["answered", "declined"].includes(kind) && !group) return go();
        }
        restore();
      },
      kind === "backup",
    );
  };
  const toggle = (by: HTMLElement) => {
    // When the names move into the list, the heading and the answers stay under the pointer.
    const summary = by.closest<HTMLElement>(".need-text");
    if (summary && !open) summary.style.setProperty("--folded", `${summary.offsetHeight}px`);
    if (kind === "declined" && !done && !open) act("show", by);
    else visit.toggle(key);
  };
  const result = (a: Answer) => {
    if (a.when) return when(a.when, t, lang).replace(/^./, (c) => c.toUpperCase());
    if (a.action === "waiting") return t("news.waiting");
    return [outcome(row, a.action, t, lang, a.wait), a.who].filter(Boolean).join(" · ");
  };
  const ask = code ? t("news.code", { host: code.host }) : said?.when ? t("news.copiedAt") : v.question;
  const both = joins(row);
  const long = both ? ask !== v.name : v.name.length > 60 && (inside || ask.includes(cut(v.name)));
  const full = long ? v.name : "";
  const question = inside && !both ? cut(v.name) : ask;
  const repeated = open && failedChildren > 0 && guard.error === "news.failed";
  const error =
    (retry && t("news.refreshFailed")) ||
    (reading.revised && t(reading.revised)) ||
    again ||
    (guard.error && !visit.checking.has(key) && !repeated && t(guard.error)) ||
    (save.error && dialog ? t("news.failed") : "");
  const separate = citedValues || !!reading.revised || retry;
  let facts = v.facts;
  if (shownField) {
    const { fields, value } = values(row, "edit");
    if (!value && fields?.length === 1 && fields[0] === shownField) facts = [];
  }
  if (open && group && !["import", "versions", "declined"].includes(kind)) facts = [];
  if (said?.when) facts = [];
  if (again) facts = facts.slice(1);
  if (code) facts = [{ text: t("news.expires", { n: minutes(until) }) }];
  if (expired) facts = [{ text: t("news.again", { host: sign?.host }) }];
  const info = (
    <Facts
      facts={facts}
      error={separate || inDocument ? "" : error}
      brief={kind === "refuted" && !values(row, "refuted").says}
      open={reading.open}
    />
  );
  let buttons: Button[] = v.buttons;
  if (code)
    buttons = [
      { label: t("news.undo"), action: "left" },
      { label: t(copied ? "news.copied" : "news.copy"), action: "copy" },
    ];
  if (atRecord && kind === "versions")
    buttons = [
      { label: t("news.keepMine"), action: "left" },
      { label: t("news.replace"), action: "right" },
    ];
  if (inside && (kind === "versions" || kind === "declined")) buttons = [];
  const actions = (footer = false) => (
    <div className="need-actions" data-one={buttons.length === 1 || undefined} aria-busy={!!guard.busy}>
      {retry ? (
        <ReloadQuestion />
      ) : done ? (
        <>
          <span>{expired ? t("news.expired") : said ? result(said) : t("news.answered")}</span>
          {said?.undo && guard.error !== "news.changed" && (
            <Word
              label={t(said.undo === "stop" ? "news.stop" : "news.undo")}
              keys={footer ? undefined : "Control+Z"}
              busy={guard.wheel === "undo"}
              onClick={(el) => act("undo", el)}
            />
          )}
          {guard.error === "news.changed" && <Word label={t("news.open")} onClick={go} />}
        </>
      ) : (
        buttons.map(({ label, action }, i) => (
          <Word
            key={action}
            label={guard.wheel && kind === "accepted" ? t("news.connecting") : label}
            name={`${label}, ${full || question}`}
            busy={!reading.revised && guard.wheel === action && kind !== "accepted"}
            // a stop is for good: alone, it has only the key it has beside another button (NewsPage)
            keys={footer ? undefined : buttons.length === 1 && action !== "left" ? "1 2" : String(i + 1)}
            className={inside ? "news-word" : "news-btn"}
            onClick={(el) => act(action, el)}
          />
        ))
      )}
    </div>
  );
  const heading = (children: ReactNode) => {
    const attrs = {
      className: "need-title",
      "data-lines": "2",
      "data-tip": full || "",
      "data-whole": full || question,
      "data-both": both || undefined,
      "aria-label": full ? (both ? full : question.replace(cut(full), full)) : undefined,
    };
    if (group)
      return (
        <button {...attrs} type="button" aria-expanded={open} onClick={(e) => toggle(e.currentTarget)}>
          {children}
          <Icon name="down" size={14} />
        </button>
      );
    if (v.link && !atRecord) {
      if (settings)
        return (
          <button {...attrs} type="button" onClick={go}>
            {children}
            <Icon name="chev" size={14} />
          </button>
        );
      return (
        <Link {...attrs} {...path(row)} onClick={() => (visit.focus = key)}>
          {children}
          <Icon name="chev" size={14} />
        </Link>
      );
    }
    return <span {...attrs}>{children}</span>;
  };
  return (
    <li
      ref={box}
      className={inside ? "need need-child" : "need"}
      tabIndex={-1}
      data-question={key}
      data-cited={citedValues || undefined}
      data-done={done || undefined}
      data-group={group || undefined}
    >
      {!inside && <Sign row={row} />}
      <div className="need-text">
        <h2>
          {heading(
            <span data-name="">
              {together(question)}
              {code && !expired && <code> {code.text}</code>}
            </span>,
          )}
        </h2>
        {separate && !inDocument && error && (
          <div className="need-error" role="alert" tabIndex={-1}>
            {error}
          </div>
        )}
        {info}
      </div>
      {actions()}
      {group && (
        <Unfold open={open}>
          <ul className="need-items">
            {items.slice(0, visit.more.has(key) ? undefined : 8).map((child) => (
              <NeedRow key={child.key} row={child} visit={visit} id={id} inside onFailure={countFailure} />
            ))}
          </ul>
          {items.length > 8 && !visit.more.has(key) && (
            <More n={items.length - 8} onClick={() => visit.all(key)} />
          )}
        </Unfold>
      )}
      <Leaving>
        {dialog && kind === "signin" && !expired && (
          <Access
            row={row}
            by={dialog}
            close={() => setDialog(null)}
            refuse={() => {
              setDialog(null);
              submit("left");
            }}
            allowed={(text, host, until) => {
              setCode({ text, host, until });
              setDialog(null);
              setAim("copy");
              void qc.invalidateQueries({ queryKey: ["cloud-access"] });
            }}
          />
        )}
      </Leaving>
      <Leaving>
        {dialog && kind === "key" && save.data?.shown && (
          <SaveKey
            shown={save.data.shown}
            locked={save.data.key?.state === "locked"}
            onClose={() => setDialog(null)}
            onSaved={(next, line) => {
              setDialog(null);
              if (next || line) visit.answer(row, { action: "right" });
              void qc.invalidateQueries({ queryKey: IDENTITY });
              refresh(qc);
              restore();
            }}
          />
        )}
      </Leaving>
      {doc && (
        <Document
          key={doc.id}
          place={doc.place}
          footer={inDocument ? { question, error, actions: actions(true) } : undefined}
          close={reading.close}
        />
      )}
    </li>
  );
}
