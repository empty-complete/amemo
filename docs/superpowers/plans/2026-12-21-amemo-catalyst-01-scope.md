# Каталист 01 · Доступ, память и авторство — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Применять границы владельца во всех путях чтения, развести размещение, автора версии и назначение памяти.

**Architecture:** Служба вычисляет область перед запросом. Новые локальные таблицы связывают роли кристаллов и назначение памяти с ID. Подпись версии читается отдельно от доказательств происхождения.

**Tech Stack:** PostgreSQL 18, Python, psycopg, Starlette, React, pytest, Vitest

---

[Итоговая спецификация](../specs/2026-12-21-amemo-catalyst-design.md), разделы 1–4, 12. Исходная точка — `main` на `6ac988c0`.

## Границы и файлы

- Создать пакет `amemo/catalyst/` с пустым `__init__.py`. Миграция `amemo/sql/0045_catalyst_scope.sql` вводит назначения, политику, разделы памяти и метаданные авторства. Метаданные опубликованной ревизии требуют явного формата обмена, остальное остаётся локальным.
- `amemo/visibility.py` уже скрывает запрещённые кристаллы и private для облака. Существующее `visibility.keep` обслуживает перенос скрытых ссылок. Не применять это исключение для чтения агентом.
- `amemo/authorship.py` сохраняет `origins`, `origin_sql` и `origin_persons` для импорта и защиты проверки. `amemo/agents/lessons.py` продолжает обслуживать технические уроки.
- Настройки размещаются в `web/src/features/keeper/KeeperSettings.tsx`. Не перестраивать оболочку.

## Как выполнять

Работать в чистой ветке `feat/catalyst-01-scope` от базы с зависимостями. Имена миграций рассчитаны на порядок 01–07. Перед началом занять следующий свободный номер в `amemo/sql/`, не менять применённые миграции. Для новой таблицы указать класс в `amemo/sync_schema.py` и проверить `tests/test_sync_tables.py`, для секретов проверить `amemo/backup.py`. ID создавать через `amemo/ids.py`.

Тесты и полные сборки выполняют только GitHub Actions согласно `AGENTS.md`. Для первого красного шага создать черновой PR в `main` из ветки с тестом. Проверка `commits` на push проверяет только сообщения коммитов. Следующие push обновляют тот же PR. В шагах ниже «красный» означает отказ указанного сценария по ожидаемой причине, «зелёный» — успешную проверку того же сценария и регрессий на новом HEAD.

```bash
git push --set-upstream origin HEAD
gh pr create --draft --base main --fill
gh pr checks --watch --fail-fast
```

Для каждого изменения HTTP синхронно править `docs/api/http-v1.openapi.yaml`, поставляемую копию `amemo/service/http-v1.openapi.yaml` и `web/src/api/schema.d.ts` через `npm --prefix web run api:types`. Регистрация обработчиков в `amemo/service/app.py`, сверка в `tests/test_service_contract.py`. Строки интерфейса в `web/src/i18n/ru.json` и `web/src/i18n/en.json`. Ответы об ошибке не выдают чужие данные.

### Task 1. Пересекать права до чтения

**Files:** Создать `amemo/catalyst/scope.py` и `amemo/service/http_catalyst.py`. Изменить `amemo/visibility.py`, `amemo/search.py`, `amemo/lookup.py`, `amemo/recipes.py`, `amemo/service/mcp.py`, `amemo/maintenance/scan.py`. Тест — `tests/test_catalyst_scope.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_scope.py`.

