import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiFetch } from "../../api/auth";
import { api, langHeaders } from "../../api/client";
import { ApiError, problemFromResponse, problemText } from "../../api/errors";
import type { components } from "../../api/schema";
import { FileButton } from "../../ui/FileButton";
import { Icon } from "../../ui/icons";
import { Radios } from "../../ui/Radios";
import { Select } from "../../ui/Select";
import { type Crystal, sortCrystals, useCrystal } from "../crystals/choice";
import { settingsWindow } from "../settings/store";
import { bundleWarnings } from "./warnings";

type Imported = components["schemas"]["Imported"];
type Inspect = {
  upload_id: string;
  report: {
    /** «markdown» — заметки .md (хранилище Obsidian или выгрузка заметок), иначе подборка amemo. */
    format?: string;
    base_id?: string;
    agent?: string;
    created_at?: string;
    counts?: Record<string, number>;
    packs?: { name: string; version: string }[];
    ok?: boolean;
    damaged?: string[];
  };
};

/** Crystals new records may go to: a connected cloud crystal is written through its server, not by a bundle, and
 * Catalyst's memory takes no ordinary records. */
const own = (c: Crystal) => !c.remote && c.purpose !== "catalyst";

/** What did not go in as it was: said after the trial, and after the import what only the import could tell. */
function Warnings({ list }: { list: string[] }) {
  const { t } = useTranslation();
  if (!list.length) return null;
  return (
    <>
      <h3>{t("bundles.warnings")}</h3>
      <ul className="issues">
        {bundleWarnings(t, list).map((w) => (
          <li key={w}>
            <span className="status" data-tone="wait">
              <Icon name="warn" />
            </span>
            {w}
          </li>
        ))}
      </ul>
    </>
  );
}

/** Импорт (разд. 5.10): файл → проверка (inspect) → пробный импорт с отчётом → «Влить в кристалл». Новые записи
 * ложатся в выбранный кристалл (по умолчанию — кристалл переключателя); запись, которая уже есть, остаётся в своём. */
