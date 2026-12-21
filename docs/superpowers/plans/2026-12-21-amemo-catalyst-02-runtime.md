# Каталист 02 · Исполнение и ресурсы — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Выполнять ограниченные поручения и безопасно продолжать их после сбоя в пределах разрешённых расходов.

**Architecture:** Отдельная очередь хранит шаги и решения, а адаптеры переиспользуют проверку модели и запуск клиентов. Диспетчер ресурсов работает без модели. Обход сохраняет свои ключи, порядок и правила публикации.

**Tech Stack:** Python, PostgreSQL, Starlette, Tauri, pytest, Windows CI

---

[Итоговая спецификация](../specs/2026-12-21-amemo-catalyst-design.md), разделы 2, 4, 6–8. Зависимости — [план 01](2026-12-21-amemo-catalyst-01-scope.md).

## Границы и файлы

- `amemo/sql/0046_catalyst_jobs.sql` и `amemo/catalyst/jobs.py` владеют локальными запусками. `amemo/maintenance/runs.py` уже ограничивает роли обхода. Не добавлять произвольные роли в его полномочия.
- `amemo/service/http_catalyst.py` принимает поручение только от владельца. `amemo/catalyst/dispatch.py` передаёт ограниченный конверт шага. `amemo/catalyst/resources.py` принимает детерминированное решение до запуска.
- В `amemo/catalyst/builtins.py` определить неизменяемые ID из раздела 6 и допустимые инструменты каждой роли. Открывать роль для назначений только после поставки её инструкции и обработчика в соответствующем плане. Сначала вести новый путь только для поручений чата. Переносить обслуживание после проверки прежних гарантий в `tests/test_maintenance_runner.py`, `tests/test_maintenance_verify_pass.py` и `tests/test_link_review.py`.

## Как выполнять

Работать в чистой ветке `feat/catalyst-02-runtime` от базы с зависимостями. Имена миграций рассчитаны на порядок 01–07. Перед началом занять следующий свободный номер в `amemo/sql/`, не менять применённые миграции. Для новой таблицы указать класс в `amemo/sync_schema.py` и проверить `tests/test_sync_tables.py`, для секретов проверить `amemo/backup.py`. ID создавать через `amemo/ids.py`.

Тесты и полные сборки выполняют только GitHub Actions согласно `AGENTS.md`. Для первого красного шага создать черновой PR в `main` из ветки с тестом. Проверка `commits` на push проверяет только сообщения коммитов. Следующие push обновляют тот же PR. В шагах ниже «красный» означает отказ указанного сценария по ожидаемой причине, «зелёный» — успешную проверку того же сценария и регрессий на новом HEAD.

```bash
git push --set-upstream origin HEAD
gh pr create --draft --base main --fill
gh pr checks --watch --fail-fast
```

Для каждого изменения HTTP синхронно править `docs/api/http-v1.openapi.yaml`, поставляемую копию `amemo/service/http-v1.openapi.yaml` и `web/src/api/schema.d.ts` через `npm --prefix web run api:types`. Регистрация обработчиков в `amemo/service/app.py`, сверка в `tests/test_service_contract.py`. Строки интерфейса в `web/src/i18n/ru.json` и `web/src/i18n/en.json`. Ответы об ошибке не выдают чужие данные.

### Task 1. Граф работы и квитанции

**Files:** Создать `amemo/catalyst/jobs.py`, изменить `amemo/service/http_catalyst.py` и миграцию этого плана. Тест — `tests/test_catalyst_jobs.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_jobs.py`.

```python
import pytest
from amemo.catalyst.jobs import layers

def test_independent_readers_then_review():
    assert layers({"a": [], "b": [], "r": ["a", "b"]}) == [("a", "b"), ("r",)]
    for bad in ({"a": ["b"]}, {"a": ["a"]}):
        with pytest.raises(ValueError):
            layers(bad)
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_jobs.py` и `git commit -m "test(catalyst): persist bounded jobs and idempotent decisions"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие `layers`.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def layers(deps):
    remaining = {node: set(parents) for node, parents in deps.items()}
    result = []
    while remaining:
        ready = tuple(sorted(node for node, parents in remaining.items() if not parents))
        if not ready:
            raise ValueError("invalid_dependencies")
        result.append(ready)
        remaining = {node: parents.difference(ready) for node, parents in remaining.items()
                     if node not in ready}
    return result
```

- [ ] **4.** В `amemo/catalyst/jobs.py` регистрировать идентификатор попытки отдельно от ключа логического шага. Создать локальные `catalyst_job`, `catalyst_step`, `catalyst_decision` и `catalyst_usage` по разделу 6.2. Уникальность для (owner, client_key), (job, step, attempt), (job, action_key) и (attempt_id, billing_event). Сохранять отпечаток нормализованного тела и сравнивать его до возврата прежней квитанции.

