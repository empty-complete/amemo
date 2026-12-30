// The answer about the kinds of records: the ontologist's schema in the wizard's preview. Nothing changes in the
// crystal until the person presses the button here; an answer that is not a schema is one short line.
import { Button } from "@heroui/react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, errorText } from "../../api/errors";
import { ontology, type Preview } from "../../api/queries/ontology";
import { OntologyImpact, verdict } from "../crystals/OntologyImpact";
import { Acts } from "./Card";
import "./dialogue-i18n/CatalystTexts";

export type OntologyAnswer = { crystal: string; invalid?: true; preview?: Preview };

export function OntologyProposal({
  answer,
  onEdit,
}: {
  answer: OntologyAnswer;
  /** The words of the request go back into the field. */
  onEdit?: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState("");
  // the preview of an answer lives half an hour and ends with any change: only a new answer brings another one
  const [old, setOld] = useState(false);
  if (answer.invalid || !answer.preview)
    return (
      <>
        <p role="alert">{t("dialogue.ontology_invalid")}</p>
        {onEdit && (
          <Acts>
            <Button size="sm" onPress={onEdit}>
              {t("dialogue.ontology_edit")}
            </Button>
          </Acts>
        )}
      </>
    );
  const preview = answer.preview;
  const apply = async () => {
    if (!preview.preview) return;
    setState("busy");
    setError("");
    try {
      const applied = await ontology.apply(answer.crystal, preview.preview);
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
        await qc.invalidateQueries({ queryKey: [key] });
      setState("done");
      if (applied.materialized === false) setError(t("ontology.disk"));
    } catch (e) {
      setState("idle");
      setOld(e instanceof ApiError && e.code === "ontology_changed");
      setError(errorText(e, t("chat.offline")));
    }
  };
  return (
    <section className="cat-ontology" aria-label={t("ontology.title")}>
      <OntologyImpact preview={preview} />
      {state === "done" ? (
        <p role="status">{t("dialogue.ontology_applied")}</p>
      ) : (
        preview.preview &&
        verdict(preview) !== "nothing" && (
          <Acts>
            <Button size="sm" isDisabled={state === "busy"} onPress={() => void apply()}>
              {t(verdict(preview) === "adds" ? "ontology.apply" : "ontology.change")}
            </Button>
            {old && onEdit && (
              <Button size="sm" variant="ghost" onPress={onEdit}>
                {t("dialogue.ontology_edit")}
              </Button>
            )}
          </Acts>
        )
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
