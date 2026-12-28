// «Виды записей кристалла»: what the person keeps in a crystal decides which kinds it has. Three answers; the rare
// sources (a file, an earlier version, the basic kinds alone) wait under «Дополнительно». The next step says
// what will change, and only its button changes it.
import { Button } from "@heroui/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { errorText, LocalError } from "../../api/errors";
import { ontology, type Preview, type Proposal } from "../../api/queries/ontology";
import { Field } from "../../ui/Field";
import { FileButton } from "../../ui/FileButton";
import { Fold } from "../../ui/Fold";
import { Radios } from "../../ui/Radios";
import { Select } from "../../ui/Select";
import { Window } from "../../ui/Window";
import { Row } from "../settings/Row";
import { Fingerprint, OntologyImpact, verdict } from "./OntologyImpact";
import "../chat/dialogue-i18n/CatalystTexts";
import "../settings/i18n/load";

type Choice = "core" | "research" | "project" | "library" | "import" | "rollback";
const KEPT: Choice[] = ["research", "project", "library"];
const RARE: Choice[] = ["import", "rollback", "core"];

export function OntologyWizard({
  id,
  close,
  start = "research",
  readyOnly = false,
  onApplied,
}: {
  id: string;
  close: () => void;
  /** The answer chosen first: «Свой набор» when the kinds page sends the person here. */
  start?: Choice;
  readyOnly?: boolean;
  onApplied?: (before: string, materialized?: boolean) => void;
}) {
  const { t } = useTranslation();
  const ids = useId();
  const client = useQueryClient();
  const state = useQuery({ queryKey: ["ontology", id], queryFn: () => ontology.state(id) });
  const [choice, setChoice] = useState<Choice>(start);
  const [lock, setLock] = useState<File>();
  const [artifact, setArtifact] = useState<File>();
  const archive = !!lock && /\.zip$/i.test(lock.name);
  const [ancestor, setAncestor] = useState("");
  const [rollback, setRollback] = useState("");
  const [renames, setRenames] = useState("");
  const [folder, setFolder] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // what the chosen source still needs: said after the press, the button is not dead without a reason
  let lack = "";
  if (choice === "import" && !lock) lack = t("ontology.invalid");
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
        const before = state.data?.generation === preview.generation ? state.data.digest : "";
        const applied = await ontology.apply(id, preview.preview);
        onApplied?.(before, applied.materialized);
        for (const key of [
          "ontology",
          "crystals",
          "templates",
          "vocab",
          "crystal-kinds",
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
  const word = (value: Choice) => t(`ontology.${value}`);
  const answers = (values: Choice[]) =>
    values.map((value) => ({ value, label: word(value), disabled: busy }));
  const choose = (value: Choice) => {
    setChoice(value);
    setError("");
  };
  const content = (
    <section className="crykinds" aria-label={t("ontology.title")}>
      {!readyOnly && <h3>{t("ontology.title")}</h3>}
      {preview ? (
        <OntologyImpact preview={preview} />
      ) : (
        <div className="crykinds__in">
          <p id={`${ids}-q`}>{t("ontology.question")}</p>
          <Radios
            labelledBy={`${ids}-q`}
            value={choice}
            onChange={choose}
            options={answers(readyOnly ? [...KEPT, "core"] : KEPT)}
          />
          {!readyOnly && (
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
                          {t("storage.artifact")}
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
              </div>
            </Fold>
          )}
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
  if (!readyOnly) return content;
  return (
    <Window title={t("storage.ready_kinds")} busy={busy} onOpenChange={(open) => !open && close()}>
      {content}
    </Window>
  );
}
