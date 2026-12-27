// «Виды записей кристалла»: what the person keeps in a crystal decides which kinds it has. Three answers; the rare
// sources (a file, GitHub, an earlier version, the basic kinds alone) wait under «Дополнительно». The next step says
// what will change, and only its button changes it.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText, LocalError } from "../../api/errors";
import { ontology, type Preview, type Proposal } from "../../api/queries/ontology";
import { Field } from "../../ui/Field";
import { FileButton } from "../../ui/FileButton";
import { FileLink } from "../../ui/FileLink";
import { Fold } from "../../ui/Fold";
import { Icon } from "../../ui/icons";
import { Radios } from "../../ui/Radios";
import { Select } from "../../ui/Select";
import { Row } from "../settings/Row";
import { Fingerprint, OntologyImpact, verdict } from "./OntologyImpact";
import "../chat/dialogue-i18n/CatalystTexts";

type Choice = "core" | "research" | "project" | "library" | "import" | "git" | "rollback";
const KEPT: Choice[] = ["research", "project", "library"];
const RARE: Choice[] = ["import", "git", "rollback", "core"];

export function OntologyWizard({
  id,
  close,
  start = "research",
}: {
  id: string;
  close: () => void;
  /** The answer chosen first: «Свой набор» when the kinds page sends the person here. */
  start?: Choice;
}) {
  const { t } = useTranslation();
  const ids = useId();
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

  // what the chosen source still needs: said after the press, the button is not dead without a reason
  let lack = "";
  if (choice === "import" && !lock) lack = t("ontology.invalid");
  if (choice === "git" && !(git.url.trim() && git.ref.trim() && git.path.trim()))
    lack = t("ontology.pick_git");
  if (choice === "rollback" && !rollback) lack = t("ontology.pick_version");
  const does = preview && verdict(preview);
  // nothing to confirm: the preview says why, the one button closes
  const over = preview && (!preview.preview || does === "nothing");

  async function submit() {
    if (!preview && lack) return setError(lack);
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

  const versions = state.data?.history ?? [];
  const word = (value: Choice) => t(value === "git" ? "ontology.git_from" : `ontology.${value}`);
  const answers = (values: Choice[]) =>
    values.map((value) => ({ value, label: word(value), disabled: busy }));
  const choose = (value: Choice) => {
    setChoice(value);
    setError("");
  };
  const download = async () => {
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
  };

  return (
    <section className="crykinds" aria-label={t("ontology.title")}>
      <h3>{t("ontology.title")}</h3>
      {preview ? (
        <OntologyImpact preview={preview} />
      ) : (
        <div className="crykinds__in">
          <p id={`${ids}-q`}>{t("ontology.question")}</p>
          <Radios labelledBy={`${ids}-q`} value={choice} onChange={choose} options={answers(KEPT)} />
          <Fold summary={t("ontology.advanced")} level={4}>
            <div className="crykinds__in">
              <Radios
                label={t("ontology.advanced")}
                value={choice}
                onChange={choose}
                options={answers(RARE.filter((value) => value !== "rollback" || versions.length > 0))}
              />
              <fieldset disabled={busy}>
                {choice === "import" && (
                  <>
                    <FileButton
                      accept={[".zip", ".lock"]}
                      chosen={lock?.name}
                      disabled={busy}
                      onFiles={([file]) => setLock(file)}
                    >
                      {t("ontology.file")}
                    </FileButton>
                    {lock && !archive && (
                      <FileButton
                        accept={[".json"]}
                        chosen={artifact?.name}
                        disabled={busy}
                        onFiles={([file]) => setArtifact(file)}
                      >
                        {t("ontology.artifact")}
                      </FileButton>
                    )}
                    {versions.length > 0 && (
                      <Row label={t("ontology.ancestor")}>
                        <Select
                          label={t("ontology.ancestor")}
                          value={ancestor}
                          disabled={busy}
                          onChange={setAncestor}
                        >
                          <option value="">{t("ontology.replace")}</option>
                          {versions.map((h) => (
                            <option key={h.generation} value={h.digest}>
                              {h.generation} · {h.version}
                            </option>
                          ))}
                        </Select>
                      </Row>
                    )}
                  </>
                )}
                {choice === "git" &&
                  (["url", "ref", "path"] as const).map((field) => (
                    <Field key={field} label={t(field === "url" ? "ontology.git" : `ontology.${field}`)}>
                      {(input) => (
                        <input
                          {...input}
                          className="fld"
                          type={field === "url" ? "url" : "text"}
                          placeholder={field === "url" ? "https://github.com/owner/repository" : undefined}
                          value={git[field]}
                          onChange={(e) => setGit({ ...git, [field]: e.target.value })}
                        />
                      )}
                    </Field>
                  ))}
                {choice === "rollback" && (
                  <Row label={t("ontology.version")}>
                    <Select
                      label={t("ontology.version")}
                      value={rollback}
                      disabled={busy}
                      onChange={setRollback}
                    >
                      <option value="">{t("ontology.pick_version")}</option>
                      {versions.map((h) => (
                        <option key={h.generation} value={h.digest}>
                          {h.generation} · {h.version}
                        </option>
                      ))}
                    </Select>
                  </Row>
                )}
                <Field label={t("ontology.renames")}>
                  {(input) => (
                    <textarea
                      {...input}
                      className="fld"
                      rows={2}
                      value={renames}
                      onChange={(e) => setRenames(e.target.value)}
                    />
                  )}
                </Field>
                <Field label={t("ontology.folder")}>
                  {(input) => (
                    <input
                      {...input}
                      className="fld"
                      value={folder}
                      onChange={(e) => setFolder(e.target.value)}
                    />
                  )}
                </Field>
              </fieldset>
              {state.data && (
                <p>
                  {t("ontology.fingerprint")} <Fingerprint value={state.data.digest} />
                </p>
              )}
              <div className="crykinds__acts">
                <Button size="sm" variant="ghost" isDisabled={busy} onPress={() => void download()}>
                  {t("ontology.fullCopy")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => window.location.assign(`/api/v1/crystals/${id}/ontology/export`)}
                >
                  {t("ontology.export")}
                </Button>
              </div>
              {copied && (
                <div>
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
            </div>
          </Fold>
        </div>
      )}
      {(error || state.isError) && (
        <p className="fielderr" role="alert">
          {error || errorText(state.error, t("region.offline"))}
        </p>
      )}
      <div className="crykinds__acts">
        {!over && (
          <Button size="sm" isPending={busy} onPress={() => void submit()}>
            {t(preview ? (does === "adds" ? "ontology.apply" : "ontology.change") : "ontology.preview")}
          </Button>
        )}
        <Button size="sm" variant="ghost" isDisabled={busy} onPress={close}>
          {t(over ? "window.close" : "ontology.cancel")}
        </Button>
      </div>
    </section>
  );
}