- [ ] **5.** Реализовать `POST /api/v1/catalyst/jobs` с телом `{client_key, thread, intent, context, limits}` и ответом 202 с ID. Повтор возвращает тот же ID, несовпадение — 409. Ввести `GET /api/v1/catalyst/jobs/{id}` и `POST /api/v1/catalyst/jobs/{id}/actions` с ожидаемой версией состояния. Чужое поручение не обнаруживается.

- [ ] **6.** Взятие шага выполнять короткой транзакцией с блокировкой строки и выдачей аренды. Лимит шагов, попыток и зависимостей ограничивает граф до сортировки. Разрешить конечный набор переходов из спецификации. Завершение принимается только от актуальной попытки. Внешние вызовы выполняются вне транзакции.

- [ ] **7. Проверить сквозной случай.** Послать два одинаковых запроса параллельно, затем повтор с другим телом. Получить одно поручение и один конфликт. Просроченная попытка не может завершить новый шаг. Пауза не отменяет завершённые шаги.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): persist bounded jobs and idempotent decisions"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 2. Изолировать подключения исполнителей

**Files:** Создать `amemo/catalyst/dispatch.py`, изменить `amemo/agents/accounts.py`, `amemo/agents/providers.py`, `amemo/maintenance/executors.py`, `amemo/service/session.py`, `amemo/service/mcp.py` и `web/src/features/keeper/ConnectionRows.tsx`. Тест — `tests/test_catalyst_dispatch.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_dispatch.py`.

```python
from amemo.catalyst.dispatch import permitted

def test_a_step_cannot_borrow_a_write_tool():
    assert permitted({"read", "submit"}, {"read"}, {"read", "submit"}) == {"read"}
    assert not permitted({"submit"}, {"read"}, {"submit"})
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_dispatch.py` и `git commit -m "test(catalyst): isolate worker credentials and observe actual models"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие проверки полномочий роли.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def permitted(grant, role, requested):
    return frozenset(grant).intersection(role, requested)
```

- [ ] **4.** Хранить назначение как (connection_id, client, model, effort) с режимом inherit. Выбирать отдельную учётную запись в изолированном окружении процесса. В `accounts.effective` исключить наследование посторонних ключей и глобальное переключение активного аккаунта. У каждого API собственное назначение, совместимость и признак оплаты.

- [ ] **5.** Для каждой попытки выдать ограниченное по времени полномочие job/step/attempt с областью 01 и пересечением инструментов. Проверять в службе каждое действие, отзывать полномочие при завершении, смене прав и отмене. Старый ключ обхода не принимает новые роли. При отсутствии изоляции отправлять только разрешённый текст без инструментов или отклонять адаптер.

- [ ] **6.** Сохранить отдельно запрошенную модель и подтверждённую `maintenance/attest.py` фактическую. Проверить совпадение канонических идентификаторов перед независимой проверкой. Заблокировать публикацию при совпадении или неизвестности, когда включена обязательная независимость.

- [ ] **7. Проверить сквозной случай.** Два параллельных исполнения с разными аккаунтами одного клиента получают только свой секрет. Проверить в `tests/test_keeper_accounts.py` и `tests/test_run_credential.py` отказ после отзыва, отсутствие ключей в ответах и неизменность системного выбора.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): isolate worker credentials and observe actual models"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 3. Резервировать бюджет и запрашивать смену модели

**Files:** Создать `amemo/catalyst/resources.py`. Изменить `amemo/agents/usage.py`, `amemo/catalyst/jobs.py`, `web/src/features/keeper/KeeperSettings.tsx` и добавить `web/src/features/chat/ResourceDecision.tsx`. Тест — `tests/test_catalyst_resources.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_resources.py`.

```python
from amemo.catalyst.resources import admit

def test_unknown_cost_or_switch_never_spends_a_hard_budget():
    assert admit(9, 2, 8, False) == "waiting_budget"
    assert admit(9, 2, None, False) == "waiting_budget"
    assert admit(9, 2, 7, True) == "waiting_user"
    assert admit(9, 2, 7, False) == "ready"
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_resources.py` и `git commit -m "test(catalyst): reserve usage budgets and gate provider switches"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие решения о расходах.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def admit(remaining, reserve, upper_bound, needs_consent):
    if reserve < 0 or (upper_bound is not None and upper_bound < 0):
        raise ValueError("invalid_budget")
    if needs_consent:
        return "waiting_user"
    if remaining is not None and (upper_bound is None or upper_bound + reserve > remaining):
        return "waiting_budget"
    return "ready"
```

