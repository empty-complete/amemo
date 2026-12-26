"""graph_roles: детерминированные метрики смысловой проекции (правила graph-roles/1) — оракул из правил связывания."""

import random

import pytest

from amemo import graph_roles

NINE = ["A", "B", "C", "D", "E", "F", "X", "L", "O"]
NINE_PAIRS = [
    ("A", "B"),
    ("B", "C"),
    ("C", "A"),
    ("D", "E"),
    ("E", "F"),
    ("F", "D"),
    ("C", "X"),
    ("X", "D"),
    ("A", "L"),
]


def by_ref(result):
    return {node["ref"]: node for node in result["nodes"]}


def neighbours(result, order):
    nodes = by_ref(result)
    return [nodes[ref]["neighbours"] for ref in order]


def test_nine_atoms_all_scope():
    # второе отношение A–B и обратное направление дают ту же пару
    result = graph_roles.compute(NINE, [*NINE_PAIRS, ("B", "A")])
    assert result["rules"] == "graph-roles/1"
    assert result["totals"] == {
        "atoms": 9,
        "pairs": 9,
        "isolated": 1,
        "two_core_atoms": 7,
        "tight_core_atoms": 0,
        "unreviewed_pairs": 0,
    }
    assert neighbours(result, NINE) == [3, 2, 3, 3, 2, 2, 2, 1, 0]
    assert [by_ref(result)[r]["stage"] for r in ("A", "B", "O")] == ["tree", "sprout", "seed"]
    assert [b["atoms"] for b in result["cyclic_blocks"]] == [["A", "B", "C"], ["D", "E", "F"]]
    assert [b["id"] for b in result["cyclic_blocks"]] == ["block:1", "block:2"]
    assert result["cyclic_blocks"][0]["pairs"] == 3
    assert result["tight_cores"] == []
    assert result["bridges"] == [
        {"ref": "X", "parts_after_removal": 2, "cyclic_groups": 2, "criterion": graph_roles.BRIDGE_CRITERION}
    ]
    bridge = graph_roles.bridge_detail(NINE, [*NINE_PAIRS, ("B", "A")], ref="X", snapshot=result["snapshot"])
    assert (bridge["rules"], bridge["snapshot"], bridge["ref"]) == ("graph-roles/1", result["snapshot"], "X")
    assert bridge["parts_after_removal"] == 2 and bridge["criterion"] == graph_roles.BRIDGE_CRITERION
    assert bridge["groups"] == [
        {"atoms": ["A", "B", "C", "L"], "cycle": ["B", "A", "C"], "path": ["X", "C"]},
        {"atoms": ["D", "E", "F"], "cycle": ["E", "D", "F"], "path": ["X", "D"]},
    ]


def test_mine_scope_drops_the_ai_atom_and_its_pairs():
    mine = [ref for ref in NINE if ref != "X"]
    result = graph_roles.compute(mine, NINE_PAIRS)  # пары с X отбрасываются: конца нет среди узлов
    assert result["totals"]["atoms"] == 8 and result["totals"]["pairs"] == 7
    assert neighbours(result, ["A", "C", "D", "L", "O"]) == [3, 2, 2, 1, 0]
    assert result["bridges"] == []
    assert "X" not in repr(result)  # скрытый атом не просачивается ни в одно поле


def test_adding_g_makes_a_tight_core_and_c_a_second_bridge():
    pairs = [*NINE_PAIRS, ("G", "A"), ("G", "B"), ("G", "C")]
    result = graph_roles.compute([*NINE, "G"], pairs)
    assert result["totals"]["pairs"] == 12
    assert [b["atoms"] for b in result["cyclic_blocks"]] == [["A", "B", "C", "G"], ["D", "E", "F"]]
    assert result["tight_cores"] == [
        {"block": "block:1", "atoms": ["A", "B", "C", "G"], "size": 4, "criterion": graph_roles.CORE_CRITERION}
    ]
    assert result["totals"]["tight_core_atoms"] == 4 and result["totals"]["two_core_atoms"] == 8
    assert [b["ref"] for b in result["bridges"]] == ["C", "X"]
    assert [b["cyclic_groups"] for b in result["bridges"]] == [2, 2]
    c = graph_roles.bridge_detail([*NINE, "G"], pairs, ref="C")
    assert c["groups"] == [
        {"atoms": ["A", "B", "G", "L"], "cycle": ["B", "A", "G"], "path": ["C", "A"]},
        {"atoms": ["D", "E", "F", "X"], "cycle": ["E", "D", "F"], "path": ["C", "X", "D"]},
    ]


