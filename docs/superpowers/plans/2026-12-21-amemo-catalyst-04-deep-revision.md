# Каталист 04 · Глубокая ревизия — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Запускать `/deep_revision` на выбранной области, сохранять отчёты и перепроверять только затронутые выводы.

**Architecture:** Отдельный путь читает согласованный срез и передаёт ограниченные порции специалистам. Запись разрешена только в служебный журнал и отчёты. Полный режим отключает повторное использование выводов.

**Tech Stack:** PostgreSQL, Python, Starlette, React, pytest, Playwright

---

[Итоговая спецификация](../specs/2026-12-21-amemo-catalyst-design.md), разделы 6, 8, 12. Зависимости — [план 01](2026-12-21-amemo-catalyst-01-scope.md), [план 02](2026-12-21-amemo-catalyst-02-runtime.md), [план 03](2026-12-21-amemo-catalyst-03-dialogue.md).

## Границы и файлы

- Создать `amemo/catalyst/revision/` с `__init__.py`, `scope.py`, `amemo/catalyst/revision/snapshot.py`, `findings.py`, `incremental.py` и `reports.py`. Миграция `amemo/sql/0048_catalyst_revision.sql` хранит локальные отчёты, зависимости и позиции чтения.
- Старые `amemo/maintenance/runner.py` и `amemo/maintenance/scan.py` изменяют состояние. `amemo/api.py` при обычном поиске журналирует обращения. Не вызывать их для ревизии. Отделить читающую транзакцию от транзакции служебного результата.
- Сохранить путь jobs 02. Поддержать `intent=deep_revision`, объекты выбора 03 и `mode=incremental|full`.

## Как выполнять

Работать в чистой ветке `feat/catalyst-04-deep-revision` от базы с зависимостями. Имена миграций рассчитаны на порядок 01–07. Перед началом занять следующий свободный номер в `amemo/sql/`, не менять применённые миграции. Для новой таблицы указать класс в `amemo/sync_schema.py` и проверить `tests/test_sync_tables.py`, для секретов проверить `amemo/backup.py`. ID создавать через `amemo/ids.py`.

Тесты и полные сборки выполняют только GitHub Actions согласно `AGENTS.md`. Для первого красного шага создать черновой PR в `main` из ветки с тестом. Проверка `commits` на push проверяет только сообщения коммитов. Следующие push обновляют тот же PR. В шагах ниже «красный» означает отказ указанного сценария по ожидаемой причине, «зелёный» — успешную проверку того же сценария и регрессий на новом HEAD.

```bash
git push --set-upstream origin HEAD
gh pr create --draft --base main --fill
gh pr checks --watch --fail-fast
```

Для каждого изменения HTTP синхронно править `docs/api/http-v1.openapi.yaml`, поставляемую копию `amemo/service/http-v1.openapi.yaml` и `web/src/api/schema.d.ts` через `npm --prefix web run api:types`. Регистрация обработчиков в `amemo/service/app.py`, сверка в `tests/test_service_contract.py`. Строки интерфейса в `web/src/i18n/ru.json` и `web/src/i18n/en.json`. Ответы об ошибке не выдают чужие данные.

### Task 1. Границы и снимок

**Files:** Добавить `amemo/catalyst/revision/scope.py` и `amemo/catalyst/revision/snapshot.py`. Изменить `amemo/catalyst/orchestrator.py`, `amemo/service/http_catalyst.py` и `web/src/features/chat/Composer.tsx`. Тест — `tests/test_deep_revision_scope.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_deep_revision_scope.py`.

```python
from amemo.catalyst.revision.scope import restrict

def test_explicit_scope_never_becomes_global():
    rows = [("a", "m"), ("b", "s"), ("c", "m")]
    assert restrict(rows, {"m"}, {"a", "b"}) == {"a"}
    assert restrict(rows, {"m"}, set()) == set()
    assert restrict(rows, {"m", "s"}, None) == {"a", "b", "c"}
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_deep_revision_scope.py` и `git commit -m "test(catalyst): bound audit snapshots without advancing maintenance"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие `restrict`.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def restrict(visible_rows, crystals, selected):
    return {atom for atom, crystal in visible_rows
            if crystal in crystals and (selected is None or atom in selected)}
```

- [ ] **4.** Команда без явного выбора использует все разрешённые кристаллы. Явные токены имён и фрагменты должны разрешиться однозначно до запуска. Пустое пересечение требует уточнения. В интерфейсе показать границы, оценку объёма, режим полного повтора и возможность отказаться.

