# Каталист 05 · Онтология кристалла и crystal.lock — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Подключать одну зафиксированную схему из поставки, локального файла или Git, безопасно обновлять её и переносить между устройствами.

**Architecture:** Один lock указывает на один проверенный артефакт. Служба хранит версии и активный указатель по кристаллу. Формы, поиск и проверка используют общий контекст схемы, а Git хранит историю веток.

**Tech Stack:** PostgreSQL, Python, декларативный JSON, Git, React, pytest, тесты обмена

---

[Итоговая спецификация](../specs/2026-12-21-amemo-catalyst-design.md), разделы 3.1, 9, 12. Зависимости — [план 01](2026-12-21-amemo-catalyst-01-scope.md).

## Границы и файлы

- Создать `amemo/ontology/` с пустым `__init__.py`. Миграция `amemo/sql/0049_crystal_ontology.sql` вводит `ontology_snapshot`, `ontology_code`, `crystal_ontology` и `revision_ontology`. Классификация обмена для каждого поля обязательна.
- Активный указатель читается по ID кристалла. Снимок неизменяем, содержит тело схемы, канонический lock, digest и сведения о родителе. История веток принадлежит схемам. Привязка проекта `.amemo.toml`, Git настроек команды и `amemo/anthology.py` (подборка записей) остаются отдельными.
- В `amemo/packs/core/pack.yaml` на исходном коммите ядро имеет версию `2.1.0`. В рабочем коде читать установленную версию, не зашивать пример из спецификации.
- Для проверок без сети завести `tests/fixtures/ontology/research.json` с `id=research`, двумя видами, разрешённой связью, явными полями `version` и `core`. Содержимое второго кристалла проверять в том же экземпляре базы.

## Как выполнять

Работать в чистой ветке `feat/catalyst-05-ontology` от базы с зависимостями. Имена миграций рассчитаны на порядок 01–07. Перед началом занять следующий свободный номер в `amemo/sql/`, не менять применённые миграции. Для новой таблицы указать класс в `amemo/sync_schema.py` и проверить `tests/test_sync_tables.py`, для секретов проверить `amemo/backup.py`. ID создавать через `amemo/ids.py`.

Тесты и полные сборки выполняют только GitHub Actions согласно `AGENTS.md`. Для первого красного шага создать черновой PR в `main` из ветки с тестом. Проверка `commits` на push проверяет только сообщения коммитов. Следующие push обновляют тот же PR. В шагах ниже «красный» означает отказ указанного сценария по ожидаемой причине, «зелёный» — успешную проверку того же сценария и регрессий на новом HEAD.

```bash
git push --set-upstream origin HEAD
gh pr create --draft --base main --fill
gh pr checks --watch --fail-fast
```

Для каждого изменения HTTP синхронно править `docs/api/http-v1.openapi.yaml`, поставляемую копию `amemo/service/http-v1.openapi.yaml` и `web/src/api/schema.d.ts` через `npm --prefix web run api:types`. Регистрация обработчиков в `amemo/service/app.py`, сверка в `tests/test_service_contract.py`. Строки интерфейса в `web/src/i18n/ru.json` и `web/src/i18n/en.json`. Ответы об ошибке не выдают чужие данные.

### Task 1. Прочитать ровно одну фиксацию

**Files:** Создать `amemo/ontology/lock.py`, `amemo/ontology/artifact.py` и `tests/fixtures/ontology/research.json`. Тест — `tests/test_crystal_lock.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_crystal_lock.py`.

```python
import json
import pytest
from amemo.ontology.lock import parse_lock

def test_one_object_not_a_list_or_nested_lock():
    base = {"format": "amemo.crystal-lock/1", "ontology": []}
    with pytest.raises(ValueError):
        parse_lock(json.dumps(base))
    with pytest.raises(ValueError):
        parse_lock('{"format":"amemo.crystal-lock/1","ontology":{},"ontology":{}}')
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_crystal_lock.py` и `git commit -m "test(catalyst): validate one pinned ontology source per crystal"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие `parse_lock`.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
import json
import re

def unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate_key")
    return result

def parse_lock(raw):
    doc = json.loads(raw, object_pairs_hook=unique)
    if not isinstance(doc, dict) or set(doc) != {"format", "ontology"}:
        raise ValueError("invalid_lock")
    item = doc["ontology"]
    if (doc["format"] != "amemo.crystal-lock/1" or not isinstance(item, dict)
            or set(item) != {"id", "version", "core", "source", "sha256"}):
        raise ValueError("invalid_ontology")
    if not all(isinstance(item[k], str) and item[k].strip()
               for k in ("id", "version", "core", "sha256")):
        raise ValueError("invalid_field")
    if not re.fullmatch("[0-9a-f]{64}", item["sha256"]):
        raise ValueError("invalid_digest")
    return item
```

- [ ] **4.** До чтения ограничить размер lock и артефакта. В `artifact.py` отдельно разбирать точные ключи source. Для builtin только kind, для local добавить path, для git добавить path, url и commit. Проверить непустые типизированные строки, полный ID коммита, разрешённый HTTPS-источник без credentials, путь внутри пакета, отсутствие символьных ссылок, подмодулей и вложенных lock. Отказывать до сетевого запроса при нарушении.