export function ImportFlow() {
  const uid = useId();
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const switcher = useCrystal();
  const crystals = sortCrystals(switcher.crystals.filter(own), i18n.language);
  const [picked, setPicked] = useState<string | null>(null);
  const crystal =
    (picked && crystals.find((c) => c.id === picked)) ||
    (switcher.crystal && own(switcher.crystal) ? switcher.crystal : null) ||
    switcher.main;
  /** The crystal the trial import was run for: the import goes there, so a changed choice asks for a new trial. */
  const [tried, setTried] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [ins, setIns] = useState<Inspect | null>(null);
  const [trust, setTrust] = useState<"keep" | "review">("keep");
  const [dry, setDry] = useState<Imported | null>(null);
  const [done, setDone] = useState<Imported | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fail = (e: unknown) => {
    const a = e as ApiError;
    setErr(a instanceof ApiError ? problemText(a) : String(e));
  };
  // новый файл — новая проверка; поле файла очищаем, только когда человек выбирает «Другой файл»
  const reset = (clearFile = true) => {
    setIns(null);
    setDry(null);
    setDone(null);
    setErr(null);
    if (clearFile) setChosen(null);
  };

  const inspect = async (f: File) => {
    reset(false);
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", f);
      const res = await apiFetch(`${location.origin}/api/v1/bundles/inspect`, {
        method: "POST",
        headers: langHeaders(),
        body: fd,
      });
      if (!res.ok) throw await problemFromResponse(res);
      setIns((await res.json()) as Inspect);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const run = async (dryRun: boolean) => {
    if (!ins) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await api.POST("/bundles/import", {
        body: {
          upload_id: ins.upload_id,
          trust,
          dry_run: dryRun,
          crystal: (dryRun ? crystal?.id : tried) ?? null,
        },
      });
      if (dryRun) {
        setDry(r.data ?? null);
        setTried(crystal?.id ?? null);
      } else {
        setDone(r.data ?? null);
        for (const k of [
          "records",
          "folders",
          "review-items",
          "review-stats",
          "base",
          "changes",
          "graph",
          "crystals",
          "tags",
        ])
          qc.invalidateQueries({ queryKey: [k] });
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const c = (d: Imported | null) => (d?.counts ?? {}) as Record<string, number>;
  const queuedN = (d: Imported | null) =>
    (d?.queued ?? []).reduce((n, x) => n + Number((x as { count?: number }).count ?? 1), 0);
  const rep = ins?.report;
  const notes = rep?.format === "markdown";

  return (
    <div className="bimport">
      <ol className="steps" aria-label={t("bundles.tab_import")}>
        {(["step1", "step2", "step3", "step4"] as const).map((s, i) => (
          <li
            key={s}
            aria-current={(done ? 3 : dry ? 3 : ins ? 1 : 0) === i ? "step" : undefined}
            data-done={(done ? 4 : dry ? 3 : ins ? 2 : 0) > i || undefined}
          >
            {t(`bundles.${s}`)}
          </li>
        ))}
      </ol>
      <div className="fl">
        <span aria-hidden="true">{t("bundles.pick_file")}</span>
        <FileButton
          label={t("bundles.pick_file")}
          accept={[".zip", ".md", "application/zip", "text/markdown"]}
          chosen={chosen}
          onFiles={([f]) => {
            if (!f) return;
            setChosen(f.name);
            void inspect(f);
          }}
        >
          {t("bundles.pick_button")}
        </FileButton>
      </div>
      {err && (
        <p className="fielderr" role="alert">
          {err}
        </p>
      )}
      {rep?.format === "ontology" && <p role="status">{t("bundles.ontology_template")}</p>}
      {rep && rep.format !== "ontology" && (
        <section className="bcard" aria-label={t("bundles.in_bundle")}>
          <h2>{t("bundles.in_bundle")}</h2>
          {notes ? (
            <p>
              {t("bundles.notes_counts", { notes: rep.counts?.notes ?? 0 })}
              {/* notes that came out of amemo are named only when there are some */}
              {(rep.counts?.with_id ?? 0) > 0 &&
                ` ${t("bundles.notes_with_id", { with_id: rep.counts?.with_id })}`}
            </p>
          ) : (
            <>
              <p className="muted">
                {t("bundles.from", {
                  base: rep.base_id?.slice(-6) ?? "",
                  agent: (rep.agent ?? "").replace(/^person:/, ""),
                  when: rep.created_at ? new Date(rep.created_at).toLocaleString(i18n.language) : "",
                })}
              </p>
              <p>
                {t("bundles.counts", {
                  atoms: rep.counts?.atoms ?? 0,
                  links: rep.counts?.links ?? 0,
                  objects: rep.counts?.objects ?? 0,
                })}
              </p>
            </>
          )}
          <p className="status" data-tone={rep.ok ? "ok" : "bad"}>
            <Icon name={rep.ok ? "check" : "cross"} />
            {rep.ok ? t("bundles.ok") : t("bundles.damaged", { list: (rep.damaged ?? []).join(", ") })}
          </p>
          {!done && !notes && (
            <fieldset className="fl">
              <legend id={`${uid}-trust`}>{t("bundles.trust")}</legend>
              <Radios
                labelledBy={`${uid}-trust`}
                value={trust}
                onChange={setTrust}
                options={(["keep", "review"] as const).map((v) => ({
                  value: v,
                  label: t(`bundles.trust_${v}`),
                }))}
              />
            </fieldset>
          )}
          {!done && crystals.length > 1 && (
            <div className="fl">
              <span aria-hidden="true">{t("bundles.crystal")}</span>
              <Select
                label={t("bundles.crystal")}
                value={crystal?.id ?? ""}
                disabled={busy}
                onChange={(v) => {
                  setPicked(v);
                  setDry(null); // the trial was for another crystal: run it again
                }}
              >
                {crystals.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          {!dry && !done && (
            <div className="editor__foot">
              <Button className="pillbtn" isDisabled={busy || !rep.ok} onPress={() => run(true)}>
                {t("bundles.dry")}
              </Button>
            </div>
          )}
        </section>
      )}
      {dry && !done && (
        <section className="bcard" aria-label={t("bundles.dry")}>
          <h2>{t("bundles.dry")}</h2>
          <p>
            {t("bundles.dry_result", {
              new: c(dry).new ?? 0,
              same: c(dry).same ?? 0,
              changed: c(dry).changed ?? 0,
            })}
          </p>
          {!!c(dry).skipped && <p className="muted">{t("bundles.notes_skipped", { n: c(dry).skipped })}</p>}
          {queuedN(dry) > 0 && <p>{t("bundles.queued", { n: queuedN(dry) })}</p>}
          <Warnings list={dry.warnings ?? []} />
          <p className="muted">
            {dry.collisions?.length
              ? `${t("bundles.collisions")}: ${dry.collisions.length}`
              : t("bundles.no_collisions")}
          </p>
          <div className="editor__foot">
            <Button className="pillbtn" isDisabled={busy} onPress={() => run(false)}>
              {t("bundles.import")}
            </Button>
            <Button variant="ghost" onPress={() => reset()}>
              {t("bundles.other_file")}
            </Button>
          </div>
        </section>
      )}
      {done && (
        <section className="bcard bdone" aria-label={t("bundles.step4")}>
          <h2>
            <Icon name="check" />{" "}
            {/* records already in amemo stay in their own crystals: only new ones are said to be in the chosen one */}
            {crystal && crystals.length > 1 && (c(done).new ?? 0) > 0
              ? t("bundles.imported_into", { new: c(done).new ?? 0, crystal: crystal.name })
              : t("bundles.imported", { new: c(done).new ?? 0 })}
          </h2>
          {/* nothing went to the review queue: the next step is the crystal itself, not an empty queue */}
          {queuedN(done) > 0 && <p>{t("bundles.queued", { n: queuedN(done) })}</p>}
          <Warnings list={(done.warnings ?? []).filter((w) => !dry?.warnings?.includes(w))} />
          <div className="editor__foot">
            {queuedN(done) > 0 ? (
              // the import stands in the window of settings: the page it leads to must not stay under it
              <Link
                className="pillbtn"
                to="/review"
                search={{ reason: "imported" } as never}
                onClick={() => settingsWindow.close()}
              >
                {t("bundles.to_review")}
              </Link>
            ) : (
              <Link
                className="pillbtn"
                to="/records"
                search={{ crystal: tried ?? crystal?.id } as never}
                onClick={() => settingsWindow.close()}
              >
                {t("bundles.open_crystal")}
              </Link>
            )}
            <Button variant="ghost" onPress={() => reset()}>
              {t("bundles.other_file")}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
