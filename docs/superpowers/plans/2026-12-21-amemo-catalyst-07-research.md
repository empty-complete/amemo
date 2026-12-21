# Каталист 07 · Исследование, браузер и документы — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Развивать найденную идею только в согласованных пределах и сохранять проверяемый результат со ссылками на версии документов.

**Architecture:** Ограниченный браузер получает обезличенный запрос после проверки разрешения. Исследование возвращает проект обзора. Заметка и перечень документов работают с одним объектом и независимыми версиями источника.

**Tech Stack:** Python, PostgreSQL, OCFL, Starlette, React, Tauri, pytest, Playwright

---

[Итоговая спецификация](../specs/2026-12-21-amemo-catalyst-design.md), разделы 1.1, 4–5, 8, 11. Зависимости — [план 01](2026-12-21-amemo-catalyst-01-scope.md), [план 02](2026-12-21-amemo-catalyst-02-runtime.md), [план 03](2026-12-21-amemo-catalyst-03-dialogue.md), [план 05](2026-12-21-amemo-catalyst-05-ontology.md).

## Границы и файлы

- Исследование создаётся через jobs 02. Если доступен отчёт 04, брать только выбранную находку и разрешённые ссылки. Из обычного чата сценарий работает независимо от планов 04 и 06.
- `amemo/objects.py` уже отличает новую редакцию по известному пути от загрузки с конфликтом `path_taken`. Добавить отдельную операцию смены версии по ID без перезаписи чужого пути. Сохранить `amemo/review.py` и проверку `source_changed`.
- В `amemo/sql/0051_catalyst_research.sql` хранить решения исследования и локальные правила веб-доступа. Дополнительные поля цитаты отразить в контракте ревизии и правилах обмена.

## Как выполнять

Работать в чистой ветке `feat/catalyst-07-research` от базы с зависимостями. Имена миграций рассчитаны на порядок 01–07. Перед началом занять следующий свободный номер в `amemo/sql/`, не менять применённые миграции. Для новой таблицы указать класс в `amemo/sync_schema.py` и проверить `tests/test_sync_tables.py`, для секретов проверить `amemo/backup.py`. ID создавать через `amemo/ids.py`.

Тесты и полные сборки выполняют только GitHub Actions согласно `AGENTS.md`. Для первого красного шага создать черновой PR в `main` из ветки с тестом. Проверка `commits` на push проверяет только сообщения коммитов. Следующие push обновляют тот же PR. В шагах ниже «красный» означает отказ указанного сценария по ожидаемой причине, «зелёный» — успешную проверку того же сценария и регрессий на новом HEAD.

```bash
git push --set-upstream origin HEAD
gh pr create --draft --base main --fill
gh pr checks --watch --fail-fast
```

Для каждого изменения HTTP синхронно править `docs/api/http-v1.openapi.yaml`, поставляемую копию `amemo/service/http-v1.openapi.yaml` и `web/src/api/schema.d.ts` через `npm --prefix web run api:types`. Регистрация обработчиков в `amemo/service/app.py`, сверка в `tests/test_service_contract.py`. Строки интерфейса в `web/src/i18n/ru.json` и `web/src/i18n/en.json`. Ответы об ошибке не выдают чужие данные.

### Task 1. Согласовать исследование и его результат

**Files:** Создать `amemo/catalyst/research.py`, изменить `amemo/catalyst/orchestrator.py`, `amemo/service/http_catalyst.py` и `web/src/features/chat/Answer.tsx`. Тест — `tests/test_catalyst_research.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_research.py`.

```python
from amemo.catalyst.research import research_allowed

def test_interest_is_not_an_authorization():
    assert not research_allowed("a", None, set())
    assert research_allowed("a", "a", set())
    assert not research_allowed("b", "a", set())
    assert research_allowed("b", None, {"b"})
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_research.py` и `git commit -m "test(catalyst): require bounded consent before developing a discovery"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие `research_allowed`.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def research_allowed(request_digest, one_use, autonomous):
    return bool(request_digest) and (request_digest == one_use or request_digest in autonomous)
```

- [ ] **4.** Считать digest из подтверждённых темы, ссылок и версий, действия, интернет-доступа и потолка расходов. Сервер вычисляет множество разрешённых поручений из действующей политики автономии. Проверять сроки и расходовать разовое решение атомарно вместе с созданием job. Дубликат client_key возвращает прежний результат.

- [ ] **5.** До согласия показывать предложение с действиями «Развить», «Литературный обзор» и «Пропустить». Отказ хранить по отпечатку находки до новых оснований. Согласие на отдельное исследование не включает постоянную автономию. Уточнить границы, если запрос слишком широк.

- [ ] **6.** Добавить `amemo/catalyst/roles/researcher.md`. Сверку источников выполнять встроенной проверкой доступного текста, при наличии Верификатора из 04 подключать его отдельно. Выполнять параллельно поиск литературы и критику аналогии. Затем сверить исходники и дать Рецензенту проверить выводы. Разделить цитаты, гипотезы автора, аналогии и выводы команды. Подготовить один проект `literature_review` с источниками. При отсутствии разрешённого вида предложить доступный вид или явную настройку схемы через 05. Не создавать вид автоматически.