```python
from amemo.catalyst.scope import effective

def test_forbidden_beats_selection_and_empty_stays_empty():
    acl = {"a": "service", "b": "read", "c": "deny"}
    assert effective(acl, {"a", "b", "c"}, {"b", "c"}) == frozenset({"b"})
    assert not effective(acl, {"a"}, set())
    assert not effective(acl, {"b"}, None, service=True)
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_scope.py` и `git commit -m "test(catalyst): intersect crystal permissions before retrieval"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие `effective`, затем пустая выдача при отсутствии пересечения.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def effective(policy, granted, selected, *, service=False):
    modes = {"service"} if service else {"service", "read"}
    allowed = frozenset(c for c in granted if policy.get(c, "service") in modes)
    return allowed if selected is None else allowed.intersection(selected)
```

- [ ] **4.** Ввести `catalyst_policy(owner, crystal, mode, priority, epoch)` с ключом пары, режимами `deny/read/service` и проверкой значений. Новые локальные настройки выдавать только владельцу через `GET/PUT /api/v1/catalyst/policy` с ожидаемой эпохой. На смене настроек инвалидировать производные данные в той же транзакции.

- [ ] **5.** Сначала пересечь права текущего сеанса, серверную выдачу, границы роли и ранее выданные ограничения. Применить `effective`. На пустом результате вернуть пустую выборку. Отдельно ограничить атомы и поля, включая фрагмент. Передавать границы через явный контекст запуска в каждый воркер, при вложенном `visibility.using` пересекать с внешней областью.

- [ ] **6.** Включить предикат в обе ветки поиска до ранжирования и LIMIT, прямое разрешение ссылок, соседей, статистику, документы и подбор дублей. Публикация, черновики обзора, обычный обход и чтение очереди проверяют свою операцию заново. Добавить проверку к `amemo/maintenance/runner.py`, `amemo/maintenance/verify.py` и `amemo/duplicates.py` до любого побочного эффекта.

- [ ] **7.** В `web/src/features/keeper/CrystalPolicy.tsx` показать три режима, автоматический приоритет и запрет от сервера. Проверить через `web/src/features/keeper/KeeperSettings.test.tsx`, что запрет сохраняется после перезапуска и вызова из чата.

- [ ] **8. Проверить сквозной случай.** В `tests/test_cloud_access.py` и `tests/test_maintenance_scan.py` поместить наиболее релевантную запись за границей, запросить одну запись. Выдача, граф и счётчики совпадают с базой без неё. Прямой запрос и запрос через связь не раскрывают ID.

- [ ] **9. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): intersect crystal permissions before retrieval"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 2. Создать системные назначения и маршрутизацию

**Files:** Создать `amemo/catalyst/destinations.py`, изменить `amemo/crystals.py`, `amemo/db.py`, `amemo/service/mcp.py`, `amemo/cloud_scope.py`, `amemo/service/http_v1.py`, `web/src/features/write/place.ts`. Тест — `tests/test_catalyst_destinations.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_destinations.py`.

```python
import pytest
from amemo.catalyst.destinations import destination

def test_no_fallback_when_selected_target_is_forbidden():
    args = {"external": True, "defaults": {"agent_inbox": "i"}, "allowed": {"i", "p"}}
    assert destination(None, None, **args) == "i"
    assert destination(None, "p", **args) == "p"
    with pytest.raises(PermissionError):
        destination("x", "p", **args)
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_destinations.py` и `git commit -m "test(catalyst): route new records by trusted origin and explicit destination"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие маршрутизатора.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def destination(explicit, bound, *, external, defaults, allowed):
    target = explicit if explicit is not None else bound
    if target is None:
        target = defaults["agent_inbox" if external else "inbox"]
    if target not in allowed:
        raise PermissionError("destination_unavailable")
    return target
```

- [ ] **4.** Создать `catalyst_destination(owner, purpose, crystal)` с уникальными парами владельца и назначения, владельца и кристалла. При готовности личной базы под блокировкой создать недостающие назначения один раз. При конфликте имён брать свободное имя, не присваивать роль чужому кристаллу. В командной базе пропустить.