def test_bypass_b_e_leaves_no_bridge():
    result = graph_roles.compute(NINE, [*NINE_PAIRS, ("B", "E")])
    assert result["totals"]["pairs"] == 10
    assert by_ref(result)["X"]["neighbours"] == 2
    assert [b["atoms"] for b in result["cyclic_blocks"]] == [["A", "B", "C", "D", "E", "F", "X"]]
    assert result["bridges"] == []


def test_unknown_review_pairs_are_counted_apart():
    result = graph_roles.compute(NINE, NINE_PAIRS, unreviewed_pairs=[("O", "A"), ("A", "B")])
    assert result["totals"]["pairs"] == 9 and result["totals"]["unreviewed_pairs"] == 1  # A–B уже принята
    nodes = by_ref(result)
    assert (nodes["O"]["neighbours"], nodes["O"]["unreviewed_neighbours"]) == (0, 1)
    assert (nodes["A"]["neighbours"], nodes["A"]["unreviewed_neighbours"]) == (3, 1)
    assert [b["ref"] for b in result["bridges"]] == ["X"]


def test_k4():
    k4 = [("a", "b"), ("a", "c"), ("a", "d"), ("b", "c"), ("b", "d"), ("c", "d")]
    result = graph_roles.compute("abcd", k4)
    assert result["totals"]["pairs"] == 6 and neighbours(result, "abcd") == [3, 3, 3, 3]
    assert [b["atoms"] for b in result["cyclic_blocks"]] == [["a", "b", "c", "d"]]
    assert [c["atoms"] for c in result["tight_cores"]] == [["a", "b", "c", "d"]]
    assert result["bridges"] == []


def test_ring_of_twelve_is_one_cyclic_group():
    ring = [f"r{i:02}" for i in range(12)]
    result = graph_roles.compute(ring, [(ring[i], ring[(i + 1) % 12]) for i in range(12)])
    assert result["totals"]["pairs"] == 12 and result["totals"]["two_core_atoms"] == 12
    assert result["totals"]["tight_core_atoms"] == 0  # 2-ядро не тесное ядро
    assert [b["size"] for b in result["cyclic_blocks"]] == [12]
    assert result["tight_cores"] == [] and result["bridges"] == []


def test_fan_is_size_not_a_core():
    leaves = [f"l{i}" for i in range(5)]
    result = graph_roles.compute(["hub", *leaves], [("hub", leaf) for leaf in leaves])
    assert by_ref(result)["hub"]["neighbours"] == 5 and by_ref(result)["hub"]["stage"] == "tree"
    assert result["totals"]["two_core_atoms"] == 0 and result["cyclic_blocks"] == [] and result["bridges"] == []


def test_empty_base():
    result = graph_roles.compute([], [])
    assert result["totals"] == {
        "atoms": 0,
        "pairs": 0,
        "isolated": 0,
        "two_core_atoms": 0,
        "tight_core_atoms": 0,
        "unreviewed_pairs": 0,
    }
    assert result["nodes"] == [] and result["cyclic_blocks"] == [] and result["bridges"] == []
    assert result["snapshot"].startswith("sha256:")


def test_large_chain_needs_no_recursion():
    chain = [f"n{i:05}" for i in range(5000)]
    result = graph_roles.compute(chain, list(zip(chain, chain[1:])))
    assert result["totals"]["pairs"] == 4999 and result["totals"]["two_core_atoms"] == 0
    assert result["bridges"] == []


def test_bowtie_has_no_bridge_and_dumbbell_path_has_two():
    bowtie = graph_roles.compute("vabcd", [("v", "a"), ("a", "b"), ("b", "v"), ("v", "c"), ("c", "d"), ("d", "v")])
    assert len(bowtie["cyclic_blocks"]) == 2 and bowtie["bridges"] == []
    dumbbell = graph_roles.compute(
        ["a", "b", "c", "p1", "p2", "d", "e", "f"],
        [
            ("a", "b"),
            ("b", "c"),
            ("c", "a"),
            ("c", "p1"),
            ("p1", "p2"),
            ("p2", "d"),
            ("d", "e"),
            ("e", "f"),
            ("f", "d"),
        ],
    )
    assert [b["ref"] for b in dumbbell["bridges"]] == ["p1", "p2"]