- [ ] **5.** В хранилище выполнять эквивалент `restrict` SQL-предикатом с правами 01. Создать неизменяемый манифест `catalyst_snapshot_item(job, atom, revision, crystal, schema_id, input_hash)` с ключом (job, atom). Одним согласованным срезом зафиксировать ID версии, рёбер и редакций документов. Тела и векторы не копировать целиком.

- [ ] **6.** Читать страницы ключом по (crystal, atom), сверяя текущую доступность зафиксированных версий. Сохранять позицию с результатом завершённой страницы. Дать роли только инструменты чтения манифеста. В SQL-режиме чтения запретить изменения знаний и аналитические записи обычного поиска. Отдельная роль службы сохраняет прогресс.

- [ ] **7. Проверить сквозной случай.** В `tests/test_deep_revision_readonly.py` до и после сравнить ревизии, связи, дубли, статусы, очередь, `retrieval`, служебные уроки и checkpoint обычного обхода. Удалённое после среза свидетельство закрывается, добавленное после среза участвует только в следующем запуске.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): bound audit snapshots without advancing maintenance"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 2. Независимые проходы и основания

**Files:** Создать `amemo/catalyst/revision/findings.py` и `amemo/catalyst/revision/passes.py`. Расширить `amemo/catalyst/evidence.py`. Тест — `tests/test_deep_revision_findings.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_deep_revision_findings.py`.

```python
from amemo.catalyst.revision.findings import evidence_count

def test_repeated_summaries_do_not_vote():
    assert evidence_count([("paper", 1), ("paper", 2), ("paper", 1)]) == 1
    assert evidence_count([(None, 1)]) == 0
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_deep_revision_findings.py` и `git commit -m "test(catalyst): review independent findings against pinned evidence"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие объединения свидетельств.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def evidence_count(citations):
    return len({primary for primary, _edition in citations if primary is not None})
```

- [ ] **4.** Первый проход выполняет структурную проверку дублей, происхождения, потерянных подтверждений, несоответствий вида, правил связей и распределения. Ничего не исправлять. Тематические кандидаты получать из индекса и локального графа, ограничивая число соседей на запись. Включить отдельный проход между выбранными кристаллами.

- [ ] **5.** Поставить английские инструкции `amemo/catalyst/roles/librarian.md`, `amemo/catalyst/roles/verifier.md`, `amemo/catalyst/roles/analyst.md` и `amemo/catalyst/roles/linker.md`. Направить независимые части Библиотекарю, Верификатору, Аналитику, Связующему и Диалектику. Сопоставлять материалы по общему первоисточнику, сохраняя различия редакций и локаторы. Хранить каждое свидетельство с его ID, версией и диапазоном. Непроверенные ссылки не увеличивают число оснований.

- [ ] **6.** На шаге Рецензента проверить цитаты, разрешённость, даты и альтернативы. После ограниченного повтора вернуть нерешённое расхождение. Создавать стабильный ID темы по виду и нормализованным участникам, хранить версии отдельно. Отсутствие достаточных доказательств возвращать владельцу как неопределённость.

- [ ] **7. Проверить сквозной случай.** В `tests/test_deep_revision_findings.py` воспроизвести переход от раннего тезиса к уточнённому, действительное противоречие и два пересказа одной работы. Ожидать разные формулировки, два доступных фрагмента на расхождение, один первоисточник на пересказы.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): review independent findings against pinned evidence"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 3. Повторно использовать проверенные части

**Files:** Создать `amemo/catalyst/revision/incremental.py`. Изменить `amemo/catalyst/revision/snapshot.py` и `amemo/catalyst/jobs.py`. Тест — `tests/test_deep_revision_incremental.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_deep_revision_incremental.py`.

```python
from amemo.catalyst.revision.incremental import affected

def test_new_counterexample_reopens_old_topic():
    reverse = {"new": {"topic"}, "topic": {"old", "report"}, "old": {"topic"}}
    assert affected({"new"}, reverse) == {"new", "topic", "old", "report"}
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_deep_revision_incremental.py` и `git commit -m "test(catalyst): invalidate affected topics and transitive review dependencies"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие транзитивной инвалидации.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def affected(changed, reverse):
    result = set(changed)
    queue = list(result)
    while queue:
        for dependent in reverse.get(queue.pop(), ()):
            if dependent not in result:
                result.add(dependent)
                queue.append(dependent)
    return result
```