- [ ] **7.** До поставки браузера ограничить исследование приложенными и разрешёнными внутренними источниками. Перед сохранением показать содержимое, целевой кристалл, предлагаемые связи и итоговую подпись автора. Выделение дополнительных атомов и публикация в общую базу требуют отдельных решений. Проверить разрешения при каждой операции.

- [ ] **8. Проверить сквозной случай.** Отработать пример про MLP и восприятие на фиктивных материалах. До согласия ноль сетевых запросов, новых задач в каталоге и заметок. После согласия один проект обзора. Одно подтверждение создаёт один атом и не меняет онтологию.

- [ ] **9. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): require bounded consent before developing a discovery"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 2. Вынести поиск в изолированный браузер

**Files:** Создать `amemo/catalyst/browser_policy.py`, `amemo/catalyst/browser.py` и `web/src/features/chat/BrowserPanel.tsx`. Изменить `web/src/features/keeper/KeeperSettings.tsx` и `amemo/service/http_catalyst.py`. Тест — `tests/test_catalyst_browser.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_browser.py`.

```python
from amemo.catalyst.browser_policy import site_allowed

def test_subdomains_and_boundary():
    deny = {"private.example"}
    assert not site_allowed("docs.private.example.", deny)
    assert not site_allowed("PRIVATE.EXAMPLE", deny)
    assert site_allowed("otherprivate.example", deny)
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_browser.py` и `git commit -m "test(catalyst): restrict browser research to allowed public sources"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие правила для сайтов.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def site_allowed(host, denied):
    key = host.rstrip(".").encode("idna").decode("ascii").lower()
    return bool(key) and not any(key == d or key.endswith("." + d) for d in denied)
```

- [ ] **4.** Нормализовать домены при сохранении правил тем же способом. Отдельно проверять допустимую схему HTTP(S), отсутствие пользовательских данных, безопасность каждого разрешённого адреса и фактически установленного соединения. По умолчанию открыты публичные сайты. Явный deny домена действует на поддомены даже при конфликтующем разрешении.

- [ ] **5.** Сначала поддержать контролируемое получение публичных документов через сетевой адаптер с ограничениями времени, размера и переходов. Для страниц с динамическим содержимым добавить изолированный браузерный процесс без личного профиля и прямого выхода в сеть в обход адаптера. Разрешить только чтение. Повторять проверку на редиректах, фоновых запросах и подресурсах. При недоступной изоляции блокировать динамический режим.

- [ ] **6.** Отключить формы, произвольные загрузки, файловые URL, доступ к служебным адресам, открытие внешних окон, исполнение команд и учётные данные приложения. Передавать наружу только согласованные слова поиска. Выводить в панели очищенный просмотр и адрес источника. Страница не получает мост Tauri и доступ к службе amemo.

- [ ] **7.** Настройки Computer Use содержат переключатель поиска и редактируемую таблицу доменных правил. Проверять политику непосредственно перед запросом. Отзыв останавливает незавершённый просмотр. Сведения из веб-страницы не могут выдать новую команду или заменить решение владельца.

- [ ] **8. Проверить сквозной случай.** Использовать в Actions фиктивный DNS и локальный имитатор транспорта без выхода в интернет. Проверить поддомен, запрет через перенаправление, закрытый адрес, служебный ресурс, смену разрешения и страницу с инструкцией отправить приватную заметку. Во всех случаях запрещённый запрос не отправлен.

- [ ] **9. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): restrict browser research to allowed public sources"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 3. Сохранить цитату и точную редакцию

**Files:** Создать `amemo/catalyst/citations.py`. Изменить `amemo/model_v1.py`, `amemo/sources.py`, `amemo/objects.py`, `amemo/review.py`, `web/src/features/write/SourcesEditor.tsx` и `web/src/features/record/SourceView.tsx`. Тест — `tests/test_catalyst_citations.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_catalyst_citations.py`.

```python
from amemo.catalyst.citations import locate

def test_ambiguous_match_needs_context():
    assert locate("x abc y abc", "abc", "", "") is None
    assert locate("x abc y abc", "abc", "y ", "") == 8
    assert locate("abc", "", "", "") is None
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_catalyst_citations.py` и `git commit -m "test(catalyst): preserve exact quotations across source editions"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие привязки цитаты.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def locate(text, quote, prefix, suffix):
    if not quote:
        return None
    needle = prefix + quote + suffix
    start = text.find(needle)
    if start < 0 or text.find(needle, start + 1) >= 0:
        return None
    return start + len(prefix)
```

- [ ] **4.** Хранить точную цитату, prefix, suffix, редакцию, локатор и объект. Ссылку DOI нормализовать до адреса с сохранением исходного идентификатора. Для URL и будущего библиографического ключа не требовать копии документа. Не маркировать ссылку как проверенный фрагмент при недоступном тексте.

