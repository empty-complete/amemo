"""Роли атомов в смысловой проекции (правила graph-roles/1). Чистые функции: без базы и ввода-вывода.

Вход — ref узлов и неориентированные пары соседей (любые итерируемые, читаются один раз). compute даёт сводку снимка:
число разных соседей и стадия роста, циклические блоки (двусвязные блоки 2-ядра минимум из трёх атомов), тесные ядра
(3-ядро внутри циклического блока) и все переходы между группами (атом, после удаления которого минимум две части
содержат цикл) со счётчиками частей — за один проход по дереву блоков и точек сочленения, O(атомы + пары).
Свидетели (атомы каждой циклической части, цикл, кратчайший путь) раскрывает bridge_detail для одного выбранного
перехода на тех же узлах, парах и снимке. Все обходы — по отсортированным ref, поэтому результат не зависит от
порядка входа. Рекурсии нет: цепь в тысячи узлов допустима."""

from __future__ import annotations

import hashlib
import json
from collections import deque

RULES = "graph-roles/1"
SEMANTIC_RELS = ("answers", "contradicts", "depends_on", "example_of", "refines")
BLOCK_CRITERION = "biconnected block of the 2-core with at least 3 atoms"
CORE_CRITERION = "atoms with at least 3 distinct neighbours inside one cyclic block"
BRIDGE_CRITERION = "removing the atom leaves at least two parts that each contain a cycle"


class SnapshotMismatch(ValueError):
    """Подробности запрошены для другого снимка: узлы или пары области изменились после сводки."""


def stage(neighbours: int) -> str:
    return "tree" if neighbours >= 3 else "sprout" if neighbours >= 1 else "seed"


def adjacency(nodes, pairs) -> dict[str, set[str]]:
    """Соседи каждого узла; пара с концом вне nodes и петля отбрасываются (так скрытый атом не попадает в расчёт)."""
    adj = {node: set() for node in nodes}
    for a, b in pairs:
        if a != b and a in adj and b in adj:
            adj[a].add(b)
            adj[b].add(a)
    return adj


def unique_pairs(adj) -> list[tuple[str, str]]:
    return sorted({(a, b) for a in adj for b in adj[a] if a < b})


def k_core(adj, k: int, within=None) -> set[str]:
    """Последовательно убрать узлы, у которых меньше k оставшихся соседей внутри within (по умолчанию — все узлы)."""
    alive = set(adj if within is None else within)
    degree = {v: len(adj[v] & alive) for v in alive}
    queue = deque(sorted(v for v in alive if degree[v] < k))
    while queue:
        v = queue.popleft()
        if v not in alive:
            continue
        alive.discard(v)
        for w in sorted(adj[v] & alive):
            degree[w] -= 1
            if degree[w] == k - 1:
                queue.append(w)
    return alive


def components(adj, within: set[str]) -> list[list[str]]:
    seen: set[str] = set()
    out = []
    for start in sorted(within):
        if start in seen:
            continue
        seen.add(start)
        part, queue = [], deque([start])
        while queue:
            v = queue.popleft()
            part.append(v)
            for w in sorted(adj[v] & within):
                if w not in seen:
                    seen.add(w)
                    queue.append(w)
        out.append(sorted(part))
    return out


def biconnected_blocks(adj, within: set[str]) -> list[list[str]]:
    """Двусвязные блоки (Тарьян, стек рёбер, итеративно) подграфа на within; мост — блок из двух узлов."""
    return [sorted({v for edge in edges for v in edge}) for edges in block_edges(adj, within)]


def block_edges(adj, within: set[str]) -> list[list[tuple[str, str]]]:
    """Рёбра каждого двусвязного блока: каждое ребро подграфа ровно в одном блоке."""
    disc: dict[str, int] = {}
    low: dict[str, int] = {}
    blocks = []
    clock = 0
    for root in sorted(within):
        if root in disc:
            continue
        disc[root] = low[root] = clock
        clock += 1
        stack = [(root, None, iter(sorted(adj[root] & within)))]
        edges: list[tuple[str, str]] = []
        while stack:
            v, parent, rest = stack[-1]
            advanced = False
            for w in rest:
                if w == parent:
                    continue
                if w not in disc:
                    edges.append((v, w))
                    disc[w] = low[w] = clock
                    clock += 1
                    stack.append((w, v, iter(sorted(adj[w] & within))))
                    advanced = True
                    break
                if disc[w] < disc[v]:
                    edges.append((v, w))
                    low[v] = min(low[v], disc[w])
            if advanced:
                continue
            stack.pop()
            if parent is not None:
                low[parent] = min(low[parent], low[v])
                if low[v] >= disc[parent]:
                    block: list[tuple[str, str]] = []
                    while True:
                        block.append(edges.pop())
                        if block[-1] == (parent, v):
                            break
                    blocks.append(block)
    return blocks


