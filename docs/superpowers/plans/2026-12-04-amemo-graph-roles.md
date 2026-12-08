# amemo · Роль мысли в графе — план реализации

> **Поправка 2026-12-04 (сводка + подробности по одному переходу; для HTTP/UI, задачи 3–11).** Прежний `compute` для
> каждого перехода перечислял атомы всех частей: цепь из 1667 треугольников давала 16,65 млн записей и 34 с. Контракт
> ещё не выпущен, поэтому он меняется так:
> - `graph_roles.compute(nodes, accepted_pairs, unreviewed_pairs=()) -> dict` — **сводка снимка**. Входы — любые
>   итерируемые, каждый читается один раз. `nodes`, `cyclic_blocks`, `tight_cores` не меняются. `bridges` перечисляет
>   **все** переходы без выборки и усечения, но без свидетелей:
>   `{ref, parts_after_removal, cyclic_groups, criterion}`. `cyclic_groups` — число частей с циклом после удаления.
>   Расчёт идёт одним проходом по дереву блоков и точек сочленения, O(атомы + пары).
> - `totals.core_atoms` **удалён** (неоднозначен). Вместо него `two_core_atoms` — атомы, пережившие отсев 2-ядра, и
>   `tight_core_atoms` — разные атомы всех тесных ядер (атом на стыке двух ядер считается один раз).
> - `graph_roles.bridge_detail(nodes, accepted_pairs, unreviewed_pairs=(), *, ref, snapshot=None) -> dict | None` —
>   свидетели **одного** выбранного перехода на тех же входах области:
>   `{rules, snapshot, ref, parts_after_removal, groups: [{atoms, cycle, path}], criterion}`. Удаление проверяется
>   напрямую. `cycle` ищется от наименьшего ref части, `path` — лексикографически меньший из кратчайших путей до этого
>   цикла (путь может быть длинным). `None` — ref вне области или не переход (HTTP: 404).
>   `graph_roles.SnapshotMismatch(ValueError)` — переданный `snapshot` не совпадает с текущим (HTTP: 409, UI
>   перечитывает сводку).
> - HTTP: `GET /api/v1/graph/roles` отдаёт сводку. Подробности — отдельный вход, например
>   `GET /api/v1/graph/roles/bridge?ref=…&snapshot=…&scope=…&status=…`. Он строит проекцию с той же областью и
>   фильтрами и передаёт `snapshot` из сводки. В схеме `GraphRoles` у `bridges[]` нет `groups`, вместо него
>   `cyclic_groups`. `totals` требует `two_core_atoms` и `tight_core_atoms` вместо `core_atoms`. Новая схема
>   `GraphBridgeDetail` повторяет прежний объект перехода плюс `rules`, `snapshot`.
> - UI (задачи 7–10): `roleOf` берёт из сводки только `ref`/`cyclic_groups`. Группы и пути карточка запрашивает
>   отдельно (`q.graphBridge(ref, snapshot, scope)`) и только для открытого атома-перехода. Тексты задач ниже,
>   где упомянуты `bridges[].groups` и `core_atoms`, читать с этой поправкой. Карта `/graph` не меняется.
> - Замер (`tests/test_graph_roles.py::test_triangle_chain_of_5001_atoms_is_a_compact_summary`): 5001 атом,
>   3330 переходов — сводка 0,12 с и 1,17 МБ JSON, подробности одного перехода 0,03 с.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Владелец открывает карточку атома и видит воспроизводимую роль мысли в доступном ему смысловом графе: число разных соседей и стадию роста, циклическую группу, тесное ядро и переход между двумя циклическими группами с путями-свидетелями. Те же числа отдаёт один HTTP-вход для агентов и UI.

**Architecture:** Чистый детерминированный модуль `amemo/graph_roles.py` считает метрики по списку узлов и неориентированных пар. Рецепт `recipes.graph_roles` собирает проекцию из PostgreSQL одним снимком: доступные активные атомы выбранной области и действующие связи пяти смысловых типов. Затем `api.graph_roles` и маршрут `GET /api/v1/graph/roles` отдают результат. Карта (`/graph`), её раскладка и размер точек не меняются. Карточка карты (`MapCard`) читает роли отдельным запросом.

**Tech Stack:** Python 3 + psycopg 3 + PostgreSQL 18 (тестовая база `db-test`), Starlette, OpenAPI 3.1 (`docs/api/http-v1.openapi.yaml`), React + TanStack Query + i18next + MSW + Vitest, Playwright (проект со службой).

**Требования:** [Правила связывания и расчёта роли](../specs/2026-12-04-amemo-agent-linking-policy.md) — разделы «Что значит вес мысли», «Как находить ядра и переходы», «Приёмка через TDD» п. 2. [Продуктовое ТЗ](../specs/2026-12-04-amemo-personal-memory-design.md) — §5 и этап 5 из §6. [UX/UI](../specs/2026-12-04-amemo-ux-ui.md) — «Запись, поиск и чтение», «Вторичные разделы». В [плане полного цикла](2026-12-04-amemo-full-cycle.md) этот план закрывает поставку «Роль в графе и статистика». Раздел «О хранилище» в объём не входит.

---

## 0. Что уже есть в коде (аудит на `67ac07d` + рабочая копия `feat/orca-setup`)

| Что | Где | Вывод для плана |
|---|---|---|
| Таблица `link`: `rel`, `src_atom/src_entity`, `dst_atom/dst_entity`, `agent`, `changeset_id`, `retired_at`. Уникальность одного действующего ребра одного типа, у `contradicts/same_as/see_also` концы упорядочены | `amemo/sql/0001_core.sql:164-196` | Пара соседей может иметь несколько действующих рёбер разных типов. Проекция сворачивает их в одну пару. Полей проверки или рецензента у `link` **нет**. |
| Атомы: `atom.status`, текущая ревизия — представление `atom_current` (не `declined`, pending — только если нет принятой) | `0001_core.sql:92-137` | «Доступный активный атом» = есть строка в `atom_current` и статус из `search._DEFAULT_STATUSES` (`draft, needs_review, auto_verified, verified`), если фильтр статусов не задан явно. |
| Агенты: `agent.id ~ '^(person\|model):…'`, у каждой ревизии `changeset.agent` | `0001_core.sql:34-55` | Поля «исходный автор» нет. Временная оценка: агент changeset первой ревизии (`n = 1`). Перенесённые записи с `payload ? 'provenance'` (хаб, `0004_hub.sql:2`) получают неизвестного автора. |
| Права: служба не хранит ACL на запись. Агент сессии — `request.state.agent`, человек локальной службы — `settings.agent` (`person:…`) | `amemo/service/session.py:80-97`, `amemo/settings.py:93,161` | «Права и область» здесь означают фильтр статусов и авторства, применённый **до** расчёта. Прочие ограничения доступа появятся вместе с контрактом авторства (см. §1). |
| Карта: `recipes.overview` / `around_entity`, `api.graph`, `GET /api/v1/graph` с `limit=all` и снимком REPEATABLE READ | `amemo/recipes.py:458-896`, `amemo/api.py:710-765`, `amemo/service/http_v1.py:180-195` | Роли не встраиваются в `/graph`. Полнота карты, `degree` и рёбра всех видов (`about`, `derived_from`, `see_also`) остаются прежними. Новый маршрут использует тот же `_heavy(snapshot=True)`. |
| Карта: `buildMap` считает радиус атома по `atomFanRelations` | `web/src/features/map/model.ts:33-110` | Радиус и координаты не трогаем: роли не должны сдвигать раскладку при смене фильтра. |
| Карточка карты `MapCard` + `MapLinks` (связи на карте, сохранённое пояснение через `q.links`) | `web/src/features/map/MapCard.tsx` | Сюда добавляется блок роли. Список связей остаётся полным, со всеми типами и направлениями. |
| Запросы UI | `web/src/api/queries/index.ts:273-304` | Добавить `q.graphRoles`. |
| Контракт HTTP — две одинаковые копии, `tests/test_service_contract.py` сверяет пути с маршрутами | `docs/api/http-v1.openapi.yaml`, `amemo/service/http-v1.openapi.yaml` | Новый путь вносится в обе копии одинаково, затем `npm run api:types`. |
| Тестовая база | `tests/conftest.py:107-147` (`AMEMO_TEST_DSNS`, по умолчанию `postgresql://test:test@localhost:5433/test`, своя схема на тест) | Пользовательская база в тестах не участвует. |
| `networkx` в зависимостях отсутствует | `pyproject.toml:20-43` | Алгоритмы пишем сами (k-ядро, блоки Тарьяна итеративно, проверка удаления). Новых зависимостей нет. |

## 1. Входы от других исполнителей и локальные результаты

### Конкретные входы (cross-worker)

