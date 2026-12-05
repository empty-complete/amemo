import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { api, data } from "../../api/client";
import { errorText } from "../../api/errors";
import { type Agent, type Connections, clientName, profileOf, useConnections } from "./api";
import "./chat.css";

function Slot({
  agent,
  connections,
  onSaved,
}: {
  agent: Agent;
  connections: Connections;
  onSaved: (v: Connections) => void;
}) {
  const { t } = useTranslation();
  const initial =
    connections.clients.find((c) => c.client === agent.client && (agent.connected || c.available)) ??
    connections.clients.find((c) => c.available) ??
    connections.clients[0];
  const [client, setClient] = useState(initial?.client ?? "codex");
  const [model, setModel] = useState(agent.connected ? agent.model : (initial?.model ?? ""));
  const [process, setProcess] = useState(connections.enabled || !connections.agents.some((a) => a.connected));
  const choice = connections.clients.find((c) => c.client === client);
  const change = useMutation({
    mutationFn: async (remove: boolean) =>
      data(
        await api.PUT("/chat/agents", {
          body: {
            slot: agent.slot,
            profile: remove ? null : `${client}:${model.trim()}`,
            ...(!remove && agent.slot === "linker" ? { process_new: process } : {}),
          },
        }),
      ),
    onSuccess: onSaved,
  });
  const locked = agent.source === "env";
  return (
    <fieldset className="chat-slot" disabled={locked || change.isPending}>
      <legend>{t(`chat.${agent.slot}`)}</legend>
      {agent.slot === "reviewer" && <p className="muted">{t("chat.reviewerHelp")}</p>}
      {agent.source === "default" && agent.slot === "linker" && (
        <small className="muted">{t("chat.defaultHelp", { profile: profileOf(agent) })}</small>
      )}
      <label>
        {t("chat.client")}
        <select
          className="fld"
          value={client}
          onChange={(e) => {
            setClient(e.target.value);
            setModel(connections.clients.find((c) => c.client === e.target.value)?.model ?? "");
          }}
        >
          {connections.clients.map((c) => (
            <option value={c.client} key={c.client}>
              {clientName(c.client)}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t("chat.model")}
        <input
          className="fld"
          value={model}
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => setModel(e.target.value)}
        />
      </label>
      {!choice?.available && (
        <small className="muted">
          {choice?.reason === "auth_required"
            ? t("chat.apiKeyRequired")
            : choice?.reason === "executor_incompatible"
              ? t("chat.clientUpdate")
              : t("chat.missing", { client: clientName(client) })}
        </small>
      )}
      {client === "codex-api" && choice?.available && <small className="muted">{t("chat.apiBilling")}</small>}
      {agent.slot === "reviewer" && choice?.observable === false && (
        <small className="muted">{t("chat.unattestedClient")}</small>
      )}
      {locked && <small className="muted">{t("chat.managed")}</small>}
      {agent.slot === "linker" && (
        <label className="chat-check">
          <input type="checkbox" checked={process} onChange={(e) => setProcess(e.target.checked)} />
          {t("chat.process")}
        </label>
      )}
      <div className="chat-actions">
        <button
          type="button"
          className="pillbtn"
          disabled={
            !model.trim() ||
            !choice?.available ||
            (agent.connected &&
              profileOf(agent) === `${client}:${model.trim()}` &&
              (agent.slot !== "linker" || process === connections.enabled))
          }
          onClick={() => change.mutate(false)}
        >
          {t(agent.connected ? "chat.save" : "chat.connect")}
        </button>
        {agent.connected && (
          <button type="button" className="chat-link" onClick={() => change.mutate(true)}>
            {t("chat.disconnect")}
          </button>
        )}
      </div>
      {change.error && <p role="alert">{errorText(change.error, t("chat.offline"))}</p>}
    </fieldset>
  );
}

export function AgentSettings() {
  const { t } = useTranslation();
  const { query, owner, key, session } = useConnections();
  const qc = useQueryClient();
  if (session.isPending) return <p role="status">{t("chat.loading")}</p>;
  if (!owner) return <p className="muted">{t("chat.owner")}</p>;
  if (!query.data)
    return <p role="status">{query.error ? errorText(query.error, t("chat.offline")) : t("chat.loading")}</p>;
  return (
    <div className="chat-settings">
      {query.data.agents.map((a) => {
        const slot = (
          <Slot
            key={`${a.slot}/${profileOf(a)}/${a.connected}/${query.data.enabled}`}
            agent={a}
            connections={query.data}
            onSaved={(v) => {
              qc.setQueryData(key, v);
              void qc.invalidateQueries({ queryKey: key });
              void qc.invalidateQueries({ queryKey: ["maintenance"] });
            }}
          />
        );
        return a.slot === "reviewer" ? (
          <details key={a.slot} className="keeper-reviewer" open={a.connected || undefined}>
            <summary>{t("chat.reviewerOptions")}</summary>
            {slot}
          </details>
        ) : (
          slot
        );
      })}
    </div>
  );
}