def edges_within(adj, part: set[str]) -> int:
    return sum(len(adj[v] & part) for v in part) // 2


def find_cycle(adj, part: set[str]) -> list[str]:
    """Один цикл связной части: дерево BFS от наименьшего ref и первое не древесное ребро в порядке обхода."""
    root = min(part)
    parent: dict[str, str | None] = {root: None}
    depth = {root: 0}
    order, queue = [root], deque([root])
    while queue:
        v = queue.popleft()
        for w in sorted(adj[v] & part):
            if w not in parent:
                parent[w], depth[w] = v, depth[v] + 1
                order.append(w)
                queue.append(w)
    for u in order:
        for w in sorted(adj[u] & part):
            if u < w and parent[u] != w and parent[w] != u:
                a, b, left, right = u, w, [u], [w]
                while a != b:
                    if depth[a] >= depth[b]:
                        a = parent[a]
                        left.append(a)
                    else:
                        b = parent[b]
                        right.append(b)
                return left + right[-2::-1]
    return []


def shortest_path(adj, start: str, targets: set[str], within: set[str]) -> list[str]:
    parent: dict[str, str | None] = {start: None}
    queue = deque([start])
    while queue:
        v = queue.popleft()
        if v in targets:
            path = []
            while v is not None:
                path.append(v)
                v = parent[v]
            return path[::-1]
        for w in sorted(adj[v] & within):
            if w not in parent:
                parent[w] = v
                queue.append(w)
    return []


def bridges(adj) -> list[dict]:
    """Все переходы за один проход по дереву блоков и точек сочленения (без удаления атомов по одному).

    Удаление атома v оставляет по части на каждый блок B, содержащий v: B − v и всё, что висит на B дальше от v.
    Часть содержит цикл, если B − v сам с циклом (B − v связен, значит цикл есть ⇔ рёбер ≥ атомов) или дальше от v есть блок
    минимум из трёх атомов (двусвязный блок из трёх атомов всегда содержит цикл, а v в нём нет)."""
    blocks = block_edges(adj, set(adj))
    size, edges, cyclic, local = [], [], [], []
    vertex_blocks: dict[str, list[int]] = {}
    for number, block in enumerate(blocks):
        degree: dict[str, int] = {}
        for a, b in block:
            degree[a] = degree.get(a, 0) + 1
            degree[b] = degree.get(b, 0) + 1
        for v in degree:
            vertex_blocks.setdefault(v, []).append(number)
        size.append(len(degree))
        edges.append(len(block))
        cyclic.append(1 if len(degree) >= 3 else 0)
        local.append(degree)
    cut = {v for v, owners in vertex_blocks.items() if len(owners) >= 2}
    # дерево блоков и точек сочленения: узел ("b", номер) или ("v", ref); below — циклические блоки в поддереве
    parent: dict[tuple, tuple | None] = {}
    below: dict[tuple, int] = {}
    total: dict[tuple, int] = {}  # корень компоненты → циклических блоков в ней
    root_of: dict[tuple, tuple] = {}
    for start in range(len(blocks)):
        root = ("b", start)
        if root in parent:
            continue
        parent[root] = None
        order, todo = [], [root]
        while todo:
            node = todo.pop()
            order.append(node)
            root_of[node] = root
            kind, key = node
            if kind == "b":
                nexts = [("v", v) for v in local[key] if v in cut]
            else:
                nexts = [("b", number) for number in vertex_blocks[key]]
            for nxt in nexts:
                if nxt not in parent:
                    parent[nxt] = node
                    todo.append(nxt)
        for node in reversed(order):
            below[node] = below.get(node, 0) + (cyclic[node[1]] if node[0] == "b" else 0)
            if parent[node] is not None:
                below[parent[node]] = below.get(parent[node], 0) + below[node]
        total[root] = below[root]
    found = []
    for v in sorted(cut):
        node = ("v", v)
        groups = 0
        for number in vertex_blocks[v]:
            block = ("b", number)
            if parent[block] == node:
                further = below[block] - cyclic[number]
            else:
                further = total[root_of[node]] - below[node] - cyclic[number]
            if further > 0 or edges[number] - local[number][v] >= size[number] - 1:
                groups += 1
        if groups >= 2:
            found.append(
                {
                    "ref": v,
                    "parts_after_removal": len(vertex_blocks[v]),
                    "cyclic_groups": groups,
                    "criterion": BRIDGE_CRITERION,
                }
            )
    return found