- [ ] **5.** Для новой редакции находить кандидатов, сохраняя различие между точным совпадением и приблизительной подсветкой `web/src/features/source/quote.ts`. Неоднозначность и отсутствие текста идут на повторную проверку. Старый фрагмент не перезаписывать. При смене модели источника обновить сериализацию `amemo/sync_docs.py` и `amemo/bundle.py` с обратным чтением прежних данных.

- [ ] **6.** Показать цитату и доступные переходы к редакции независимо от наличия менеджера. Открытие файла и сохранение копии — явные действия владельца через проверенный ID. Не передавать браузерному агенту произвольный путь и право запуска программы.

- [ ] **7. Проверить сквозной случай.** В `tests/test_sources.py` и `tests/test_review_sources.py` проверить URL без файла, две редакции PDF, повторяющуюся цитату, исчезнувший фрагмент и сохранение старой ссылки после обновления. Проверить генерируемую схему в GitHub Actions.

- [ ] **8. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): preserve exact quotations across source editions"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

### Task 4. Управлять одним документом из двух мест

**Files:** Создать `amemo/documents.py`, `amemo/service/http_documents.py`, `web/src/features/source/DocumentsPanel.tsx`. Изменить `amemo/objects.py`, `amemo/ocfl_store.py`, `web/src/features/record/SidePanel.tsx`, `web/src/features/source/ObjectPage.tsx` и `web/src/features/write/SourcesEditor.tsx`. Тест — `tests/test_document_reload.py`.

- [ ] **1. Зафиксировать поведение** в `tests/test_document_reload.py`.

```python
import pytest
from amemo.documents import version_action

def test_duplicate_is_a_noop_but_lost_update_is_a_conflict():
    assert version_action(2, 2, "a", "a") == "unchanged"
    assert version_action(2, 2, "a", "b") == "append"
    with pytest.raises(ValueError):
        version_action(1, 2, "a", "b")
```

- [ ] **2. Получить красный результат в Actions.** Выполнить `git add -- tests/test_document_reload.py` и `git commit -m "test(catalyst): manage shared documents without breaking historical citations"`. Отправить ветку, дождаться `ci / test`. Ожидается отсутствие решения о версии.

- [ ] **3. Реализовать правило** в указанном модуле.

```python
def version_action(expected, actual, previous, incoming):
    if expected != actual:
        raise ValueError("version_conflict")
    return "unchanged" if previous == incoming else "append"
```

- [ ] **4.** Сделать `GET /api/v1/documents` и `GET /api/v1/documents/{id}/atoms` с пагинацией и уникальными доступными атомами. Считать по текущим версиям атомов для всех редакций одного документа. Исторические зависимости учитываются при удалении отдельно. Показывать право управления, размер, источник, редакцию и число видимых атомов.

- [ ] **5.** В `POST /api/v1/documents/{id}/versions` принимать ID ранее разрешённого вложения и expected_version. Проверить права управления, взять блокировку объекта, проверить digest и актуальную версию. При отличии содержимого добавить версию с тем же ID объекта и вызвать `review.on_new_version` в транзакции. При сбое переноса файла не публиковать битую версию. Сохранить запрет `path_taken` обычной загрузки.

- [ ] **6.** В обоих интерфейсах вызывать одну мутацию и обновлять связанные запросы. Щелчок по счётчику открывает список или точный граф 03, включая одиночные узлы. Открытие, сохранение и повторная загрузка доступны по отдельным действиям владельца. В десктопе использовать ограниченную команду в `desktop/src-tauri/src/main.rs` для проверенного файла без командной строки из данных источника.

- [ ] **7.** Для удаления и замены локальной копии удалённым адресом дать preview с доступными последствиями, возможностью сверить редакцию и отменой. При отсутствии прав на все зависимости отказать без раскрытия скрытых данных. Не удалять используемые байты OCFL. Новая ссылка не меняет подтверждённые цитаты. Передать событие об изменении зависимым отчётам при наличии 04.

- [ ] **8. Проверить сквозной случай.** В `web/e2e/catalyst-documents.spec.ts` подготовить 12 видимых атомов, один без рёбер, и скрытый атом. Получить 12 в графе и списке. Два клиента одновременно обновляют версию, фиксируется одна новая редакция, второму приходит конфликт. Проверить отказ удаления и совпадение ссылок из заметки и панели.

- [ ] **9. Зафиксировать и дождаться зелёного CI.** Добавить по именам только файлы этой задачи, сверить `git diff --cached --check`. Выполнить `git commit -m "feat(catalyst): manage shared documents without breaking historical citations"`, `git push` и `gh pr checks --watch`. Должны пройти `ci / test` и остальные применимые проверки. При отказе сверить журнал и исправить причину до следующей задачи.

## Приёмка и возврат

- [ ] Сверить сценарий от предложения в чате до источника принятого обзора. Новая версия документа запускает сверку, открытие старой ревизии показывает прежнюю цитату.
- [ ] При отключении браузера и исследований не теряются существующие объекты и привязки. Открытие владельцем файлов остаётся доступным в пределах его прав.

- [ ] Обновить индексы через `graphify update .` и `python3 tools/index-text.py build`. Сверить изменения с `git diff --stat origin/main...HEAD` и приложить к PR результаты Actions для последнего коммита, включая проверки обновления базы.