- [ ] **5.** В классификации создателя использовать проверенный сеанс. Вызвать маршрутизатор для новой записи в интерфейсе и MCP перед проверкой облачной выдачи. Память пишет только внутренний путь по назначению `catalyst`. Редактирование, импорт и синхронизация не проходят через выбор входящих.

- [ ] **6.** Защитить слияние или удаление назначенного кристалла до явной смены назначения. Сохранить привязки `.amemo.toml`, обработку отказов при недоступном проекте и ручную раскладку из «От агентов».

- [ ] **7. Проверить сквозной случай.** Дважды открыть новую и обновлённую базы, переименовать «От агентов», отправить внешнюю заметку. Проверить ID, три разные цели, отсутствие дублей и прежнее расположение старых атомов в `tests/test_crystals.py` и `tests/test_mcp.py`.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): route new records by trusted origin and explicit destination"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 3. Выделить память и согласие на профиль

**Files:** Создать `amemo/catalyst/memory_policy.py`, изменить `amemo/agents/memory.py`, `amemo/agents/chat.py`, `amemo/agents/lessons.py`, `amemo/service/http_catalyst.py`, `web/src/features/keeper/CatalystMemory.tsx` и `web/src/features/connections/WizardGate.tsx`. Тест — `tests/test_catalyst_memory_policy.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_memory_policy.py`.

```python
from amemo.catalyst.memory_policy import recallable

def test_profile_requires_consent_and_every_source():
    row = {"partition": "a", "purpose": "profile", "sources": ["x", "y"]}
    assert recallable(row, "a", {"x", "y"}, True)
    assert not recallable(row, "a", {"x"}, True)
    assert not recallable(row, "a", {"x", "y"}, False)
    assert not recallable(row, "b", {"x", "y"}, True)
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_memory_policy.py` и `git commit -m "test(catalyst): partition memory and enforce revocable profile consent"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие проверки зависимостей.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def recallable(row, partition, visible, consent):
    return (row["partition"] == partition and not row.get("forgotten", False)
            and (row["purpose"] != "profile" or consent)
            and row["sources"] is not None
            and set(row["sources"]).issubset(visible))
```

- [ ] **4.** Ввести `catalyst_memory_item(owner, atom, partition, purpose, forgotten)`, `catalyst_dependency(owner, result_id, source_revision)` и согласие `catalyst_consent(owner, profile, epoch)`. Старую таблицу `catalyst_memory` оставить техническим урокам. Для неизвестных оснований использовать значение unknown с запретом автоматической подстановки.

- [ ] **5.** Перевести `_recent`, `_found`, `recall` и `write` на принадлежность к назначению и разделу. В записи наблюдения использовать только проверенные службой основания. Доступные версии для `recallable` вычислять из текущей области. Для старых заметок предложить владельцу просмотр и явное включение без массового переноса.

- [ ] **6.** Оформить отдельные действия согласия, исправления, удаления, отключения и запрета повторного выделения. При отзыве закрыть зависимые выводы, индексы, быстрые подсказки, цитаты прежних ответов и активные токены. Обрабатывать зависимые результаты транзитивно с множеством посещённых ID. При отсутствии прав на часть блока скрывать весь блок.

- [ ] **7. Проверить сквозной случай.** В `tests/test_keeper_memory.py` изменить запись владельцем и отдельно дать Каталисту исправить личный атом. В память входит только первая. Отозвать один из двух источников, повторить поиск из нового чата и чтение старого ответа. Закрытое наблюдение не появляется.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): partition memory and enforce revocable profile consent"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 4. Подписывать открытую ревизию и фильтровать текущую

**Files:** Создать `amemo/catalyst/credits.py`. Изменить `amemo/authorship.py`, `amemo/api.py`, `amemo/folders.py`, `amemo/records.py`, `amemo/review.py`, `amemo/maintenance/verify.py`, `amemo/sync_docs.py`, `amemo/sync.py`, `amemo/bundle.py`, `web/src/ui/format.ts` и `web/src/features/record/RecordPage.tsx`. Тест — `tests/test_authorship.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_authorship.py`.

