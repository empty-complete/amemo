# Каталист 06 · Команда, характер и Git — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Дать владельцу конструктор специалистов, выбор поведения и восстановление переносимых настроек без переноса личных данных.

**Architecture:** Встроенные определения доступны независимо от облака. Пользовательские настройки версионируются локально, разрешения и фактические подключения привязаны к устройству. Каталист видит единый реестр доступных ролей.

**Tech Stack:** Python, Git, PostgreSQL, Starlette, React, pytest, Vitest

---

[Итоговая спецификация](../specs/2026-12-21-amemo-catalyst-design.md), разделы 1.2, 6, 7, 10. Зависимости — [план 01](2026-12-21-amemo-catalyst-01-scope.md), [план 02](2026-12-21-amemo-catalyst-02-runtime.md), [план 03](2026-12-21-amemo-catalyst-03-dialogue.md).

## Границы и файлы

- Создать `amemo/catalyst/team/` с `__init__.py` и `amemo/sql/0050_catalyst_team.sql`. Переносимый репозиторий настроек создаётся в домашнем каталоге amemo пользователя. Не писать в рабочую папку проекта или в кристалл.
- `amemo/agents/connections.py` обслуживает подключения внешних программ. Реестр специалистов живёт отдельно. `amemo/agents/accounts.py` продолжает обслуживать секреты.
- Сохранить английские инструкции встроенных ролей из 03. Настраиваемый язык общения, имена и русские подписи принадлежат интерфейсу.

## Как выполнять

Работать в чистой ветке `feat/catalyst-06-team` от базы с зависимостями. Имена миграций рассчитаны на порядок 01–07. Перед началом занять следующий свободный номер в `amemo/sql/`, не менять применённые миграции. Для новой таблицы указать класс в `amemo/sync_schema.py` и проверить `tests/test_sync_tables.py`, для секретов проверить `amemo/backup.py`. ID создавать через `amemo/ids.py`.

Тесты и полные сборки выполняют только GitHub Actions согласно `AGENTS.md`. Для первого красного шага создать черновой PR в `main` из ветки с тестом. Проверка `commits` на push проверяет только сообщения коммитов. Следующие push обновляют тот же PR. В шагах ниже «красный» означает отказ указанного сценария по ожидаемой причине, «зелёный» — успешную проверку того же сценария и регрессий на новом HEAD.

```bash
git push --set-upstream origin HEAD
gh pr create --draft --base main --fill
gh pr checks --watch --fail-fast
```

Для каждого изменения HTTP синхронно править `docs/api/http-v1.openapi.yaml`, поставляемую копию `amemo/service/http-v1.openapi.yaml` и `web/src/api/schema.d.ts` через `npm --prefix web run api:types`. Регистрация обработчиков в `amemo/service/app.py`, сверка в `tests/test_service_contract.py`. Строки интерфейса в `web/src/i18n/ru.json` и `web/src/i18n/en.json`. Ответы об ошибке не выдают чужие данные.

### Task 1. Собрать реестр и жизненный цикл

**Files:** Создать `amemo/catalyst/team/registry.py` и `amemo/catalyst/team/factory.json`. Изменить `amemo/catalyst/orchestrator.py`, `amemo/catalyst/dispatch.py`, `pyproject.toml`. Тест — `tests/test_catalyst_team.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_team.py`.

```python
from amemo.catalyst.team.registry import archive_candidate

def test_pinned_or_running_roles_survive():
    assert archive_candidate(90, pinned=False, running=False)
    assert not archive_candidate(89, pinned=False, running=False)
    assert not archive_candidate(100, pinned=True, running=False)
    assert not archive_candidate(100, pinned=False, running=True)
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_team.py` и `git commit -m "test(catalyst): manage built-in and custom specialists by stable identity"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие `archive_candidate`.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def archive_candidate(idle_days, *, pinned, running):
    return idle_days >= 90 and not pinned and not running
```