- [ ] **5.** Сначала искать байты по digest в локальном хранилище. При явном импорте Git получать ровно blob указанного коммита через ограниченный адаптер без checkout, хуков и доступа к произвольной файловой системе. Повторно проверять сетевой адрес и перенаправления. Плавающий ref разрешить в commit только на этапе выбора версии, до формирования lock.

- [ ] **6.** Вычислить SHA-256 по исходным байтам и проверить ID, версию, ядро и замкнутость зависимостей. Проверить схемы `Concept` и `Template` из `amemo/model_v1.py`, циклы и концы связей через `amemo/packs.py`. Не доверять полям, не входящим в формат. Проверенная копия обязательна перед активацией.

- [ ] **7. Проверить сквозной случай.** Добавить положительные примеры трёх источников. Подменить один байт, указать тег вместо commit, вложенный список схем, чужой ID, повтор ключа и выход из каталога. Отказ не меняет прежний снимок. Отключённая сеть не мешает чтению зафиксированного снимка.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): validate one pinned ontology source per crystal"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 2. Устранить глобальный выбор пользовательских определений

**Files:** Создать `amemo/ontology/registry.py`. Изменить `amemo/db.py`, `amemo/check/templates.py`, `amemo/check/level1.py`, `amemo/forms.py`, `amemo/vocab.py`, `amemo/mine.py`, `amemo/records.py` и `amemo/team_kinds.py`. Тест — `tests/test_crystal_ontology.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_crystal_ontology.py`.

```python
from amemo.ontology.registry import resolve_code

def test_two_forks_can_disagree_on_the_same_local_code():
    mapping = {("v1", "kind", "trial"): "k1", ("v2", "kind", "trial"): "k2"}
    assert resolve_code(mapping, "v1", "kind", "trial") == "k1"
    assert resolve_code(mapping, "v2", "kind", "trial") == "k2"
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_crystal_ontology.py` и `git commit -m "test(catalyst): bind vocabulary and validation to the crystal snapshot"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие адресации кода внутри снимка.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def resolve_code(mapping, snapshot, scheme, code):
    try:
        return mapping[snapshot, scheme, code]
    except KeyError as exc:
        raise ValueError("unknown_snapshot_code") from exc
```

- [ ] **4.** Хранить `crystal_ontology(crystal PRIMARY KEY, snapshot NOT NULL, generation)` с внешними ключами и создавать строку в транзакции создания кристалла. `ontology_code` имеет уникальную тройку snapshot, scheme, code. Общие определения ядра сохраняют ID. Для расширений генерировать совместимый с действующими ограничениями внутренний код на определение. Не экспортировать внутренние коды как пользовательские.

- [ ] **5.** При обновлении заполнить указатели на текущие проверенные определения, включая используемые прежние виды. Неполные старые сведения оставить в режиме исторического чтения. Не менять старые тела и хеши. Новые ревизии связывать с фактическим снимком через `revision_ontology`. Блокировать запись при отсутствующем действующем снимке.

- [ ] **6.** Передать один контекст от целевого кристалла в форму, `templates.active`, `level1`, ограничения допустимых концов связи, свойства, поиск, рендер и проверку. Пакеты с разными кристаллами группировать по снимку, атомарность пакета сохранять. Код из соседней схемы не искать глобальным запасным путём.

- [ ] **7.** Разрешённые, рекомендованные и обязательные связи обрабатывать раздельно, учитывая черновики. Права сервера и персональные виды дополнительно ограничивают результат. Проверять оба конца межкристаллической связи. В `tests/test_team_kinds.py` сохранить существующее поведение старых видов.

- [ ] **8. Проверить сквозной случай.** В `tests/test_check_templates.py` и `tests/test_v1_templates.py` создать два кристалла с разной формой одноимённого типа. В одной транзакции получить обе формы, проверить противоположные результаты валидации. Повторный `db.prepare` не сбрасывает выбор.

- [ ] **9. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): bind vocabulary and validation to the crystal snapshot"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 3. Спроектировать и активировать ветку

**Files:** Создать `amemo/ontology/changes.py`, `amemo/ontology/history.py`, `amemo/service/http_ontology.py`, `web/src/features/crystals/OntologyWizard.tsx`. Изменить `amemo/crystals.py`, `amemo/folders.py`, `web/src/features/settings/CrystalsSection.tsx` и `web/src/features/kinds/KindCatalogue.tsx`. Тест — `tests/test_ontology_changes.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_ontology_changes.py`.

```python
import pytest
from amemo.ontology.changes import combine

def test_conflicting_definition_needs_a_decision():
    assert combine("base", "base", "remote") == "remote"
    assert combine("base", "local", "base") == "local"
    with pytest.raises(ValueError):
        combine("base", "local", "remote")
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_ontology_changes.py` и `git commit -m "test(catalyst): preview and apply versioned ontology changes atomically"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие трёхстороннего сравнения.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def combine(base, current, incoming):
    if current == incoming or incoming == base:
        return current
    if current == base:
        return incoming
    raise ValueError("definition_conflict")
```