```python
def test_version_and_origin_are_independent(kb):
    from amemo.catalyst.credits import current_writer
    ref = write(kb, "Первая версия", OWNER)
    edit(kb, ref, "Новая версия", MODEL)
    assert current_writer(kb, ref) == MODEL
    assert authorship.origins(kb, [ref])[ref] == OWNER
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_authorship.py` и `git commit -m "test(catalyst): attribute displayed revisions independently of provenance"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие `current_writer` при сохранённом первоначальном авторе.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
from uuid import UUID

from amemo import authorship


def current_writer(conn, ref):
    row = conn.execute(
        "SELECT CASE WHEN w.revision IS NOT NULL THEN w.writer "
        f"WHEN r.n = 1 THEN {authorship.origin_sql('atom', 'r.atom_id')} "
        "WHEN a.kind = 'migration' THEN NULL ELSE c.agent END FROM atom_current r "
        "JOIN changeset c ON c.id = r.changeset_id "
        "LEFT JOIN activity a ON a.id = c.activity "
        "LEFT JOIN catalyst_credit w ON w.revision = r.id "
        "WHERE r.atom_id = %s", (UUID(ref.split(":", 1)[1]),)
    ).fetchone()
    return row[0] if row else None
```

- [ ] **4.** Создать `catalyst_credit(revision PK, writer, role, observed_model, effort, restored_from)`. Для прежних данных уметь различать неизвестного автора и отсутствие метаданных. Только доверенная запись службы с привязкой к версии или подтверждённый импорт. При переносе чужих последующих ревизий без подтверждённого автора записывать явный NULL в writer, чтобы не приписать текст импортёру. Для первой импортированной версии использовать проверенное происхождение из `origin_sql`.

- [ ] **5.** Выделить выражение текущего автора через `atom_current` в `authorship.scope_condition` и использовать до LIMIT во всех каналах. Убрать зависимость узла памяти и признака `library` от класса автора. Сохранить функции происхождения для `bundle.py`. Запрет самопроверки учитывает и происхождение, и автора проверяемой версии.

- [ ] **6.** При принятии неизменённого предложения сверить тело с серверным отпечатком и скопировать автора из предложения. При правке владельцем сменить подпись. В `tests/test_revert.py` проверить восстановление из старой ревизии с прежним автором текста и новым действующим лицом. Обмен не принимает произвольную подпись клиента и не раскрывает данные подключения.

- [ ] **7.** В карточке, выдаче, фильтрах и истории брать одну подпись для нужной версии. В `web/src/features/record/RecordPage.test.tsx` проверить модель с усилием, агент без модели, человека и неизвестного автора. Обновить прежние ожидания фильтров в `tests/test_authorship.py`, сохранив тесты неизменяемого происхождения.

- [ ] **8. Проверить сквозной случай.** Проверить ожидающую, отклонённую и принятую правки. Текущая версия следует `atom_current`. Подтверждение ревизии не создаёт ещё одну. Все старые проверки импорта, синхронизации, подтверждения и отказа в самопроверке сохраняются.

- [ ] **9. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): attribute displayed revisions independently of provenance"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

## Приёмка и возврат

- [ ] В `tests/test_service_crystals.py` сравнить вызовы одного владельца, двух внешних клиентов и серверной копии. Запрет, отказ профилирования и новое имя не меняют маршрут существующей записи.
- [ ] Перед переключением фильтра перенести чтение памяти на разделы. При возврате версии приложения отключить новые поручения и сохранить запреты на сервере. Откат не удаляет кристаллы и не переписывает ревизии.

- [ ] Обновить индексы через `graphify update .` и `python3 tools/index-text.py build`. Сверить изменения с `git diff --stat origin/main...HEAD` и приложить к PR результаты Actions для последнего коммита, включая проверки обновления базы.