def _projection(nodes, accepted_pairs, unreviewed_pairs):
    """Узлы, соседи, пары и снимок области. Входы читаются ровно один раз, поэтому годятся итераторы."""
    nodes = sorted(set(nodes))
    accepted_pairs, unreviewed_pairs = list(accepted_pairs), list(unreviewed_pairs)
    adj = adjacency(nodes, accepted_pairs)
    wider = adjacency(nodes, [*accepted_pairs, *unreviewed_pairs])
    pairs = unique_pairs(adj)
    accepted = set(pairs)
    extra = [pair for pair in unique_pairs(wider) if pair not in accepted]
    digest = hashlib.sha256(
        json.dumps(
            {"rules": RULES, "nodes": nodes, "pairs": pairs, "unreviewed": extra}, separators=(",", ":")
        ).encode()
    ).hexdigest()
    return nodes, adj, wider, pairs, extra, f"sha256:{digest}"


def compute(nodes, accepted_pairs, unreviewed_pairs=()) -> dict:
    """Сводка снимка по правилам graph-roles/1. accepted_pairs — ручные и принятые смысловые пары;
    unreviewed_pairs — пары прежних машинных рёбер с неизвестной проверкой: учитываются отдельно и не меняют
    соседей, ядра и переходы. Переходы перечислены все, но без свидетелей: их даёт bridge_detail."""
    nodes, adj, wider, pairs, extra, snapshot = _projection(nodes, accepted_pairs, unreviewed_pairs)
    core = k_core(adj, 2)
    blocks = sorted((b for b in biconnected_blocks(adj, core) if len(b) >= 3), key=lambda b: (-len(b), b))
    cyclic, tight = [], []
    for number, block in enumerate(blocks, 1):
        members = set(block)
        cyclic.append(
            {
                "id": f"block:{number}",
                "atoms": block,
                "size": len(block),
                "pairs": edges_within(adj, members),
                "criterion": BLOCK_CRITERION,
            }
        )
        for part in components(adj, k_core(adj, 3, within=members)):
            tight.append({"block": f"block:{number}", "atoms": part, "size": len(part), "criterion": CORE_CRITERION})
    tight.sort(key=lambda item: (-item["size"], item["atoms"]))
    return {
        "rules": RULES,
        "snapshot": snapshot,
        "rels": list(SEMANTIC_RELS),
        "totals": {
            "atoms": len(nodes),
            "pairs": len(pairs),
            "isolated": sum(1 for v in nodes if not adj[v]),
            "two_core_atoms": len(core),
            "tight_core_atoms": len({v for item in tight for v in item["atoms"]}),
            "unreviewed_pairs": len(extra),
        },
        "nodes": [
            {
                "ref": v,
                "neighbours": len(adj[v]),
                "stage": stage(len(adj[v])),
                "unreviewed_neighbours": len(wider[v] - adj[v]),
            }
            for v in nodes
        ],
        "cyclic_blocks": cyclic,
        "tight_cores": tight,
        "bridges": bridges(adj),
    }


def bridge_detail(nodes, accepted_pairs, unreviewed_pairs=(), *, ref: str, snapshot: str | None = None) -> dict | None:
    """Свидетели одного перехода на тех же входах, что и compute: удаление ref проверяется напрямую, для каждой
    циклической части — её атомы, один цикл и лексикографически меньший из кратчайших путей от ref до цикла.
    None — ref не в области или не переход. SnapshotMismatch — снимок входов не равен snapshot из сводки."""
    nodes, adj, _, _, _, current = _projection(nodes, accepted_pairs, unreviewed_pairs)
    if snapshot is not None and snapshot != current:
        raise SnapshotMismatch(f"snapshot {snapshot} is stale, current {current}")
    if ref not in adj or len(adj[ref]) < 2:
        return None
    home, queue = {ref}, deque([ref])
    while queue:
        for w in adj[queue.popleft()]:
            if w not in home:
                home.add(w)
                queue.append(w)
    parts = [set(part) for part in components(adj, home - {ref})]
    cyclic = [part for part in parts if edges_within(adj, part) >= len(part)]
    if len(cyclic) < 2:
        return None
    groups = []
    for part in cyclic:
        cycle = find_cycle(adj, part)
        groups.append(
            {"atoms": sorted(part), "cycle": cycle, "path": shortest_path(adj, ref, set(cycle), part | {ref})}
        )
    return {
        "rules": RULES,
        "snapshot": current,
        "ref": ref,
        "parts_after_removal": len(parts),
        "groups": groups,
        "criterion": BRIDGE_CRITERION,
    }