- [ ] **4.** Использовать `amemo/catalyst/builtins.py` из 02 как единственный источник идентификаторов. В поставке проверить встроенные ключи `catalyst, archivist, librarian, linker, analyst, dialectician, researcher, verifier, reviewer, profiler, ontologist`. Включить определения и инструкции в поставку. Валидация требует стабильного ID, назначения, входа, результата, английских инструкций, списка разрешаемых инструментов и примеров. Запретить подмену роли оркестратора и совпадение ID.

- [ ] **5.** В `catalyst_role_state(owner, role_id, pinned, last_used, created, archived, connection_id)` хранить локальные решения. До первого использования отсчитывать простой с создания. Предлагать архив только для пользовательских постоянных ролей. Временная ограничена job_id и сроком. Архив исключает новые шаги и упоминания, сохраняет историю, допускает восстановление.

- [ ] **6.** Добавить инструкции `amemo/catalyst/roles/profiler.md` и `amemo/catalyst/roles/archivist.md`. Неактивные возможности отмечать в интерфейсе до поставки соответствующего обработчика. Реестр показывает активные встроенные и пользовательские роли Каталисту. Для старого запуска закрепить версию инструкций, но заново проверять права. Сопоставлять возможности с задачей, не создавать агента при каждом совпадении темы.

- [ ] **7. Проверить сквозной случай.** Подключить две роли на одной модели. Присвоить псевдоним одной, временно архивировать её и восстановить. Чаты, прежняя подпись, персональное назначение и раздел памяти второй роли не меняются.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): manage built-in and custom specialists by stable identity"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 2. Характер и конструктор

**Files:** Создать `amemo/catalyst/team/styles.py`, `amemo/service/http_catalyst_team.py`, `web/src/features/keeper/TeamBuilder.tsx` и `web/src/features/keeper/StylePicker.tsx`. Изменить `web/src/features/keeper/KeeperSettings.tsx`, `web/src/features/chat/mentions.ts` и `amemo/catalyst/orchestrator.py`. Тест — `tests/test_catalyst_styles.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_styles.py`.

```python
from amemo.catalyst.team.styles import customize

def test_editing_preset_creates_a_copy():
    base = {"id": "scholar", "builtin": True, "initiative": "low"}
    edited = customize(base, {"initiative": "medium"}, "custom-1")
    assert edited["id"] == "custom-1" and not edited["builtin"]
    assert base["id"] == "scholar" and base["initiative"] == "low"
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_styles.py` и `git commit -m "test(catalyst): customize work styles and edit specialists through one preview"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие `customize`.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def customize(base, patch, new_id):
    if set(patch) - {"initiative", "tone", "detail", "focus"}:
        raise ValueError("unknown_style_field")
    if base["builtin"] and new_id == base["id"]:
        raise ValueError("immutable_preset")
    return {**base, **patch, "id": new_id if base["builtin"] else base["id"],
            "builtin": False}
```

- [ ] **4.** Предложить пять характеров из раздела 10 с объяснением различий и примерами одного ответа. При первом изменении встроенного создать новую запись со своим ID. Для настроенного варианта доступны правка и копирование. Переключение характера не меняет модель, доступ или разрешение на исследования.

- [ ] **5.** Один серверный путь preview/apply для мастера и команд в чате. Перед созданием роли показать совпадающие назначения. Поддержать пустой бланк, шаблон, создание в беседе и входящий пакет. Поля включают псевдоним, роль, инструкции, входные данные, ожидаемый результат, примеры, запрашиваемые инструменты, модель и усилие. Не выдавать запрошенные права без владельца.

- [ ] **6.** В `GET /api/v1/catalyst/team` возвращать безопасные представления. В `POST /api/v1/catalyst/team/preview` валидировать поля и прогонять обезличенные контрольные примеры. В `/apply` перепроверять отпечаток и активную версию. Новые права через локальную политику 01. Поведение после смены языка проверять со значением system и явным выбором.