- [ ] **4.** Считать деньги в целых минимальных единицах одной валюты, отдельно токены, окно подписки и число параллельных шагов. Применить `admit` для каждого жёсткого предела внутри блокировки бюджета. Для фоновых шагов удерживать резерв чата. Сверять фактическое потребление по уникальному событию и не обнулять неизвестный счёт.

- [ ] **5.** Выбирать совместимые подключения в порядке Claude Code, Codex, остальные клиенты и прямые API с пользовательским переопределением. Учитывать фиксированную роль и режим экономии. Режимы изменяют потолки, а явное ограничение по цене и независимости имеет приоритет. Не запускать модель ради выбора модели.

- [ ] **6.** Устранить совпадающие поручения в пределах одного владельца, области, версии данных, политики и инструкции. При лимите сохранить предложение нового подключения, цену, срок и шаг. Действия в чате — подтвердить один раз, дождаться сброса, остановить. Решение привязать к точному предложению и проверить бюджет повторно.

- [ ] **7.** Сводка по роли показывает стоимость, отказы и долю принятых результатов. Рекомендацию о локальной модели строить только при наличии сведений о ресурсах устройства. Установщик, скачивание и изменение провайдера по рекомендации не вызывать.

- [ ] **8. Проверить сквозной случай.** Два шага претендуют на последние семь доступных единиц. Разрешён один. Повтор события оплаты не удваивает сумму. Проверить отсутствующую цену, параллельный чат, истёкшее решение и отказ от смены модели.

- [ ] **9. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): reserve usage budgets and gate provider switches"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 4. Ограничить жизненный цикл приложением

**Files:** Создать `amemo/catalyst/recovery.py`. Изменить `desktop/src-tauri/src/main.rs`, `desktop/src-tauri/src/service.rs`, `amemo/maintenance/activation.py`, `amemo/maintenance/schedule.py`, `amemo/cli/commands/maintain.py` и `amemo/maintenance/runner.py`. Тест — `tests/test_catalyst_recovery.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_recovery.py`.

```python
from amemo.catalyst.recovery import resume

def test_restart_is_not_approval():
    assert resume("waiting_user", True, True, False) == "waiting_user"
    assert resume("interrupted", True, False, False) == "paused"
    assert resume("interrupted", True, True, True) == "waiting_user"
    assert resume("interrupted", True, True, False) == "queued"
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_recovery.py` и `git commit -m "test(catalyst): resume interrupted work only within a live app session"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие решения о продолжении.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def resume(state, session_live, still_valid, uncertain_effect):
    if state != "interrupted":
        return state
    if not session_live or not still_valid:
        return "paused"
    return "waiting_user" if uncertain_effect else "queued"
```

- [ ] **4.** Передавать от запущенного приложения короткую аренду фонового исполнителя, регулярно продлевать при сворачивании. В Exit прекратить продление, остановить выдачу ключей, завершить дочерние процессы, затем остановить службу. При аварии истечение аренды даёт тот же запрет.

- [ ] **5.** Плановые проходы запускать внутри активной сессии. Для старого `--scheduled` проверять активность до открытия очереди. Убирать только принадлежащие amemo регистрации с проверенным маркером, не трогать чужие задания. Ручная команда администрирования не создаёт постоянного фонового разрешения.

- [ ] **6.** После захвата прерванного задания отозвать старые ключи. Сопоставить результаты с квитанциями, перепроверить права, версии, модель и бюджет. Для безопасного продолжения передать английскую инструкцию раздела 6.2 вместе с завершёнными шагами. Для изменившегося входа построить новый план. Не повторять неопределённую платную операцию.

- [ ] **7. Проверить сквозной случай.** В `tests/test_maintenance_schedule_recovery.py` имитировать обрыв до и после фиксации результата. Проверить закрытие в трей и полный выход в Windows workflow `desktop`. Второй процесс не забирает живую аренду и не повторяет завершённый вызов.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): resume interrupted work only within a live app session"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

## Приёмка и возврат

- [ ] Сверить старые сценарии проверки связей и очереди до включения переноса обхода. Сохранить запрет на публикацию после незавершённого запуска.
- [ ] Для возврата прекратить выдачу поручений, отозвать ключи и оставить журнал доступным владельцу. Не включать расписание ОС автоматически.

- [ ] Обновить индексы через `graphify update .` и `python3 tools/index-text.py build`. Сверить изменения с `git diff --stat origin/main...HEAD` и приложить к PR результаты Actions для последнего коммита, включая проверки обновления базы.