def test_witnesses_are_real_edges_and_removal_is_checked():
    pairs = [*NINE_PAIRS, ("G", "A"), ("G", "B"), ("G", "C")]
    result = graph_roles.compute([*NINE, "G"], pairs)
    edges = {frozenset(p) for p in pairs}
    for summary in result["bridges"]:
        bridge = graph_roles.bridge_detail([*NINE, "G"], pairs, ref=summary["ref"], snapshot=result["snapshot"])
        assert len(bridge["groups"]) == summary["cyclic_groups"]
        for group in bridge["groups"]:
            cycle, path = group["cycle"], group["path"]
            assert len(cycle) >= 3 and all(frozenset((cycle[i], cycle[i - 1])) in edges for i in range(len(cycle)))
            assert path[0] == bridge["ref"] and path[-1] in cycle
            assert all(frozenset(step) in edges for step in zip(path, path[1:]))
            assert set(cycle) <= set(group["atoms"]) and bridge["ref"] not in group["atoms"]


@pytest.mark.parametrize("seed", [1, 2, 3])
def test_order_of_input_does_not_change_the_result(seed):
    pairs = [*NINE_PAIRS, ("G", "A"), ("G", "B"), ("G", "C")]
    nodes = [*NINE, "G"]
    shuffled_nodes, shuffled_pairs = nodes[:], [tuple(reversed(p)) if i % 2 else p for i, p in enumerate(pairs)]
    random.Random(seed).shuffle(shuffled_nodes)
    random.Random(seed).shuffle(shuffled_pairs)
    assert graph_roles.compute(shuffled_nodes, shuffled_pairs) == graph_roles.compute(nodes, pairs)


# --- независимый оракул: определения правил напрямую, перебором, без кода модуля ---


def oracle_adjacency(nodes, pairs):
    adj = {v: set() for v in nodes}
    for a, b in pairs:
        if a != b and a in adj and b in adj:
            adj[a].add(b)
            adj[b].add(a)
    return adj


def oracle_peel(adj, members, k):
    alive = set(members)
    while True:
        weak = {v for v in alive if len(adj[v] & alive) < k}
        if not weak:
            return alive
        alive -= weak


def oracle_parts(adj, members):
    left, parts = set(members), []
    while left:
        part, todo = set(), [min(left)]
        while todo:
            v = todo.pop()
            if v not in part:
                part.add(v)
                todo.extend(adj[v] & members)
        left -= part
        parts.append(part)
    return parts


def oracle_edges(adj, part):
    return sum(len(adj[v] & part) for v in part) // 2


def oracle_connected(adj, members, xs, ys):
    return any(ys & part for part in oracle_parts(adj, members) if xs & part)


def oracle_blocks(adj, members):
    """Рёбра e и f в одном двусвязном блоке ⇔ ни одна вершина v не разделяет их концы (кроме самой v) в G − v."""
    edges = sorted({tuple(sorted((a, b))) for a in members for b in adj[a] & members})
    group = list(range(len(edges)))

    def find(i):
        while group[i] != i:
            i = group[i]
        return i

    for i, e in enumerate(edges):
        for j in range(i + 1, len(edges)):
            f = edges[j]
            if not oracle_connected(adj, members, set(e), set(f)):
                continue
            if all(oracle_connected(adj, members - {v}, set(e) - {v}, set(f) - {v}) for v in members):
                group[find(j)] = find(i)
    blocks = {}
    for i, e in enumerate(edges):
        blocks.setdefault(find(i), set()).update(e)
    return sorted((sorted(b) for b in blocks.values() if len(b) >= 3), key=lambda b: (-len(b), b))


def oracle_bridges(adj):
    found = {}
    for v in adj:
        home = next(p for p in oracle_parts(adj, set(adj)) if v in p)
        parts = oracle_parts(adj, home - {v})
        cyclic = [p for p in parts if oracle_edges(adj, p) >= len(p)]
        if len(cyclic) >= 2:
            found[v] = (len(parts), sorted(sorted(p) for p in cyclic))
    return found


def oracle_shortest_paths(adj, start, targets, within):
    """Все кратчайшие пути от start до ближайшего узла targets внутри within — перебором слоёв."""
    paths, frontier = [], [[start]]
    while frontier and not paths:
        paths = [p for p in frontier if p[-1] in targets]
        frontier = [[*p, w] for p in frontier for w in adj[p[-1]] & within if w not in p]
    return paths


