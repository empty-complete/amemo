"""Mock fixtures for graph roles, computed by the real amemo.graph_roles (no hand-written numbers).

graph-roles-map.json — the «roles» project map: the nine atoms of the linking policy (A..F, L, O by the owner, X by a
model) with semantic links, a topic they are about and a see_also association. graph-roles.json — /graph/roles for
every scope over the records of the base map (no semantic links: seeds) plus those ten; graph-roles-bridges.json —
/graph/roles/bridge for every bridge of every scope. From the web directory, run python3 tools/make-roles-fixtures.py
and then node_modules/.bin/biome format --write src/mocks/fixtures/graph-roles*.json to match the checked-in fixtures."""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent.parent))
from amemo import graph_roles  # noqa: E402

FIX = HERE.parent / "src" / "mocks" / "fixtures"
RU = {"A": "Почему датчик врёт ночью", "B": "Конденсат на плате", "C": "Нагрев корпуса днём",
      "D": "Калибровка по эталону", "E": "Дрейф нуля", "F": "Поправка на температуру",
      "X": "Вывод агента: влажность и температура связаны", "L": "Фото платы", "O": "Отдельная мысль о питании"}
AUTHOR = {k: "owner" for k in RU} | {"X": "agent"}
TOPIC = "atm:0193b7c2-5e1a-7d40-9f2e-0000000000f0"


def ref(key: str) -> str:
    return f"atm:0193b7c2-5e1a-7d40-9f2e-0000000009{ord(key):02x}"


SEMANTIC = [("A", "B", "refines"), ("B", "C", "depends_on"), ("C", "A", "answers"), ("D", "E", "refines"),
            ("E", "F", "contradicts"), ("F", "D", "example_of"), ("C", "X", "depends_on"), ("X", "D", "answers"),
            ("L", "A", "refines")]


def roles_map() -> dict:
    nodes = [{"ref": TOPIC, "label": "Влажность на метеостанции", "kind_or_class": "topic", "family": "object",
              "status": "verified", "pending": False, "degree": len(RU), "author": "owner"}]
    degree = {k: 1 for k in RU}
    for a, b, _ in SEMANTIC:
        degree[a] += 1
        degree[b] += 1
    degree["C"] += 1
    degree["O"] += 1
    nodes += [{"ref": ref(k), "label": RU[k], "kind_or_class": "fact", "family": "work", "status": "verified",
               "pending": False, "degree": degree[k], "author": AUTHOR[k]} for k in RU]
    edges = [{"src": ref(k), "dst": TOPIC, "rel": "about", "confidence": None} for k in RU]
    edges += [{"src": ref(a), "dst": ref(b), "rel": rel, "confidence": None} for a, b, rel in SEMANTIC]
    edges.append({"src": ref("C"), "dst": ref("O"), "rel": "see_also", "confidence": None})
    return {"ref": None, "nodes": nodes, "edges": edges, "truncated": False, "total": len(nodes)}


def main() -> None:
    base = json.loads((FIX / "graph-base.json").read_text())
    labels = {n["ref"]: n["label"] for n in base["nodes"] if n["ref"].startswith("atm:")}
    authors = {n["ref"]: n.get("author") or "unknown" for n in base["nodes"]}
    labels |= {n["ref"]: n["label"] for n in roles_map()["nodes"]}
    authors |= {n["ref"]: n["author"] for n in roles_map()["nodes"]}
    pairs = [(ref(a), ref(b)) for a, b, _ in SEMANTIC]
    allowed = {"all": {"owner", "agent", "person", "unknown"}, "mine": {"owner"}, "ai": {"agent"}}
    out, bridges = {}, {}
    for scope, classes in allowed.items():
        nodes = [r for r in labels if authors[r] in classes]
        found = graph_roles.compute(nodes, pairs)
        found["nodes"] = [{**n, "label": labels[n["ref"]]} for n in found["nodes"]]
        out[scope] = {"scope": scope, **found}
        for bridge in found["bridges"]:
            detail = graph_roles.bridge_detail(nodes, pairs, ref=bridge["ref"], snapshot=found["snapshot"])
            named = {detail["ref"]} | {a for g in detail["groups"] for a in g["atoms"]}
            bridges[f"{scope} {bridge['ref']}"] = {"scope": scope, **detail,
                                                   "labels": {r: labels[r] for r in sorted(named)}}
    for name, value in [("graph-roles-map", roles_map()), ("graph-roles", out), ("graph-roles-bridges", bridges)]:
        (FIX / f"{name}.json").write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
