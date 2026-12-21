import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { EditorProps } from "./teamTypes";

export function TeamHistory({ team, review }: EditorProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState("local");
  const [url, setUrl] = useState("");
  const [pin, setPin] = useState({ commit: "", path: "role.json", sha256: "" });
  return (
    <section>
      <label>
        {t("teamBuilder.repository")}{" "}
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          {["local", "import", "private", "public", "package"].map((v) => (
            <option key={v} value={v}>
              {t(`teamBuilder.${v}`)}
            </option>
          ))}
        </select>
      </label>
      {mode !== "local" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            review(
              mode === "package"
                ? { action: "package", data: { pin: { url, ...pin } } }
                : mode === "import"
                  ? { action: "import", data: { url } }
                  : {
                      action: "publish",
                      data: { url, visibility: mode === "public" ? "public" : "private" },
                    },
            );
          }}
        >
          <label>
            GitHub URL{" "}
            <input
              required
              type="url"
              value={url}
              placeholder="https://github.com/owner/repository"
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          {mode === "package" &&
            (["commit", "path", "sha256"] as const).map((field) => (
              <label key={field}>
                {t(`teamBuilder.${field}`)}{" "}
                <input
                  required
                  value={pin[field]}
                  onChange={(e) => setPin({ ...pin, [field]: e.target.value })}
                />
              </label>
            ))}
          <button type="submit">{t("teamBuilder.remote_preview")}</button>
        </form>
      )}
      <details>
        <summary>{t("teamBuilder.history")}</summary>
        <button type="button" onClick={() => review({ action: "reset", data: {} })}>
          {t("teamBuilder.reset")}
        </button>
        <ul>
          {team.history.map((h) => (
            <li key={h.commit}>
              {h.summary} · {h.commit.slice(0, 10)}{" "}
              <button type="button" onClick={() => review({ action: "restore", data: { commit: h.commit } })}>
                {t("teamBuilder.restore")}
              </button>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