def oracle(nodes, accepted, unreviewed=()):
    nodes = set(nodes)
    adj = oracle_adjacency(nodes, accepted)
    wider = oracle_adjacency(nodes, [*accepted, *unreviewed])
    core = oracle_peel(adj, nodes, 2)
    blocks = oracle_blocks(adj, core)
    tight = []
    for number, block in enumerate(blocks, 1):
        rest = oracle_peel(adj, set(block), 3)
        tight += [(f"block:{number}", sorted(p)) for p in oracle_parts(adj, rest)]
    return {
        "pairs": oracle_edges(adj, nodes),
        "unreviewed": oracle_edges(wider, nodes) - oracle_edges(adj, nodes),
        "neighbours": {v: len(adj[v]) for v in nodes},
        "unreviewed_neighbours": {v: len(wider[v] - adj[v]) for v in nodes},
        "isolated": sum(1 for v in nodes if not adj[v]),
        "core": len(core),
        "blocks": blocks,
        "tight": sorted(tight, key=lambda t: (-len(t[1]), t[1])),
        "bridges": oracle_bridges(adj),
        "adj": adj,
    }


def assert_matches_oracle(nodes, accepted, unreviewed=()):
    result = graph_roles.compute(nodes, accepted, unreviewed)
    want = oracle(nodes, accepted, unreviewed)
    totals = result["totals"]
    assert totals == {
        "atoms": len(set(nodes)),
        "pairs": want["pairs"],
        "isolated": want["isolated"],
        "two_core_atoms": want["core"],
        "tight_core_atoms": len({v for _, part in want["tight"] for v in part}),
        "unreviewed_pairs": want["unreviewed"],
    }
    assert {n["ref"]: n["neighbours"] for n in result["nodes"]} == want["neighbours"]
    assert {n["ref"]: n["unreviewed_neighbours"] for n in result["nodes"]} == want["unreviewed_neighbours"]
    assert [b["atoms"] for b in result["cyclic_blocks"]] == want["blocks"]
    assert [b["pairs"] for b in result["cyclic_blocks"]] == [oracle_edges(want["adj"], set(b)) for b in want["blocks"]]
    assert [(c["block"], c["atoms"]) for c in result["tight_cores"]] == want["tight"]
    got = {b["ref"]: (b["parts_after_removal"], b["cyclic_groups"]) for b in result["bridges"]}
    assert got == {v: (parts, len(groups)) for v, (parts, groups) in want["bridges"].items()}
    assert [b["ref"] for b in result["bridges"]] == sorted(want["bridges"])
    assert all(set(b) == {"ref", "parts_after_removal", "cyclic_groups", "criterion"} for b in result["bridges"])
    adj = want["adj"]
    details = {}
    for v in sorted(set(nodes)):  # подробности по одному атому: переход — ровно те, что в сводке
        detail = graph_roles.bridge_detail(nodes, accepted, unreviewed, ref=v, snapshot=result["snapshot"])
        if v not in want["bridges"]:
            assert detail is None
            continue
        details[v] = detail
        assert (detail["parts_after_removal"], [g["atoms"] for g in detail["groups"]]) == want["bridges"][v]
    for v, bridge in details.items():
        for group in bridge["groups"]:
            part, cycle, path = set(group["atoms"]), group["cycle"], group["path"]
            assert len(cycle) >= 3 and len(set(cycle)) == len(cycle) and set(cycle) <= part
            assert all(cycle[i - 1] in adj[cycle[i]] for i in range(len(cycle)))
            assert path == min(oracle_shortest_paths(adj, v, set(cycle), part | {v}))
    return result


def random_graph(seed):
    rng = random.Random(seed)
    names = rng.sample([*"ABCDEFGHJKLMNPQRSTUVWXYZ", "aa", "Ab", "z9"], rng.randint(1, 10))
    density = rng.choice([0.15, 0.3, 0.5])
    pairs = [(a, b) for a in names for b in names if a < b and rng.random() < density]
    pairs = [tuple(reversed(p)) if rng.random() < 0.5 else p for p in pairs]
    pairs += rng.sample(pairs, min(len(pairs), 2)) + [(names[0], names[0])]  # повторы и петля
    unreviewed = [(a, b) for a in names for b in names if a < b and rng.random() < 0.1]
    return names, pairs, unreviewed


