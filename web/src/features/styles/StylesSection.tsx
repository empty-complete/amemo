// One radio group across all the headings. The service prints each example with the actual formatter.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { errorText } from "../../api/errors";
import { type StyleTable, styleApi } from "../../api/references";
import { More } from "../../ui/More";
import { Radios } from "../../ui/Radios";
import { RegionState } from "../../ui/RegionState";
import { styleName } from "../references/StyleSelect";
import { styleGroups, typeset } from "../references/styleGroups";
import { Fault, Group, Row } from "../settings/Row";
import { remark, say } from "../write/submitQueue";
import { AddStyle } from "./AddStyle";
import "../references/i18n/load";
import "./i18n/load";
import "./styles.css";

export default function StylesSection() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const language = i18n.language === "en" ? "en" : "ru";
  const table = useQuery({
    queryKey: ["style-examples", language],
    queryFn: () => styleApi.examples(language),
  });
  const change = useMutation({
    scope: { id: "reference-style" },
    mutationFn: (work: () => Promise<StyleTable>) => work(),
    onSuccess: (next) => {
      qc.setQueryData(["reference-styles"], next);
      void qc.invalidateQueries({ queryKey: ["style-examples"] });
      void qc.invalidateQueries({ queryKey: ["reference-list"] });
    },
    onError: () => void qc.invalidateQueries({ queryKey: ["style-examples"] }),
  });
  if (table.isPending) return <RegionState state="loading" />;
  if (table.isError)
    return (
      <RegionState
        state="error"
        message={errorText(table.error, t("region.offline"))}
        retry={() => table.refetch()}
      />
    );
  const remove = (id: string) =>
    change.mutate(() => styleApi.remove(id), {
      onSuccess: (next) => {
        const chosen = next.styles.find((s) => s.id === next.last);
        const text =
          chosen && id === table.data.last
            ? t("styles.chosen", { name: styleName(t, chosen, language) })
            : t("styles.removed");
        say("style", text, t("styles.do.undo"), () => change.mutate(() => styleApi.undo(id)));
      },
    });
  const added = (next: StyleTable) => {
    const id = next.added?.at(-1)?.id;
    change.mutate(() => (id ? styleApi.use(id) : Promise.resolve(next)), {
      onSuccess: () => remark(t("styles.added")),
    });
  };
  return (
    <>
      <p className="muted">{t("styles.preview")}</p>
      <Radios
        row
        label={t("styles.preview")}
        value={table.data.last ?? null}
        onChange={(id) => change.mutate(() => styleApi.use(id))}
      >
        {(radio) =>
          styleGroups(table.data.styles).map(({ key, items }) => (
            <Group key={key} title={t(`styles.${key}`)}>
              {items.map((s) => (
                <div className="style-example" key={s.id}>
                  {radio({
                    value: s.id,
                    label: (
                      <span>
                        {styleName(t, s, language)}
                        {s.example && <small>{typeset(s.example)}</small>}
                      </span>
                    ),
                  })}
                  {s.origin === "added" && table.data.styles.length > 1 && (
                    <More deeds={[{ id: "remove", label: t("styles.do.remove"), run: () => remove(s.id) }]} />
                  )}
                </div>
              ))}
            </Group>
          ))
        }
      </Radios>
      <Group>
        <Row label={t("styles.file")} info={t("styles.file_info")}>
          <AddStyle disabled={change.isPending} onAdded={added} />
        </Row>
      </Group>
      {change.error && <Fault role="alert">{errorText(change.error, t("region.offline"))}</Fault>}
      <a className="styles-credit" href="https://citationstyles.org/" target="_blank" rel="noreferrer">
        {t("styles.credit")}
      </a>
    </>
  );
}