- [ ] **7. Проверить сквозной случай.** В `web/src/features/keeper/TeamBuilder.test.tsx` создать две копии одного характера, отменить третью, выбрать одну через чат. Проверить, что встроенный пресет цел, у специалиста нет отдельного характера, а `$` адресует его через Каталиста.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): customize work styles and edit specialists through one preview"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 3. Перенести только проверенные настройки

**Files:** Создать `amemo/catalyst/team/portable.py`, `amemo/catalyst/team/history.py` и `amemo/catalyst/team/packages.py`. Изменить `amemo/backup.py`, `amemo/service/http_catalyst_team.py` и `web/src/features/connections/WizardGate.tsx`. Тест — `tests/test_catalyst_portable.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_portable.py`.

```python
import pytest
from amemo.catalyst.team.portable import export_settings

def test_secrets_and_grants_cannot_be_exported():
    assert export_settings({"format": "amemo.team/1", "style": "scholar"})["style"] == "scholar"
    for field in ("token", "grants", "profile", "crystal_id"):
        with pytest.raises(ValueError):
            export_settings({"format": "amemo.team/1", field: "private"})
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_portable.py` и `git commit -m "test(catalyst): version portable team settings without exporting private data"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие позитивного списка.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def export_settings(config):
    if config.get("format") != "amemo.team/1" or set(config) - {"format", "style", "model_policy"}:
        raise ValueError("invalid_portable_settings")
    if not all(isinstance(value, str) for value in config.values()):
        raise ValueError("invalid_portable_value")
    return dict(config)
```

- [ ] **4.** Валидировать значения style и model_policy по реестру допустимых ID. Применить строгие схемы ко всем переносимым файлам раздела 10. Экспорт собирать в чистой директории из валидированных данных. Не копировать домашнюю папку, Git-историю личных материалов или окружение. Проверять тексты инструкций и примеров на секреты, показывать точный состав владельцу до публикации.

- [ ] **5.** Для внешних ролей хранить в `catalyst.lock` отображение ID на HTTPS-источник, полный коммит, путь, контрольную сумму. Проверять пакет до включения. Отклонять исполняемые файлы, ссылки за пределы пакета и попытки привнести системные права. Не разрешать ни загрузку, ни сетевую публикацию при одном открытии настроек.

- [ ] **6.** Создать локальный Git при первом сохранении. После подтверждения сохранять проверенный снимок одним английским коммитом. При отказе записи оставить последнюю рабочую версию. Поддержать сравнение, возврат к коммиту и сброс к поставке новым коммитом без переписывания истории. Сохранить пользовательские копии и не трогать память.

- [ ] **7.** В первом знакомстве предложить локальную работу, загрузку существующего репозитория и создание private/public. Отдельно подтвердить удалённую цель, видимость и точный состав перед отправкой. При публичном экспорте начать с чистого снимка. Конфликт удалённой ветки показывает различия, исключить принудительную перезапись. После импорта заново привязать локальные подключения.

- [ ] **8. Проверить сквозной случай.** В CI использовать локальный тестовый Git и поддельный удалённый сервис без пользовательских токенов. Проверить импорт старой версии, повреждённый digest, отказ публикации, секрет в старом коммите, потерю сети, восстановление заводского поведения и отсутствие файлов кристалла в истории команды.

- [ ] **9. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): version portable team settings without exporting private data"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

## Приёмка и возврат

- [ ] Создать роль через чат, воспроизвести на втором чистом профиле, убедиться в отсутствии прав по умолчанию у импортированной роли. Проверить предложенную по статистике смену настроек с отказом.
- [ ] При ошибке загрузки использовать последнее проверенное состояние или поставку. Восстановление не публикует данные и не удаляет пользовательскую историю.

- [ ] Обновить индексы через `graphify update .` и `python3 tools/index-text.py build`. Сверить изменения с `git diff --stat origin/main...HEAD` и приложить к PR результаты Actions для последнего коммита, включая проверки обновления базы.
