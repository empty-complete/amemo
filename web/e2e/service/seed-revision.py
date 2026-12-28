"""Two checks with independent findings in one talk, for the browser test. Only model I/O is simulated."""

import hashlib
import json
import os
from contextlib import contextmanager
from unittest.mock import patch

from amemo import crystals, db, records
from amemo.agents import accounts
from amemo.catalyst import dispatch, jobs, resources, tariffs
from amemo.catalyst.revision import snapshot
from amemo.ids import uuid7
from amemo.maintenance.attest import ModelEvidence


def models(_conn):
    return tuple(
        # an API key holds tariffs.TOKENS: the size of each request is checked by that bound before it is sent
        dispatch.Connection("fixture", "codex-api", model, cost=1, tokens=tariffs.TOKENS, calls=1)
        for model in tariffs.RATES
    )


def response(choice, keys, instruction, inputs, parents, attempt):
    src = inputs["sources"][0]
    value = {
        "claim": src["quote"],
        "kind": "attribution",
        "status": "needs_context",
        "alternative": "Earlier edition",
        "limitations": "One fragment",
        "action": "verify",
        "evidence": [src],
    }
    return (
        json.dumps({"findings": [value]}),
        ModelEvidence(
            choice.client, choice.model, choice.model, "observed", str(attempt), str(attempt), (choice.model,)
        ),
        60,
    )


def seed(conn, connect):
    principal = "person:e2e"
    (base,) = conn.execute("SELECT value FROM meta WHERE key='base_id'").fetchone()
    owner = base + "/" + principal
    registry = dispatch.default_registry()
    registry.complete = response
    prior = resources.settings(conn, owner)
    # the reports stand in the talk that asked for them
    thread = str(uuid7())
    conn.execute(
        "INSERT INTO agent_chat_thread (id, login, slot, title) VALUES (%s, %s, 'linker', 'Две проверки')",
        (thread, hashlib.sha256(f"agent:{principal}".encode()).hexdigest()),
    )
    ids, labels, reports = [], [], []
    try:
        resources.configure(
            conn,
            owner,
            registry,
            {"mode": "balanced", "roles": {}, "cost": 10000, "tokens": 100000, "calls": 100},
        )
        for title in ("Наблюдение ряби", "Оптика минералов"):
            label = title + " " + str(uuid7())
            cid = str(crystals.create(conn, label, agent=principal)["id"])
            ids.append(cid)
            labels.append(label)
            records.commit(
                conn,
                [
                    records.Item(
                        "atom",
                        {"kind": "note", "label": {"ru": label}, "body": {"ru": label}, "basis": "author"},
                    )
                ],
                agent=principal,
                crystal=cid,
            )
        for ordinal, mode in enumerate(("full", "incremental"), 1):
            offer = snapshot.preview(
                conn,
                registry,
                owner,
                {"mode": mode, "sources": [], "language": "ru", "scope": {"crystals": ids, "atoms": None}},
            )
            rid = offer["report"]
            context = {
                "report": rid,
                "message": "/deep_revision",
                "scope": offer["scope"],
                "sources": [],
                "confirm": True,
            }
            job = jobs.create(
                conn,
                registry,
                owner,
                {
                    "client_key": rid,
                    "thread": thread,
                    "intent": "deep_revision",
                    "context": context,
                    "limits": {},
                },
            )["id"]
            conn.execute(
                "INSERT INTO catalyst_turn_job (thread, job, ordinal) VALUES (%s, %s, %s)", (thread, job, ordinal)
            )
            for _ in range(offer["max_calls"] + 2):
                ticket = jobs.claim(conn, registry, owner, job, lambda: True)
                if not ticket:
                    break
                jobs.execute(connect, registry, ticket, lambda: True)
            state = jobs.inspect(conn, registry, owner, job)
            assert state["state"] == "completed", json.dumps(state, default=str, ensure_ascii=False)
            reports.append(rid)
        return dict(crystals=ids, labels=labels, reports=reports)
    finally:
        resources.configure(conn, owner, registry, prior)


if __name__ == "__main__":

    @contextmanager
    def connect():
        with db.connect(os.environ["AMEMO_DSN"]) as conn:
            yield conn

    with (
        connect() as conn,
        patch.object(tariffs, "candidates", models),
        patch.object(accounts, "for_attempt", return_value={}),
    ):
        print(json.dumps(seed(conn, connect)))