@pytest.mark.parametrize("seed", range(250))
def test_random_graphs_match_the_independent_oracle(seed):
    assert_matches_oracle(*random_graph(seed))


# три треугольника, каждый подвешен к h своим ребром: удаление h оставляет три циклические части
THREE_TRIANGLES = [
    ("h", "a"),
    ("a", "b"),
    ("b", "c"),
    ("c", "a"),
    ("h", "d"),
    ("d", "e"),
    ("e", "f"),
    ("f", "d"),
    ("h", "g"),
    ("g", "i"),
    ("i", "j"),
    ("j", "g"),
]

# два K4 с общим атомом v: без v от каждого остаётся треугольник — v переход, хотя части связаны с ним блоком
TWO_K4 = [
    ("v", "a"),
    ("v", "b"),
    ("v", "c"),
    ("a", "b"),
    ("a", "c"),
    ("b", "c"),
    ("v", "x"),
    ("v", "y"),
    ("v", "z"),
    ("x", "y"),
    ("x", "z"),
    ("y", "z"),
]


@pytest.mark.parametrize(
    "name, nodes, pairs",
    [
        ("nine", NINE, NINE_PAIRS),
        ("nine+G", [*NINE, "G"], [*NINE_PAIRS, ("G", "A"), ("G", "B"), ("G", "C")]),
        ("nine+BE", NINE, [*NINE_PAIRS, ("B", "E")]),
        ("bowtie", "vabcd", [("v", "a"), ("a", "b"), ("b", "v"), ("v", "c"), ("c", "d"), ("d", "v")]),
        (
            "dumbbell",
            ["a", "b", "c", "p1", "p2", "d", "e", "f"],
            [
                ("a", "b"),
                ("b", "c"),
                ("c", "a"),
                ("c", "p1"),
                ("p1", "p2"),
                ("p2", "d"),
                ("d", "e"),
                ("e", "f"),
                ("f", "d"),
            ],
        ),
        (
            "theta+tail",
            "abcdxyz",
            [
                ("a", "b"),
                ("b", "c"),
                ("c", "d"),
                ("d", "a"),
                ("a", "c"),
                ("c", "x"),
                ("x", "y"),
                ("y", "z"),
                ("z", "x"),
            ],
        ),
        ("three-groups-star", "habcdefgij", THREE_TRIANGLES),
        ("two-k4-share-v", "vabcxyz", TWO_K4),
        ("k4-and-triangle-share-v", "vabcxy", [*TWO_K4[:6], ("v", "x"), ("x", "y"), ("y", "v")]),
    ],
)
def test_named_shapes_match_the_independent_oracle(name, nodes, pairs):
    assert_matches_oracle(nodes, pairs)


def test_three_groups_through_one_atom_are_all_witnessed():
    result = assert_matches_oracle("habcdefgij", THREE_TRIANGLES)
    assert result["bridges"] == [
        {"ref": "h", "parts_after_removal": 3, "cyclic_groups": 3, "criterion": graph_roles.BRIDGE_CRITERION}
    ]
    h = graph_roles.bridge_detail("habcdefgij", THREE_TRIANGLES, ref="h")
    assert h["parts_after_removal"] == 3
    assert [g["atoms"] for g in h["groups"]] == [["a", "b", "c"], ["d", "e", "f"], ["g", "i", "j"]]
    assert [g["path"] for g in h["groups"]] == [["h", "a"], ["h", "d"], ["h", "g"]]


def test_distinct_pairs_ignore_direction_duplicates_and_loops():
    result = graph_roles.compute(["a", "b", "c"], [("a", "b"), ("b", "a"), ("a", "b"), ("a", "a"), ("c", "c")])
    assert result["totals"]["pairs"] == 1
    assert [n["neighbours"] for n in result["nodes"]] == [1, 1, 0]
    assert result["totals"]["isolated"] == 1


def test_scope_keeps_isolated_atoms_and_drops_hidden_ends():
    visible = ["a", "b", "c"]
    hidden_pairs = [("a", "z"), ("z", "b"), ("b", "z")]
    result = graph_roles.compute(visible, hidden_pairs, unreviewed_pairs=[("c", "z")])
    assert result["totals"] == {
        "atoms": 3,
        "pairs": 0,
        "isolated": 3,
        "two_core_atoms": 0,
        "tight_core_atoms": 0,
        "unreviewed_pairs": 0,
    }
    assert [n["ref"] for n in result["nodes"]] == visible
    assert all(
        n["neighbours"] == 0 and n["stage"] == "seed" and n["unreviewed_neighbours"] == 0 for n in result["nodes"]
    )
    assert result == graph_roles.compute(visible, [])  # и снимок тот же: скрытое не влияет


