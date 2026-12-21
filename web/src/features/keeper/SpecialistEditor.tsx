import { useState } from "react";
import { useTranslation } from "react-i18next";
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
    <section>
      <label>
        {t("teamBuilder.specialist")}{" "}
        <select value={id} onChange={(e) => load(e.target.value)}>
          <option value="">{t("teamBuilder.blank")}</option>
          {team.roles.map((r) => (
            <option key={r.id} value={r.id}>
              {r.alias || (r.builtin ? t(`teamBuilder.role_${r.id}`) : r.name)} · {r.id}
              {r.archived ? " · " + t("teamBuilder.archived") : ""}
            </option>
          ))}
        </select>
      </label>
      {role && (
        <>
          <p>
            {role.purpose}
            {!role.available && " · " + t("teamBuilder.unavailable")}
          </p>
          {role.archive_suggested && <p>{t("teamBuilder.suggestion")}</p>}
          <button type="button" onClick={() => load(role.id, true)}>
            {t("teamBuilder.template")}
          </button>
          {role.id !== "catalyst" && !role.temporary && (
            <button
              type="button"
              disabled={role.running}
              onClick={() => review({ action: "local", data: { id, patch: { archived: !role.archived } } })}
            >
              {t(role.archived ? "teamBuilder.reactivate" : "teamBuilder.archive")}
            </button>
          )}
          {!role.temporary && (
            <button
              type="button"
              onClick={() => review({ action: "local", data: { id, patch: { pinned: !role.pinned } } })}
            >
              {t(role.pinned ? "teamBuilder.unpin" : "teamBuilder.pin")}
            </button>
          )}
        </>
      )}
      <label>
        {t("teamBuilder.alias")} <input value={alias} onChange={(e) => setAlias(e.target.value)} />
      </label>
      {!role?.builtin && (
        <label>
          {t("teamBuilder.connection")}{" "}
          <select value={connection} onChange={(e) => connect(e.target.value)}>
            <option value="">{t("teamBuilder.unbound")}</option>
            {team.choices.map((c) => (
              <option value={binding(c)} key={binding(c)}>
                {[c.client, c.model, c.effort].filter(Boolean).join(" · ")}
              </option>
            ))}
          </select>
        </label>
      )}
      {!role?.builtin && (
        <label>
          <input type="checkbox" checked={readSelected} onChange={(e) => allowRead(e.target.checked)} />
          {t("teamBuilder.read_selected")}
        </label>
      )}
      {role && (
        <button
          type="button"
          onClick={() =>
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
        </button>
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
          <p>{t("teamBuilder.english")}</p>
          {texts.map((field) => (
            <label key={field}>
              {t(`teamBuilder.${field}`)}{" "}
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
                <label key={v}>
                  <input
                    type="checkbox"
                    checked={form[field].includes(v)}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        [field]: e.target.checked ? [...form[field], v] : form[field].filter((x) => x !== v),
                      })
                    }
                  />
                  {t(`teamBuilder.${v}`)}
                </label>
              ))}
            </fieldset>
          ))}
          {(["model", "effort"] as const).map((field) => (
            <label key={field}>
              {t(`teamBuilder.${field}`)}{" "}
              <select value={form[field]} onChange={(e) => setForm({ ...form, [field]: e.target.value })}>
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
              </select>
            </label>
          ))}
          {!role && (
            <label>
              <input type="checkbox" checked={temporary} onChange={(e) => setTemporary(e.target.checked)} />
              {t("teamBuilder.temporary")}
            </label>
          )}
          <button type="submit">{t("teamBuilder.preview")}</button>
        </form>
      )}
    </section>
  );
}