| # | От кого | Контракт, который нужен этому плану | Временная замена в этом плане (шов) |
|---|---|---|---|
| IN-1 | **Жизненный цикл проверенных рёбер** (план lifecycle) | Для каждого действующего `link.id` — класс проверки `manual \| accepted \| unknown`. `manual` — ручная связь человека. `accepted` — машинная связь, принятая независимым рецензентом на актуальных ревизиях. `unknown` — прежняя машинная связь без записи о проверке. Ожидающие, отклонённые, отозванные и устаревшие предложения **не** являются действующими строками `link` либо явно помечены неактивными и в проекцию не попадают. Ручной отзыв выводит связь из оборота. | `recipes._link_review_class(agent)`: `person:*` → `manual`, иначе → `unknown`. Ни одна машинная связь до появления IN-1 не считается `accepted`. Шов — одна функция, её заменяет исполнитель IN-1. |
| IN-2 | **Авторство и поиск** (поставка «Авторство и поиск» плана полного цикла) | Для атома — исходный автор: `person:<id>`, `model:<id>` или неизвестный. «Мои» — исходный автор равен текущему владельцу. «ИИ» — автор `model:*`. Неизвестный автор доступен только во «Все». Фильтр применяется до расчёта. | `recipes._ATOM_AUTHOR_SQL`: агент changeset ревизии `n = 1`; `NULL`, если в payload первой ревизии есть `provenance`. Владелец — `request.state.agent`, если это `person:*`, иначе `settings.agent`. |
| IN-3 | **Авторство и поиск**, UI | Переключатель «Все / Мои / ИИ» передаёт текущую область в карточку. | `MapCard` получает `scope?: "all" \| "mine" \| "ai"` со значением по умолчанию `"all"`. |

### Что этот план отдаёт другим (outputs)