def test_hidden_atoms_do_not_change_the_snapshot_or_roles_of_the_scope():
    mine = [ref for ref in NINE if ref != "X"]
    inside = [p for p in NINE_PAIRS if "X" not in p]
    assert graph_roles.compute(mine, NINE_PAIRS) == graph_roles.compute(mine, inside)


def test_stage_boundaries():
    assert [graph_roles.stage(n) for n in (0, 1, 2, 3, 40)] == ["seed", "sprout", "sprout", "tree", "tree"]


def test_cyclic_groups_fans_cores_and_bridges_get_different_roles():
    # веер у h, тесное ядро K4 abcd, переход p между K4 и треугольником xyz, кольцо r0..r4 отдельно
    pairs = [("h", f"l{i}") for i in range(4)] + [("h", "a")]
    pairs += [("a", "b"), ("a", "c"), ("a", "d"), ("b", "c"), ("b", "d"), ("c", "d")]
    pairs += [("d", "p"), ("p", "x"), ("x", "y"), ("y", "z"), ("z", "x")]
    pairs += [(f"r{i}", f"r{(i + 1) % 5}") for i in range(5)]
    nodes = sorted({v for p in pairs for v in p} | {"solo"})
    result = assert_matches_oracle(nodes, pairs)
    in_block = {v for b in result["cyclic_blocks"] for v in b["atoms"]}
    in_core = {v for c in result["tight_cores"] for v in c["atoms"]}
    bridge_refs = {b["ref"] for b in result["bridges"]}
    assert (
        by_ref(result)["h"]["stage"] == "tree" and "h" not in in_block | in_core | bridge_refs
    )  # веер — только размер
    assert in_core == {"a", "b", "c", "d"}  # ядро
    assert {"r0", "r1", "r2", "r3", "r4"} <= in_block and not in_core & {"r0"}  # кольцо — группа без ядра
    assert bridge_refs == {"d", "p"}  # переходы
    assert by_ref(result)["solo"]["stage"] == "seed"


# --- длинные графы: обходы итеративны, лимит рекурсии намеренно низкий ---


@pytest.fixture
def shallow_stack():
    import sys

    before = sys.getrecursionlimit()
    sys.setrecursionlimit(400)
    try:
        yield
    finally:
        sys.setrecursionlimit(before)


def test_chain_of_5000_under_a_shallow_stack(shallow_stack):
    chain = [f"n{i:05}" for i in range(5000)]
    result = graph_roles.compute(chain, list(zip(chain, chain[1:])))
    assert result["totals"] == {
        "atoms": 5000,
        "pairs": 4999,
        "isolated": 0,
        "two_core_atoms": 0,
        "tight_core_atoms": 0,
        "unreviewed_pairs": 0,
    }
    assert result["cyclic_blocks"] == [] and result["tight_cores"] == [] and result["bridges"] == []


def test_ring_of_5000_is_one_group_under_a_shallow_stack(shallow_stack):
    ring = [f"r{i:05}" for i in range(5000)]
    result = graph_roles.compute(ring, [(ring[i], ring[(i + 1) % 5000]) for i in range(5000)])
    assert [b["size"] for b in result["cyclic_blocks"]] == [5000]
    assert result["tight_cores"] == [] and result["bridges"] == []


def test_two_long_rings_joined_through_one_atom_have_one_bridge(shallow_stack):
    # место крепления к кольцу — не переход: без него кольцо становится цепью; переход — связующий атом m
    left = [f"a{i:04}" for i in range(2500)]
    right = [f"b{i:04}" for i in range(2499)]
    pairs = [(left[i], left[(i + 1) % 2500]) for i in range(2500)]
    pairs += [(right[i], right[(i + 1) % 2499]) for i in range(2499)]
    pairs += [(left[1250], "m"), ("m", right[0])]
    result = graph_roles.compute([*left, *right, "m"], pairs)
    assert result["totals"]["atoms"] == 5000 and result["totals"]["pairs"] == 5001
    assert [b["size"] for b in result["cyclic_blocks"]] == [2500, 2499]
    assert [b["ref"] for b in result["bridges"]] == ["m"]
    assert [b["cyclic_groups"] for b in result["bridges"]] == [2]
    m = graph_roles.bridge_detail([*left, *right, "m"], pairs, ref="m", snapshot=result["snapshot"])
    assert m["parts_after_removal"] == 2
    assert [g["path"] for g in m["groups"]] == [["m", left[1250]], ["m", right[0]]]
    assert [len(g["cycle"]) for g in m["groups"]] == [2500, 2499]


