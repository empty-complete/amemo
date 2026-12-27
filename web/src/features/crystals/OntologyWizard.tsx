import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText, LocalError } from "../../api/errors";
import { ontology, type Preview, type Proposal } from "../../api/queries/ontology";
import { FileButton } from "../../ui/FileButton";
import { FileLink } from "../../ui/FileLink";
import { Fold } from "../../ui/Fold";
import { IconButton } from "../../ui/IconButton";
import { Icon } from "../../ui/icons";
import { Select } from "../../ui/Select";
import { Fingerprint, OntologyImpact } from "./OntologyImpact";
import "../chat/dialogue-i18n/CatalystTexts";
import "../keeper/catalyst-ui.css";

type Choice = "core" | "research" | "project" | "library" | "import" | "git" | "rollback";

export function OntologyWizard({
  id,
  close,
  start = "research",
}: {
  id: string;
  close: () => void;
  /** The way chosen first: «Мои виды» when the kinds page sends the person here. */
  start?: Choice;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const state = useQuery({ queryKey: ["ontology", id], queryFn: () => ontology.state(id) });
  const [choice, setChoice] = useState<Choice>(start);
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
  // a full copy that left files out: the person sees what is missing before the download
  const [copied, setCopied] = useState<{ download: string; warnings: string[] }>();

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
          if (!old || !next || extra || Object.hasOwn(mapping, old))
            throw new LocalError(t("ontology.rename_invalid"));
          mapping[old] = next;
        }
        // the archive is uploaded last, right before the preview that reads and removes it
        let input: Proposal;
        if (choice === "import" && archive) {
          input = { upload: await ontology.upload(lock), ancestor: ancestor || undefined };
        } else if (choice === "import") {
          if (!lock || lock.size > 8192 || (artifact && artifact.size > 2 * 1024 * 1024))
            throw new LocalError(t("ontology.invalid"));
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
      {state.data && <p>{t("ontology.active", { generation: state.data.generation })}</p>}
      <fieldset disabled={busy || !!preview}>
        <div className="team-field">
          <span>{t("ontology.source")}</span>
          <Select
            label={t("ontology.source")}
            value={choice}
            disabled={busy || !!preview}
            onChange={(value) => setChoice(value as Choice)}
          >
            {(["core", "research", "project", "library", "import", "git", "rollback"] as const).map(
              (value) => (
                <option key={value} value={value}>
                  {t(`ontology.${value}`)}
                </option>
              ),
            )}
          </Select>
        </div>
        {choice === "research" && <p>{t("ontology.researchQuestion")}</p>}
        {choice === "project" && <p>{t("ontology.projectQuestion")}</p>}
        {choice === "import" && (
          <>
            <FileButton
              accept={[".zip", ".lock"]}
              chosen={lock?.name}
              disabled={busy || !!preview}
              onFiles={([file]) => setLock(file)}
            >
              {t("ontology.file")}
            </FileButton>
            {lock && !archive && (
              <FileButton
                accept={[".json"]}
                chosen={artifact?.name}
                disabled={busy || !!preview}
                onFiles={([file]) => setArtifact(file)}
              >
                {t("ontology.artifact")}
              </FileButton>
            )}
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
          <div className="team-field">
            <span>{t("ontology.version")}</span>
            <Select
              label={t("ontology.version")}
              value={rollback}
              disabled={busy || !!preview}
              onChange={setRollback}
            >
              <option value="">{t("ontology.version")}</option>
              {state.data?.history?.map((h) => (
                <option key={h.generation} value={h.digest}>
                  {h.generation} · {h.version}
                </option>
              ))}
            </Select>
          </div>
        )}
        {/* rarely used: the common ancestor of an import, renames and the folder */}
        <Fold summary={t("ontology.advanced")} level={4}>
          <div className="team-form">
            {state.data && (
              <p>
                <Fingerprint value={state.data.digest} />
              </p>
            )}
            {choice === "import" && (
              <div className="team-field">
                <span>{t("ontology.ancestor")}</span>
                <Select
                  label={t("ontology.ancestor")}
                  value={ancestor}
                  disabled={busy || !!preview}
                  onChange={setAncestor}
                >
                  <option value="">{t("ontology.replace")}</option>
                  {state.data?.history?.map((h) => (
                    <option key={h.generation} value={h.digest}>
                      {h.generation} · {h.version}
                    </option>
                  ))}
                </Select>
              </div>
            )}
            <label>
              {t("ontology.renames")}
              <textarea value={renames} onChange={(e) => setRenames(e.target.value)} />
            </label>
            <label>
              {t("ontology.folder")}
              <input value={folder} onChange={(e) => setFolder(e.target.value)} />
            </label>
          </div>
        </Fold>
      </fieldset>
      {preview && <OntologyImpact preview={preview} />}
      {copied && (
        <div className="ontology-copied">
          <h3>{t("bundles.warnings")}</h3>
          <ul className="issues">
            {copied.warnings.map((w) => (
              <li key={w}>
                <span className="status" data-tone="wait">
                  <Icon name="warn" />
                </span>
                {w}
              </li>
            ))}
          </ul>
          <FileLink className="pillbtn" href={copied.download}>
            {t("bundles.download")}
          </FileLink>
        </div>
      )}
      {(error || state.isError) && <p role="alert">{error || errorText(state.error, t("region.offline"))}</p>}
      {/* one main button; cancel is plain, the two downloads are icons with a tooltip */}
      <div className="cat-finding__buttons ontology-acts">
        <Button
          size="sm"
          isDisabled={
            busy ||
            (preview
              ? !preview.preview
              : (choice === "rollback" && !rollback) ||
                (choice === "import" && !lock) ||
                (choice === "git" && !(git.url.trim() && git.ref.trim() && git.path.trim())))
          }
          onPress={() => void submit()}
        >
          {t(preview ? "ontology.apply" : "ontology.preview")}
        </Button>
        <Button size="sm" variant="ghost" isDisabled={busy} onPress={close}>
          {t("ontology.cancel")}
        </Button>
        <span className="ontology-acts__downloads">
          <IconButton
            icon="zip"
            label={t("ontology.fullCopy")}
            isDisabled={busy}
            onPress={async () => {
              setBusy(true);
              try {
                const result = await ontology.fullCopy(id);
                const warnings = (result.summary as { warnings?: string[] }).warnings ?? [];
                if (warnings.length) setCopied({ download: result.download, warnings });
                else window.location.assign(result.download);
              } catch (e) {
                setError(errorText(e, t("region.offline")));
              } finally {
                setBusy(false);
              }
            }}
          />
          <IconButton
            icon="download"
            label={t("ontology.export")}
            onPress={() => window.location.assign(`/api/v1/crystals/${id}/ontology/export`)}
          />
        </span>
      </div>
    </section>
  );
}