| # | Кому | Что |
|---|---|---|
| OUT-1 | **Интеграция агентов** (`amemo-answer`, будущая инструкция обхода: «use the service's graph metrics for the requested scope and snapshot») | `GET /api/v1/graph/roles?scope=all\|mine\|ai&status=…` → `GraphRoles` (схема в задаче 5). Поле `snapshot` позволяет сослаться на тот же расчёт. При необходимости MCP-инструмент оборачивает `api.graph_roles`, сигнатура в задаче 4. |
| OUT-2 | **Жизненный цикл** | Шов `_link_review_class` и тест `test_unknown_review_edges_are_counted_apart`. Замена шва должна сохранить этот тест зелёным и добавить кейс `accepted`. |

### Локальные результаты (deliverables)

1. `amemo/graph_roles.py` — чистый расчёт по правилам `graph-roles/1`.
2. `amemo/recipes.py` — `graph_roles()` (проекция из PostgreSQL + швы IN-1/IN-2).
3. `amemo/api.py` — `graph_roles()` с проверкой параметров и подписями.
4. `amemo/service/http_v1.py` — маршрут `GET /api/v1/graph/roles`.
5. Обе копии OpenAPI + `web/src/api/schema.d.ts`.
6. `web/src/api/queries/index.ts` — `q.graphRoles`. `web/src/features/map/roles.ts` — выборка роли атома. Блок роли в `MapCard.tsx`, i18n en/ru, MSW-обработчик.
7. Тесты: `tests/test_graph_roles.py`, `tests/test_recipes_graph_roles.py`, `tests/test_service_graph_roles.py`, `web/src/features/map/roles.test.ts`, `web/src/features/map/MapCard.test.tsx`, `web/e2e/service/graph-roles.spec.ts`.

**Вне объёма:** изменение `/graph`, радиуса и раскладки, «О хранилище», название темы моделью, расчёт по `project`, сами пары-предложения и рецензент (IN-1), хранение авторства (IN-2).

## 2. Контракт расчёта `graph-roles/1`

- **Узлы:** все атомы области с текущей ревизией и допустимым статусом, включая одиночные. Сущности не включаются.
- **Пары:** действующие (`retired_at IS NULL`) `link` с `rel ∈ {answers, contradicts, depends_on, example_of, refines}`. Оба конца — атомы из множества узлов. Петель нет. Направление и число типов не важны: каждая пара разных соседей считается один раз.
- **Исключены из расчёта:** `see_also`, `same_as`, `supersedes`, прочие типы, `about`, `derived_from`, теги, папки, молекулы. На карте и в списке связей они остаются.
- **Проверка:** в основной расчёт идут пары, где есть хотя бы одно ребро `manual` или `accepted`. Пары, у которых все рёбра `unknown`, считаются отдельно: `totals.unreviewed_pairs` и `nodes[].unreviewed_neighbours`. Они не меняют соседей, ядра и переходы.
- **Соседи и стадия:** `neighbours` — число разных соседей. `stage`: 0 → `seed` («Семя»), 1–2 → `sprout` («Росток»), ≥3 → `tree` («Дерево»).
- **Циклические блоки:** 2-ядро (последовательный отсев узлов с <2 оставшимися соседями), в нём двусвязные блоки минимум из 3 атомов. Порядок: по убыванию размера, затем по отсортированному составу. ID блоков — `block:1…`.
- **Тесные ядра:** внутри каждого циклического блока отсев с порогом 3 по соседям внутри блока, затем связные остатки.
- **Переход между группами:** атом `v`, после удаления которого его компонента распадается и минимум две части содержат цикл (в связной части рёбер не меньше, чем атомов). Свидетели: для каждой циклической части — её атомы, один цикл (`cycle`, замкнутый последним ребром) и кратчайший путь от `v` до этого цикла (`path`). При равной длине выбирается лексикографически меньший путь по ref. Утверждение «все маршруты проходят через атом» подтверждено самим удалением (`parts_after_removal`).
- **Снимок:** `snapshot = "sha256:" + sha256(JSON {rules, nodes, pairs, unreviewed})`. Он зависит только от данных области, поэтому скрытые узлы на него не влияют.
- **Область:** скрытый атом, связь с ним и счётчик через него в ответ не попадают, потому что расчёт идёт по уже отфильтрованным узлам.
- **Детерминизм:** результат не зависит от порядка входа: все обходы идут по отсортированным ref.

### Оракул для ручной проверки (девять атомов)

Все атомы личные, кроме X (ИИ). Треугольники ABC и DEF, рёбра C–X, X–D, ветвь A–L, O — одиночная мысль. Дополнительно: общий объект через `about` у всех девяти, второе отношение A–B (`refines` A→B и `example_of` B→A), машинное ребро O→A с неизвестной проверкой (вместо кандидата, пока нет IN-1), `see_also` C→O.

| Сценарий | Атомы / пары | Соседи A B C D E F X L O | 2-ядро | Циклические блоки | Тесные ядра | Переходы (свидетели) |
|---|---|---|---|---|---|---|
| «Все» | 9 / 9 | 3 2 3 3 2 2 2 1 0 | 7 (без L, O) | ABC, DEF | — | X: группы {A,B,C,L} цикл `B,A,C` путь `X,C`; {D,E,F} цикл `E,D,F` путь `X,D` |
| «Мои» (без X) | 8 / 7 | 3 2 2 2 2 2 — 1 0 | 6 | ABC, DEF | — | — |
| «Все» + G (G–A, G–B, G–C) | 10 / 12 | 4 3 4 3 2 2 2 1 0, G=3 | 8 | ABCG, DEF | ABCG | C: {A,B,G,L} цикл `B,A,G` путь `C,A`; {D,E,F,X} цикл `E,D,F` путь `C,X,D`. X: {A,B,C,G,L}, {D,E,F} |
| «Все» + B–E | 9 / 10 | 3 3 3 3 3 2 2 1 0 | 7 | ABCDEFX (один блок) | — | — (обход B–E) |
| Неизвестная проверка | O→A не входит в 9 пар | O=0, `unreviewed_neighbours` O=1, A=1 | | | | |

Дополнительно: K4 — 4/6, у всех по 3 соседа, один блок, тесное ядро K4, переходов нет. Кольцо 12 — 12/12, один блок из 12, ядра и переходы отсутствуют. Веер (центр + 5 листьев) — центр 5 `tree`, 2-ядро пусто. Пустая база — нули. Цепь 5000 — без рекурсии, 2-ядро пусто, переходов нет. «Бабочка» (два треугольника с общей вершиной) — после удаления остаются рёбра без цикла, поэтому переходов нет. Гантель (треугольник – P1 – P2 – треугольник) — переходы P1 и P2.

## 3. Файлы

| Файл | Действие | Ответственность |
|---|---|---|
| `amemo/graph_roles.py` | Create | Чистые алгоритмы и форма результата |
| `tests/test_graph_roles.py` | Create | Оракул на буквах без базы |
| `amemo/recipes.py` | Modify (в конец файла) | Проекция из PostgreSQL + швы IN-1/IN-2 |
| `tests/test_recipes_graph_roles.py` | Create | Девять атомов в настоящей схеме: типы, статусы, авторство, неизвестная проверка |
| `amemo/api.py` | Modify (после `graph`, ~строка 766) | Параметры, подписи атомов |
| `amemo/service/http_v1.py` | Modify (после `get_graph`, маршрут рядом с `/graph`) | HTTP-вход |
| `docs/api/http-v1.openapi.yaml`, `amemo/service/http-v1.openapi.yaml` | Modify | Путь `/graph/roles`, схема `GraphRoles` |
| `tests/test_service_graph_roles.py` | Create | HTTP + контракт + неизменность `/graph` |
| `web/src/api/schema.d.ts` | Regenerate | Типы |
| `web/src/api/queries/index.ts` | Modify | `q.graphRoles` |
| `web/src/features/map/roles.ts`, `roles.test.ts` | Create | Роль одного атома из ответа |
| `web/src/features/map/MapCard.tsx`, `MapCard.test.tsx` | Modify / Create | Блок роли в карточке |
| `web/src/features/map/map.css` | Modify | Стиль блока роли |
| `web/src/i18n/en.json`, `web/src/i18n/ru.json` | Modify | Подписи |
| `web/src/mocks/handlers-c.ts` | Modify | MSW `/api/v1/graph/roles` |
| `web/e2e/service/graph-roles.spec.ts` | Create | Одинаковые итоги API/UI на настоящей службе |

## 4. Подготовка стенда

- [x] Поднять **только** тестовую базу: `docker compose --profile test up -d --wait db-test`. Ожидается контейнер на `localhost:5433`.
- [x] Проверить базовую линию: `python -m pytest tests/test_recipes_graph.py tests/test_service_read.py -q`. Ожидается PASS. Падение до начала работ записать в отчёт и не чинить в рамках этого плана.
- [x] Не задавать `AMEMO_DSN` на рабочую базу. Для e2e со службой создать пустую базу на тестовом сервере, например `createdb -h localhost -p 5433 -U test amemo_roles_e2e` (пароль `test`).

---

### Task 1: Чистый расчёт ролей — RED

**Files:**
- Test: `tests/test_graph_roles.py`

- [x] **Step 1: Write the failing test**

```python
"""graph_roles: детерминированные метрики смысловой проекции (правила graph-roles/1) — оракул из правил связывания."""
import random

import pytest

from amemo import graph_roles

NINE = ["A", "B", "C", "D", "E", "F", "X", "L", "O"]
NINE_PAIRS = [("A", "B"), ("B", "C"), ("C", "A"), ("D", "E"), ("E", "F"), ("F", "D"),
              ("C", "X"), ("X", "D"), ("A", "L")]


def by_ref(result):
    return {node["ref"]: node for node in result["nodes"]}


def neighbours(result, order):
    nodes = by_ref(result)
    return [nodes[ref]["neighbours"] for ref in order]


def test_nine_atoms_all_scope():
    # второе отношение A–B и обратное направление дают ту же пару
    result = graph_roles.compute(NINE, [*NINE_PAIRS, ("B", "A")])
    assert result["rules"] == "graph-roles/1"
    assert result["totals"] == {"atoms": 9, "pairs": 9, "isolated": 1, "core_atoms": 7, "unreviewed_pairs": 0}
    assert neighbours(result, NINE) == [3, 2, 3, 3, 2, 2, 2, 1, 0]
    assert [by_ref(result)[r]["stage"] for r in ("A", "B", "O")] == ["tree", "sprout", "seed"]
    assert [b["atoms"] for b in result["cyclic_blocks"]] == [["A", "B", "C"], ["D", "E", "F"]]
    assert [b["id"] for b in result["cyclic_blocks"]] == ["block:1", "block:2"]
    assert result["cyclic_blocks"][0]["pairs"] == 3
    assert result["tight_cores"] == []
    assert [b["ref"] for b in result["bridges"]] == ["X"]
    bridge = result["bridges"][0]
    assert bridge["parts_after_removal"] == 2
    assert bridge["groups"] == [
        {"atoms": ["A", "B", "C", "L"], "cycle": ["B", "A", "C"], "path": ["X", "C"]},
        {"atoms": ["D", "E", "F"], "cycle": ["E", "D", "F"], "path": ["X", "D"]},
    ]


def test_mine_scope_drops_the_ai_atom_and_its_pairs():
    mine = [ref for ref in NINE if ref != "X"]
    result = graph_roles.compute(mine, NINE_PAIRS)        # пары с X отбрасываются: конца нет среди узлов
    assert result["totals"]["atoms"] == 8 and result["totals"]["pairs"] == 7
    assert neighbours(result, ["A", "C", "D", "L", "O"]) == [3, 2, 2, 1, 0]
    assert result["bridges"] == []
    assert "X" not in repr(result)                        # скрытый атом не просачивается ни в одно поле


def test_adding_g_makes_a_tight_core_and_c_a_second_bridge():
    pairs = [*NINE_PAIRS, ("G", "A"), ("G", "B"), ("G", "C")]
    result = graph_roles.compute([*NINE, "G"], pairs)
    assert result["totals"]["pairs"] == 12
    assert [b["atoms"] for b in result["cyclic_blocks"]] == [["A", "B", "C", "G"], ["D", "E", "F"]]
    assert result["tight_cores"] == [{"block": "block:1", "atoms": ["A", "B", "C", "G"], "size": 4,
                                      "criterion": graph_roles.CORE_CRITERION}]
    assert [b["ref"] for b in result["bridges"]] == ["C", "X"]
    c = result["bridges"][0]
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
    assert result["totals"]["pairs"] == 9 and result["totals"]["unreviewed_pairs"] == 1   # A–B уже принята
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
    assert result["totals"]["pairs"] == 12 and result["totals"]["core_atoms"] == 12
    assert [b["size"] for b in result["cyclic_blocks"]] == [12]
    assert result["tight_cores"] == [] and result["bridges"] == []


def test_fan_is_size_not_a_core():
    leaves = [f"l{i}" for i in range(5)]
    result = graph_roles.compute(["hub", *leaves], [("hub", leaf) for leaf in leaves])
    assert by_ref(result)["hub"]["neighbours"] == 5 and by_ref(result)["hub"]["stage"] == "tree"
    assert result["totals"]["core_atoms"] == 0 and result["cyclic_blocks"] == [] and result["bridges"] == []


def test_empty_base():
    result = graph_roles.compute([], [])
    assert result["totals"] == {"atoms": 0, "pairs": 0, "isolated": 0, "core_atoms": 0, "unreviewed_pairs": 0}
    assert result["nodes"] == [] and result["cyclic_blocks"] == [] and result["bridges"] == []
    assert result["snapshot"].startswith("sha256:")


def test_large_chain_needs_no_recursion():
    chain = [f"n{i:05}" for i in range(5000)]
    result = graph_roles.compute(chain, list(zip(chain, chain[1:])))
    assert result["totals"]["pairs"] == 4999 and result["totals"]["core_atoms"] == 0
    assert result["bridges"] == []


def test_bowtie_has_no_bridge_and_dumbbell_path_has_two():
    bowtie = graph_roles.compute("vabcd", [("v", "a"), ("a", "b"), ("b", "v"), ("v", "c"), ("c", "d"), ("d", "v")])
    assert len(bowtie["cyclic_blocks"]) == 2 and bowtie["bridges"] == []
    dumbbell = graph_roles.compute(
        ["a", "b", "c", "p1", "p2", "d", "e", "f"],
        [("a", "b"), ("b", "c"), ("c", "a"), ("c", "p1"), ("p1", "p2"), ("p2", "d"),
         ("d", "e"), ("e", "f"), ("f", "d")])
    assert [b["ref"] for b in dumbbell["bridges"]] == ["p1", "p2"]


def test_witnesses_are_real_edges_and_removal_is_checked():
    pairs = [*NINE_PAIRS, ("G", "A"), ("G", "B"), ("G", "C")]
    result = graph_roles.compute([*NINE, "G"], pairs)
    edges = {frozenset(p) for p in pairs}
    for bridge in result["bridges"]:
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
```

- [x] **Step 2: Run test to verify it fails**

Run: `python -m pytest tests/test_graph_roles.py -q`
Expected: FAIL, ошибка сбора `ImportError: cannot import name 'graph_roles' from 'amemo'`.

### Task 2: Чистый расчёт ролей — GREEN

**Files:**
- Create: `amemo/graph_roles.py`

- [x] **Step 1: Write minimal implementation**

```python
"""Роли атомов в смысловой проекции (правила graph-roles/1). Чистые функции: без базы и ввода-вывода.

Вход — ref узлов и неориентированные пары соседей. Выход — число разных соседей и стадия роста, циклические блоки
(двусвязные блоки 2-ядра минимум из трёх атомов), тесные ядра (3-ядро внутри циклического блока) и переходы между
группами (атом, после удаления которого минимум две части содержат цикл) со свидетелями. Все обходы — по
отсортированным ref, поэтому результат не зависит от порядка входа. Рекурсии нет: цепь в тысячи узлов допустима."""
from __future__ import annotations

import hashlib
import json
from collections import deque

RULES = "graph-roles/1"
SEMANTIC_RELS = ("answers", "contradicts", "depends_on", "example_of", "refines")
BLOCK_CRITERION = "biconnected block of the 2-core with at least 3 atoms"
CORE_CRITERION = "atoms with at least 3 distinct neighbours inside one cyclic block"
BRIDGE_CRITERION = "removing the atom leaves at least two parts that each contain a cycle"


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
        for w in sorted(adj[v]):
            if w in alive:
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
                    block: set[str] = set()
                    while True:
                        a, b = edges.pop()
                        block.update((a, b))
                        if (a, b) == (parent, v):
                            break
                    blocks.append(sorted(block))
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
    """Переходы между циклическими группами: проверка удалением для каждой точки сочленения компоненты, в которой
    минимум два блока из трёх и более атомов (два цикла в разных частях лежат в разных таких блоках)."""
    everything = set(adj)
    blocks = biconnected_blocks(adj, everything)
    membership: dict[str, int] = {}
    for block in blocks:
        for v in block:
            membership[v] = membership.get(v, 0) + 1
    found = []
    for comp in components(adj, everything):
        members = set(comp)
        if sum(1 for b in blocks if len(b) >= 3 and b[0] in members) < 2:
            continue
        for v in comp:
            if membership.get(v, 0) < 2:
                continue
            parts = [set(p) for p in components(adj, members - {v})]
            cyclic = [p for p in parts if edges_within(adj, p) >= len(p)]
            if len(cyclic) < 2:
                continue
            groups = []
            for part in cyclic:
                cycle = find_cycle(adj, part)
                groups.append({"atoms": sorted(part), "cycle": cycle,
                               "path": shortest_path(adj, v, set(cycle), part | {v})})
            found.append({"ref": v, "parts_after_removal": len(parts), "groups": groups,
                          "criterion": BRIDGE_CRITERION})
    return sorted(found, key=lambda item: item["ref"])


def compute(nodes, accepted_pairs, unreviewed_pairs=()) -> dict:
    """Роли по правилам graph-roles/1. accepted_pairs — ручные и принятые смысловые пары; unreviewed_pairs — пары
    прежних машинных рёбер с неизвестной проверкой: учитываются отдельно и не меняют соседей, ядра и переходы."""
    nodes = sorted(set(nodes))
    adj = adjacency(nodes, accepted_pairs)
    wider = adjacency(nodes, [*accepted_pairs, *unreviewed_pairs])
    pairs = unique_pairs(adj)
    accepted = set(pairs)
    extra = [pair for pair in unique_pairs(wider) if pair not in accepted]
    core = k_core(adj, 2)
    blocks = sorted((b for b in biconnected_blocks(adj, core) if len(b) >= 3), key=lambda b: (-len(b), b))
    cyclic, tight = [], []
    for number, block in enumerate(blocks, 1):
        members = set(block)
        cyclic.append({"id": f"block:{number}", "atoms": block, "size": len(block),
                       "pairs": edges_within(adj, members), "criterion": BLOCK_CRITERION})
        for part in components(adj, k_core(adj, 3, within=members)):
            tight.append({"block": f"block:{number}", "atoms": part, "size": len(part), "criterion": CORE_CRITERION})
    tight.sort(key=lambda item: (-item["size"], item["atoms"]))
    digest = hashlib.sha256(json.dumps({"rules": RULES, "nodes": nodes, "pairs": pairs, "unreviewed": extra},
                                       separators=(",", ":")).encode()).hexdigest()
    return {
        "rules": RULES, "snapshot": f"sha256:{digest}", "rels": list(SEMANTIC_RELS),
        "totals": {"atoms": len(nodes), "pairs": len(pairs), "isolated": sum(1 for v in nodes if not adj[v]),
                   "core_atoms": len(core), "unreviewed_pairs": len(extra)},
        "nodes": [{"ref": v, "neighbours": len(adj[v]), "stage": stage(len(adj[v])),
                   "unreviewed_neighbours": len(wider[v] - adj[v])} for v in nodes],
        "cyclic_blocks": cyclic, "tight_cores": tight, "bridges": bridges(adj),
    }
```

- [x] **Step 2: Run test to verify it passes**

Run: `python -m pytest tests/test_graph_roles.py -q`
Expected: PASS (15 tests).

- [x] **Step 3: Lint**

Run: `ruff check amemo/graph_roles.py tests/test_graph_roles.py`
Expected: `All checks passed!`

- [x] **Step 4: Commit**

```bash
git add amemo/graph_roles.py tests/test_graph_roles.py
git commit -m "feat(graph): deterministic roles of atoms in the semantic projection"
```

### Task 3: Проекция из PostgreSQL — RED

**Files:**
- Test: `tests/test_recipes_graph_roles.py`

- [x] **Step 1: Write the failing test**

```python
"""Рецепт graph_roles: смысловая проекция доступных атомов на одном снимке (девять атомов из правил связывания)."""
import pytest

from amemo import db, recipes, records
from amemo.records import Item

OWNER = "person:ann"
OTHER = "person:bob"
AI = "model:ai"


@pytest.fixture
def kb(pg):
    db.prepare(pg)
    return pg


def atom(key, *, about=(), status=None):
    return Item("atom", {"ref": f"@{key}", "kind": "fact", "key": key, "label": {"ru": key},
                         "summary_plain": {"ru": key}, "codes": [], "about": list(about)}, status=status)


def nine(kb):
    """A..F, L, O — личные (OWNER), X — ИИ. Все ссылаются на объект topic. Возвращает буква → atm:UUID."""
    topic = records.commit(kb, [Item("entity", {"ref": "@topic", "entity_class": "project", "key": "topic",
                                                "label": {"ru": "topic"}})], agent=OWNER).refs["@topic"]
    x = records.commit(kb, [atom("X", about=[topic])], agent=AI).refs["@X"]
    mine = records.commit(kb, [atom(k, about=[topic]) for k in "ABCDEFLO"], agent=OWNER).refs
    refs = {k: mine[f"@{k}"] for k in "ABCDEFLO"} | {"X": x}
    link = lambda rel, a, b: {"rel": rel, "src": refs[a], "dst": refs[b]}
    records.commit(kb, [], [
        link("refines", "A", "B"), link("example_of", "B", "A"),          # два отношения — одна пара
        link("depends_on", "B", "C"), link("answers", "C", "A"),
        link("refines", "D", "E"), link("contradicts", "E", "F"), link("example_of", "F", "D"),
        link("depends_on", "C", "X"), link("answers", "X", "D"), link("refines", "L", "A"),
        link("see_also", "C", "O"),                                       # ассоциация не растит O
    ], agent=OWNER)
    records.commit(kb, [], [link("answers", "O", "A")], agent=AI)          # прежнее машинное ребро без проверки
    return refs


def roles(kb, **kwargs):
    return recipes.graph_roles(kb, owner=OWNER, **kwargs)


def by_ref(result):
    return {node["ref"]: node for node in result["nodes"]}


def test_all_scope_matches_the_oracle(kb):
    refs = nine(kb)
    result = roles(kb)
    assert result["recipe"] == "graph_roles" and result["scope"] == "all"
    assert result["totals"] == {"atoms": 9, "pairs": 9, "isolated": 1, "core_atoms": 7, "unreviewed_pairs": 1}
    nodes = by_ref(result)
    assert [nodes[refs[k]]["neighbours"] for k in "ABCDEFXLO"] == [3, 2, 3, 3, 2, 2, 2, 1, 0]
    assert (nodes[refs["O"]]["unreviewed_neighbours"], nodes[refs["A"]]["unreviewed_neighbours"]) == (1, 1)
    assert sorted(sorted(b["atoms"]) for b in result["cyclic_blocks"]) == \
        sorted([sorted(refs[k] for k in "ABC"), sorted(refs[k] for k in "DEF")])
    assert result["tight_cores"] == []
    assert [b["ref"] for b in result["bridges"]] == [refs["X"]]
    assert all(not ref.startswith("ent:") for ref in nodes)                # объект topic не узел расчёта


def test_mine_scope_hides_the_ai_atom_everywhere(kb):
    refs = nine(kb)
    result = roles(kb, scope="mine")
    assert result["totals"]["atoms"] == 8 and result["totals"]["pairs"] == 7
    assert by_ref(result)[refs["C"]]["neighbours"] == 2 and result["bridges"] == []
    assert refs["X"].split(":", 1)[1] not in repr(result)


def test_ai_scope_has_only_model_authored_atoms(kb):
    refs = nine(kb)
    result = roles(kb, scope="ai")
    assert [n["ref"] for n in result["nodes"]] == [refs["X"]] and result["totals"]["pairs"] == 0


def test_other_person_and_imported_atoms_are_only_in_all(kb):
    nine(kb)
    other = records.commit(kb, [atom("bob")], agent=OTHER).refs["@bob"]
    imported = records.commit(kb, [Item("atom", {**atom("hub").payload,
                                                 "provenance": {"origin_base": "0190a000-0000-7000-8000-000000000000"}})],
                              agent=OWNER).refs["@hub"]
    assert {other, imported} <= set(by_ref(roles(kb)))
    assert not {other, imported} & set(by_ref(roles(kb, scope="mine")))
    assert not {other, imported} & set(by_ref(roles(kb, scope="ai")))


def test_statuses_old_links_and_g_variant(kb):
    refs = nine(kb)
    gone = records.commit(kb, [atom("Z", status="deprecated")], agent=OWNER).refs["@Z"]
    records.commit(kb, [], [{"rel": "refines", "src": gone, "dst": refs["A"]}], agent=OWNER)
    assert gone not in by_ref(roles(kb))                                   # статус вне набора по умолчанию
    assert gone in by_ref(roles(kb, statuses=["verified", "draft", "deprecated"]))
    g = records.commit(kb, [atom("G")], [{"rel": "refines", "src": "@G", "dst": refs[k]} for k in "ABC"],
                       agent=OWNER).refs["@G"]
    result = roles(kb)
    assert result["totals"]["pairs"] == 12
    assert [sorted(c["atoms"]) for c in result["tight_cores"]] == [sorted([refs["A"], refs["B"], refs["C"], g])]
    assert sorted(b["ref"] for b in result["bridges"]) == sorted([refs["C"], refs["X"]])


def test_bypass_b_e_removes_the_bridge(kb):
    refs = nine(kb)
    records.commit(kb, [], [{"rel": "answers", "src": refs["B"], "dst": refs["E"]}], agent=OWNER)
    result = roles(kb)
    assert result["totals"]["pairs"] == 10 and result["bridges"] == []


def test_empty_base(kb):
    result = roles(kb)
    assert result["totals"]["atoms"] == 0 and result["nodes"] == []


def test_review_seam_classifies_by_author_until_the_lifecycle_contract():
    assert recipes._link_review_class("person:ann") == "manual"
    assert recipes._link_review_class("model:any") == "unknown"
```

- [x] **Step 2: Run test to verify it fails**

Run: `python -m pytest tests/test_recipes_graph_roles.py -q`
Expected: FAIL with `AttributeError: module 'amemo.recipes' has no attribute 'graph_roles'`.

### Task 4: Проекция из PostgreSQL — GREEN

**Files:**
- Modify: `amemo/recipes.py` (импорт вверху; новый код в конце файла, после `overview`)

- [x] **Step 1: Write minimal implementation**

Импорт вверху `amemo/recipes.py` рядом с остальными `from amemo import …`:

```python
from amemo import graph_roles as roles_
```

В конец файла:

```python
# --- роли атомов (правила graph-roles/1, docs/superpowers/specs/2026-12-04-amemo-agent-linking-policy.md) ---

ROLE_SCOPES = ("all", "mine", "ai")

# Шов IN-2 (авторство): исходный автор атома — агент changeset первой ревизии; перенесённая запись (provenance в теле
# первой ревизии) — автор неизвестен (NULL) и видна только во «Все». Заменяется контрактом авторства без смены вызова.
_ATOM_AUTHOR_SQL = (
    "first AS (SELECT DISTINCT ON (r.atom_id) r.atom_id, "
    "CASE WHEN r.payload ? 'provenance' THEN NULL ELSE cs.agent END AS author "
    "FROM atom_revision r JOIN changeset cs ON cs.id = r.changeset_id ORDER BY r.atom_id, r.n)")


def _link_review_class(agent: str) -> str:
    """Шов IN-1 (жизненный цикл рёбер): manual — связь человека; accepted — машинная, принятая независимым
    рецензентом; unknown — прежняя машинная без записи о проверке. До контракта жизненного цикла accepted не бывает."""
    return "manual" if agent.startswith("person:") else "unknown"


def graph_roles(conn: psycopg.Connection, *, scope: str = "all", owner: str, statuses=None) -> dict:
    """Роли атомов в смысловой проекции области scope ('all' | 'mine' | 'ai') на снимке соединения.

    Узлы — атомы с текущей ревизией и статусом из statuses (по умолчанию — как у других рецептов), в том числе
    одиночные; mine — исходный автор равен owner, ai — автор model:*. Пары — действующие link пяти смысловых видов
    с обоими концами среди узлов; ручные и принятые идут в расчёт, неизвестной проверки — отдельно. Ни ref, ни число
    за пределом области в ответ не попадает: расчёт идёт по уже отобранным узлам."""
    if scope not in ROLE_SCOPES:
        raise records.RecordError(f"scope {scope!r}: one of {', '.join(ROLE_SCOPES)} is required")
    allowed = search._channel_statuses(statuses)
    author = {"all": "true", "mine": "f.author = %(owner)s", "ai": "f.author LIKE 'model:%%'"}[scope]
    ids = [row[0] for row in conn.execute(
        f"WITH {_ATOM_AUTHOR_SQL} SELECT a.id FROM atom a JOIN atom_current c ON c.atom_id = a.id "
        f"JOIN first f ON f.atom_id = a.id WHERE a.status = ANY(%(statuses)s) AND {author} ORDER BY a.id",
        {"statuses": list(allowed), "owner": owner}).fetchall()]
    rows = conn.execute(
        "SELECT src_atom, dst_atom, agent FROM link WHERE retired_at IS NULL AND rel = ANY(%(rels)s) "
        "AND src_atom = ANY(%(ids)s::uuid[]) AND dst_atom = ANY(%(ids)s::uuid[]) ORDER BY id",
        {"rels": list(roles_.SEMANTIC_RELS), "ids": ids}).fetchall() if ids else []
    accepted, unknown = [], []
    for src, dst, agent in rows:
        pair = (f"atm:{src}", f"atm:{dst}")
        (unknown if _link_review_class(agent) == "unknown" else accepted).append(pair)
    result = roles_.compute([f"atm:{i}" for i in ids], accepted, unknown)
    return {"recipe": "graph_roles", "scope": scope, **result}
```

- [x] **Step 2: Run test to verify it passes**

Run: `python -m pytest tests/test_recipes_graph_roles.py tests/test_graph_roles.py -q`
Expected: PASS. Если `records.commit` отвергает тело с `provenance` (схема v1), заменить в `test_other_person_and_imported_atoms_are_only_in_all` атом `hub` на допустимое по `amemo/schema/amemo_v1.yaml` поле `provenance.origin_base`. Проверку на NULL-автора не удалять.

- [x] **Step 3: Regression of the map**

Run: `python -m pytest tests/test_recipes_graph.py -q`
Expected: PASS без изменений: `overview` и `around_entity` не тронуты.

- [x] **Step 4: Commit**

```bash
git add amemo/recipes.py tests/test_recipes_graph_roles.py
git commit -m "feat(graph): project accessible atoms and semantic links into graph roles"
```

### Task 5: HTTP-вход и контракт — RED

**Files:**
- Modify: `docs/api/http-v1.openapi.yaml`, `amemo/service/http-v1.openapi.yaml` (одинаково)
- Test: `tests/test_service_graph_roles.py`

- [x] **Step 1: Add the contract (both copies identically)**

В `paths` сразу после блока `/graph:`:

```yaml
  /graph/roles:
    get:
      tags: [read]
      operationId: getGraphRoles
      summary: "Роли атомов в смысловой проекции области (правила graph-roles/1): соседи, стадия, циклические группы, тесные ядра, переходы со свидетелями"
      parameters:
        - { name: scope, in: query, schema: { type: string, enum: [all, mine, ai], default: all }, description: "all — все доступные атомы; mine — исходный автор — владелец сессии; ai — автор модель. Фильтр применяется до расчёта" }
        - { $ref: "#/components/parameters/StatusFilter" }
      responses:
        "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/GraphRoles" } } } }
        default: { $ref: "#/components/responses/Problem" }
```

В `components.schemas` после `GraphResult`:

```yaml
    GraphRoles:
      type: object
      required: [rules, scope, snapshot, rels, totals, nodes, cyclic_blocks, tight_cores, bridges]
      properties:
        rules: { type: string, const: graph-roles/1 }
        scope: { type: string, enum: [all, mine, ai] }
        snapshot: { type: string, description: "sha256 узлов и пар области: одинаковые данные — одинаковый снимок" }
        rels: { type: array, items: { type: string } }
        totals:
          type: object
          required: [atoms, pairs, isolated, core_atoms, unreviewed_pairs]
          properties:
            atoms: { type: integer }
            pairs: { type: integer, description: "Пары разных соседей по ручным и принятым связям" }
            isolated: { type: integer }
            core_atoms: { type: integer, description: "Атомы 2-ядра" }
            unreviewed_pairs: { type: integer, description: "Пары только по прежним машинным связям с неизвестной проверкой; в расчёт не входят" }
        nodes:
          type: array
          items:
            type: object
            required: [ref, label, neighbours, stage, unreviewed_neighbours]
            properties:
              ref: { type: string }
              label: { type: string }
              neighbours: { type: integer }
              stage: { type: string, enum: [seed, sprout, tree] }
              unreviewed_neighbours: { type: integer }
        cyclic_blocks:
          type: array
          items:
            type: object
            required: [id, atoms, size, pairs, criterion]
            properties:
              id: { type: string }
              atoms: { type: array, items: { type: string } }
              size: { type: integer }
              pairs: { type: integer }
              criterion: { type: string }
        tight_cores:
          type: array
          items:
            type: object
            required: [block, atoms, size, criterion]
            properties:
              block: { type: string }
              atoms: { type: array, items: { type: string } }
              size: { type: integer }
              criterion: { type: string }
        bridges:
          type: array
          items:
            type: object
            required: [ref, parts_after_removal, groups, criterion]
            properties:
              ref: { type: string }
              parts_after_removal: { type: integer }
              criterion: { type: string }
              groups:
                type: array
                items:
                  type: object
                  required: [atoms, cycle, path]
                  properties:
                    atoms: { type: array, items: { type: string } }
                    cycle: { type: array, items: { type: string } }
                    path: { type: array, items: { type: string } }
```

Run: `cmp docs/api/http-v1.openapi.yaml amemo/service/http-v1.openapi.yaml`
Expected: без вывода, код 0.

- [x] **Step 2: Write the failing test**

```python
"""GET /api/v1/graph/roles: роли на одном снимке, область до расчёта, карта /graph не меняется."""
import pytest

import contract
from amemo import db, records
from amemo.records import Item

V1 = "/api/v1"
OWNER = "person:ann"                      # человек службы в тестах (USER=ann)
AI = "model:ai"


def atom(key, about=()):
    return Item("atom", {"ref": f"@{key}", "kind": "fact", "key": key, "label": {"ru": f"Мысль {key}"},
                         "summary_plain": {"ru": key}, "codes": [], "about": list(about)})


@pytest.fixture
def nine(pg):
    db.prepare(pg)
    topic = records.commit(pg, [Item("entity", {"ref": "@topic", "entity_class": "project", "key": "topic",
                                                "label": {"ru": "Тема"}})], agent=OWNER).refs["@topic"]
    x = records.commit(pg, [atom("X", [topic])], agent=AI).refs["@X"]
    mine = records.commit(pg, [atom(k, [topic]) for k in "ABCDEFLO"], agent=OWNER).refs
    refs = {k: mine[f"@{k}"] for k in "ABCDEFLO"} | {"X": x}
    pairs = ["AB", "BC", "CA", "DE", "EF", "FD", "CX", "XD", "AL"]
    records.commit(pg, [], [{"rel": "refines", "src": refs[p[0]], "dst": refs[p[1]]} for p in pairs]
                   + [{"rel": "see_also", "src": refs["C"], "dst": refs["O"]}], agent=OWNER)
    return refs


def test_roles_over_http(serve, nine):
    client = serve()
    body = contract.check(client.get(f"{V1}/graph/roles"), "/graph/roles")
    assert body["scope"] == "all" and body["totals"]["atoms"] == 9 and body["totals"]["pairs"] == 9
    nodes = {n["ref"]: n for n in body["nodes"]}
    assert nodes[nine["X"]]["label"] == "Мысль X" and nodes[nine["O"]]["neighbours"] == 0
    assert [b["ref"] for b in body["bridges"]] == [nine["X"]]
    assert body == contract.check(client.get(f"{V1}/graph/roles"), "/graph/roles")       # тот же снимок


def test_mine_scope_over_http_hides_x(serve, nine):
    client = serve()
    body = contract.check(client.get(f"{V1}/graph/roles", params={"scope": "mine"}), "/graph/roles")
    assert body["totals"]["atoms"] == 8 and body["totals"]["pairs"] == 7 and body["bridges"] == []
    assert nine["X"] not in client.get(f"{V1}/graph/roles", params={"scope": "mine"}).text


def test_bad_scope_is_400(serve, nine):
    response = serve().get(f"{V1}/graph/roles", params={"scope": "theirs"})
    assert response.status_code == 400 and response.json()["code"] == "bad_request"


def test_full_map_keeps_every_node_and_edge_kind(serve, nine):
    """Роли не сужают карту: полный обзор по-прежнему содержит одиночный O, объект и рёбра about/see_also."""
    client = serve()
    graph = contract.check(client.get(f"{V1}/graph", params={"limit": "all"}), "/graph")
    refs = {n["ref"] for n in graph["nodes"]}
    assert set(nine.values()) <= refs and any(r.startswith("ent:") for r in refs)
    assert {"about", "see_also", "refines"} <= {e["rel"] for e in graph["edges"]}
```

- [x] **Step 3: Run test to verify it fails**

Run: `python -m pytest tests/test_service_graph_roles.py tests/test_service_contract.py -q`
Expected: FAIL. `test_roles_over_http` получает 404 (`contract.check` сообщает неописанный ответ). Тест полноты контракта `tests/test_service_contract.py` падает на отсутствующем маршруте `/graph/roles`. `test_full_map_keeps_every_node_and_edge_kind` уже PASS и фиксирует инвариант.

### Task 6: HTTP-вход и контракт — GREEN

**Files:**
- Modify: `amemo/api.py` (после `graph`, перед `# --- объекты ---`)
- Modify: `amemo/service/http_v1.py` (функция после `get_graph`, маршрут после `Route(f"{API}/graph", …)`)

- [x] **Step 1: API operation**

```python
def graph_roles(conn: psycopg.Connection, *, scope=None, owner: str, status=None) -> dict:
    """GraphRoles: recipes.graph_roles в области scope (all | mine | ai) с подписями атомов. owner — человек, чьи
    записи — «Мои» (передаёт транспорт). Чтение — в снимке соединения вызывающего."""
    scope = _enum(scope, "scope", recipes.ROLE_SCOPES, default="all")
    found = recipes.graph_roles(conn, scope=scope, owner=owner, statuses=_statuses(status))
    labels = _labels(conn, [node["ref"] for node in found["nodes"]])
    found.pop("recipe")
    found["nodes"] = [{**node, "label": labels[node["ref"]]["label"]} for node in found["nodes"]]
    return found
```

- [x] **Step 2: HTTP handler and route**

```python
def get_graph_roles(request: Request) -> JSONResponse:
    agent = request.state.agent
    owner = agent if agent.startswith("person:") else request.app.state.settings.agent   # шов IN-2
    with _heavy(request, snapshot=True) as conn:
        return JSONResponse(api.graph_roles(conn, scope=_q(request, "scope"), owner=owner,
                                            status=_many(request, "status")))
```

В списке маршрутов сразу после `Route(f"{API}/graph", get_graph, methods=["GET"]),`:

```python
    Route(f"{API}/graph/roles", get_graph_roles, methods=["GET"]),
```

- [x] **Step 3: Run tests**

Run: `python -m pytest tests/test_service_graph_roles.py tests/test_service_contract.py tests/test_service_read.py tests/test_v1_schema.py -q`
Expected: PASS. `api._enum` для неизвестной области поднимает `BadRequest`, и служба отвечает 400 `bad_request`.

- [x] **Step 4: Regenerate web types**

Run: `cd web && npm run api:types && npm run api:check`
Expected: `src/api/schema.d.ts` содержит `"/graph/roles"` и `GraphRoles`; `api:check` — без расхождений.

- [x] **Step 5: Commit**

```bash
git add amemo/api.py amemo/service/http_v1.py docs/api/http-v1.openapi.yaml amemo/service/http-v1.openapi.yaml \
  tests/test_service_graph_roles.py web/src/api/schema.d.ts
git commit -m "feat(service): GET /api/v1/graph/roles with scope before calculation"
```

### Task 7: Роль атома для UI — RED

**Files:**
- Test: `web/src/features/map/roles.test.ts`

- [x] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import type { components } from "../../api/schema";
import { roleOf } from "./roles";

type Roles = components["schemas"]["GraphRoles"];
const crit = "c";
// Девять атомов, область «Все»: X — переход между ABC и DEF
export const NINE_ROLES: Roles = {
  rules: "graph-roles/1",
  scope: "all",
  snapshot: "sha256:00",
  rels: ["answers", "contradicts", "depends_on", "example_of", "refines"],
  totals: { atoms: 9, pairs: 9, isolated: 1, core_atoms: 7, unreviewed_pairs: 1 },
  nodes: [
    ["A", 3, "tree", 1], ["B", 2, "sprout", 0], ["C", 3, "tree", 0], ["D", 3, "tree", 0], ["E", 2, "sprout", 0],
    ["F", 2, "sprout", 0], ["X", 2, "sprout", 0], ["L", 1, "sprout", 0], ["O", 0, "seed", 1],
  ].map(([ref, neighbours, stage, unreviewed_neighbours]) => ({
    ref: `atm:${ref}`, label: `Thought ${ref}`, neighbours, stage, unreviewed_neighbours,
  })) as Roles["nodes"],
  cyclic_blocks: [
    { id: "block:1", atoms: ["atm:A", "atm:B", "atm:C"], size: 3, pairs: 3, criterion: crit },
    { id: "block:2", atoms: ["atm:D", "atm:E", "atm:F"], size: 3, pairs: 3, criterion: crit },
  ],
  tight_cores: [],
  bridges: [
    {
      ref: "atm:X", parts_after_removal: 2, criterion: crit,
      groups: [
        { atoms: ["atm:A", "atm:B", "atm:C", "atm:L"], cycle: ["atm:B", "atm:A", "atm:C"], path: ["atm:X", "atm:C"] },
        { atoms: ["atm:D", "atm:E", "atm:F"], cycle: ["atm:E", "atm:D", "atm:F"], path: ["atm:X", "atm:D"] },
      ],
    },
  ],
};

describe("roleOf", () => {
  it("reads the bridge with one path into each group", () => {
    const role = roleOf(NINE_ROLES, "atm:X");
    expect(role).toMatchObject({ neighbours: 2, stage: "sprout", block: null, core: null });
    expect(role?.bridge?.groups.map((g) => g.path.map((step) => step.label))).toEqual([
      ["Thought X", "Thought C"],
      ["Thought X", "Thought D"],
    ]);
  });
  it("reads the cyclic group of a member", () => {
    expect(roleOf(NINE_ROLES, "atm:B")?.block).toMatchObject({ id: "block:1", size: 3 });
  });
  it("keeps an isolated thought as a seed with its unreviewed link apart", () => {
    expect(roleOf(NINE_ROLES, "atm:O")).toMatchObject({ neighbours: 0, stage: "seed", unreviewed: 1, bridge: null });
  });
  it("returns null for an atom outside the scope", () => {
    expect(roleOf(NINE_ROLES, "atm:hidden")).toBeNull();
  });
});
```

- [x] **Step 2: Run test to verify it fails**

Run: `cd web && npx vitest run src/features/map/roles.test.ts`
Expected: FAIL, `Failed to resolve import "./roles"`.

### Task 8: Роль атома для UI — GREEN

**Files:**
- Create: `web/src/features/map/roles.ts`
- Modify: `web/src/api/queries/index.ts` (рядом с `graph`/`overview`)

- [x] **Step 1: Implement**

`web/src/features/map/roles.ts`:

```ts
// Роль одного атома из ответа /graph/roles: чистая выборка без DOM.
import type { components } from "../../api/schema";

type Roles = components["schemas"]["GraphRoles"];
export type RoleScope = "all" | "mine" | "ai";
export interface Step {
  ref: string;
  label: string;
}
export interface AtomRole {
  neighbours: number;
  stage: "seed" | "sprout" | "tree";
  unreviewed: number;
  block: { id: string; size: number; atoms: Step[] } | null;
  core: { size: number; atoms: Step[] } | null;
  bridge: { groups: { atoms: Step[]; path: Step[] }[] } | null;
  snapshot: string;
}

export function roleOf(roles: Roles, ref: string): AtomRole | null {
  const labels = new Map(roles.nodes.map((n) => [n.ref, n.label]));
  const node = roles.nodes.find((n) => n.ref === ref);
  if (!node) return null;
  const steps = (refs: string[]): Step[] => refs.map((r) => ({ ref: r, label: labels.get(r) ?? r }));
  const block = roles.cyclic_blocks.find((b) => b.atoms.includes(ref));
  const core = roles.tight_cores.find((c) => c.atoms.includes(ref));
  const bridge = roles.bridges.find((b) => b.ref === ref);
  return {
    neighbours: node.neighbours,
    stage: node.stage,
    unreviewed: node.unreviewed_neighbours,
    block: block ? { id: block.id, size: block.size, atoms: steps(block.atoms) } : null,
    core: core ? { size: core.size, atoms: steps(core.atoms) } : null,
    bridge: bridge
      ? { groups: bridge.groups.map((g) => ({ atoms: steps(g.atoms), path: steps(g.path) })) }
      : null,
    snapshot: roles.snapshot,
  };
}
```

В `q` (`web/src/api/queries/index.ts`) после `overview`:

```ts
  /** Роли атомов в смысловой проекции области: отдельный запрос, раскладку карты не трогает. */
  graphRoles: (scope: "all" | "mine" | "ai" = "all") =>
    queryOptions({
      queryKey: ["graph-roles", scope],
      queryFn: async () => data(await api.GET("/graph/roles", { params: { query: { scope } } })),
      staleTime: 60_000,
    }),
```

- [x] **Step 2: Run test**

Run: `cd web && npx vitest run src/features/map/roles.test.ts && npm run typecheck`
Expected: PASS, typecheck без ошибок.

- [x] **Step 3: Commit**

```bash
git add web/src/features/map/roles.ts web/src/features/map/roles.test.ts web/src/api/queries/index.ts
git commit -m "feat(web): read an atom's graph role from /graph/roles"
```

### Task 9: Блок роли в карточке карты — RED

**Files:**
- Modify: `web/src/mocks/handlers-c.ts` (обработчик в начале `handlersC`)
- Test: `web/src/features/map/MapCard.test.tsx`

- [x] **Step 1: MSW handler**

В `handlersC` первым элементом:

```ts
  http.get("/api/v1/graph/roles", () =>
    HttpResponse.json({
      rules: "graph-roles/1", scope: "all", snapshot: "sha256:mock", rels: [],
      totals: { atoms: 0, pairs: 0, isolated: 0, core_atoms: 0, unreviewed_pairs: 0 },
      nodes: [], cyclic_blocks: [], tight_cores: [], bridges: [],
    }),
  ),
```

- [x] **Step 2: Write the failing test**

```tsx
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { server } from "../../mocks/node";
import { renderWithApp } from "../../test/render";
import { buildMap } from "./model";
import { NINE_ROLES } from "./roles.test";
import { MapCard } from "./MapCard";

const graph = {
  ref: null, truncated: false, total: 9,
  nodes: NINE_ROLES.nodes.map((n) => ({
    ref: n.ref, label: n.label, kind_or_class: "note", family: "work" as const, status: "draft",
    pending: false, degree: n.neighbours,
  })),
  edges: [["A", "B"], ["B", "C"], ["C", "A"], ["D", "E"], ["E", "F"], ["F", "D"], ["C", "X"], ["X", "D"], ["A", "L"]]
    .map(([a, b]) => ({ src: `atm:${a}`, dst: `atm:${b}`, rel: "refines", confidence: null })),
};

describe("MapCard role", () => {
  beforeEach(() => server.use(http.get("/api/v1/graph/roles", () => HttpResponse.json(NINE_ROLES))));

  it("explains a bridge with one path into each group and follows a step", async () => {
    const model = buildMap(graph);
    const follow = vi.fn();
    renderWithApp(<MapCard node={model.byId.get("atm:X")!} model={model} onFollow={follow} />);
    const role = await screen.findByRole("region", { name: /role in memory/i });
    expect(within(role).getByText(/sprout · 2 neighbours/i)).toBeVisible();
    expect(within(role).getByText(/every path between these groups passes through this thought/i)).toBeVisible();
    await userEvent.click(within(role).getByRole("button", { name: "Thought D" }));
    expect(follow).toHaveBeenCalledWith("atm:D");
  });

  it("shows a seed with zero neighbours and the unreviewed link apart", async () => {
    const model = buildMap(graph);
    renderWithApp(<MapCard node={model.byId.get("atm:O")!} model={model} onFollow={() => {}} />);
    const role = await screen.findByRole("region", { name: /role in memory/i });
    expect(within(role).getByText(/seed · 0 neighbours/i)).toBeVisible();
    expect(within(role).getByText(/1 more link awaits review/i)).toBeVisible();
  });

  it("does not change the map model while roles load", async () => {
    const model = buildMap(graph);
    const before = JSON.stringify(model.nodes);
    renderWithApp(<MapCard node={model.byId.get("atm:C")!} model={model} onFollow={() => {}} />);
    await screen.findByRole("region", { name: /role in memory/i });
    expect(JSON.stringify(model.nodes)).toBe(before);                      // радиус и состав атомов прежние
  });
});
```

- [x] **Step 3: Run test to verify it fails**

Run: `cd web && npx vitest run src/features/map/MapCard.test.tsx`
Expected: FAIL, `Unable to find role="region" and name /role in memory/i`.

### Task 10: Блок роли в карточке карты — GREEN

**Files:**
- Modify: `web/src/features/map/MapCard.tsx`, `web/src/features/map/map.css`, `web/src/i18n/en.json`, `web/src/i18n/ru.json`

- [x] **Step 1: i18n (keys under the existing `map` object)**

`en.json`:

```json
"role_title": "Role in memory",
"role_stage_seed": "Seed",
"role_stage_sprout": "Sprout",
"role_stage_tree": "Tree",
"role_line_one": "{{stage}} · {{count}} neighbour",
"role_line_other": "{{stage}} · {{count}} neighbours",
"role_unreviewed_one": "{{count}} more link awaits review and is not counted",
"role_unreviewed_other": "{{count}} more links await review and are not counted",
"role_block": "In a cyclic group of {{count}} thoughts: removing one still leaves a way around",
"role_core": "In a tight core of {{count}} thoughts, each with at least 3 neighbours inside it",
"role_bridge": "Every path between these groups passes through this thought",
"role_group": "Group of {{count}}"
```

`ru.json`:

```json
"role_title": "Роль в памяти",
"role_stage_seed": "Семя",
"role_stage_sprout": "Росток",
"role_stage_tree": "Дерево",
"role_line_one": "{{stage}} · {{count}} сосед",
"role_line_few": "{{stage}} · {{count}} соседа",
"role_line_many": "{{stage}} · {{count}} соседей",
"role_line_other": "{{stage}} · {{count}} соседа",
"role_unreviewed_one": "Ещё {{count}} связь ждёт проверки и не учитывается",
"role_unreviewed_few": "Ещё {{count}} связи ждут проверки и не учитываются",
"role_unreviewed_many": "Ещё {{count}} связей ждут проверки и не учитываются",
"role_unreviewed_other": "Ещё {{count}} связи ждут проверки и не учитываются",
"role_block": "В циклической группе из {{count}} мыслей: без любой одной остаётся обходной путь",
"role_core": "В тесном ядре из {{count}} мыслей, у каждой не меньше 3 соседей внутри",
"role_bridge": "Все пути между этими группами проходят через эту мысль",
"role_group": "Группа из {{count}}"
```

- [x] **Step 2: Component**

В `MapCard.tsx`: добавить импорты `import { roleOf, type RoleScope } from "./roles";`, расширить пропсы `scope?: RoleScope` (по умолчанию `"all"`, шов IN-3) и отрисовать `<RoleBlock>` между `.mapcard__acts` и кнопкой связей для атомов (`!node.object && !node.id.startsWith("@")`):

```tsx
        {!node.object && !node.id.startsWith("@") && (
          <RoleBlock id={node.id} scope={scope} onFollow={onFollow} />
        )}
```

Компонент в том же файле:

```tsx
function RoleBlock({ id, scope, onFollow }: { id: string; scope: RoleScope; onFollow: (id: string) => void }) {
  const { t } = useTranslation();
  const titleId = useId();
  const roles = useQuery(q.graphRoles(scope));
  const role = roles.data ? roleOf(roles.data, id) : null;
  if (!role) return null;
  const stage = t(`map.role_stage_${role.stage}`);
  return (
    <section className="mapcard__role" aria-labelledby={titleId} data-snapshot={role.snapshot}>
      <h4 id={titleId}>{t("map.role_title")}</h4>
      <p>{t("map.role_line", { stage, count: role.neighbours })}</p>
      {role.unreviewed > 0 && <p className="muted">{t("map.role_unreviewed", { count: role.unreviewed })}</p>}
      {role.core ? (
        <p>{t("map.role_core", { count: role.core.size })}</p>
      ) : (
        role.block && <p>{t("map.role_block", { count: role.block.size })}</p>
      )}
      {role.bridge && (
        <>
          <p>{t("map.role_bridge")}</p>
          <ul className="mapcard__paths">
            {role.bridge.groups.map((group) => (
              <li key={group.atoms[0].ref}>
                <span className="muted">{t("map.role_group", { count: group.atoms.length })}: </span>
                {group.path.slice(1).map((step) => (
                  <button key={step.ref} type="button" className="navlink" onClick={() => onFollow(step.ref)}>
                    {step.label}
                  </button>
                ))}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
```

`map.css`:

```css
.mapcard__role { border-top: 1px solid var(--line); padding-top: 8px; display: grid; gap: 4px; }
.mapcard__role h4 { font-size: 13px; margin: 0; }
.mapcard__paths { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
```

(Если токена `--line` нет, взять тот, которым уже разделены секции `.mapcard`, — `grep -n "border" web/src/features/map/map.css`.)

- [x] **Step 3: Run tests**

Run: `cd web && npx vitest run src/features/map && npm run typecheck && npm run lint`
Expected: PASS (`roles.test.ts`, `MapCard.test.tsx`, существующие `MemoryMap.test.tsx`, `model.test.ts`). Lint без ошибок.

- [x] **Step 4: Commit**

```bash
git add web/src/features/map/MapCard.tsx web/src/features/map/MapCard.test.tsx web/src/features/map/map.css \
  web/src/i18n/en.json web/src/i18n/ru.json web/src/mocks/handlers-c.ts
git commit -m "feat(web): explain an atom's role in the map card"
```

### Task 11: Одинаковые итоги API и UI на настоящей службе — RED → GREEN

**Files:**
- Test: `web/e2e/service/graph-roles.spec.ts`

- [x] **Step 1: Write the test**

```ts
import { expect, test } from "@playwright/test";
import type { components } from "../../src/api/schema";

test.use({ reducedMotion: "reduce" });

test("the map card shows the same role as /graph/roles and the map stays complete", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("amemo.locale", "en"));
  const roles: components["schemas"]["GraphRoles"] = await (await page.request.get("/api/v1/graph/roles")).json();
  const full: components["schemas"]["GraphResult"] = await (
    await page.request.get("/api/v1/graph", { params: { limit: "all" } })
  ).json();
  const onMap = new Set(full.nodes.map((n) => n.ref));
  expect(roles.nodes.every((n) => onMap.has(n.ref))).toBe(true);       // каждый атом роли есть на полной карте
  const linked = roles.nodes.find((n) => n.neighbours > 0);
  if (!linked) throw new Error("Seeded sample has no semantic links");
  await page.goto(`./?center=${encodeURIComponent(linked.ref)}`);
  const role = page.getByRole("region", { name: "Role in memory" });
  await expect(role).toBeVisible();
  await expect(role).toContainText(`${linked.neighbours} neighbour`);
  await expect(role).toHaveAttribute("data-snapshot", roles.snapshot);
});
```

- [x] **Step 2: Run against an isolated base**

Run (пустая база на тестовом сервере, см. §4):
`cd web && npm run build && AMEMO_DSN=postgresql://test:test@localhost:5433/amemo_roles_e2e npx playwright test -c playwright.service.config.ts graph-roles.spec.ts`

Expected до задач 6–10 (на чистом `67ac07d`): FAIL — 404 на `/api/v1/graph/roles`. После задач 6–10: PASS. Если `?center=` не открывает карточку выбранного атома, открыть её тем же способом, что `web/e2e/service/map-links.spec.ts` (щелчок по строке связи хаба), и не менять продуктовый код ради теста.

- [x] **Step 3: Regressions of the map**

Run: `cd web && AMEMO_DSN=postgresql://test:test@localhost:5433/amemo_roles_e2e npx playwright test -c playwright.service.config.ts map-links.spec.ts service.spec.ts && npx playwright test map.spec.ts map-framing.spec.ts map-history.spec.ts`
Expected: PASS. Раскладка, «Вместить», возврат камеры и полная карта не изменились.

- [x] **Step 4: Commit**

```bash
git add web/e2e/service/graph-roles.spec.ts
git commit -m "test(e2e): the map card and /graph/roles agree on a real service"
```

### Task 12: Проверка перед готовностью

- [x] Полный набор Python: `python -m pytest tests/test_graph_roles.py tests/test_recipes_graph_roles.py tests/test_service_graph_roles.py tests/test_recipes_graph.py tests/test_service_read.py tests/test_service_contract.py -q`. Ожидается PASS. Приложить вывод.
- [x] Web: `cd web && npm test && npm run typecheck && npm run lint && npm run api:check`. Ожидается PASS.
- [x] Обновить индексы (AGENTS.md): `graphify update .` и `python3 tools/index-text.py build`.
- [x] Предъявить исходный RED (задачи 1, 3, 5, 7, 9, 11) и свежий GREEN. Для UI — снимок карточки X и O в светлой и тёмной темах на девяти атомах из MSW. Исторический чекбокс не считается доказательством.
- [x] Отметить в [плане полного цикла](2026-12-04-amemo-full-cycle.md) поставку «Роль в графе и статистика» как частично закрытую: расчёт, API и карточка готовы, «О хранилище» и IN-1/IN-2 открыты.

## 5. Когда приходят входы других исполнителей

- **IN-1 пришёл:** заменить тело `recipes._link_review_class` (или расширить запрос `graph_roles` чтением документированного контракта). Добавить в `tests/test_recipes_graph_roles.py` кейсы: принятая машинная связь входит в `pairs`; ожидающий кандидат O→A через операцию предложения не виден нигде (O: 0/0); отозванная и устаревшая связи не меняют показатели. Кейс `test_review_seam_classifies_by_author_until_the_lifecycle_contract` переписать на новый контракт.
- **IN-2 пришёл:** заменить `_ATOM_AUTHOR_SQL` на источник авторства. `test_other_person_and_imported_atoms_are_only_in_all` и `test_mine_scope_hides_the_ai_atom_everywhere` должны остаться зелёными без правки ожиданий.
- **IN-3 пришёл:** MemoryMap передаёт текущую область в `MapCard scope`. Добавить в `MapCard.test.tsx` кейс `scope="mine"`: у C 2 соседа, перехода нет.

## Self-review

- Требования п. 2 «Приёмки через TDD»: девять атомов, «Мои», G, B–E, пустая база, веер и кольцо 12 покрыты задачами 1, 3 и 5. K4 и длинная цепь добавлены по брифу. Объект `about`, второе отношение A–B, кандидат O→A (через неизвестную проверку до IN-1) и `see_also` проверены в задаче 3.
- Область и права: фильтр до расчёта, отсутствие X в «Моих» во всех полях (задачи 1, 3, 5). Одиночные атомы входят в `nodes`. Полнота `/graph` и прежние рёбра всех видов закреплены задачами 5 и 11. Раскладка не меняется (задачи 10 и 11).
- Старые машинные рёбра с неизвестной проверкой учтены отдельно (`unreviewed_*`). Авторство и происхождение не переписываются, план только читает их.
- Имена согласованы: `graph_roles.compute`, `recipes.graph_roles(conn, *, scope, owner, statuses)`, `recipes.ROLE_SCOPES`, `recipes._link_review_class`, `api.graph_roles(conn, *, scope, owner, status)`, `q.graphRoles(scope)`, `roleOf(roles, ref)`, схема `GraphRoles`.