def test_fan_of_5000(shallow_stack):
    leaves = [f"l{i:04}" for i in range(4999)]
    result = graph_roles.compute(["hub", *leaves], [("hub", leaf) for leaf in leaves])
    assert by_ref(result)["hub"]["neighbours"] == 4999 and result["totals"]["two_core_atoms"] == 0


# --- сводка и подробности по одному переходу ---


def test_compute_reads_iterators_once_without_losing_pairs():
    pairs = [*NINE_PAIRS, ("G", "A"), ("G", "B"), ("G", "C")]
    nodes, unreviewed = [*NINE, "G"], [("O", "A"), ("A", "B")]
    want = graph_roles.compute(nodes, pairs, unreviewed)
    assert want["totals"]["unreviewed_pairs"] == 1  # A–B принята: из непроверенных выпадает
    assert graph_roles.compute(iter(nodes), iter(pairs), iter(unreviewed)) == want
    assert graph_roles.compute((v for v in nodes), (p for p in pairs), (p for p in unreviewed)) == want
    detail = graph_roles.bridge_detail(iter(nodes), iter(pairs), iter(unreviewed), ref="C", snapshot=want["snapshot"])
    assert detail == graph_roles.bridge_detail(nodes, pairs, unreviewed, ref="C")


def test_detail_rejects_another_snapshot():
    result = graph_roles.compute(NINE, NINE_PAIRS)
    with pytest.raises(graph_roles.SnapshotMismatch):
        graph_roles.bridge_detail(NINE, [*NINE_PAIRS, ("B", "E")], ref="X", snapshot=result["snapshot"])
    with pytest.raises(graph_roles.SnapshotMismatch):  # непроверенные пары тоже часть снимка
        graph_roles.bridge_detail(NINE, NINE_PAIRS, [("O", "A")], ref="X", snapshot=result["snapshot"])


def test_detail_is_none_for_non_bridges_and_atoms_outside_the_scope():
    assert graph_roles.bridge_detail(NINE, NINE_PAIRS, ref="C") is None  # точка сочленения, но цикл один
    assert graph_roles.bridge_detail(NINE, NINE_PAIRS, ref="O") is None
    mine = [ref for ref in NINE if ref != "X"]
    assert graph_roles.bridge_detail(mine, NINE_PAIRS, ref="X") is None  # скрытый атом не раскрывается
    bowtie = "vabcd", [("v", "a"), ("a", "b"), ("b", "v"), ("v", "c"), ("c", "d"), ("d", "v")]
    assert graph_roles.bridge_detail(*bowtie, ref="v") is None


def test_two_k4_sharing_an_atom_count_tight_atoms_once():
    result = assert_matches_oracle("vabcxyz", TWO_K4)
    assert [c["size"] for c in result["tight_cores"]] == [4, 4]
    assert result["totals"]["tight_core_atoms"] == 7 and result["totals"]["two_core_atoms"] == 7
    assert result["bridges"] == [
        {"ref": "v", "parts_after_removal": 2, "cyclic_groups": 2, "criterion": graph_roles.BRIDGE_CRITERION}
    ]


def test_triangles_fanned_from_one_hub_are_not_a_bridge(shallow_stack):
    # веер треугольников (у каждого общий только hub): без hub циклов не остаётся
    pairs = []
    for i in range(1500):
        a, b = f"a{i:04}", f"b{i:04}"
        pairs += [("hub", a), ("hub", b), (a, b)]
    nodes = sorted({v for p in pairs for v in p})
    result = graph_roles.compute(nodes, pairs)
    assert len(result["cyclic_blocks"]) == 1500 and result["bridges"] == []
    assert result["totals"]["tight_core_atoms"] == 0
    assert graph_roles.bridge_detail(nodes, pairs, ref="hub") is None