- [ ] **4.** Индексировать `catalyst_report_dependency(report, unit, input_type, input_id, version)` по входу и по выводу. Сравнить предыдущий и новый манифесты с учётом удалений, обеих сторон изменённой связи, переносов и новых кандидатов. Для новых атомов сначала вычислять принадлежность темам, затем объединять старые и новые зависимости.

- [ ] **5.** Сопоставлять область, права, редакции, инструкции, схему, модель и методику. Для пакетной базы выбирать зависимости по индексу частями. Если зависимость нельзя проверить, не брать вывод из кэша. При `full` повторить и отбор, и анализ. Единицей учёта сделать пару (объект, вид проверки), охват записей считать по уникальным атомам в разрешённом срезе. Прерванную страницу не считать завершённой.

- [ ] **6.** Различать тот же запуск после перезапуска, новую инкрементальную ревизию и полный повтор. Не брать частичный отчёт за полную базу сравнения. Новый запрет доступа действует до открытия любого прежнего отчёта, включая статью сравнения.

- [ ] **7. Проверить сквозной случай.** Синтетический набор в CI должен показать отсутствие повторных вызовов для неизменённых проверенных частей, повтор для обоих концов ребра и прежней темы нового тезиса. Сравнить с полным результатом на детерминированных фиктивных исполнителях. Считать число обращений и размеры страниц, не проверять хрупкие пороги секунд.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): invalidate affected topics and transitive review dependencies"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 4. Отчёт, история и сравнение

**Files:** Создать `amemo/catalyst/revision/reports.py` и `web/src/features/chat/RevisionReport.tsx`. Расширить `amemo/service/http_catalyst.py` и `web/src/features/chat/Threads.tsx`. Тест — `tests/test_deep_revision_reports.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_deep_revision_reports.py`.

```python
from amemo.catalyst.revision.reports import compare

def test_missing_is_not_resolved():
    assert compare(True, False, False) == "unverified"
    assert compare(True, False, True) == "resolved"
    assert compare(False, True, False) == "new"
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_deep_revision_reports.py` и `git commit -m "test(catalyst): retain permission-aware revision reports and comparisons"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие классификации исчезнувшего вопроса.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def compare(previous, present, checked_resolution):
    if present:
        return "persistent" if previous else "new"
    if not previous:
        return "absent"
    return "resolved" if checked_resolution else "unverified"
```

- [ ] **4.** Сохранять заголовок, методику, ссылку на базу сравнения, интервалы, итог, покрытие и отдельные находки в `catalyst_report` и `catalyst_finding`. Для persistent со сменой содержания показывать changed. Значение checked_resolution допустимо только при доступных основаниях и проверке исчезновения причины.

- [ ] **5.** Добавить `GET /api/v1/catalyst/reports`, `GET/DELETE /api/v1/catalyst/reports/{id}` и сравнение через параметр `against`. Фильтровать обе стороны до подсчётов. Для недоступных блоков исключать также заголовки и числа. Содержимое хранить независимо от очистки чатов. Удаление чистит неиспользуемые зависимости.

- [ ] **6.** Показать покрытие и статус partial при отмене с результатом или пропусках. Для находок дать переход к версиям, точный граф, отказ и отдельное поручение по развитию. На отказ не создавать атомов. После явного согласия передавать intent исследования плану 07 при его доступности.

- [ ] **7. Проверить сквозной случай.** В `web/e2e/catalyst-revision.spec.ts` перезапустить приложение и открыть прошлый отчёт. Отозвать один кристалл. Проверить его отсутствие в обоих отчётах, корректные числа, отсутствие ложных разрешений и сохранение последней полной базы сравнения.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): retain permission-aware revision reports and comparisons"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

## Приёмка и возврат

- [ ] Повторить запуск с ограниченным бюджетом и остановкой в середине страницы. При продолжении нет дублей в отчёте. Ручная полная ревизия не изменяет результаты обслуживания.
- [ ] При отключении функции прекратить приём новых ревизий, оставить защищённое чтение и удаление отчётов. Не перенаправлять команду на обычный обход.

- [ ] Обновить индексы через `graphify update .` и `python3 tools/index-text.py build`. Сверить изменения с `git diff --stat origin/main...HEAD` и приложить к PR результаты Actions для последнего коммита, включая проверки обновления базы.