- [ ] **4.** Мастер работает без модели. При доступном runtime из 02 и чате из 03 подключить `amemo/catalyst/roles/ontologist.md` и вызывать тот же preview. Мастер предлагает ядро, встроенное «Исследование», «Проект», импорт lock или создание из папки. Пройти пример вопроса к графу, показать виды, поля и типизированные рёбра. Ограничить выдачу Онтолога проектом при создании и явным поручением при изменении. Результат — проверяемый проект изменений, без права самостоятельной активации.

- [ ] **5.** Для каждой схемы вести ветку по UUID кристалла от зафиксированного предка. Применить `combine` по стабильному ID определения с отдельным маркером отсутствия. Обработать удаление против правки, явное переименование и замену без общего предка. Показывать затронутые записи, связи и преобразования до подтверждения. Не выполнять git merge с исполняемыми хуками.

- [ ] **6.** Ввести `POST /api/v1/crystals/{id}/ontology/preview` и `/apply`. Серверный preview включает исходную generation, целевой digest, конфликты, затронутые версии и одноразовый идентификатор. В apply проверить владельца, разрешения, набор версий и generation под блокировкой. При изменении вернуть 409. Транзакционно сменить указатель и сохранить только подтверждённые преобразования.

- [ ] **7.** Файл `crystal.lock` воспроизводить атомарно из состояния БД после фиксации. Обрыв после коммита не переключает версию обратно. При возврате к предыдущей схеме повторить проверку совместимости с новыми записями. Преобразование папки вызывает проверенный `crystals.move` по выбору человека, без потери записей, ID и истории.

- [ ] **8. Проверить сквозной случай.** Проверить отказ на конфликте, изменение атома после preview, обрыв перед и после переключения и неудачный откат. В `web/src/features/crystals/OntologyWizard.test.tsx` сверить, что отмена мастера оставляет папку и обе ветки без изменений.

- [ ] **9. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): preview and apply versioned ontology changes atomically"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 4. Обмен и чистый экспорт

**Files:** Создать `amemo/ontology/exchange.py`. Изменить `amemo/sync_docs.py`, `amemo/sync.py`, `amemo/sync_schema.py`, `amemo/bundle.py`, `amemo/service/http_sync.py` и `amemo/service/http_ontology.py`. Тест — `tests/test_ontology_exchange.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_ontology_exchange.py`.

```python
from amemo.ontology.exchange import transfer

def test_old_peer_must_not_overwrite_new_rules():
    assert transfer("a", None, False) == "blocked"
    assert transfer("a", "b", False) == "verify_snapshot"
    assert transfer("a", "a", False) == "ready"
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_ontology_exchange.py` и `git commit -m "test(catalyst): exchange verified schema snapshots and export clean templates"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие проверки совместимости.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def transfer(local_digest, server_digest, legacy_compatible):
    if server_digest is None:
        return "legacy" if legacy_compatible else "blocked"
    if local_digest is None or server_digest != local_digest:
        return "verify_snapshot"
    return "ready"
```

- [ ] **4.** Договориться о поддержке schema snapshot до pull/push. Расширить состояние рядом с `team_kinds.as_state` в `amemo/sync_docs.py`. Проверять серверную версию в `amemo/sync.py` до изменения позиции. Для поддерживающей стороны передавать замкнутые определения требуемых версий и действующий lock. Полученный URL сам по себе не запускает загрузку.

- [ ] **5.** Перед записью на сервер повторно сравнить generation и политику. Неизвестный снимок или старый клиент при пользовательских правилах блокируют несовместимую отправку. Сохранить исходящие записи и дать понятное объяснение. Ввести тест столкновения обновления схемы и локальных правок без сети.

- [ ] **6.** Экспорт шаблона формировать по разрешённому перечню определений и правил без истории и пользовательских данных. Локальная поставка содержит `crystal.lock` и файл схемы. Полная выгрузка кристалла вкладывает ровно один тот же lock и проверяемые снимки. В импорте одного lock не обращаться к содержимому атомов.

- [ ] **7. Проверить сквозной случай.** В `tests/test_sync_e2e.py` оборвать передачу схемы и проверить прежнюю позицию. Импортировать шаблон и полную копию в разные пустые базы, сверить отсутствие записей у шаблона и исходные ревизии у полной копии. Проверить работу после отключения сети.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): exchange verified schema snapshots and export clean templates"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

## Приёмка и возврат

- [ ] Сверить два независимых кристалла одного шаблона, локальные изменения, обновление родителя, откат с проверкой и повторный импорт после переименования. Количество активных схем всегда равно единице на готовый кристалл.
- [ ] При сбое до активации удалить только изолированный кандидат. После активации выпускать обратную проверенную смену версии. Старый клиент при несовместимых правилах оставлять в режиме безопасного чтения.

- [ ] Обновить индексы через `graphify update .` и `python3 tools/index-text.py build`. Сверить изменения с `git diff --stat origin/main...HEAD` и приложить к PR результаты Actions для последнего коммита, включая проверки обновления базы.
