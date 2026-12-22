import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { ontology, type Preview, type Proposal } from "../../api/queries/ontology";
import { OntologyImpact } from "./OntologyImpact";
import "../chat/dialogue-i18n/CatalystTexts";
import "../keeper/catalyst-ui.css";

type Choice = "core" | "research" | "project" | "library" | "import" | "git" | "rollback";

export function OntologyWizard({ id, close }: { id: string; close: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const state = useQuery({ queryKey: ["ontology", id], queryFn: () => ontology.state(id) });
  const [choice, setChoice] = useState<Choice>("research");
  const [lock, setLock] = useState<File>();
  const [artifact, setArtifact] = useState<File>();
  const [git, setGit] = useState({ url: "", ref: "main", path: "ontology.json" });
  const archive = !!lock && /\.zip$/i.test(lock.name);
  const [ancestor, setAncestor] = useState("");
  const [rollback, setRollback] = useState("");
  const [renames, setRenames] = useState("");
  const [folder, setFolder] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit() {
    setBusy(true);
    setError("");
    try {
      if (preview?.preview) {
        const applied = await ontology.apply(id, preview.preview);
        for (const key of [
          "ontology",
          "crystals",
          "templates",
          "vocab",
          "records",
          "record",
          "graph",
          "search",
        ])
          await client.invalidateQueries({ queryKey: [key] });
        if (applied.materialized === false) {
          setPreview(undefined);
          setError(t("ontology.disk"));
          return;
        }
        close();
      } else {
        const mapping: Record<string, string> = {};
        for (const line of renames
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)) {
          const [old, next, extra] = line.split(/\s+/);
          if (!old || !next || extra || Object.hasOwn(mapping, old)) throw new Error(t("ontology.invalid"));
          mapping[old] = next;
        }
        // the archive is uploaded last, right before the preview that reads and removes it
        let input: Proposal;
        if (choice === "import" && archive) {
          input = { upload: await ontology.upload(lock), ancestor: ancestor || undefined };
        } else if (choice === "import") {
          if (!lock || lock.size > 8192 || (artifact && artifact.size > 2 * 1024 * 1024))
            throw new Error(t("ontology.invalid"));
          input = {
            lock: await lock.text(),
            artifact: await artifact?.text(),
            ancestor: ancestor || undefined,
          };
        } else if (choice === "git") {
          input = { git: { url: git.url.trim(), ref: git.ref.trim(), path: git.path.trim() } };
        } else if (choice === "library") {
          input = { library: true };
        } else if (choice === "rollback") {
          input = { rollback };
        } else {
          input = { builtin: choice };
        }
        setPreview(await ontology.preview(id, { ...input, folder: folder || undefined, renames: mapping }));
      }
    } catch (e) {
      setError(errorText(e, t("region.offline")));
      setPreview(undefined);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="cat-ui cat-card" aria-label={t("ontology.title")}>
      <h3>{t("ontology.title")}</h3>
      {state.data && (
        <p>
          {t("ontology.active", { generation: state.data.generation })} <code>{state.data.digest}</code>
        </p>
      )}
      <fieldset disabled={busy || !!preview}>
        <label>
          {t("ontology.source")}{" "}
          <select value={choice} onChange={(e) => setChoice(e.target.value as Choice)}>
            {(["core", "research", "project", "library", "import", "git", "rollback"] as const).map(
              (value) => (
                <option key={value} value={value}>
                  {t(`ontology.${value}`)}
                </option>
              ),
            )}
          </select>
        </label>
        {choice === "research" && <p>{t("ontology.researchQuestion")}</p>}
        {choice === "project" && <p>{t("ontology.projectQuestion")}</p>}
        {choice === "import" && (
          <>
            <label>
              {t("ontology.file")}{" "}
              <input type="file" accept=".zip,.lock" onChange={(e) => setLock(e.target.files?.[0])} />
            </label>
            {lock && !archive && (
              <label>
                {t("ontology.artifact")}{" "}
                <input type="file" accept=".json" onChange={(e) => setArtifact(e.target.files?.[0])} />
              </label>
            )}
            <label>
              {t("ontology.ancestor")}{" "}
              <select value={ancestor} onChange={(e) => setAncestor(e.target.value)}>
                <option value="">{t("ontology.replace")}</option>
                {state.data?.history?.map((h) => (
                  <option key={h.generation} value={h.digest}>
                    {h.generation} · {h.version}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {choice === "git" &&
          (["url", "ref", "path"] as const).map((field) => (
            <label key={field}>
              {field === "url" ? t("ontology.git") : t(`ontology.${field}`)}{" "}
              <input
                required
                type={field === "url" ? "url" : "text"}
                placeholder={field === "url" ? "https://github.com/owner/repository" : undefined}
                value={git[field]}
                onChange={(e) => setGit({ ...git, [field]: e.target.value })}
              />
            </label>
          ))}
        {choice === "rollback" && (
          <label>
            {t("ontology.version")}{" "}
            <select value={rollback} onChange={(e) => setRollback(e.target.value)}>
              <option value="">{t("ontology.version")}</option>
              {state.data?.history?.map((h) => (
                <option key={h.generation} value={h.digest}>
                  {h.generation} · {h.version}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {t("ontology.renames")} <textarea value={renames} onChange={(e) => setRenames(e.target.value)} />
        </label>
        <label>
          {t("ontology.folder")} <input value={folder} onChange={(e) => setFolder(e.target.value)} />
        </label>
      </fieldset>
      {preview && <OntologyImpact preview={preview} />}
      {(error || state.isError) && <p role="alert">{error || errorText(state.error, t("region.offline"))}</p>}
      <button
        type="button"
        disabled={
          busy ||
          (preview
            ? !preview.preview
            : (choice === "rollback" && !rollback) ||
              (choice === "import" && !lock) ||
              (choice === "git" && !(git.url.trim() && git.ref.trim() && git.path.trim())))
        }
        onClick={() => void submit()}
      >
        {t(preview ? "ontology.apply" : "ontology.preview")}
      </button>
      <button type="button" disabled={busy} onClick={close}>
        {t("ontology.cancel")}
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            const result = await ontology.fullCopy(id);
            window.location.assign(result.download);
          } catch (e) {
            setError(errorText(e, t("region.offline")));
          } finally {
            setBusy(false);
          }
        }}
      >
        {t("ontology.fullCopy")}
      </button>
      <a href={`/api/v1/crystals/${id}/ontology/export`} download>
        {t("ontology.export")}
      </a>
    </section>
  );
}