def cactus_graph(seed):
    """Случайные циклы, K4 и деревья, сцепленные атомами и цепочками: много точек сочленения и блоков."""
    rng = random.Random(seed)
    pairs, names = [], ["v0"]
    for _ in range(rng.randint(2, 7)):
        anchor, base = rng.choice(names), len(names)
        kind = rng.choice(["cycle", "cycle", "k4", "path", "edge"])
        size = {"cycle": rng.randint(3, 5), "k4": 3, "path": rng.randint(1, 3), "edge": 1}[kind]
        fresh = [f"v{base + i}" for i in range(size)]
        names += fresh
        if kind == "cycle":
            ring = [anchor, *fresh]
            pairs += [(ring[i], ring[(i + 1) % len(ring)]) for i in range(len(ring))]
        elif kind == "k4":
            quad = [anchor, *fresh]
            pairs += [(x, y) for i, x in enumerate(quad) for y in quad[i + 1 :]]
        else:
            chain = [anchor, *fresh]
            pairs += list(zip(chain, chain[1:]))
    if rng.random() < 0.3:  # обход, сливающий блоки
        pairs.append(tuple(rng.sample(names, 2)))
    return names, pairs


@pytest.mark.parametrize("seed", range(120))
def test_random_cactus_graphs_match_the_removal_oracle(seed):
    names, pairs = cactus_graph(seed)
    result = graph_roles.compute(names, pairs)
    want = oracle_bridges(oracle_adjacency(set(names), pairs))
    assert {b["ref"]: (b["parts_after_removal"], b["cyclic_groups"]) for b in result["bridges"]} == {
        v: (parts, len(groups)) for v, (parts, groups) in want.items()
    }
    for ref, (_, groups) in want.items():
        detail = graph_roles.bridge_detail(names, pairs, ref=ref, snapshot=result["snapshot"])
        assert [g["atoms"] for g in detail["groups"]] == groups


def triangle_chain(count):
    """count треугольников, соседние связаны одним ребром: 3·count атомов, точки сочленения почти все переходы."""
    names = [f"t{i:05}" for i in range(3 * count)]
    pairs = []
    for i in range(count):
        a, b, c = names[3 * i : 3 * i + 3]
        pairs += [(a, b), (b, c), (c, a)]
        if i + 1 < count:
            pairs.append((c, names[3 * i + 3]))
    return names, pairs


@pytest.mark.scale(reason="a bound on time or size: by hand before a tag")
def test_triangle_chain_of_5001_atoms_is_a_compact_summary(shallow_stack):
    import json
    import time

    names, pairs = triangle_chain(1667)
    started = time.perf_counter()
    result = graph_roles.compute(names, iter(pairs))
    summary_seconds = time.perf_counter() - started
    # переходы: оба конца каждого связующего ребра, кроме крайних, у которых с одной стороны остаётся одно ребро
    want = sorted([names[3 * i + 2] for i in range(1, 1666)] + [names[3 * i] for i in range(1, 1666)])
    assert len(want) == 3330
    assert [b["ref"] for b in result["bridges"]] == want
    assert {(b["parts_after_removal"], b["cyclic_groups"]) for b in result["bridges"]} == {(2, 2)}
    assert result["totals"]["atoms"] == 5001 and len(result["cyclic_blocks"]) == 1667
    size = len(json.dumps(result))
    assert size < 2_000_000  # без перечня атомов групп на каждый переход (прежде — 16,65 млн записей)
    assert summary_seconds < 5, summary_seconds

    started = time.perf_counter()
    middle = graph_roles.bridge_detail(names, pairs, ref=names[2502], snapshot=result["snapshot"])
    detail_seconds = time.perf_counter() - started
    assert [len(g["atoms"]) for g in middle["groups"]] == [2502, 2498]
    # цикл свидетеля ищется от наименьшего ref части (контракт graph-roles/1), путь — кратчайший до этого цикла:
    # слева это первый треугольник, справа — следующий, потому что от своего треугольника осталось одно ребро
    left, right = middle["groups"]
    assert sorted(left["cycle"]) == names[0:3] and sorted(right["cycle"]) == names[2505:2508]
    assert left["path"][-1] == names[2] and len(left["path"]) == 1 + 2 * 834 - 1
    assert right["path"] == [names[2502], names[2504], names[2505]]
    assert detail_seconds < 2, detail_seconds
    print(f"\n5001-atom triangle chain: summary {summary_seconds:.3f}s, {size} bytes; detail {detail_seconds:.3f}s")
