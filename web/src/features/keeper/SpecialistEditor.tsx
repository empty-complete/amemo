import { Button } from "@heroui/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check } from "../../ui/Check";
import { Select } from "../../ui/Select";
import type { Definition, EditorProps, Team } from "./teamTypes";

const texts = [
  "id",
  "name",
  "purpose",
  "instruction",
  "input",
  "output",
  "example_input",
  "example_output",
] as const;
function blank(purpose: string): Definition {
  return {
    id: "",
    name: "",
    purpose,
    instruction: "",
    input: "",
    output: "",
    example_input: "",
    example_output: "",
    tools: [],
    sources: ["selection"],
    model: "inherit",
    effort: "inherit",
  };
}
function binding(c: Team["choices"][number]) {
  return [c.id, c.client, c.model, c.effort].join("|");
}
export function SpecialistEditor({ team, review, initial = "" }: EditorProps & { initial?: string }) {
  const { t } = useTranslation();
  const [id, select] = useState("");
  const role = team.roles.find((r) => r.id === id);
  const [form, setForm] = useState<Definition>(() => blank(initial));
  const [temporary, setTemporary] = useState(false);
  const [readSelected, allowRead] = useState(false);
  const [alias, setAlias] = useState("");
  const [connection, connect] = useState("");
  const load = (key: string, clone = false) => {
    const source = team.roles.find((r) => r.id === key);
    select(clone ? "" : key);
    setTemporary(false);
    allowRead(!clone && !!source?.read_selected);
    setAlias(clone ? "" : source?.alias || "");
    connect(clone ? "" : source?.connection_id || "");
    const next = blank("");
    if (source) {
      for (const field of texts) next[field] = source[field];
      Object.assign(next, {
        tools: source.tools,
        sources: source.sources,
        model: source.model,
        effort: source.effort,
      });
      if (clone) next.id = "";
    }
    setForm(next);
  };
  return (
    <section className="team-form">
      <div className="team-field">
        <span>{t("teamBuilder.specialist")}</span>
        <Select label={t("teamBuilder.specialist")} value={id} onChange={(value) => load(value)}>
          <option value="">{t("teamBuilder.blank")}</option>
          {team.roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.alias || (r.builtin ? t(`teamBuilder.role_${r.id}`) : r.name)}
              {r.archived ? ` · ${t("teamBuilder.archived")}` : ""}
            </option>
          ))}
        </Select>
      </div>
      {role && (
        <>
          <p className="muted">
            {role.builtin
              ? t(`teamBuilder.purpose_${role.id}`, { defaultValue: role.purpose })
              : role.purpose}
            {!role.available && " · " + t("teamBuilder.unavailable")}
          </p>
          {role.archive_suggested && <p>{t("teamBuilder.suggestion")}</p>}
          <div className="cat-finding__buttons">
            <Button size="sm" variant="outline" onPress={() => load(role.id, true)}>
              {t("teamBuilder.template")}
            </Button>
            {role.id !== "catalyst" && !role.temporary && (
              <Button
                size="sm"
                variant="outline"
                isDisabled={role.running}
                onPress={() => review({ action: "local", data: { id, patch: { archived: !role.archived } } })}
              >
                {t(role.archived ? "teamBuilder.reactivate" : "teamBuilder.archive")}
              </Button>
            )}
            {!role.temporary && (
              <Button
                size="sm"
                variant="outline"
                onPress={() => review({ action: "local", data: { id, patch: { pinned: !role.pinned } } })}
              >
                {t(role.pinned ? "teamBuilder.unpin" : "teamBuilder.pin")}
              </Button>
            )}
          </div>
        </>
      )}
      <label>
        {t("teamBuilder.alias")}
        <input value={alias} onChange={(e) => setAlias(e.target.value)} />
      </label>
      {!role?.builtin && (
        <div className="team-field">
          <span>{t("teamBuilder.connection")}</span>
          <Select label={t("teamBuilder.connection")} value={connection} onChange={connect}>
            <option value="">{t("teamBuilder.unbound")}</option>
            {team.choices.map((c) => (
              <option value={binding(c)} key={binding(c)}>
                {[
                  t(`dialogue.resource.via_${c.client}`, { defaultValue: c.client }),
                  c.model,
                  c.effort && t(`teamBuilder.${c.effort}`, { defaultValue: c.effort }),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </option>
            ))}
          </Select>
        </div>
      )}
      {!role?.builtin && (
        <Check checked={readSelected} onChange={allowRead}>
          {t("teamBuilder.read_selected")}
        </Check>
      )}
      {role && (
        <Button
          size="sm"
          variant="outline"
          onPress={() =>
            review({
              action: "local",
              data: {
                id,
                patch: {
                  alias: alias || null,
                  ...(role.builtin ? {} : { connection_id: connection || null, read_selected: readSelected }),
                },
              },
            })
          }
        >
          {t("teamBuilder.preview_local")}
        </Button>
      )}
      {!role?.builtin && !role?.temporary && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            review({
              action: temporary ? "temporary" : "role",
              data: {
                role: form,
                edit: !!role,
                local: {
                  alias: alias || null,
                  connection_id: connection || null,
                  read_selected: readSelected,
                },
              },
            });
          }}
        >
          <p className="muted">{t("teamBuilder.english")}</p>
          {texts.map((field) => (
            <label key={field}>
              {t(`teamBuilder.${field}`)}
              <textarea
                required
                readOnly={field === "id" && !!role}
                value={form[field]}
                onChange={(e) => setForm({ ...form, [field]: e.target.value })}
              />
            </label>
          ))}
          {(["tools", "sources"] as const).map((field) => (
            <fieldset key={field}>
              <legend>{t(`teamBuilder.${field}`)}</legend>
              {(field === "tools" ? ["open_sources"] : ["selection", "draft", "document"]).map((v) => (
                <Check
                  key={v}
                  look="chip"
                  checked={form[field].includes(v)}
                  onChange={(on) =>
                    setForm({
                      ...form,
                      [field]: on ? [...form[field], v] : form[field].filter((x) => x !== v),
                    })
                  }
                >
                  {t(`teamBuilder.${v}`)}
                </Check>
              ))}
            </fieldset>
          ))}
          {(["model", "effort"] as const).map((field) => (
            <div className="team-field" key={field}>
              <span>{t(`teamBuilder.${field}`)}</span>
              <Select
                label={t(`teamBuilder.${field}`)}
                value={form[field]}
                onChange={(value) => setForm({ ...form, [field]: value })}
              >
                {(field === "model"
                  ? [
                      ...new Set([
                        "inherit",
                        "economy",
                        "quality",
                        form.model,
                        ...team.choices.flatMap((c) => (c.model ? [c.model] : [])),
                      ]),
                    ]
                  : ["inherit", "low", "medium", "high"]
                ).map((v) => (
                  <option key={v} value={v}>
                    {t(`teamBuilder.${v}`, { defaultValue: v })}
                  </option>
                ))}
              </Select>
            </div>
          ))}
          {!role && (
            <Check checked={temporary} onChange={setTemporary}>
              {t("teamBuilder.temporary")}
            </Check>
          )}
          <div className="cat-finding__buttons">
            <Button size="sm" type="submit">
              {t("teamBuilder.preview")}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
