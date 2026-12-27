# amemo · Люди, работа вместе и сеть кристаллов: план работ

План от 24 декабря 2026 года, выпуск 0.1.0a19. Он делит на части шесть спецификаций:

| Имя здесь | Файл |
|---|---|
| общая страница, с частью «Выпуск» (раздел 12) | `2026-12-24-amemo-people-network-shared.md` |
| «Личность» | `2026-12-24-amemo-person-keys-design.md` |
| «Доступ» | `2026-12-24-amemo-crystal-access-design.md` |
| «Люди» | `2026-12-24-amemo-people-directory-design.md` |
| «Сейчас» | `2026-12-24-amemo-live-editing-design.md` |
| «Кристаллы» | `2026-12-24-amemo-crystal-network-design.md` |

Что и как делать, говорят спецификации. План говорит, в каком порядке, кто какие файлы трогает и чем доказано. При
расхождении права общая страница, потом спецификация, потом план. Исполнитель читает: общую страницу целиком, свои
разделы спецификации, разделы 3 и 6 этого плана и свою часть.

Код проверен чтением 24 декабря 2026 года: `main` на `c338ffb8` (запрос 262 слит), ветки `feat/versions-actions`,
`feat/versions-view`, `feat/versions-screens-3`, `feat/versions-stand`, `fix/sync-exchange-faults`,
`feat/short-words`. Ничего не запускалось.

## 1. Порядок

### 1.1. Волны

Одна строка — части, которые пишутся одновременно. Часть начинают, когда слито всё, что стоит у неё в «После»: всей
прежней волны для этого ждать не надо. Когда её сливают, говорит правило раздела 1.2.

| Волна | Части | Что появилось у человека, когда она слита |
|---|---|---|
| 0 | чужое: версии записи, короткие слова, стенд (раздел 2.1) | версии одной записи видны и решаются на экране |
| 1 | net-0, net-1, net-2 | вход без тупиков; одна запись в двух кристаллах — одна строка |
| 2 | net-3, net-4, net-5 | токен для AI и приглашения участников; «Люди» и пузырёк «AI»; свой личный ключ |
| 3 | net-6, net-7, net-8 | один id на всех серверах и список компьютеров; «Анна правит»; страница кристалла |
| 4 | net-9, net-10, net-11, net-12 | «кратко»; второй компьютер за три нажатия; подписи; Pass Card |
| 5 | net-13, net-14, net-15 | чужие Pass Card; заявки; общий текст без экрана |
| 6 | net-16, net-17 | «Вместе»; «Перейти» на новый адрес |
| 7 | общий прогон (раздел 5) и метка | — |

Самые длинные цепочки: net-1 → net-3 → net-6 → net-10 → net-14 → net-17 и net-1 → net-5 → net-6 → net-11 → net-15 →
net-16. Их части отдают первыми. Первый запрос net-5 пишут уже в волне 1: это ворота подписи (раздел 3.1).

### 1.2. Порядок слияния внутри волны

Пишут одновременно, сливают по очереди: первой — левая. Вторая берёт `main` и правит своё место. Если левая
задерживается больше чем на день, координатор меняет порядок и говорит об этом обеим.

| Волна | Порядок | Общие файлы |
|---|---|---|
| 1 | net-1, первый → net-0, первый → net-0, второй → net-1, второй → net-2, первый → net-2, второй | `amemo/sync.py`, `sync_docs.py`, `sync_schema.py`, `backup.py`, `remote.py`, `api.py`, `limits.py`: net-1 → net-2. `tests/cloud/live.py`: net-0 → net-1 → net-2. `tests/cloud/compose.ci.yml`: net-0 → net-1. `docs/team-server.md`: net-0 → net-1, разные разделы |
| 2 | net-5 → net-3 → net-4; ворота стоят — net-3 → net-4 → net-5, второй (раздел 3.1) | `amemo/identity.py`, `sync_schema.py`, `backup.py`, `SettingsView.tsx`: net-5 → net-4. `team/TeamSection.tsx`, `amemo/api.py`: net-3 → net-4 |
| 3 | net-6 → net-8 → net-7, первый → net-7, второй | `amemo/sync.py`, `sync_docs.py`, `limits.py`: все три. `amemo/team.py`, `service/http_sync.py`, `http_team.py`, `TeamSection.tsx`, `ConnectDialog.tsx`: net-6 → net-8. `amemo/remote.py`: net-8 → net-7 |
| 4 | net-11, первый → net-10, первый → net-10, второй → net-9 → net-12 → net-11, второй | `amemo/sync.py`: net-11 → net-10 → net-12. `amemo/api.py`: net-11 → net-10 → net-9 → net-12. `service/http_v1.py`: net-11 → net-10 → net-9. `sync_docs.py`: net-11 → net-12. `amemo/keys.py`: net-11 → net-12 → net-11, второй. `limits.py`: net-9 → net-12. `ConnectDialog.tsx`: net-10 → net-9 → net-12. `RemoteRow.tsx`, `backup.py`: net-10 → net-9. `TeamSection.tsx`, `remote.py`, `team.py`, `http_sync.py`: net-10 → net-12. `amemo/people.py`, `people/PersonPage.tsx`: net-12 → net-11, второй |
| 5 | net-14 → net-13 → net-15, первый → net-15, второй | `amemo/team.py`, `TeamSection.tsx`, `docs/team-server.md`: net-14 → net-13. `amemo/api.py`, `sync_docs.py`: net-14 → net-15. `amemo/sync.py`: net-13 → net-15. `limits.py`: все три, строками |
| 6 | net-17 → net-16, первый → net-16, второй | общего кода нет; `docs/team-server.md`, `README.md`, `README.ru.md` — разные разделы |

«Первый» и «второй» — запросы части. `docs/team-server.md` и словари правят почти все части волны, каждая — свой раздел
и свой корень ключей.

**Правило между волнами.** Часть, начатая раньше конца прежней волны, сливается после всех частей прежней волны, с
которыми у неё есть общий файл. Вот эти пары, часть из них стоит и в «После»:

| Раньше | Позже | Общие файлы |
|---|---|---|
| net-2 | net-3, net-4, net-5, net-6 | `amemo/api.py`: net-3, net-4, net-6. `limits.py`, `sync_docs.py`: net-3, net-6. `backup.py`, `sync_schema.py`: net-4, net-5. `sync.py`: net-6 |
| net-3 | net-8 | `amemo/team.py`, `limits.py`, `sync_docs.py`, `service/http_team.py`, `TeamSection.tsx`, `JoinPage.tsx` |
| net-4 | net-6, net-10 | `amemo/api.py`, `TeamSection.tsx`; у net-10 ещё `backup.py` |
| net-5 | net-7 | `pyproject.toml`, `constraints/amemo-release.txt`, `amemo/updates.py`, `sync_schema.py` |
| net-6 | net-9 | `amemo/api.py`, `limits.py`, `ConnectDialog.tsx` |
| net-7 | net-9, net-10, net-11, net-12, net-13, net-14 | `amemo/sync.py`, `sync_docs.py`, `limits.py`, `remote.py`; у net-10 ещё `tests/cloud/live.py`, у net-11 — `RecordPage.tsx` |
| net-8 | net-10, net-11, net-12, net-13, net-15 | `amemo/sync.py`, `sync_docs.py`, `limits.py`, `remote.py`, `team.py`, `service/http_sync.py`, `TeamSection.tsx`, `ConnectDialog.tsx` |
| net-9, net-10, net-12 | net-13, net-14, net-15 | `amemo/api.py`, `limits.py`, `sync.py`, `sync_docs.py`, `team.py`, `service/http_v1.py`, `TeamSection.tsx`, `ConnectDialog.tsx` |
| net-11, второй | net-13, net-14, net-15 | `amemo/api.py`, `sync.py`, `sync_docs.py`, `people.py`, `text_signatures.py`, `people/PersonPage.tsx` |
| net-12, net-13, net-15 | net-17 | `amemo/api.py`, `remote.py`, `service/http_sync.py`, `TeamSection.tsx` |

Пока стоят ворота подписи (раздел 3.1), net-7, net-8 и net-9 не ждут net-5 и net-6: сливаются раньше, а те берут `main`
и правят свои места.

Один файл одной волны держит одна часть: `StatusBar.tsx` — net-3, net-6, net-14; `RecordPage.tsx` — net-7, net-11,
net-16; `bundle.py` — net-11; `SearchResults.tsx` — net-4, net-9; `service/app.py`, цикл обмена — net-7.

### 1.3. Какие части спецификаций где

| Здесь | Части | Здесь | Части |
|---|---|---|---|
| net-0 | «Выпуск» | net-9 | «Кристаллы» 6, 7 |
| net-1 | «Доступ» 3, 1 | net-10 | «Доступ» 4, 5; «Личность» 5 |
| net-2 | «Кристаллы» 1, 3, 4 | net-11 | «Личность» 6, 8; потом 7, 9 |
| net-3 | «Доступ» 2, 7 | net-12 | «Люди» 2 |
| net-4 | «Люди» 1; «Личность» 0; «Сейчас» 1 | net-13 | «Люди» 3, 4, 5 |
| net-5 | «Личность» 1, 2 | net-14 | «Доступ» 6 |
| net-6 | «Личность» 3, 4 | net-15 | «Сейчас» 6–9 |
| net-7 | «Сейчас» 2–5; «Кристаллы» 2 | net-16 | «Сейчас» 10–12 |
| net-8 | «Кристаллы» 5, 8 | net-17 | «Кристаллы» 9; «Доступ» 8 |

Отдельных частей «стенд и руководство» («Доступ» 9, «Кристаллы» 10) нет: каждая часть приносит свой сценарий, снимки и
абзац в `docs/team-server.md`.

Частей восемнадцать, а не шестнадцать. Объединять дальше нельзя без вреда: net-15 и net-16 вместе — одиннадцать новых
файлов, комната на Python и редактор на TypeScript; net-12 и net-13 вместе — свои Pass Card ждали бы полок для чужих.

## 2. Соседние работы

### 2.1. Версии записи: сливаются раньше нас

| Запрос | Что ещё нужно | Чьи файлы он меняет | Кто его ждёт |
|---|---|---|---|
| 262, сервер | слит 24 декабря | `amemo/team.py`, `remote.py`, `JoinPage.tsx`, `Dockerfile`, `tools/pinned.py`, `tests/cloud/` | net-0, net-1 |
| 253, действия с версиями (в нём лежат 249, 251, 254) | слияние | `amemo/sync.py`, `sync_docs.py`, `sync_ids.py`, `api.py`, `records.py`, `outgoing.py`, `versions/`, `sql/0059`, `0060` | все |
| 264, отправленное остаётся отправленным | слияние | `amemo/sync.py` (`push`, `_classify`) | net-1 (gzip), net-2 |
| 260, три сбоя обмена (уже стоит на 253) | снять конфликт с `main` | `amemo/sync.py`, `service/app.py` | net-1 (gzip), net-7 |
| 263, одна запись один раз в списках, поиске и на карте | снять конфликт; закончить черновик | `amemo/api.py`, `lookup.py`, `folders.py`, `versions/view.py`, `store.py`, `actions.py` | net-2 (второй запрос) |
| `perf/first-read-pipeline`, первое чтение быстрее | запрос | `amemo/sync.py`, `sync_ids.py` | net-2 |
| 259, экраны версий | снять конфликт с `main` | `web/src/features/versions/`, `web/src/ui/Author.tsx`, `RecordPage.tsx`, `ConnectDialog.tsx`, словари | net-1 (второй запрос), net-2 (второй запрос), net-4, net-7, net-11 |
| 258, короткие слова | слияние | все словари, `strings.test.ts`, `glossary.json` | первый запрос net-1 |
| `feat/versions-stand`, стенд версий | запрос | `tests/cloud/run.py`, `live.py`, `v*.py`, `cloud.yml` | net-0 |

- **Порядок:** 264 → 253 → 260 → 263 → `perf/first-read-pipeline` → 259 → 258 → стенд. 258 ни с чем не спорит и
  может идти первым; тогда 259 берёт новые слова из `main`. Первый запрос net-5 этих слияний не ждёт: он почти
  целиком в новых файлах. Первый запрос net-1 ждёт только 258 (`strings.test.ts`).
- **Списки, поиск, карта** (263) и net-2 — об одном: одна запись показана один раз. 263 складывает свою запись с
  облачной, net-2 — две облачные между собой. net-2 идёт второй, расширяет `_sibling_first_sql` и `folded_sql`, а не
  пишет второе складывание рядом.
- **Обмен** (260) и net-7 — о другом одном: 260 убрал повторные вопросы и дал четыре соединения; net-7 даёт каждому
  серверу свою задачу и паузу.
- **Открытые точки версий** (`versions-open-points.md`). Точки 1 (сервер снимает связь, у второй стороны которой есть
  пара) и 2 (`records._check_closed` должен брать пару) лежат в коде net-2: если работа версий их не закрыла, их
  закрывает net-2. Точка 3 (записи `failed` не показывает ни один экран) и точка 4 (пары пишутся по одной) остаются
  работе версий.
- **Временный отказ.** `version_elsewhere` в `sync.publish` и `publish_preview` снимает net-2.

### 2.2. Литература: идёт рядом, миграции `0070`–`0079`

План литературы считает общие файлы по частям спецификаций (его раздел 2.2). То же в наших именах. Где запрос не назван,
речь обо всех запросах части:

| Наше | Литература | Кто раньше | Почему |
|---|---|---|---|
| net-1, первый запрос | lit-30a | net-1 | `amemo/limits.py` создаёт net-1, lit-30a дописывает строки |
| net-2 | lit-14a, lit-14b, потом lit-32 | net-2 | `sync.publish`, `publish_preview`, `_unit_body`, `outgoing.py`, `PublishDialog.tsx`: net-2 их переписывает. Задержалась — lit-14a и lit-14b сливаются первыми, net-2 берёт их из `main` |
| net-2 | lit-21; lit-32, потом lit-31 | net-2 | `amemo/duplicates.py`; `versions/CrystalSummary.tsx` |
| net-4 | lit-12a; lit-18 | net-4 | `amemo/check/__init__.py` и `api.py`; `RecordPage.tsx` и `Properties.tsx`. Не готова к lit-12a — lit-12a первая |
| net-5 | lit-3, lit-12a | любой порядок | `amemo/backup.py`, `sync_schema.py`: каждый дописывает строки своих таблиц |
| net-11, первый запрос | lit-29 | net-11 | подпись едет в той же записи, что файл без байт |
| net-11, оба запроса | lit-30a, потом lit-30b | net-11 | `witness` проверяет `keys.check`, подборка меняет `amemo/bundle.py` |
| net-11, первый запрос | lit-14a | любой порядок | встреча — `cards.wire` и `cards.origin`; второй прогоняет тест подписи с карточкой (строка 7) |
| net-15, первый запрос | lit-12a, lit-12b, lit-16 | литература | `amemo/check/__init__.py`, `records.py`, `api.py`: у литературы это ранние шаги |
| net-16 | lit-8, lit-19 | литература | `web/src/features/write/RecordEditor.tsx`. lit-19 задержалась — вторая берёт `main` |
| net-0, оба запроса | lit-4 | стенд версий → net-0 → lit-4 | `tests/cloud/run.py`, `live.py`, `cloud.yml` |

- `amemo/remote.py`, `team.py`, `service/http_team.py`, `web/src/features/team/` (кроме `PublishDialog.tsx`) литература
  не трогает.
- lit-1–lit-3, lit-12a, lit-12b, lit-13 и lit-22 меняют в файлах обмена по одной-две строки. Они сливаются между
  любыми нашими.
- Обе работы пишут в `access.py`, `app.py`, оба `http-v1.openapi.yaml`, `schema.d.ts`: правило 3.7.
- Сценарии литературы — `s30_…` и дальше, `k01_…`, `q01_…`; её снимки — в `web/tools/literature-scenes/`. С нашими
  они не встречаются.

## 3. Общее для всех частей

### 3.1. Ворота подписи

**Ни одна часть, которая пишет подписанный текст, не сливается, пока не сошёлся вектор RFC.**

1. Первый запрос net-5 приносит `amemo/keys.py` и `tests/test_keys.py`. Тест берёт из приложения E RFC 10073 образец
   `id-MLDSA44-Ed25519-SHA512` (ключ, сообщение, подпись) и проверяет его нашими строками, с контекстом приложения и
   без него. Образец лежит в пакете, `amemo/keys-sample.json`, вместе с адресом и датой чтения.
2. Ворота — задание `keys` (`.github/workflows/keys.yml`), пять платформ: Linux, Windows x64, Windows arm64, macOS
   arm64, macOS Intel. Оно ставит только `cryptography` и `rfc8785` готовыми колёсами (на Intel — `cryptography` ровно
   48.0.1) и зовёт `python -m amemo.keys --check`: база для этого не нужна. `tools/runtime.py` (Windows x64) и
   `amemo.service --check` (установленная служба) проверяют тот же образец ещё раз, но воротами не служат. Windows на
   ARM работает со сборкой x64.
3. Зелёными должны быть все пять. До этого стоят: второй запрос net-5 и за ним net-6, net-10, net-11, net-12. Ворота
   стоят — волна 2 сливается без второго запроса net-5: net-3 → net-4, а net-5 берёт `main` и правит свои места в
   `identity.py`, `sync_schema.py`, `backup.py` и `SettingsView.tsx`. net-7, net-8 и net-9 ключей не ждут.
4. Вектор не сошёлся — ошибка у нас. Исполнитель останавливается и пишет координатору, что разошлось: байты сообщения,
   порядок ключей или контекст. Менять формат оболочки, набор или вектор сам он не может.
5. После первого слитого запроса, который пишет подпись в базу, формат `signed` не меняется. Другой формат — новое имя
   набора (`set`).

Почему так строго: подписанный текст нельзя переписать потом, а координатор сам RFC не проверял
(`facts-checked.md`).

### 3.2. Кнопка приходит со своей работой

- Часть, чьей кнопке не хватает службы или чужой части, кнопку не рисует. Строки «Без пустых кнопок» у частей
  перечисляют такие места.
- Нет отметки сервера в `features` — нет и кнопки, а не кнопка с отказом.
- Отметку в `sync_docs.FEATURES` ставит та часть, с которой работает всё, что отметка обещает. Не раньше.
- Каждая новая кнопка нажата в тесте той же части.

### 3.3. База цела между слияниями

- `main` пригоден после каждого слияния: можно поставить, обновить с 0.1.0a18, снять копию, восстановить, обменяться.
  Это проверяют `tests/test_backup_restore.py`, `tests/test_team_backup.py` и `tests/cloud/u01_from_a18.py`.
- Часть, которая пишет данные, пишет их сразу в окончательном виде. «Временной» формы строки, подписи или поля обмена
  нет.
- Каждая новая таблица внесена в `amemo/sync_schema.py` и в списки `amemo/backup.py` тем же запросом: иначе её теряет
  копия.

### 3.4. Прежние клиент и сервер

- Нового типа документа обмена нет. Новое — необязательные поля и отдельные адреса, и только серверу с отметкой.
- Прежний сервер отвергает единицу с незнакомым полем целиком. Поэтому каждая часть с новым полем пишет тест «без
  отметки поле не ушло» на записанном обмене (`tests/test_sync_service.py`).
- `u01_from_a18.py` и `o01` (`older-server`) остаются зелёными.
- Подборка остаётся `amem.bundle/3`.

### 3.5. Миграции

| Файл | Часть | Файл | Часть |
|---|---|---|---|
| `0061_keys.sql` | net-5 | `0064_people.sql` | net-4 |
| `0062_join.sql` | net-1 | `0065_together.sql` | net-7 |
| `0063_same.sql` | net-2 | `0066`–`0069` | запас |

- Файл пишется целиком в части, которая его вводит, со всеми таблицами для следующих частей, и после слияния не
  меняется.
- `db._plan` применяет недостающие по имени: `0062` раньше `0061` — не ошибка. Внешних ключей между таблицами разных
  частей нет.
- Второй файл части берёт первый свободный номер запаса и сначала вносится в раздел 8 общей страницы. Номер выдаёт
  координатор.
- Каждая миграция вписывается в `MIGRATIONS` файла `tests/test_db.py`, новая функция триггера — в список имён там же и
  начинается с `amemo_`; `0061` приносит одну, `amemo_key_note`. Конфликт снимает тот, кто сливается вторым.

### 3.6. Тексты

- Слова — из таблиц частей, буква в букву, на двух языках. Нужного слова нет — вопрос координатору.
- Новые словари — отдельные файлы с тем же загрузчиком, что у настроек (`web/src/features/settings/i18n/load.ts`), и
  приходят вместе со своим ленивым куском:

| Словарь | Корень | Создаёт |
|---|---|---|
| `web/src/features/settings/identity/i18n/{ru,en}.json` | `identity` | net-5 |
| `web/src/features/people/i18n/{ru,en}.json` | `people` | net-4 |
| `web/src/features/live/i18n/{ru,en}.json` | `live` | net-7 |
| `web/src/features/crystals/about/i18n/{ru,en}.json` | `about` | net-8 |
| `web/src/features/crystals/far/i18n/{ru,en}.json` | `far` | net-9 |

- Остальное — в прежних: `team` (`web/src/features/team/i18n`), `versions` (`web/src/features/versions/i18n`), `join`,
  `settings`, `version`, `author` и `statusbar.point` (`web/src/i18n`).
- Ключи в таблицах частей — предложение: часть может назвать ключ иначе, но не слово. Ключ `team.section.action.*` равен
  коду действия и не меняется: журнал ищет слово по коду. Каждое действие из `team.ACTIONS` имеет слово в обоих
  словарях, это проверяет `tests/test_team.py` (net-1).
- `web/src/i18n/strings.test.ts` находит словари сам: одинаковые ключи, до 90 знаков, слова словаря
  `glossary.json`. Новый словарь вписывается ещё и в `keys.test.ts`. Первый запрос net-1 добавляет две проверки: в
  строке с id нет «ключ» и `key`; в новой строке нет «агент» и `agent`, а прежние перечислены в самой проверке.
- Числа и имена — подстановки: «Заявки: 2» хранится как «Заявки: {{count}}». Форма по числу — `_one`, `_few`, `_many`,
  `_other`.
- Рядом с подставленным именем нет слова в мужском или женском роде.
- В английских строках имя стоит в “…”, как в нынешнем словаре. В спецификациях местами там «…»: это та же строка.
- Кнопка — одно-два слова, строка — одно предложение, под кнопкой нет пояснений. Длинное — за значком «i» или в
  `docs/team-server.md`.

### 3.7. Адреса и договор службы

- Новый адрес требует четырёх мест: строка в `amemo/service/access.py`, маршрут в `amemo/service/app.py`, описание в
  `docs/api/http-v1.openapi.yaml` и в его копии `amemo/service/http-v1.openapi.yaml`. Потом
  `npm --prefix web run api:types`. Без этого падают `tests/test_service_contract.py` и `tests/test_team_service.py`
  (таблица правил).
- Эти файлы и `web/src/api/schema.d.ts` правит почти каждая часть, поэтому в списках частей их нет. Конфликт снимает
  тот, кто сливается вторым: берёт обе стороны и заново создаёт `schema.d.ts`.
- То же с `web/tools/ui-review.mjs`, `.github/workflows/ui-review.yml`, `web/.size-limit.json`,
  `web/src/i18n/keys.test.ts`, `tests/test_db.py` (правило 3.5) и `test_rule_totals` в `tests/test_team_service.py`:
  числа правил пересчитывают для слитого состояния, а не берут с одной стороны.
- Каждый новый адрес — `person`: тест на отказ модели, `X-Amemo-Agent` и токену агента идёт в той же части.

### 3.8. Проверки в CI

- **Сценарии облака.** `tests/cloud/run.py` находит их по имени.

| Номер | Часть | Номер | Часть |
|---|---|---|---|
| `s10_join` | net-1 | `s19_signatures` | net-11 |
| `s11_same`, `s13_false_claim` | net-2 | `s20_cards` | net-12 |
| `s12_invites` | net-3 | `s21_cards_pass`, `s25_cards_lost` | net-13 |
| `s14_keys` | net-6 | `s22_asks` | net-14 |
| `s15_who_edits` | net-7 | `s23_room` | net-15 |
| `s16_about` | net-8 | `s24_moved` | net-17 |
| `s17_brief` | net-9 | `s26_together` | net-16 |
| `s18_key_join` | net-10 | `s27`–`s29` | запас |
| `l01_exchange` | net-0 | `l04_people` | net-13 |
| `l02_together` | net-16 | `l05_signatures` | net-11 |
| `l03_about` | net-8 | | |

- `s10`–`s29` идут отдельным заданием в `cloud-small` (net-0), на образе из колёс ветки: у прежней `cloud` 25 минут.
  Сценарий длиннее пяти минут делят. Каждый `l*` — своё задание на новом сервере.
- `s10`–`s29` и `l*` не зависят друг от друга: `world.team()` даёт готового администратора и участников с новыми
  именами, и каждый сценарий берёт своих. Упал один — остальные идут, в конце названы все.
- «Запросов не было» доказывают так: сначала сделан один запрос, который в записи (`Wire`) или в журнале стенда
  (`Server.requests`) обязан появиться.
- Долгие времена на стенде сокращает `AMEMO_LIVE_TIMES` (net-7), настоящие проверяет модульный тест с часами теста.
- **Снимки** — `web/tools/ui-review.mjs`, номера 80–119: 00–79 заняты. Две темы; где сказано — ещё телефон.
- **Vitest.** Новые случаи — в файле своего компонента (`ConnectDialog.test.tsx`), а не в общих `team.test.tsx`,
  `server.test.tsx`, `versions.test.tsx`: туда писали бы все сразу.
- **Старые клиент и сервер** — `u01`, `o01`; свой случай добавляет часть, которая ставит новую отметку.

## 4. Части

У каждой части одна форма. «Меняет» и «Создаёт» — файлы сверх общих из правил 3.6 и 3.7. «Уже может» — что пригодно в
приложении, собранном из `main` сразу после слияния.

### net-0. Выпуск

**Цель.** До метки проверить тот же сервер, который поставит человек: образ `release` из колёс ветки, 1 ГБ на всё и
задержка сети. Дать остальным частям стенд с двумя серверами.

- **Ветка:** `ci/net-00-release-wheels`. **Волна:** 1. **После:** запрос 262 (слит), ветка `feat/versions-stand`.
  **Часть спецификаций:** «Выпуск», общая страница, раздел 12.
- **Два запроса подряд.** Первый: образ из колёс, задержка, независимые сценарии, наибольшая память. Второй: два
  сервера, `Wire` на несколько серверов, журнал стенда. Второго ждёт net-2.
- **Что уже сделал запрос 262.** Один список версий с хэшами, пределы в сумме 1 ГБ (общая страница, раздел 12),
  `Server.limits()` и `Server.check_memory()`. Эта часть берёт их как есть.
- **Создаёт:** `deploy/wheels/.gitkeep`, `tests/cloud/delay.py`, `tests/cloud/compose.second.yml`,
  `tests/cloud/l01_exchange.py`, `tests/test_cloud_delay.py`.
- **Меняет:** `Dockerfile` (`AMEMO_WHEELS`), `docker-compose.team.yml` (аргумент), `.gitignore`,
  `tools/image_version.py` (вид `wheels`), `tests/cloud/live.py` (`Server`, `Wire`, `World`, `main`: ниже),
  `tests/cloud/run.py` (отбор сценариев по номерам, команда `load`), `tests/cloud/compose.ci.yml` (аргумент колёс,
  `AMEMO_LIVE_TIMES`, `AMEMO_TEST`), `tests/cloud/README.md`, `.github/workflows/cloud.yml`, `gate.yml`, `release.yml`,
  `docs/team-server.md` («Size of the server»), `tests/test_image_version.py`, `tests/test_release_workflows.py`.
- **Задачи `cloud.yml`:** `cloud-wheels` собирает колёса `amemo`, `amemo-web`, `amemo-gate` одним артефактом.
  `cloud-small` ставит образ `release` из этих колёс при 1 ГБ и идёт матрицей, у каждого задания новый сервер:
  `s01`–`s09`, `s10`–`s29` и по одному на каждый `l*.py`. Нынешняя `cloud` остаётся на `s01`–`s09` и `v*`; она идёт
  4 минуты (прогон 51643778898), поэтому `s10`–`s29` — пока одно задание. Дольше 15 минут — делится на «один сервер» и
  «два сервера».
- **Независимые сценарии.** `World.team()` даёт готового администратора и участников с новыми именами;
  `World.member(…, delay=)` — задержку. `live.main` после упавшего сценария идёт дальше и называет всех упавших, как
  `run.py` уже делает для `v*`. `live.Light` — лёгкий клиент для нагрузок: поток Python, `http.client` и токен.
- **Наибольшая память.** `Server.peak()` читает `memory.peak`, `anon` и `shmem` каждого контейнера каждые несколько
  секунд, перед каждым пересозданием и в конце; числа — в сводке задачи. Сумма наибольших `anon` одного сервера больше
  800 МБ — `cloud-small` падает.
- **Два сервера.** Адрес, домен, папка и имя проекта compose — поля `Server`, а не постоянные файла.
  `compose.second.yml` даёт второму подсеть `172.31.0.0/24` (`!override`), три адреса, `AMEMO_TRUSTED_PROXIES`, имена
  томов и порты на `127.0.0.3`. `cloud.yml` пишет имена `other.amemo.test` (`127.0.0.3`) и `moved.amemo.test`
  (`127.0.0.4`), шаги «logs» и «down» называют оба проекта. `live.second()` поверх этого пишет net-2.
- **`Wire` и журнал.** `Wire` берёт список серверов у `World`: все имена в сертификате, `trust.pem` с корнем каждого,
  `host` у каждого потока, `host=` у `contains` и `requests`. `Server.prepare` дописывает в Caddyfile стенда
  `log { output file /data/access.json }`, `Server.requests(since)` его читает. В `deploy/team/Caddyfile` журнала нет.
- **Миграция, адреса, отметки, слова:** нет.

| Проверка | Что доказывает | Раздел 12 общей страницы |
|---|---|---|
| `tests/test_image_version.py` | вид `wheels`: равный код проходит, другой `.py` или лишняя миграция останавливает сборку | «Колёса ветки» |
| `tests/test_release_workflows.py` | нигде нет `docker push` и `packages: write`; имена артефактов не повторяются | таблица проверок |
| `tests/test_cloud_delay.py` | посредник отдаёт байты по мере прихода, а не целым ответом; задержка заданная, допуск 20 % | «Задержка сети» |
| `cloud-small` | в `/usr/share/amemo/version` стоит `wheels`; миграции копии применены все; `oom_kill` = 0; `anon` в сумме не больше 800 МБ | таблица проверок |
| `cloud-small`, подготовка задания `s10`–`s29` | оба сервера подняты рядом; участник с одним `Wire` говорит с обоими, потоки различает `host`; его запрос есть в `Server.requests`, чужого там нет | «Два сервера на одном раннере» |
| `tests/cloud/l01_exchange.py` | три участника: 2 000 записей один раз без задержки, 200 записей при 100 и 300 мс; память контейнеров в сводке | «Проверка в CI» |

**Уже может.** На экране ничего. Координатор ставит на сервер владельца образ из колёс ветки обычной командой
руководства, без Node и хранилища образов.

**Не сломать.** Обычная сборка `release` из PyPI не меняется: `AMEMO_WHEELS` по умолчанию пуст, лишняя миграция в копии
по-прежнему её останавливает. Задачи `cloud`, `cloud-release`, `cloud-upgrade` остаются. Файлы стенда
`feat/versions-stand` живы: `v*.py` запускаются как раньше.

### net-1. Вход без тупиков

**Цель.** Ссылка из мессенджера открывается в своём amemo, вход не теряется от обрыва, а имя одно.

- **Ветка:** `feat/net-01-join`. **Волна:** 1. **После:** первый запрос — 258; второй — 264, 253, 260 и 259. **Части
  спецификаций:** «Доступ» 3, потом 1.
- **Два запроса подряд.** Первый, малый, идёт раньше всех: `amemo/limits.py`, `remote.outside()`, список частных адресов
  `AMEMO_OUTSIDE_PRIVATE` в `amemo/settings.py`, `names.plain`, `names.fold`, две новые проверки в
  `web/src/i18n/strings.test.ts`. Его ждут net-2, net-4, net-5, net-7 и литература. Второй — остальное.
- **Журнал доступа.** Второй запрос создаёт `team.ACTIONS` (прежние двенадцать действий и свои) и пишет в `access_log`
  только через функцию, которая сверяет действие с этим списком. Остальные части список дописывают.
- **Стенд.** Второй запрос ставит `AMEMO_OUTSIDE_PRIVATE` в `Member.env` и `compose.ci.yml` именами стенда. С ним же
  приходит сжатие, поэтому `Wire.contains` и `Wire.requests` делят поток на сообщения и распаковывают тело с
  `Content-Encoding: gzip`: иначе «этого в сети не было» стало бы верно всегда.
- **Создаёт:** `amemo/limits.py`, `amemo/sql/0062_join.sql`, `tests/test_limits.py`, `tests/cloud/s10_join.py`.
- **Меняет:** `amemo/names.py`, `amemo/remote.py`, `amemo/settings.py`, `amemo/team.py`, `amemo/identity.py` (`rename`),
  `amemo/api.py`, `amemo/sync.py` (`_exchange`, `UrlTransport`, `_read`), `amemo/sync_docs.py` (`FEATURES`, `state`),
  `amemo/sync_schema.py`, `amemo/backup.py`, `amemo/service/session.py`, `http_team.py`, `http_sync.py`, `http_v1.py`,
  `amemo/cli/commands/team.py`, `web/src/app/App.tsx`, `web/src/features/team/JoinPage.tsx`, `ConnectDialog.tsx`,
  `TeamSection.tsx`, `web/src/features/team/i18n/`, `web/src/features/settings/SettingsView.tsx`, `profile.ts`,
  `web/src/i18n/`, `docs/team-server.md`, `tests/test_names.py`, `tests/cloud/live.py` (`Wire`, `Member.env`),
  `tests/cloud/compose.ci.yml`, `tests/cloud/s02_publish.py`, `tests/cloud/s08_bundle_import.py`.
- **Миграция:** `0062_join.sql`, вся сразу: колонки приглашений и токенов, `access_ask`, `asked`, проверка
  `access_log.action` по образцу.
- **Адреса сервера:** `PUT /api/v1/team/me`, `GET /api/v1/team/authors`; новые поля у `POST /api/v1/join`,
  `/join/preview`, `POST /api/v1/team/invitations` (`author`). **Своей службы:** `POST /api/v1/remotes {…, name?,
  everywhere?}`, `PATCH /api/v1/identity {name, everywhere?}`.
- **Отметки:** `name`; в `state` поле `name` рядом с `role`.
- **Что делать с кодом запроса 262.** Приглашение своего человека службы (`detail.person` строки `invite`, код
  `service_person`) переходит на `invitation.author` и `amemo team invite --author UID`; прежний `--member` остаётся
  приглашением устройства. Уже выданные приглашения с `detail.person` работают до срока. Случайный `uid` браузера
  (`takeJoin`) уходит: `uid` браузеру выдаёт сервер, повтор узнаётся по коду и имени устройства. Предел чтения
  `remote.read_bounded` уже есть: `remote.outside()` его зовёт, а не пишет свой.

| Ключ | Русский | English |
|---|---|---|
| `join.crystal`, `join.role` | «Кристалл «{{crystal}}»», «Роль: {{role}}» | "Crystal “{{crystal}}”", "Role: {{role}}" |
| `join.open_app`, `join.here` | «Открыть в amemo», «Войти здесь» | "Open in amemo", "Join here" |
| `join.name`, `remember`, `enter` | «Имя», «Запомнить», «Войти» | "Name", "Remember", "Join" |
| `join.done`, `open` | «Вы в кристалле «{{crystal}}»», «Открыть» | "You are in “{{crystal}}”", "Open" |
| `join.you` | «Вы там: {{name}}» | "You are {{name}} there" |
| `join.no_code`, `invalid`, `too_many`, `tomorrow`, `failed` | «Ссылка неполная», «Ссылка не действует», «Подождите минуту», «Попробуйте завтра», «Нет связи» | "Incomplete link", "The link no longer works", "Wait a minute", "Try tomorrow", "No connection" |
| `team.connect_title`, `link`, `code` | «Подключить кристалл», «Ссылка», «Код» | "Connect a crystal", "Link", "Code" |
| `team.from_browser`, `go_on` | «Сервер: {{host}}», «Продолжить» | "Server: {{host}}", "Continue" |
| `team.name`, `everywhere` | «Имя», «Имя изменится везде.» | "Name", "The name changes everywhere." |
| `team.connect_do`, `retry` | «Подключить», «Повторить» | "Connect", "Retry" |
| `team.receiving`, `received` | «Получаю записи: {{count}}», «Получено записей: {{count}}» | "Receiving records: {{count}}", "Records received: {{count}}" |
| `team.you_author_*` | «Вы автор {{count}} записей» | "You wrote {{count}} records" |
| `team.you_there` | «Вы там: {{name}}» | "You are {{name}} there" |
| `team.detached`, `already`, `open` | «Копия здесь, обмен продолжится.», «Уже подключён», «Открыть» | "The copy is here, the exchange goes on.", "Already connected", "Open" |
| `team.rebuilt_question`, `yes`, `no` | «Это кристалл «{{name}}», созданный заново?», «Да», «Нет» | "Is this “{{name}}”, made again?", "Yes", "No" |
| `team.error.invitation_invalid` | «Ссылка не действует, попросите новую.» | "This link no longer works, ask for a new one." |
| `team.error.identity_taken_member` | «Вы уже здесь: добавьте компьютер с первого.» | "You are here already: add this computer from the first one." |
| `team.error.identity_taken`, `taken_info` | «Напишите администратору.», «Сервер уже знает ваш id.» | "Write to the administrator.", "The server already knows your id." |
| `team.error.too_many`, `tomorrow`, `unreachable` | «Подождите минуту.», «Попробуйте завтра.», «Нет связи.» | "Wait a minute.", "Try tomorrow.", "No connection." |
| `team.error.server_old`, `update_required`, `not_https` | «Сервер старее.», «Обновите amemo.», «Нужен адрес https.» | "The server is older.", "Update amemo.", "An https address is needed." |
| `team.error.connect_unfinished`, `finish` | «Подключение не закончено.», «Закончить» | "The connection is not finished.", "Finish" |
| `team.error.crystal_taken` | «Сервер назвал не свой кристалл.» | "The server named a crystal that is not its own." |
| `team.section.who`, `new_person`, `author_*` | «Кто», «новый человек», «{{name}} · {{count}} записей» | "Who", "a new person", "{{name}} · {{count}} records" |
| `team.section.owner_first` | «Сначала назначьте другого владельца.» | "Make someone else the owner first." |
| `team.section.action.name_change` | «новое имя» | "name changed" |
| `settings.name_everywhere` | «Имя изменится везде.» | "The name changes everywhere." |

Уходят ключи `join.why`, `uid`, `adopt`, `token`, `token_once`, `copy`, `team.connect_intro`, `address`, `link_hint`,
`check`, `expires`, `label`, `label_hint`, `server_help*`, `rebuilt_by_*`, `rebuilt_yes`, `rebuilt_no`.

| Проверка | Что доказывает | Раздел «Доступа» |
|---|---|---|
| `tests/test_limits.py` | IPv4, IPv6 по /64 и /48, `ipv4_mapped`; строки пределов | «Адреса», общая страница, 10 |
| `tests/test_remote_bounds.py` | `remote.outside()`: `http`, частный адрес, имя с двумя ответами, 65 КБ, медленный ответ, переадресация, нет `Authorization`; `AMEMO_OUTSIDE_PRIVATE` по умолчанию пуст, а имя не из списка — отказ | «Адреса» |
| `tests/test_names.py` | `plain` и `fold` по списку раздела «Имена» части «Люди» | «Имена» («Люди») |
| `tests/test_team.py` | каждая клетка таблицы `uid` × приглашение без доказательства; код цел после 409; занять uid автора, исключить, вернуть; владелец; действие не из `team.ACTIONS` — ошибка, а каждое из списка имеет слово в обоих словарях | «Состояния uid»; «Данные» |
| `tests/test_team_service.py`, `tests/test_identity_http.py` | `PUT /team/me`; модель — 403; шестая смена имени; без `everywhere` имя никуда не уходит; кристаллу без обмена новое имя уходит сразу после сохранения, а без связи — со следующим нажатием | «Имя» |
| `tests/test_sync_service.py` | gzip и без него — те же записи; маленький ответ, который распаковывается больше 64 МиБ, обрывается с `page_too_large` | «Сжатые ответы» |
| `tests/test_backup.py`, `tests/test_sync_tables.py` | `0062` на заполненной базе; копия не несёт `asked` | «Данные» |
| Vitest `JoinPage.test.tsx`, `ConnectDialog.test.tsx` | две кнопки; `#open=` без запросов до «Продолжить»; все отказы; строка «Имя изменится везде.» есть при другом имени и нет при том же | «Что видит человек» |
| `web/src/i18n/strings.test.ts` | строка с id без «ключ»; в новых строках нет «агент»; список прежних только сокращается | общая страница, 9 |
| `tests/cloud/s02_publish.py` | после обмена второго участника опубликованный текст найден среди полученного (`direction="received"`): `Wire` читает и сжатые ответы | «Сжатые ответы» |
| `tests/cloud/s08_bundle_import.py`, `s10_join.py` | без `author` вход отвергнут; первый администратор после переноса входит под собой; потерянный ответ — участник подключён без нового кода | «Стенд» |
| снимки `18-join-*` (заново), `89-connect` | две темы | «Страница сервера», «Окно» |

**Уже может.** Открыть ссылку в своём amemo тремя нажатиями. Войти под своим именем и сменить его. Войти под собой на
сервер, куда уже перенесли его записи. Не потерять вход, если ответ не дошёл.

**Не сломать.** Клиент 0.1.0a18 и сборка a19 входят обычным приглашением без новых полей. Новый клиент у прежнего
сервера не видит «Кто» и не шлёт `PUT /team/me`: отметки `name` там нет. Ответ без сжатия читается как сегодня. Сжатие
сливается здесь, до подписей.

**Без пустых кнопок.** Строка «Заявка ждёт администратора.», блок «Заявки», ссылка на кристалл и ссылка второго
компьютера в этом поле приходят с net-8, net-10 и net-14. До них поле отвечает «Нужен адрес https.» или «Ссылка не
действует».

### net-2. Одна запись в двух кристаллах

**Цель.** Запись, опубликованная в два кристалла, видна одной строкой, а разные тексты решает человек.

- **Ветка:** `feat/net-02-same`. **Волна:** 1. **После:** первый запрос — 253 и net-0 (два сервера на стенде); второй —
  первый запрос net-1 (`amemo/limits.py`), экраны версий (259) и 263: пока 263 не в `main`, второй не начинают. **Части
  спецификаций:** «Кристаллы» 1 (остаток), 3 и 4.
- **Остаток части 1.** Дефекты 1 (поиск) и 2 (своя версия после отключения) уже исправлены в `feat/versions-view`, 4 —
  наполовину. Здесь: 3 — спящая пара, 5 — ответ на все пары, остаток 4 — ссылки внутри семьи. Отказ
  `version_elsewhere` (`sync._refuse_paired_elsewhere`), временно закрывший дефект 3, **снимается этой частью**: его
  место занимают спящая пара и отметка.
- **Два запроса подряд.** Первый: исправления 3, 4 и 5, уход `version_elsewhere`, `live.second()`,
  `tests/test_versions_two_servers.py` и начало `s11_same` — те же исправления на двух настоящих серверах; отметки и
  новых строк на экране нет. Второй: `0063_same.sql`, `family.py`, отметка, складывание и экраны — вместе. Отметка без
  складывания дала бы вторую строку, а складывание без отметки её потом не узнало бы.
- **Создаёт:** `amemo/sql/0063_same.sql`, `amemo/versions/family.py`, `tests/test_same.py`,
  `tests/test_versions_two_servers.py`, `tests/cloud/s11_same.py`, `tests/cloud/s13_false_claim.py`.
- **Меняет:** `amemo/versions/view.py`, `store.py`, `actions.py`, `amemo/sync.py` (`_Apply._pair`, `record`, `publish`,
  `publish_preview`, `_unit_body`, `push`, `mirror`), `amemo/sync_docs.py` (`FEATURES`, `_record_rows`, `_check_unit`,
  `push`), `amemo/sync_ids.py` (`held`), `amemo/sync_schema.py`, `amemo/backup.py`, `amemo/outgoing.py`, `amemo/api.py`
  (`_fold_versions`, `record_list`), `amemo/lookup.py` (`_record_filters`), `amemo/folders.py`, `amemo/duplicates.py`,
  `amemo/remote.py` (`rebuild`), `amemo/limits.py`, `amemo/service/http_versions.py`,
  `web/src/features/versions/` (с i18n), `web/src/features/records/`, `web/src/features/search/`,
  `web/src/features/map/model.ts`, `web/src/features/team/PublishDialog.tsx`, `tests/cloud/live.py` (только
  `live.second()`: остальное для двух серверов уже сделал net-0).
- **Миграция:** `0063_same.sql`, вся сразу, с таблицами для net-8, net-9 и net-17.
- **Адреса сервера:** поле `same` у записи в `POST /api/v1/sync/push` и в `GET /api/v1/sync/changes`; отказ
  `version_there` с `there`. **Своей службы:** `POST /api/v1/records/{ref}/versions/one {with}`; `…/versions/different`
  теперь и для двух облачных строк; `also`, `also_differ` в `GET /api/v1/crystals/{id}/versions`; `same` и `there` в
  `POST /api/v1/crystals/{id}/publish/preview`.
- **Отметки:** `same`.

| Ключ | Русский | English |
|---|---|---|
| `version.other_text` (`web/src/i18n`) | «В кристалле «{{crystal}}» другой текст» | "Different text in crystal “{{crystal}}”" |
| `version.also_in` | «Есть и в кристалле «{{crystal}}»» | "Also in crystal “{{crystal}}”" |
| `versions.family.same`, `differs`, `compare` | «Такой же текст», «Другой текст», «Сравнить» | "Same text", "Different text", "Compare" |
| `versions.act.one`, `versions.act.different` | «Одна запись», «Разные записи» | "One record", "Different records" |
| `versions.sum.also_*`, `also_differ_*`, `show` | «Есть и в кристалле «{{crystal}}»: {{count}}», «Текст другой: {{count}}», «Показать» | "Also in crystal “{{crystal}}”: {{count}}", "Different text: {{count}}", "Show" |
| `team.publish.mark` | «Отметка: есть и в кристалле «{{crystal}}»» | "Mark: also in crystal “{{crystal}}”" |
| `team.publish.there_*`, `send_version` | «Уже есть в кристалле: {{count}}», «Отправить версию» | "Already in the crystal: {{count}}", "Send version" |

| Проверка | Что доказывает | Раздел «Кристаллов» |
|---|---|---|
| `tests/test_versions_two_servers.py` | по тесту на каждое из пяти исправлений; `version_elsewhere` в коде больше нет | «Исправления версий при двух серверах» |
| `tests/test_same.py` | ложные заявления сервера не прячут чужой текст; правка любой стороны; общий id и равный текст — одна строка без нажатий, в любом порядке; «Разные записи» помнится после отключения и копии; отметка: SQL и Python дают одно; случайные пары в двух кристаллах: длина списка, счётчик папки, число точек на карте и все страницы поиска вместе — одно число | «Один атом в нескольких кристаллах» |
| `tests/test_folders.py` | счётчик каждой папки равен длине её списка | то же |
| `tests/test_sync_service.py` | записанный обмен: `same` не уходит серверу без отметки; ни одного id вне отметки; папка из 200 записей, одна уже есть | «Публикация с отметкой», «Прежние клиент и сервер» |
| `tests/test_sync_tables.py`, `tests/test_backup.py` | новые таблицы; `far_page` в копию не идёт; `crystal.mirror` хранит чужие ключи | «Данные» |
| Vitest `VersionsView.test.tsx`, `PublishDialog.test.tsx`, `map/model.test.ts` | одна строка, точка, «Одна запись», «Разные записи», галочка | «Одна запись в двух кристаллах» |
| `tests/cloud/s11_same.py` | два сервера, три человека; подборка на обоих серверах — одна строка на запись; круг A → своя → B → своя → A | «Облачный стенд» |
| `tests/cloud/s13_false_claim.py` | база участницы до и после ложных заявлений побайтно та же в чужих и личных строках | «Облачный стенд» |
| снимки `96-same-list`, `97-same-versions` | две темы | «Одна запись в двух кристаллах» |

**Уже может.** Опубликовать запись во второй кристалл: у всех она одна. Увидеть, где тексты разошлись, и решить самому:
«Одна запись» или «Разные записи».

**Не сломать.** Клиент раннего a19 поле `same` не читает и видит две строки, как сегодня. Сервер без `same` публикует
как сегодня. Подборка остаётся `amem.bundle/3` без `same`. Ни одна строка чужого кристалла не меняется.

### net-3. Токены и кто приглашает

**Цель.** У AI свой токен, отзыв компьютера закрывает всё, что с него выдано, а администратор может разрешить участникам
приглашать.

- **Ветка:** `feat/net-03-tokens-invites`. **Волна:** 2. **После:** net-1. **Части спецификаций:** «Доступ» 2 и 7.
- **Создаёт:** `web/src/features/statusbar/points.ts` (очередь «одна точка за раз» для всех частей),
  `web/src/features/statusbar/points.test.ts`, `tests/cloud/s12_invites.py`.
- **Меняет:** `amemo/team.py`, `amemo/limits.py`, `amemo/service/session.py`, `http_team.py`, `amemo/sync_docs.py`
  (`state`: `pass_on`, `team.joined`), `amemo/api.py` (`TEAM_PATHS`, `chain`),
  `web/src/features/team/TeamSection.tsx`, `Confirm.tsx`, `JoinPage.tsx`, `web/src/features/statusbar/StatusBar.tsx`,
  `web/src/features/team/i18n/`, `web/src/i18n/`, `docs/team-server.md`.
- **Миграция:** нет, колонки есть с `0062`.
- **Адреса сервера:** `POST /api/v1/team/tokens`, `POST /api/v1/team/tokens/revoke`, `GET` и
  `PUT /api/v1/team/settings`; `GET /api/v1/team/members`, `POST`, `GET`, `DELETE /api/v1/team/invitations…`
  открыты участнику со своими строками; `DELETE /api/v1/team/members/{uid}?chain=1`; `POST …/invitations` получает
  `close`.
- **Отметки:** `agent_token`, `pass_on`; в `state` — `pass_on` и `team: {joined}`.

| Ключ | Русский | English |
|---|---|---|
| `team.section.ai_token`, `ai_row` | «Токен для AI», «AI · {{client}} · {{crystal}}» | "Token for AI", "AI · {{client}} · {{crystal}}" |
| `team.section.invited_by`, `my_invited` | «приглашение: {{name}}», «Мои приглашённые» | "invited by {{name}}", "People I invited" |
| `team.section.who_invites`, `admins`, `everyone` | «Приглашают», «администраторы», «все» | "Who invites", "administrators", "everyone" |
| `team.section.remove_title` | «Исключить {{name}}?» | "Remove {{name}}?" |
| `team.section.chain`, `more` | «Вошли за 7 дней: {{count}}», «и ещё {{count}}» | "Joined within 7 days: {{count}}", "and {{count}} more" |
| `team.section.close_earlier` | «Закрыть прежние: {{names}}» | "Close the earlier ones: {{names}}" |
| `team.section.log` | «Журнал» | "Log" |
| `team.section.action.token_agent`, `pass_on_change` | «токен для AI», «кто приглашает» | "token for AI", "who invites" |
| `statusbar.point.new_member` | «Новый участник: {{name}}» | "New member: {{name}}" |

| Проверка | Что доказывает | Раздел «Доступа» |
|---|---|---|
| `tests/test_team.py` | `via`, отзыв списком, удаление приглашений, `close`; роль не выше своей; двадцать первое приглашение; шестой вошедший за сутки; понижение гасит приглашения; `chain=1` берёт вчерашнего и не берёт вошедшего месяц назад | «Токены», «Кто приглашает» |
| `tests/test_team_service.py` | с токеном агента каждая строка `Rule.person` отвечает 403, с заголовком и без | «Агенты» |
| Vitest `TeamSection.test.tsx`, `points.test.ts` | участник видит только свои приглашения; галочка «Вошли за 7 дней» стоит и пропадает, когда таких нет; точка одна | «Команда», «Строка состояния» |
| `tests/cloud/s12_invites.py` | участник приглашает участника; исключение с вошедшими за 7 дней; отозванный компьютер — его приглашения и токены закрыты | «Стенд» |
| снимки `90-team-invites`, `91-team-remove` | две темы | «Команда» |

**Уже может.** Дать AI отдельный токен и отозвать его отдельно. Разрешить участникам приглашать, увидеть, кто кого
привёл, и убрать разом вошедших за неделю.

**Не сломать.** «Приглашают» по умолчанию «администраторы»: пока его не сменили, всё как сегодня. Прежние токены
работают. Прежнему серверу новые адреса не зовут: нет отметки — нет кнопки, вместо неё «Сервер старее.». Блок
«Мои устройства» остаётся до net-6: строку «Компьютеры — в Профиле» ставит он, вместе со списком.

### net-4. «Люди» и пузырёк «AI»

**Цель.** Видно, кто есть кто: люди своих кристаллов, номера у тёзок, своё имя для человека и пузырёк «AI» у текста,
который писал агент.

- **Ветка:** `feat/net-04-people`. **Волна:** 2. **После:** net-1 (`names.plain`, `names.fold`), экраны версий
  (`web/src/ui/Author.tsx`), в своей волне — после net-3 (`TeamSection.tsx`) и net-5 (`identity.py`,
  `sync_schema.py`, `backup.py`, `SettingsView.tsx`). **Части спецификаций:** «Люди» 1, «Личность» 0 (остаток), «Сейчас»
  1 (остаток).
- **Два запроса, если первый готов раньше.** Малый — пузырёк, прежние строки со словом «агент» и равный текст; большой —
  раздел «Люди».
- **Остаток «Личности» 0.** Компонент `Author` уже есть. Здесь: имя человека у находки поиска и в очереди проверки
  (`api._search_result`, `api._review_item`, `credits.revisions`); модель неизвестна — пузырёк без подсказки, имени
  программы в ней нет; чтение с экрана — «Анна, AI»; около 60 прежних строк со словом «агент» заменены, список в
  `strings.test.ts` пустеет.
- **Остаток «Сейчас» 1.** Равный текст уже отвечает `same` (`check._write`). Здесь: очередь быстрой записи
  (`submitQueue.ts`) и ответ `amemo/api.py` не показывают его расхождением.
- **Создаёт:** `amemo/people.py`, `amemo/sql/0064_people.sql`, `amemo/service/http_people.py`,
  `web/src/features/people/` (`People.tsx`, `PersonPage.tsx`, `i18n/`), `tests/test_people.py`,
  `web/src/ui/Author.test.tsx`.
- **Меняет:** `amemo/sync_schema.py`, `amemo/backup.py`, `amemo/identity.py` (`_view`, `rename`, `adopt`),
  `amemo/catalyst/credits.py`, `amemo/api.py`, `web/src/ui/Author.tsx` (`PersonName`), `web/src/ui/format.ts`,
  `web/src/features/settings/SettingsView.tsx`, `web/src/features/record/Properties.tsx`,
  `web/src/features/changes/event.ts`, `web/src/features/versions/VersionsView.tsx`,
  `web/src/features/review/ReviewItem.tsx`, `QueueList.tsx`, `web/src/features/search/SearchResults.tsx`,
  `web/src/features/palette/`, `web/src/features/team/TeamSection.tsx`, `web/src/features/write/submitQueue.ts`,
  словари с прежними строками: `web/src/i18n`, `web/src/setup/i18n`, `features/keeper/i18n`,
  `features/settings/i18n`, `features/chat/i18n`.
- **Миграция:** `0064_people.sql`, вся сразу, с таблицей для net-12 и net-13.
- **Адреса** (своя служба, `session.person_only`, на сервере `LOC`): `GET /api/v1/people`, `GET` и
  `PATCH /api/v1/people/{who}`, `DELETE /api/v1/people/{who}`, `POST …/return`, `POST` и `DELETE …/one`, `POST …/apart`.
- **Отметки:** нет.

| Ключ (`people.` в `features/people/i18n`) | Русский | English |
|---|---|---|
| `title`, `you` | «Люди», «Вы» | "People", "You" |
| `met`, `met_in`, `not_met` | «Знакомы», «Знакомы: {{crystals}}», «Не встречались» | "Met", "Met: {{crystals}}", "Not met" |
| `removed_n`, `nobody` | «Убраны: {{count}}», «Пока никого» | "Removed: {{count}}", "Nobody yet" |
| `my_name` | «Имя у меня» | "My name for them" |
| `similar`, `different` | «Похожее имя: {{name}} · {{crystal}} · с {{date}}», «Разные люди» | "Similar name: {{name}} · {{crystal}} · since {{date}}", "Different people" |
| `one`, `separate` | «Один человек с…», «Разделить» | "Same person as…", "Separate" |
| `remove`, `removed`, `return` | «Убрать», «Убран», «Вернуть» | "Remove", "Removed", "Return" |
| `id`, `before`, `by` | «Id: {{id}}», «раньше: {{id}} · до {{date}}», «по словам: {{crystal}}» | "Id: {{id}}", "before: {{id}} · until {{date}}", "according to: {{crystal}}" |
| `same_id` | «Тот же id: {{name}}» | "Same id: {{name}}" |
| `settings.s_people` (`web/src/i18n`), `team.section.people` | «Люди» | "People" |

| Проверка | Что доказывает | Раздел «Людей» |
|---|---|---|
| `tests/test_people.py` | номера: трое с одним именем, среднего убрали — третий остаётся «(3)»; один `uid` с двумя id — две строки; «Убрать» не трогает записей, имён и подписей побайтно; «Вернуть»; «Один человек» и «Разделить» | «Один человек — одна строка», «Имена» |
| `tests/test_team_service.py`, `tests/test_sync_tables.py` | агент — 403 на каждом адресе; имён «у меня» и номеров нет ни в MCP, ни в поиске, ни у Каталиста | «Агенты» |
| `tests/test_sync_divergence.py`, Vitest `submitQueue.test.ts` | равный текст не расхождение ни в редакторе, ни в очереди | «Сейчас», «Две машины без связи» |
| Vitest `People.test.tsx`, `PersonPage.test.tsx`, `Author.test.tsx` | все строки раздела; пузырёк с моделью и усилием, а без модели — без подсказки; «Анна, AI» для чтения с экрана | «Что видит человек»; «Личность», «Имя автора» |
| `web/src/i18n/strings.test.ts` | в строках приложения нет «агент» и `agent`, кроме имён программ | общая страница, 9 |
| снимки `105-people`, `106-person`, `66-authors` (заново) | две темы, компьютер и телефон | «Что видит человек» |

**Уже может.** Нажать на имя у записи и увидеть, в каких кристаллах этот человек писал. Различить двух «Анн», дать
человеку своё имя, убрать и вернуть. Видеть, где писал AI и какой моделью.

**Не сломать.** Записи, имена авторов и обмен не меняются: «Люди» только читают. С сервером эта часть не говорит,
поэтому прежние клиент и сервер её не замечают. На странице сервера «Людей» нет, имена там как сегодня.

**Без пустых кнопок.** Строки «Id», «раньше», «по словам» и «Тот же id» показаны, только когда id есть, то есть после
net-6. «Pass Card», «Не встречались: 412», «Очистить» приходят с net-12 и net-13.

### net-5. Личный ключ

**Цель.** Человек делает свой ключ, видит свой id, сохраняет ключ файлом и словами и вводит его на другом компьютере.

- **Ветка:** `feat/net-05-private-key`. **Волна:** 2. **После:** первый запрос — ничего, список версий уже есть (262);
  второй — ворота раздела 3.1 и net-1. **Части спецификаций:** «Личность» 1 и 2.
- **Два запроса подряд.** Первый — `amemo/keys.py`, зависимости, образец RFC и задание `keys`; его пишут в первый же
  день. Второй — секрет и экраны; его сливают, только когда задание `keys` зелёное на всех пяти платформах.
- **Задание `keys`** (первый запрос). Матрица `ubuntu-latest`, `windows-latest`, `windows-11-arm`, `macos-15`,
  `macos-15-intel`. Ставит только `cryptography` (по условию в `pyproject.toml`, на Intel — 48.0.1) и `rfc8785` с
  `--only-binary :all:`, потом зовёт `python -m amemo.keys --check`. Этой команде хватает стандартной библиотеки и двух
  пакетов: ни базы, ни `conftest.py`. Запускается от `amemo/keys.py`, `amemo/keys-sample.json`, `pyproject.toml`,
  `constraints/**` и самого файла задания.
- **Создаёт:** `amemo/keys.py`, `amemo/keys-sample.json` (ключ, сообщение, подпись, адрес и день чтения),
  `amemo/keyfile.py`, `amemo/common-passwords.txt`, `amemo/sql/0061_keys.sql`, `amemo/service/http_identity.py`,
  `web/src/features/settings/identity/` (`Identity.tsx`, `SaveKey.tsx`, `Words.tsx`, `EnterKey.tsx`, `NewKey.tsx`,
  `i18n/ru.json`, `i18n/en.json`, `i18n/load.ts`), `.github/workflows/keys.yml`, `tests/test_keys.py`,
  `tests/test_keyfile.py`.
- **Меняет:** `pyproject.toml` (`cryptography`, `rfc8785==0.1.4`, `mnemonic==0.21`; в `package-data` —
  `keys-sample.json` и `common-passwords.txt`), `constraints/amemo-release.txt`, `.github/workflows/ci.yml` (шаг после
  сборки колеса), `tools/runtime.py`, `amemo/updates.py`, `amemo/service/server.py` (`--check`), `NOTICE.txt`,
  `amemo/identity.py` (`adopt`), `amemo/sync_schema.py`, `amemo/backup.py`, `web/src/api/auth.ts`,
  `web/src/features/settings/SettingsView.tsx`, `web/src/i18n/{ru,en}.json` (уходят `settings.id*` и `settings.adopt*`).
- **Удаляет:** `web/src/features/settings/PersonId.tsx` и его тест: окно «Это я на другой машине» со вставкой `uid`.
- **Миграция:** `0061_keys.sql`, вся сразу, с таблицами для net-6 и net-11.
- **Адреса** (только своя служба, `session.person_only`, на сервере `LOC`): `GET /api/v1/identity` — новые поля;
  `POST /api/v1/identity/window`, `/make`, `/save`, `/saved`, `/words`, `/words/check`, `/enter`, `/new`.
- **Отметки:** нет. С сервером эта часть не говорит.

| Ключ (`identity.` в `settings/identity/i18n`) | Русский | English |
|---|---|---|
| `my_id`, `copy` | «Мой id», «Скопировать» | "My id", "Copy" |
| `before` | «раньше: {{id}}» | "before: {{id}}" |
| `key` | «Личный ключ» | "Private key" |
| `none`, `make`, `enter` | «нет», «Сделать», «Ввести» | "none", "Make", "Enter" |
| `open`, `save` | «не сохранён», «Сохранить» | "not saved", "Save" |
| `only_you` | «Личный ключ только у вас: потеряете — сделаете новый.» | "Only you have your private key: lose it and you make a new one." |
| `saved_at` | «сохранён {{when}}» | "saved {{when}}" |
| `absent` | «не на этом компьютере» | "not on this computer" |
| `missing`, `enter_key`, `new_key` | «Ключа здесь нет», «Ввести ключ», «Новый ключ» | "No key here", "Enter key", "New key" |
| `no_work` | «На этом компьютере не работает» | "Does not work on this computer" |
| `password`, `again`, `forgotten` | «Пароль», «Ещё раз», «Забытый пароль не восстановить.» | "Password", "Again", "A forgotten password cannot be recovered." |
| `short_*`, `simple`, `differ` | «Ещё {{count}} знака», «Слишком простой», «Пароли разные» | "{{count}} more characters", "Too simple", "Passwords differ" |
| `file_saved` | «Сохранено: {{file}}» | "Saved: {{file}}" |
| `words`, `words_write`, `next` | «12 слов», «Запишите слова и id.», «Дальше» | "12 words", "Write down the words and the id.", "Next" |
| `words_check`, `done` | «Слова {{a}}, {{b}} и {{c}}», «Готово» | "Words {{a}}, {{b}} and {{c}}", "Done" |
| `wrong_password`, `word_wrong` | «Пароль не подходит», «Слово {{n}} не то» | "Wrong password", "Word {{n}} is wrong" |
| `only_own` | «Только свой ключ · личных записей здесь: {{count}}» | "Only your own key · personal records here: {{count}}" |
| `file` | «Файл» | "File" |
| `found_*`, `found` | «Id {{id}} · {{name}} · {{count}} записей», «Id {{id}} · {{name}}» | "Id {{id}} · {{name}} · {{count}} records", "Id {{id}} · {{name}}" |
| `yours`, `connect` | «Id {{id}}. Ваш?», «Подключить» | "Id {{id}}. Yours?", "Connect" |
| `is_you_*`, `yes`, `no` | «{{name}} · {{count}} записей. Это вы?», «Да», «Нет» | "{{name}} · {{count}} records. Is this you?", "Yes", "No" |
| `password_of`, `key_file` | «Пароль от {{id}}», «Файл ключа» | "Password of {{id}}", "Key file" |
| `without`, `words_wrong` | «Без пароля», «Слова не подходят» | "Without password", "The words do not fit" |
| `not_file`, `update`, `same_key` | «Это не файл ключа», «Обновите amemo», «Этот ключ уже здесь» | "Not a key file", "Update amemo", "This key is already here" |
| `result_before` | «Раньше: {{id}}» | "Before: {{id}}" |
| `new_line`, `new_info`, `cancel` | «Новые записи получат новый id.», «Старые записи не изменятся.», «Отмена» | "New records get the new id.", "Old records do not change.", "Cancel" |
| `own_amemo` | «Ключ вводят в своём amemo» | "The key is entered in your own amemo" |

`_*` — формы числа: `_one`, `_few`, `_many`, `_other`.

| Проверка | Что доказывает | Раздел «Личности» |
|---|---|---|
| `tests/test_keys.py` | вектор RFC 10073 из `amemo/keys-sample.json`; порча одной из двух частей подписи; чужой вид; незнакомый набор | «Утверждения», «Проверка» |
| задание `keys` | образец подписан и проверен на пяти платформах без базы: это и есть ворота | «Проверка», «Пять платформ» |
| `ci.yml`, шаг после сборки колеса | `keys-sample.json` и `common-passwords.txt` открываются через `importlib.resources` из установленного колеса | «Проверка» |
| `tests/test_keyfile.py` | каждая строка таблицы «файл и база»; отмена и обрыв; простые пароли; права 0600; `no-store`; в журнале нет секрета | «Ключ дома», «Проверка» |
| `tests/test_team_service.py` | модель, `X-Amemo-Agent`, токен агента, `amemo mcp` — 403 на каждом `/identity/…` | «Агенты» |
| `tests/test_bundle_import.py`, `tests/test_backup.py` | папки ключей в копии базы нет, `backup create` говорит об этом одной строкой | «Данные» |
| Vitest `settings/identity/*.test.tsx` | каждое состояние двух строк, все окна; в «Ввести ключ» нет «Проверить»; на странице сервера полей секрета нет | «Профиль», «Окно …» |
| `tools/runtime.py`, `amemo.service --check` | тот же образец в сборке для Windows x64 и в установленной службе | «Проверка», «Пять платформ» |
| снимки `80-key-profile`, `81-key-save`, `82-key-words`, `83-key-enter` | две темы, компьютер и телефон | «Что видит человек» |

**Уже может.** Сделать ключ, увидеть и скопировать свой id, сохранить ключ файлом, потом словами, ввести его на другом
компьютере, сделать новый.

**Не сломать.** Своя служба без ключа работает как раньше: ключ человека сам не делается. `uid` человека не меняется
никогда, кроме «Да» в окне «Ввести ключ». Обмен с любым сервером идёт прежними запросами: ни одного нового поля.
Не вышла подпись образца — amemo работает, а строка говорит «На этом компьютере не работает».

**Без пустых кнопок.** «Прежний украден» в окне «Новый ключ» приходит с net-6: до сервера отмечать его нечему. Строка
«Компьютеры» приходит с net-6. «Кухня: ждёт связи» под «Ввести ключ» приходит с net-10; здесь окно вводит только ключ и
кристаллов из файла не показывает.

### net-6. Ключ на сервере и компьютеры

**Цель.** Человек имеет один id на всех серверах, видит свои компьютеры одним списком и закрывает потерянный.

- **Ветка:** `feat/net-06-key-on-server`. **Волна:** 3. **После:** net-1, net-3, net-5. **Части спецификаций:**
  «Личность» 3 и 4.
- **Создаёт:** `web/src/features/settings/identity/Computers.tsx`, `RevokeComputer.tsx`,
  `web/src/features/team/NewIds.tsx`, `tests/test_person_keys.py`, `tests/cloud/s14_keys.py`.
- **Меняет:** `amemo/keys.py`, `amemo/keyfile.py`, `amemo/service/http_identity.py`, `http_sync.py`, `http_team.py`,
  `amemo/sync.py` (`_exchange`, `_check_doc`, `_Apply.person`), `amemo/sync_docs.py` (`state`, `build`),
  `amemo/team.py` (`ACTIONS`: `key_add`, `key_replace`, `key_accept`, `key_refuse`, `key_cancel`), `amemo/limits.py`,
  `amemo/api.py` (`TEAM_PATHS`), `web/src/features/team/TeamSection.tsx`, `ConnectDialog.tsx`,
  `web/src/features/statusbar/StatusBar.tsx`, `web/src/features/settings/identity/NewKey.tsx`.
- **Миграция:** нет, таблицы уже есть.
- **Адреса сервера:** `GET` и `PUT /api/v1/sync/keys` (`_r(READER, person=True)`), `GET /api/v1/team/ids`,
  `POST /api/v1/team/ids/{uid}` (`A`). **Своей службы:** `POST /api/v1/identity/computers/{key}/mine`, `/gone`,
  `/revoke`, `POST /api/v1/identity/id`, `POST /api/v1/identity/later`, `…/crystals/{id}/team/ids…` через `_team_proxy`.
- **Отметки:** `keys`; в `state` — `key_sets`, `keys_mark`, администратору `team.ids`.
- **Точки строки состояния:** места 1, 4 и 6; очередь «одна за раз» уже есть с net-3.

| Ключ | Русский | English |
|---|---|---|
| `identity.waiting` | «id ждёт: {{crystal}}» | "id waiting: {{crystal}}" |
| `identity.computers`, `this_one` | «Компьютеры», «{{name}} · этот · с {{date}}» | "Computers", "{{name}} · this one · since {{date}}" |
| `identity.other`, `revoke` | «{{name}} · с {{date}}», «Отозвать» | "{{name}} · since {{date}}", "Revoke" |
| `identity.is_yours` | «{{name}} ваш?» | "Is “{{name}}” yours?" |
| `identity.waits_for`, `gone` | «{{name}} · этот · ждёт: {{other}}», «Компьютера больше нет» | "{{name}} · this one · waiting for: {{other}}", "This computer is gone" |
| `identity.closed`, `revoked_at` | «Доступ закрыт», «отозван {{date}}» | "Access closed", "revoked {{date}}" |
| `identity.offline`, `retry` | «ждёт связи: {{crystal}}», «Повторить» | "waiting for connection: {{crystal}}", "Retry" |
| `identity.revoke_title`, `revoke_line` | «Отозвать: {{name}}», «Доступ закроется сразу.» | "Revoke: {{name}}", "Access closes at once." |
| `identity.revoke_locked`, `revoke_absent` | «Без пароля закроется только доступ.», «Без ключа закроется только доступ.» | "Without the password only access is closed.", "Without the key only access is closed." |
| `identity.closed_in`, `waits_in`, `rest` | «{{crystal}}: закрыто», «{{crystal}}: ждёт связи», «Другие закройте там» | "{{crystal}}: closed", "{{crystal}}: waiting for connection", "Close the others there" |
| `identity.simple_password`, `key_was_open` | «Пароль простой?», «Ключ был открыт» | "Simple password?", "The key was open" |
| `identity.stolen` | «Прежний украден» | "The old one was stolen" |
| `identity.tomorrow`, `too_many` | «Завтра», «Отзовите лишний» | "Tomorrow", "Revoke one you do not use" |
| `statusbar.point.mine` | «{{name}} ваш?» | "Is “{{name}}” yours?" |
| `statusbar.point.made_on` | «Ваш id сделан на «{{name}}». Это вы?» | "Your id was made on “{{name}}”. Is this you?" |
| `statusbar.point.new_id` | «Новый id: {{name}}» | "New id: {{name}}" |
| `statusbar.point.save_key`, `save`, `later` | «Сохраните личный ключ», «Сохранить», «Потом» | "Save your private key", "Save", "Later" |
| `team.section.computers_there` | «Компьютеры — в Профиле» | "Computers are in Profile" |
| `team.your_id` | «Ваш id: {{id}}, один на всех серверах» | "Your id: {{id}}, the same on all servers" |
| `team.ids.title`, `first` | «Новые id», «{{name}} · {{id}} · само через {{count}} дней» | "New ids", "{{name}} · {{id}} · by itself in {{count}} days" |
| `team.ids.accept`, `decline`, `stolen` | «Принять», «Отклонить», «прежний украден» | "Accept", "Decline", "the old one was stolen" |
| `team.ids.decline_line` | «Доступ компьютера «{{name}}» закроется.» | "Access of “{{name}}” will be closed." |
| `team.section.action.key_accept`, `key_replace`, `key_refuse`, `key_cancel`, `key_add` | «id принят», «id заменён», «id отклонён», «компьютер отозван», «компьютер добавлен» | "id accepted", "id replaced", "id declined", "computer revoked", "computer added" |

| Проверка | Что доказывает | Раздел «Личности» |
|---|---|---|
| `tests/test_person_keys.py` | каждая клетка `how` × состояние id; 7 дней; замены, которые не принимаются; один id у двух `uid`; 21-й компьютер; `PUT` без изменений не пишет `sync_log`; кристалл без обмена («кратко»): закрытие и `cancel` ушли при нажатии, а без связи — по «Повторить» и перед следующим запросом | «Кому верит сервер», «Отозвать», «Проверка» |
| `tests/test_sync_service.py` | отозвали компьютер, других документов нет — `person` дошёл до второго участника; без `keys` не уходит ни одного нового поля | «Прежние клиент и сервер» |
| `tests/test_team_service.py` | правила новых адресов; агент — 403 | «Агенты» |
| Vitest `Computers.test.tsx`, `StatusBar.test.tsx` | каждая строка списка; оба итога «Отозвать»: ключ сохраняли — «Пароль простой?», ни разу не сохраняли — «Ключ был открыт», и в «Новый ключ» уже отмечено «Прежний украден»; точки 1, 4, 6 по одной; точка 6 не раньше следующего дня; «Потом» на 30 дней, после третьего раза насовсем | «Строка «Компьютеры»», «Строка состояния» |
| `tests/cloud/s14_keys.py` | два компьютера, подключённых до обновления: «Да» и «Да»; «Отозвать» без пароля закрывает доступ, приглашения и токены; «Новый ключ», «Принять» | «Стенд» |
| снимки `84-computers`, `85-revoke`, `86-new-ids` | две темы | «Что видит человек» |

**Уже может.** Один id на всех серверах. Отозвать потерянный ноутбук двумя нажатиями. Сделать новый ключ, если старый
потерян, а администратор одним нажатием его примет.

**Не сломать.** Клиент без ключей обменивается как раньше: поля `keys` он не читает. Новый клиент у сервера без `keys`
ключей не шлёт, а «Отозвать» закрывает токены по одному прежними адресами. Блок «Мои устройства» в «Команде»
становится ссылкой «Компьютеры» в том же запросе, в котором появляется новый список: ни дня без места, где отзывают.

**Без пустых кнопок.** «Повторить» стоит только у кристалла, у которого обмена нет: сегодня это «синхронизация
выключена», с net-9 — «кратко». Кнопка под списком до net-10 — прежняя «Добавить устройство» с приглашением на один
сервер; её новое имя и ссылка на все кристаллы приходят вместе. Секрет `absent` появится только с net-10; окно
«Отозвать» умеет его сразу. «Ноутбук ждёт» · «Подтвердить» приходит с net-10.

### net-7. Кто правит

**Цель.** Видно сразу, кто сейчас правит запись облачного кристалла, а карандаш и своя версия открыты всегда.

- **Ветка:** `feat/net-07-who-edits`. **Волна:** 3. **После:** запрос 260, net-2, net-3 (токен агента), net-4
  (`people.shown`, `PersonName`), экраны версий. **Части спецификаций:** «Сейчас» 2, 3, 4 и 5, «Кристаллы» 2 (остаток).
- **Два запроса подряд.** Первый: обмен отдельной задачей на сервер, тесты `tests/test_sync_service.py` и проверка с
  `docker pause` (начало `s15`). Второй: канал, передатчик, полоска.
- **Остаток «Кристаллов» 2.** Запрос 260 уже дал одно состояние на обмен, четыре соединения разом и 10 с первому
  запросу. Здесь: у каждого сервера своя задача и своя пауза (`_sync_loop` и `_sync_once` в `amemo/service/app.py`
  сегодня ждут всех), разом обмениваются не больше четырёх: в пуле службы 8 соединений. Состояние остаётся в памяти,
  событие `look` будит задачу сразу.
- **Времена.** Времена канала и комнаты и пауза обмена — одной таблицей в `amemo/live.py`; она приходит первым
  запросом. Стенд сокращает их через `AMEMO_LIVE_TIMES` вида `room=30,silence=5,beat=2,sync=5` (секунды); служба читает
  её, только когда `AMEMO_TEST=1`. Обе переменные net-0 уже передаёт в `compose.ci.yml` и `Member.env`.
- **Создаёт:** `amemo/live.py`, `amemo/service/http_live.py`, `amemo/service/live_relay.py`,
  `amemo/sql/0065_together.sql`, `web/src/features/live/` (`stream.ts`, `state.ts`, `LiveStrip.tsx`, `i18n/`),
  `tests/test_live_hub.py`, `tests/test_live_relay.py`, `tests/cloud/s15_who_edits.py`.
- **Меняет:** `pyproject.toml` (`sse-starlette>=3.3,<5`), `constraints/amemo-release.txt`, `amemo/service/session.py`,
  `timing.py`, `amemo/updates.py`, `amemo/limits.py`, `amemo/remote.py` (открытое соединение), `amemo/sync.py`
  (отметки в памяти, обмен по `look`), `amemo/sync_docs.py`, `amemo/sync_schema.py`,
  `web/src/features/versions/VersionBar.tsx`, `web/src/features/record/RecordPage.tsx`,
  `web/src/features/write/RecordEditor.tsx`, `web/src/features/versions/i18n/` (`act.own`), `web/src/i18n/`
  (`version.menu_own`), `web/src/features/team/team.test.tsx`, `web/.size-limit.json`, `tests/cloud/live.py` (`Wire`
  отдаёт ответ `text/event-stream` дальше кусками, как он пришёл, и всё равно его записывает), `docs/team-server.md`,
  `docs/superpowers/specs/2026-12-23-amemo-record-versions-design.md` («Вести свою версию» → «Своя версия», одна
  строка).
- **Миграция:** `0065_together.sql`: одна пустая колонка, вся сразу.
- **Адреса сервера:** `GET` и `POST /api/v1/live`, `GET /api/v1/live/editing` (`_r(READER, person=True)`). **Своей
  службы:** те же три с `crystal`.
- **Отметки:** `live`.

| Ключ (`live.` в `features/live/i18n`) | Русский | English |
|---|---|---|
| `one`, `few`, `many` | «{{a}} правит», «{{names}} правят», «{{a}} и ещё {{count}} правят» | "{{a}} is editing", "{{names}} are editing", "{{a}} and {{count}} more are editing" |
| `since`, `too` | «с {{time}}», «{{name}} тоже правит» | "since {{time}}", "{{name}} is editing too" |
| `you_there` | «Вы на другом компьютере: {{name}}» | "You are on another computer: {{name}}" |
| `in_crystal`, `open` | «{{name}} правит в кристалле «{{crystal}}»», «Открыть» | "{{name}} is editing in crystal “{{crystal}}”", "Open" |
| `own` | «Своя версия» | "Own version" |
| `changed`, `merge` | «Запись изменилась: {{name}}», «Объединить» | "The record changed: {{name}}", "Merge" |
| `versions.act.own`, `version.menu_own` | «Своя версия» вместо «Вести свою» | "Own version" вместо "Keep my own" |

| Проверка | Что доказывает | Раздел «Сейчас» |
|---|---|---|
| `tests/test_live_hub.py` | читатель видит и не пишет; модель, токен агента, запрос без cookie — 403; вход из памяти не берёт соединений базы; отозванный токен перестаёт работать за 5 с; пределы; без `AMEMO_TEST=1` переменная `AMEMO_LIVE_TIMES` ничего не меняет | «Канал», «Проверка» |
| `tests/test_live_relay.py` | один читатель на сервер; событие больше 1 МБ, 10 000 строк `editing`; кристалл «кратко» и отключённый — ни одного запроса; карандаш шлёт id без текста | «Канал», «Чужому серверу» |
| `tests/test_sync_service.py` | молчащий сервер не задерживает второй дольше 10 с; из шести серверов разом обмениваются не больше четырёх; `look` начинает обмен сразу | «Кристаллы», «Обмен отдельной задачей» |
| `tests/test_team_service.py`, `tests/test_sync_tables.py` | правила адресов; колонка `together` | «Адреса», «Данные» |
| Vitest `live/*.test.ts`, `RecordPage.test.tsx`, `versions.test.tsx` | порядок полоски; слова помещаются на телефоне; основной кусок растёт меньше чем на 2 КБ | «Запись, чтение», «Обычный редактор» |
| `tests/cloud/s15_who_edits.py` | один нажал карандаш — другой видит строку за 2 с; первое событие через Caddy за секунду; оба пишут, второй объединяет; сервер A на `docker pause`, обмен с B за 40 с | «Облачный стенд»; «Кристаллы», «Облачный стенд» |
| снимки `112-live-strip`, `52-versions-own` (заново) | две темы, компьютер и телефон | «Что видит человек» |

**Уже может.** Видеть «Анна правит», править рядом и объединить вторую запись. Одним нажатием уйти в свою версию.
Чужая запись приходит сразу, а не через 30 секунд, и один замолчавший сервер не держит остальные.

**Не сломать.** Сервер без `live` не спрашивают вовсе: ни строк, ни кнопок, редактор как сегодня. Поток не открылся —
раз в 10 с читается `/live/editing`. Клиент раннего a19 канала не знает и работает как раньше. Служба обновляется, не
дожидаясь потока.

**Без пустых кнопок.** Кнопки «Вместе» здесь нет: её ставит net-16, хотя сервер объявит `together` раньше.

### net-8. Страница кристалла, ссылка и соседи

**Цель.** Видно, о чём кристалл и чей он; чужому его показывают ссылкой; соседние кристаллы видны, а их серверы между
собой не говорят.

- **Ветка:** `feat/net-08-about`. **Волна:** 3. **После:** net-1, net-2, net-4. **Части спецификаций:** «Кристаллы» 5
  и 8.
- **Смена владельца — здесь** («Кристаллы», часть 5). Отказ «Сначала назначьте другого владельца.» (net-1) начинает
  действовать, как только у кристалла записан владелец; без кнопки «Назначить владельцем» он был бы тупиком.
- **Создаёт:** `amemo/about.py`, `amemo/service/http_about.py`, `web/src/features/crystals/about/` (с `i18n/`),
  `web/src/routes/crystal.$id.tsx`, `tests/test_about.py`, `tests/cloud/s16_about.py`, `tests/cloud/l03_about.py`.
- **Меняет:** `amemo/sync_docs.py` (`state`), `amemo/sync.py` (`_exchange`, `mirror`), `amemo/remote.py` (`adopt`),
  `amemo/team.py` (`ACTIONS`, `team.owner`), `amemo/limits.py`, `amemo/cli/commands/team.py`,
  `amemo/service/http_sync.py` (`_team_proxy`), `http_team.py` (страница `/about`),
  `web/src/features/crystals/CrystalSelect.tsx`, `web/src/features/team/RemoteRow.tsx`, `ConnectDialog.tsx`,
  `TeamSection.tsx`, `JoinPage.tsx`, `web/src/app/App.tsx`, `docs/team-server.md`.
- **Миграция:** нет, таблицы есть с `0063`.
- **Адреса сервера:** `GET` и `PUT /api/v1/about`, `GET` и `POST /api/v1/about/links`, `DELETE …/links/{id}`,
  `POST /api/v1/about/look` (`PUBLIC`), `GET /about` (`PUBLIC`), `GET` и `POST /api/v1/neighbours`,
  `DELETE …/neighbours/{id}`, `PUT /api/v1/about/owner`. **Своей службы:** `GET` и `PUT /api/v1/crystals/{id}/about`,
  `…/about/links`, `…/about/owner`, `…/neighbours`, `POST …/neighbours/{nid}/look`, `POST /api/v1/about/look`.
- **Отметки:** `about`, `neighbours`; в `state` — хэш `about`.

| Ключ (`about.` в `features/crystals/about/i18n`) | Русский | English |
|---|---|---|
| `title`, `what`, `topics` | «О кристалле», «О чём», «Темы» | "About", "What it is about", "Topics" |
| `records`, `owner` | «Записей: {{count}}», «Владелец: {{name}}» | "Records: {{count}}", "Owner: {{name}}" |
| `neighbours`, `row`, `look` | «Соседи», «{{name}} · {{topics}} · около {{count}} записей», «Посмотреть» | "Neighbours", "{{name}} · {{topics}} · about {{count}} records", "Look" |
| `seen_by_all`, `open` | «Соседи · видят все», «Открыть» | "Neighbours · seen by all", "Open" |
| `of`, `refresh`, `no_link` | «от {{date}}», «Обновить», «Нет связи» | "of {{date}}", "Refresh", "No connection" |
| `closed`, `link_closed` | «Доступ закрыт», «Ссылка закрыта» | "Access closed", "Link closed" |
| `edit`, `save`, `cancel`, `by_link` | «Изменить», «Сохранить», «Отмена», «По ссылке видно» | "Edit", "Save", "Cancel", "Seen by link" |
| `links`, `make`, `whom`, `copy`, `close` | «Ссылки», «Создать ссылку», «Для кого», «Скопировать», «Закрыть» | "Links", "Create link", "For whom", "Copy", "Close" |
| `crystal_link`, `add`, `remove` | «Ссылка на кристалл», «Добавить», «Убрать» | "Crystal link", "Add", "Remove" |
| `make_owner` | «Назначить владельцем» | "Make owner" |
| `new_owner` | «Новый владелец: {{name}} · {{date}}» | "New owner: {{name}} · {{date}}" |
| `team.section.action.about_change`, `link_create`, `link_close` | «страница изменена», «ссылка создана», «ссылка закрыта» | "page changed", "link created", "link closed" |
| `team.section.action.neighbour_add`, `neighbour_remove`, `owner_change` | «сосед добавлен», «сосед убран», «новый владелец» | "neighbour added", "neighbour removed", "new owner" |

| Проверка | Что доказывает | Раздел «Кристаллов» |
|---|---|---|
| `tests/test_about.py` | без ссылки, с неверной и с закрытой — один ответ и одно число запросов к базе; в ответе по ссылке нет слова-метки из записей; второй запрос за час не считает; число округлено; владельца нельзя исключить; `crystal.mirror` хранит `owner` | «Страница», «Ссылки» |
| `tests/test_sync_service.py` | хэш в состоянии: не изменился — страницу не спрашивают; без `about` в `features` не спрашивают вовсе | «Прежние клиент и сервер» |
| `tests/test_team_service.py` | правила новых адресов; агент — 403 | «Агенты» |
| Vitest `About.test.tsx`, `ConnectDialog.test.tsx` | каждое состояние страницы; окно узнаёт ссылку `…/about#…` | «Что видит человек» |
| `tests/cloud/s16_about.py` | чужой компьютер без ссылки, с неверной, с закрытой, с верной; A называет B соседом, A остановлен, обмен с B идёт; в `Server.requests` сервера B нет запросов с адреса контейнера A. Чтобы это что-то значило, оба сервера стоят в общей сети Docker, у контейнера A есть имя сервера B (`extra_hosts`) и его корень, и первый запрос из A сценарий делает сам: он в журнале есть | «Облачный стенд» |
| `tests/cloud/l03_about.py` | 50 просмотров в минуту, 20 ссылок, 50 соседей: `Server.peak()` до и после; время `0063` на 20 000 записей | «Облачный стенд» |
| снимки `98-about`, `99-about-link` | две темы, компьютер и телефон | «Страница «О кристалле»» |

**Уже может.** Открыть страницу кристалла одним нажатием, перейти к записям по теме. Администратор показывает кристалл
чужому ссылкой, пишет «О чём», добавляет соседа.

**Не сломать.** Сервер без `about`: страница строится из своей копии, блоков «Соседи» и «Ссылки» нет. Ссылок нет, пока
администратор их не сделал: сам кристалл наружу не показан. Id владельца пуст, пока у людей нет ключей (net-6), и
страница от этого не ломается.

**Без пустых кнопок.** Кнопка «Попросить» у соседа и на странице за ссылкой приходит с net-14; до неё страница только
рассказывает, о чём кристалл.

### net-9. «Кратко»

**Цель.** Держать чужой кристалл без копии: читать и искать в нём по нажатию и забирать запись к себе.

- **Ветка:** `feat/net-09-brief`. **Волна:** 4. **После:** net-2 (своя версия узнаёт запись), net-7 (первый запрос:
  короткая пауза обмена для `s17`), net-8 (страница). **Части спецификаций:** «Кристаллы» 6 и 7.
- **Создаёт:** `amemo/far.py`, `amemo/service/http_far.py`, `web/src/features/crystals/far/` (с `i18n/`,
  `FarRecord.tsx`), `web/src/routes/far.$crystal.$wire.tsx`, `tests/test_far.py`, `tests/cloud/s17_brief.py`.
- **Меняет:** `amemo/api.py` (`remote_connect`, `search`), `amemo/usefulness.py`, `amemo/service/http_v1.py`,
  `amemo/backup.py`, `amemo/limits.py`, `amemo/versions/actions.py`,
  `web/src/features/search/SearchResults.tsx`, `web/src/features/team/RemoteRow.tsx`, `ConnectDialog.tsx`,
  `LeaveDialog.tsx`, `state.ts`, `words.ts`, `web/src/features/team/i18n/`, `web/src/i18n/`, `docs/team-server.md`.
- **Миграция:** нет, `far_page` и `remote.about` есть с `0063`.
- **Адреса сервера:** `GET /api/v1/search?…&quiet=1`. **Своей службы:** `keep` в `POST /api/v1/remotes`,
  `GET /api/v1/crystals/{id}/far/records`, `…/far/records/{wire}`, `…/far/recent`, `…/far/objects/{digest}`,
  `POST …/far/records/{wire}/own`, `POST /api/v1/search/far`; прежний `POST /api/v1/crystals/{id}/sync {action}`.
- **Отметки:** новых нет.

| Ключ | Русский | English |
|---|---|---|
| `team.keep`, `keep_full`, `keep_brief` | «Хранить», «целиком», «кратко» | "Keep", "in full", "in brief" |
| `team.sync_on`, `team.sync_off` | «Хранить целиком», «Хранить кратко» | "Keep in full", "Keep in brief" |
| `team.disconnect_brief` | «Открытые страницы удалятся.» | "Opened pages will be removed." |
| `team.off_title`, `off_text_*` | «Хранить «{{name}}» кратко?», «Копия удалится: {{count}} записей.» | "Keep “{{name}}” in brief?", "The copy will be removed: {{count}} records." |
| `team.off_stay`, `off_seen` | «На сервере записи остаются», «Сервер увидит, что вы открываете и ищете» | "The records stay on the server", "The server will see what you open and search" |
| `team.off_home`, `off_anchors` | «Вернутся домой: {{count}}», «Останутся те, на которые вы ссылаетесь» | "Go back home: {{count}}", "Records you refer to stay" |
| `team.off_unsent`, `off_blocked`, `now` | «Не отправлены: {{count}}», «Обмен не закончен», «Обменяться сейчас» | "Not sent: {{count}}", "The exchange is not finished", "Exchange now" |
| `far.recent`, `more`, `nothing` | «Недавние», «Показать ещё», «Ничего нет» | "Recent", "Show more", "Nothing here" |
| `far.crystal`, `refresh`, `own` | «Кристалл «{{name}}»», «Обновить», «Своя версия» | "Crystal “{{name}}”", "Refresh", "Own version" |
| `far.saved_offline`, `no_link` | «от {{date}} · Нет связи», «Нет связи» | "of {{date}} · No connection", "No connection" |
| `far.gone`, `access_closed` | «Записи там больше нет · от {{date}}», «Доступ закрыт · от {{date}}» | "The record is gone there · of {{date}}", "Access closed · of {{date}}" |
| `far.left_out`, `cancel`, `open_mine` | «Не войдут: ссылки {{links}}, источники {{sources}}», «Отмена», «Открыть мою» | "Left out: links {{links}}, sources {{sources}}", "Cancel", "Open mine" |
| `far.search`, `goes_to`, `topic` | «Искать в других», «Запрос увидят: {{names}}», «Кристалл «{{name}}» · тема «{{topic}}»» | "Search in others", "The query goes to: {{names}}", "Crystal “{{name}}” · topic “{{topic}}”" |
| `far.group`, `not_found` | «Кристалл «{{name}}» · {{count}}», «Ничего не найдено» | "Crystal “{{name}}” · {{count}}", "Nothing found" |

| Проверка | Что доказывает | Раздел «Кристаллов» |
|---|---|---|
| `tests/test_far.py` | за час работы дома, по часам теста, ни одного запроса к серверу; `quiet` не пишет в `retrieval`; 201-я страница вытесняет старшую; слова со страницы нет в поиске, на карте, в подсказках, у MCP и Каталиста; своя версия называет невзятое; «целиком» → «кратко» → «целиком» | «Целиком и кратко» |
| `tests/test_backup.py` | сохранённых страниц в копии базы нет | «Данные» |
| `tests/test_team_service.py` | агент — 403 на каждом `far` | «Агенты» |
| Vitest `FarRecord.test.tsx`, `SearchResults.test.tsx`, `LeaveDialog.test.tsx` | каждая полоска; группы по кристаллам; окно говорит одну строку, остальное за «i»; «Отключить» кристалл «кратко» — «Открытые страницы удалятся.» | «Что видит человек» |
| `tests/cloud/s17_brief.py` | «кратко» из окна подключения: три круга фонового обмена с короткой паузой (`sync=5`) без нажатий — в `Wire.requests()` ничего, первое нажатие там появляется; тема, запись, поиск, связь оборвана, «Своя версия», «Хранить целиком» | «Облачный стенд» |
| снимки `100-brief-topic`, `101-brief-record`, `102-search-others`, `103-keep-brief` | две темы, компьютер и телефон | «Что видит человек» |

**Уже может.** Подключить кристалл «кратко», открыть запись по теме за два нажатия, искать в нём по кнопке, взять свою
версию. Перейти на «целиком» и обратно.

**Не сломать.** Кристаллы, которые уже синхронизируются, остаются «целиком». Кристалл с выключенной синхронизацией
называется «кратко» без единого действия. У сервера без `about` темы — частые теги; `quiet` там не действует, и строка
«Сервер увидит, что вы открываете и ищете» верна в обоих случаях.

### net-10. Вход по ключу и второй компьютер

**Цель.** Второй компьютер входит во все кристаллы за три нажатия, а после копии сервера или своей базы вход
возвращается сам.

- **Ветка:** `feat/net-10-key-join`. **Волна:** 4. **После:** net-2 (второй сервер стенда), net-3 (`closed`, `close`),
  net-6. **Части спецификаций:** «Доступ» 4 и 5, «Личность» 5.
- **Два запроса подряд.** Первый: вход по ключу и `held` с `amemo team admit`, проверяет `s06`. Второй: «Добавить
  компьютер» и кристаллы файла ключа, проверяет `s18`.
- **Создаёт:** `web/src/features/settings/identity/AddComputer.tsx`, `tests/test_key_join.py`,
  `tests/cloud/s18_key_join.py`.
- **Меняет:** `amemo/team.py`, `amemo/remote.py`, `amemo/api.py`, `amemo/sync.py` (после 401), `amemo/backup.py`
  (`_quiesce`), `amemo/keyfile.py` (кристаллы файла), `amemo/service/http_team.py`, `http_sync.py`, `http_v1.py`,
  `http_identity.py`, `amemo/cli/commands/team.py`, `remote.py`, `web/src/features/team/RemoteRow.tsx`,
  `ConnectDialog.tsx`, `TeamSection.tsx`, `web/src/features/settings/identity/EnterKey.tsx`, `Computers.tsx`,
  `tests/cloud/live.py` (только `Wire`), `tests/cloud/s06_server_ops.py`, `docs/team-server.md`, `README.md`,
  `README.ru.md`.
- **Миграция:** нет.
- **Адреса сервера:** `POST /api/v1/join {proof}` без кода, `proof` у входа по коду, `member: {uid, name, id,
  computers}` и `key_sets` в предпросмотре, `POST /api/v1/team/admit`. **Своей службы:**
  `POST /api/v1/crystals/{id}/remote/key` (пока без `moved`), `POST /api/v1/remotes/key {url, crystal}`,
  `POST /api/v1/remotes/pair {link}`, `POST /api/v1/identity/computers/link`.
- **Отметки:** `join_key`; в `state` — `team.held`.

| Ключ | Русский | English |
|---|---|---|
| `identity.add`, `add_title` | «Добавить компьютер», «Ссылка для второго компьютера» | "Add computer", "Link for the second computer" |
| `identity.link_line`, `copy` | «Ссылка — как пароль, действует сутки.», «Скопировать» | "The link is like a password, valid for a day.", "Copy" |
| `identity.no_link` | «{{crystal}}: нет связи» | "{{crystal}}: no connection" |
| `identity.pending`, `confirm` | «{{name}} ждёт», «Подтвердить» | "{{name}} is waiting", "Confirm" |
| `identity.joined` | «{{crystal}}: подключено» | "{{crystal}}: connected" |
| `team.pair.found` | «{{name}} · кристаллов: {{count}}» | "{{name}} · crystals: {{count}}" |
| `team.pair.done`, `no_link` | «{{crystal}}: подключён», «{{crystal}}: нет связи» | "{{crystal}}: connected", "{{crystal}}: no connection" |
| `team.pair.waits`, `closed` | «{{crystal}}: ждёт первого компьютера», «{{crystal}}: доступ закрыт» | "{{crystal}}: waits for the first computer", "{{crystal}}: access closed" |
| `team.pair.new_link` | «Нужна новая ссылка.» | "A new link is needed." |
| `team.error.proof_invalid`, `clock` | «Подпись не принята, обновите amemo.», «Проверьте часы компьютера.» | "The signature was not accepted, update amemo.", "Check the computer clock." |
| `team.error.key_refused` | «Нужна ссылка от администратора.» | "A link from the administrator is needed." |
| `team.error.restored` | «Сервер восстановлен, ждёт администратора.» | "The server was restored and waits for the administrator." |
| `team.error.address_link`, `address_file` | «Вставьте ссылку ещё раз.», «Откройте файл ещё раз.» | "Paste the link again.", "Open the file again." |
| `team.not_connected`, `connect_do` | «Не подключён», «Подключить» | "Not connected", "Connect" |
| `team.access_closed` | «Доступ закрыт» | "Access closed" |
| `team.section.copy_of`, `let_in` | «Копия от {{date}}: проверьте участников.», «Впустить» | "Copy of {{date}}: check the members.", "Let in" |
| `team.section.action.join_key`, `admit` | «вход по ключу», «участники впущены» | "joined by key", "members let in" |

| Проверка | Что доказывает | Раздел |
|---|---|---|
| `tests/test_key_join.py` | по отказу на каждое условие входа по ключу; `nonce` дважды; часы; `closed` после отзыва другим; `held` до и после «Впустить»; адрес не из файла, ссылки или `crystal.mirror` — 400 и ни одного запроса наружу | «Доступ», «Вход по ключу» |
| `tests/test_team.py` | третье условие автора; подборка с поддельным ключом — 409, код цел; каждая строка «Ключ при приглашении устройства» | «Доступ», «Доказательство» |
| `tests/test_team_backup.py` | восстановление ставит `held`; копия своей базы оставляет `crystal.mirror` | «Доступ», «Копии» |
| Vitest `AddComputer.test.tsx`, `ConnectDialog.test.tsx` | строки по кристаллам, «Повторить», повторная вставка той же ссылки; `locked` просит пароль | «Доступ», «Профиль: «Добавить компьютер»» |
| `tests/cloud/s18_key_join.py` | второй компьютер в двух серверах, на одном под другим uid; потеряно всё — одна вставка; исключённый до `admit` не входит; файл ключа вводят на втором сервере | «Доступ», «Стенд»; «Личность», «Стенд» |
| `tests/cloud/s06_server_ops.py` | снимок восстановлен: участники видят строку, после `amemo team admit` входят сами, неотправленное на месте | «Доступ», «Стенд» |
| снимки `92-add-computer`, `93-pair-result` | две темы | «Доступ», «Профиль» |

**Уже может.** Подключить второй компьютер ко всем кристаллам: «Добавить компьютер», «Скопировать», там «Подключить».
Подключить кристаллы из файла ключа. Вернуться на сервер после его копии одним нажатием администратора.

**Не сломать.** Вход по ключу участником не делает и исключённого не возвращает. Прежний клиент входит без `proof`.
Сервер без `join_key` ключа при входе не видит: «Добавить компьютер» даёт для него обычное приглашение устройства в той
же ссылке. Компьютер, закрытый с другого, сам не возвращается: `closed` уже есть с net-3.

### net-11. Подписи текстов и пометки

**Цель.** Каждый новый текст в облаке подписан, а подменённый текст или чужой автор видны у имени.

- **Ветка:** `feat/net-11-signatures`. **Волна:** 4. **После:** net-1 (gzip), net-4 (`PersonName`), net-6. **Части
  спецификаций:** «Личность» 6, 8, потом 7, 9.
- **Два запроса подряд.** Первый: подпись уходит, хранится и едет в подборке; на экране ничего не меняется. Второй:
  проверка и пометки, стенд и нагрузка. Второй без первого и без «Ноутбук ваш?» (net-6) не сливается: второй компьютер
  человека получил бы пометку на свои же тексты.
- **Ключ версии — одной функцией** (первый запрос). `text_signatures.text_key(conn, crystal, wire_body, ids)` зовёт
  `content.version_key` с `ids={}` и списком `files` с ключами `(obj:<id файла на сервере>, версия)`; список собран из
  `object_version` через `Ids.object_wire`. Сервер зовёт её же над своими строками. Её тест — первый в этой части, до
  всякого хранения.
- **Повтор — тот же запрос** (первый запрос). Подпись каждый раз другая, поэтому `api.submit` вынимает `signature` из
  каждого предложения до того, как считает хэш запроса, и передаёт подписи отдельно. Хэши прежних квитанций не
  меняются.
- **«Один человек»** (второй запрос). «Один человек» и «Разделить» (net-4) зовут `keys.accept_here`; ответы, данные до
  этой части, передаются туда же один раз.
- **Создаёт:** `amemo/text_signatures.py`, `tests/test_text_signatures.py`, `tests/test_signature_marks.py`,
  `tests/cloud/s19_signatures.py`, `tests/cloud/l05_signatures.py`.
- **Меняет:** `amemo/sync.py` (`_unit_body`, `forward`, `push`, `resend_lost`, `_Apply.revision`, `_credit`,
  `_local_agent`), `amemo/sync_docs.py` (`_check_unit`, `push`, `_revision_rows`), `amemo/api.py` (`submit`, `_submit`),
  `amemo/drafts.py` (`_deliver_claim`), `amemo/keys.py` (`used`, потом `accept_here`, `last_signed`), `amemo/people.py`
  («Один человек», «Разделить»), `amemo/service/http_v1.py`, `amemo/bundle.py`, `amemo/lookup.py`,
  `amemo/versions/view.py`, `web/src/ui/Author.tsx` (свойство `check`), `web/src/features/record/RecordPage.tsx`,
  `web/src/features/versions/`, `web/src/features/review/ReviewItem.tsx`, `web/src/features/people/PersonPage.tsx`,
  `docs/team-server.md`.
- **Миграция:** нет, `revision_signature` и `written_here` уже есть с net-5.
- **Адреса:** новых нет. Поле `signature` у записи в `POST /api/v1/sync/push` и у предложения в `POST /api/v1/submit`;
  `signatures` у `revision` и `keys` у `person` в `GET /api/v1/sync/changes`; `check: {mark, why, date}` у автора.
- **Отметки:** `signatures`.

| Ключ | Русский | English |
|---|---|---|
| `author.unconfirmed` (`web/src/i18n`) | «Автор не подтверждён» | "Author not confirmed" |
| `author.new_id` | «Новый id · {{date}}» | "New id · {{date}}" |
| `versions.sign.none` (`features/versions/i18n`) | «без подписи» | "unsigned" |
| `versions.sign.on` | «подписано {{date}}» | "signed {{date}}" |
| `versions.sign.bad`, `other_id` | «подпись не подходит», «другой id» | "signature does not fit", "another id" |
| `versions.sign.revoked`, `not_yours` | «компьютер отозван», «не с ваших компьютеров» | "computer revoked", "not from your computers" |
| `people.signed` (`features/people/i18n`) | «С подписью: {{n}} из {{all}}» | "Signed: {{n}} of {{all}}" |

| Проверка | Что доказывает | Раздел |
|---|---|---|
| `tests/test_text_signatures.py` | по тесту на каждую из 13 строк таблицы «Чья подпись у текста»: строка 7 — `sender`, пока нет `cards.origin`; строки 8–10 — без комнаты, комнату добавляет net-15; пакет из двух строк — `sender`; `text_key` равен дома, на сервере и в копии у текста, правки, записи с файлом, чей `sync_object.wire` другой, записи со ссылкой на другую запись и записи из подборки; одна правка дважды с одним `client_key` и двумя подписями — `replayed: true`, одна ревизия, одна сохранённая подпись; подписанный текст отмечает ключ (`keys.used`), и `computer` этого ключа есть в документе `person` | общая страница, 2; «Личность», «Проверка» |
| `tests/test_signature_marks.py` | каждая строка таблицы пометок; нечестный сервер; первое чтение нового участника без пометок; никогда не две пометки; после «Один человек» пометки нет, после «Разделить» есть | общая страница, 3, «Пометки» |
| `tests/test_bundle_export.py`, `tests/test_bundle_import.py` | подборка с подписями остаётся `amem.bundle/3` и читается кодом метки `v0.1.0a18`; отозванный компьютер — прежние подписи верны | общая страница, 2, «Подборка» |
| Vitest `Author.test.tsx`, `RecordPage.test.tsx` | одна пометка у имени; «без подписи» только в «Версиях» | «Имя автора» |
| `tests/cloud/s19_signatures.py` | новая запись, правка, предложение, агент; у второго участника сошлось всё; ответ на правку потерян (`wire.lose = 1`) — одна ревизия; клиент без ключей и новый на одном сервере; сервер пересобран из подборки; `refused` хоть в одном ответе — сценарий падает | «Стенд» |
| `tests/cloud/l05_signatures.py` | 20 000 подписанных текстов при 1 ГБ: размер базы, первое чтение, порция в 200 текстов, `Server.peak()`. Тексты делает скрипт с `amemo.keys`, приносит подборка, через `push` идут последние 200; `refused` — нагрузка падает | общая страница, 10 |
| снимки `87-author-check`, `88-versions-signed` | две темы; верная подпись ничего не показывает | «Имя автора» |

**Уже может.** Увидеть у имени «Автор не подтверждён», если сервер подменил текст или автора, и причину — в «Версиях».
Перенести записи с подписями на другой сервер.

**Не сломать.** Текст принят и показан всегда: проверка меняет только пометку. Сервер без `signatures` не получает
поля `signature` (прежний сервер отверг бы всю единицу). Старые тексты — без подписи и без пометок. Чужой набор —
`unchecked`, на экране это текст без подписи.

### net-12. Pass Card

**Цель.** Человек пишет о себе короткий подписанный текст и сам решает, в каких кристаллах его видно.

- **Ветка:** `feat/net-12-card`. **Волна:** 4. **После:** net-1, net-4, net-6. **Часть спецификаций:** «Люди» 2 и её
  доля части 5.
- **Создаёт:** `web/src/features/people/Card.tsx`, `CardWindow.tsx`, `tests/test_people_cards.py`,
  `tests/cloud/s20_cards.py`.
- **Меняет:** `amemo/people.py`, `amemo/keys.py` (`bound` зовёт `people.own_id`, `barred` — `people.closed`, в той же
  транзакции), `amemo/limits.py`, `amemo/service/http_people.py`, `amemo/sync_docs.py` (`FEATURES`, `state`),
  `amemo/sync.py` (`_exchange`, `restart`), `amemo/remote.py`, `amemo/team.py` (`remove`, `ACTIONS`),
  `amemo/api.py` (`remote_team`, `TEAM_PATHS`), `amemo/service/http_sync.py` (`_team_proxy`),
  `web/src/features/people/`, `web/src/features/settings/SettingsView.tsx`,
  `web/src/features/team/ConnectDialog.tsx`, `TeamSection.tsx`, `docs/team-server.md`.
- **Миграция:** нет, `people_card` и `people_there` есть с `0064`.
- **Адреса сервера:** `GET` и `PUT /api/v1/people/cards`, `DELETE /api/v1/people/cards/me`, `DELETE` и
  `PUT /api/v1/team/people/{id}`. **Своей службы:** `GET` и `PUT /api/v1/people/me`, `POST /api/v1/people/me/show`,
  `/remove`, `…/crystals/{id}/team/people…`.
- **Отметки:** `people`; в `state` — номер `people`.

| Ключ (`people.card.`) | Русский | English |
|---|---|---|
| `title`, `not_shown`, `show` | «Pass Card», «не показана», «Показать» | "Pass Card", "not shown", "Show" |
| `edit`, `remove` | «Изменить», «Убрать» | "Edit", "Remove" |
| `waits`, `id_waits`, `other_id`, `old`, `by_admin` | «ждёт связи», «id ждёт», «другой id», «старая Pass Card», «убрана администратором» | "waiting for connection", "id waiting", "another id", "old card", "removed by administrator" |
| `name_changed`, `update` | «Имя изменилось», «Обновить» | "Name changed", "Update" |
| `about`, `about_hint`, `where` | «О себе», «Кто вы, ваш сайт или канал», «Где показать» | "About", "Who you are, your site or channel", "Where to show" |
| `line`, `seen`, `limit` | «Pass Card могут передать дальше.», «Видно, что вы здесь.», «О себе: до 500 знаков.» | "The card may be passed on.", "People see you are here.", "About: up to 500 characters." |
| `done`, `cancel` | «Готово», «Отмена» | "Done", "Cancel" |
| `hidden`, `name_long`, `tomorrow` | «Уберите скрытые знаки», «Имя: до 80 знаков», «Попробуйте завтра» | "Remove hidden characters", "Name: up to 80 characters", "Try tomorrow" |
| `no_crystal`, `older` | «Нет облачного кристалла», «сервер старее» | "No cloud crystal", "older server" |
| `remove_title`, `remove_line` | «Убрать Pass Card», «Копии у других могут остаться и вернуться.» | "Remove Pass Card", "Copies others hold may stay and come back." |
| `switch` | «Показать Pass Card» | "Show Pass Card" |
| `people.not_here`, `of`, `on_card`, `card_gone` | «Вас здесь нет», «от {{date}}», «В Pass Card: {{name}}», «Pass Card не показывается» | "You are not here", "of {{date}}", "On the card: {{name}}", "Card not shown" |
| `people.same_address`, `from_server` | «Тот же адрес: {{name}} · {{crystal}}», «Убрать с сервера» | "Same address: {{name}} · {{crystal}}", "Remove from server" |
| `team.section.action.people_close`, `people_open` | «Pass Card убрана», «Pass Card разрешена» | "card removed", "card allowed" |

| Проверка | Что доказывает | Раздел «Людей» |
|---|---|---|
| `tests/test_people_cards.py` | образец; изменённое поле, чужой набор, `n` не сходится с `at`; пять баз сходятся; порог 365 дней; отзыв ключом компьютера; два своих компьютера — проигравший текст в черновике; одиннадцатая версия за сутки; id отклонён — Pass Card на сервере нет; принесённый id стал участником — его Pass Card своя | «Pass Card», «Проверка» |
| `tests/test_sync_service.py` | без `people` в `features` запросов нет; список с начала только после копии сервера; сняли галочку и поставили — без секрета | «Прежние клиент и сервер» |
| `tests/test_team_service.py` | агент — 403; слова-метки из Pass Card нет в MCP, поиске, хуках, подсказках после @, запросах Каталиста | «Агенты» |
| Vitest `Card.test.tsx`, `ConnectDialog.test.tsx` | каждое состояние строки; окно говорит одну строку; ни одна галочка не стоит; переключатель выключен | «Профиль», «Окно «Pass Card»» |
| `tests/cloud/s20_cards.py` | подключился, читал, писал — ни одного `PUT /people/cards`; читатель показал Pass Card; исключили — Pass Card нет, вернули — есть; «Убрать» при запертом секрете; кристалл «кратко» — три круга фонового обмена без запроса к `/people/cards` | «Облачный стенд» |
| снимки `107-card-row`, `108-card-window` | две темы | «Что видит человек» |

**Уже может.** Показать Pass Card двумя нажатиями, изменить её, убрать без пароля. Прочитать «О себе» того, кто работает
в том же кристалле.

**Не сломать.** Ничего о человеке не уходит без «Показать»: переключатель в окне подключения выключен. Сервер без
`people` не спрашивают, галочка там недоступна. Pass Card нет в поиске, на карте, у агентов и Каталиста.

### net-13. Чужие Pass Card и потерянный аккаунт

**Цель.** По желанию передавать Pass Card между кристаллами и связать новый id с потерянным.

- **Ветка:** `feat/net-13-cards-pass`. **Волна:** 5. **После:** net-2 (`live.second()`), net-12. **Части
  спецификаций:** «Люди» 3, 4 и 5.
- **Создаёт:** `web/src/features/people/Claim.tsx`, `CheckWindow.tsx`, `tests/test_people_pass.py`,
  `tests/test_people_claims.py`, `tests/cloud/s21_cards_pass.py`, `tests/cloud/s25_cards_lost.py`,
  `tests/cloud/l04_people.py`.
- **Меняет:** `amemo/people.py`, `amemo/limits.py`, `amemo/sync.py`, `amemo/team.py` (`ACTIONS`),
  `amemo/service/http_people.py`, `http_identity.py` (после «Ввести ключ»), `web/src/features/people/`,
  `web/src/features/team/TeamSection.tsx`, `docs/team-server.md`, `README.md`, `README.ru.md`.
- **Миграция:** нет.
- **Адреса сервера:** `GET` и `PUT /api/v1/team/people` (`{brought, count}`). **Своей службы:**
  `POST /api/v1/people/clear`, `PUT /api/v1/people/settings {pass, get}`, `POST /api/v1/people/me/deny`, `was` в
  `PUT /api/v1/people/me`.
- **Отметки:** новых нет.

| Ключ (`people.`) | Русский | English |
|---|---|---|
| `not_met_n`, `clear`, `get` | «Не встречались: {{count}}», «Очистить», «Получать» | "Not met: {{count}}", "Clear", "Receive" |
| `pass`, `on`, `passing`, `off` | «Передавать Pass Card между кристаллами», «Включить», «Pass Card передаются», «Выключить» | "Pass cards between crystals", "Turn on", "Cards are passed on", "Turn off" |
| `card.year`, `renew` | «Pass Card год», «Продлить» | "Card is a year old", "Renew" |
| `card.were`, `yes`, `no` | «Раньше вы были: {{name}} · {{id}}», «Да», «Нет» | "You were: {{name}} · {{id}}", "Yes", "No" |
| `card.claims`, `not_me`, `me` | «Назвались вами: {{count}}», «Это не я», «Это я» | "Claim to be you: {{count}}", "Not me", "It's me" |
| `card.put_id` | «Впишите новый id на своём сайте или канале» | "Put your new id on your site or channel" |
| `my_old_id` | «Мой прежний id» | "My old id" |
| `claim.says`, `check` | «Говорит: раньше {{id}} · {{name}} · {{crystal}}», «Проверить» | "Says: before {{id}} · {{name}} · {{crystal}}", "Check" |
| `claim.unknown`, `no_old` | «Говорит: раньше {{id}} · Не встречались», «Прежней Pass Card нет» | "Says: before {{id}} · Not met", "No old card" |
| `claim.denied`, `writes`, `count` | «Прежний id отвечает: нет · {{date}}», «Прежний id ещё пишет · {{date}}», «Назвались этим человеком: {{count}}» | "The old id answers: no · {{date}}", "The old id still writes · {{date}}", "Claim to be this person: {{count}}" |
| `claim.before`, `new_id`, `find` | «{{name}} раньше, от {{date}}:», «Новый id: {{id}}», «Найдите этот id там или спросите сами.» | "{{name}} before, of {{date}}:", "New id: {{id}}", "Find this id there or ask in person." |
| `claim.same`, `no` | «Один человек», «Нет» | "Same person", "No" |
| `team.section.cards_outside` | «Чужие Pass Card: {{count}}» | "Cards from outside: {{count}}" |
| `team.section.action.people_brought` | «чужие Pass Card» | "cards from outside" |

| Проверка | Что доказывает | Раздел «Людей» |
|---|---|---|
| `tests/test_people_pass.py` | участник несёт 300 — на полке 200, чужие полки целы; источник с 2 000 и источник со 100 — не больше 13 в сутки от каждого; дома не больше 2 000; выключено — ни одного `PUT` с чужими; отложенные; чтение с начала раз в 30 дней | «Передача», «Дома» |
| `tests/test_people_claims.py` | `was` без нажатия ничего не меняет; окно показывает прежнюю Pass Card, не новую; два выдуманных id кнопки «Проверить» не дают; пятьдесят заявлений — одна строка с числом | «Потерянный аккаунт» |
| Vitest `Claim.test.tsx`, `People.test.tsx` | каждая строка заявления; «Проверить» — одна строка и две кнопки | «Заявление», «Окно «Проверить»» |
| `tests/cloud/s21_cards_pass.py` | трое на двух серверах: без «Включить» Вера Анну не видит, после — видит как «Не встречались»; в ответах нет `uid`, имени кристалла, адреса, точного времени и того, кто принёс | «Облачный стенд» |
| `tests/cloud/s25_cards_lost.py` | новый id заявил прежний; найден прежний файл — одна строка без нажатий | «Облачный стенд» |
| `tests/cloud/l04_people.py` | 2 000 Pass Card читают 20 новых компьютеров разом при 1 ГБ: лёгкие клиенты (`live.Light`), а не полные установки; `Server.peak()` до и после | «Облачный стенд» |
| снимки `109-people-pass`, `110-claim`, `111-check` | две темы | «Что видит человек» |

**Уже может.** Включить передачу и увидеть людей из других кристаллов. Потеряв ключ, назвать прежний id; тот, кто его
знал, проверит и соединит одним нажатием.

**Не сломать.** Передача выключена, пока её не включили; серверы между собой не говорят. Знакомые, названные и
соединённые люди не вытесняются чужими. Чужое заявление без нажатия ничего не меняет.

### net-14. Заявки

**Цель.** Человек просит доступ без кода, а администратор отвечает двумя нажатиями.

- **Ветка:** `feat/net-14-asks`. **Волна:** 5. **После:** net-1, net-8 (ссылка на кристалл, страница соседа), net-10.
  **Часть спецификаций:** «Доступ» 6.
- **Создаёт:** `amemo/asks.py`, `amemo/service/http_asks.py`, `web/src/features/team/Asks.tsx`, `tests/test_asks.py`,
  `tests/cloud/s22_asks.py`.
- **Меняет:** `amemo/team.py`, `amemo/limits.py`, `amemo/about.py` (`asks.link_closed`), `amemo/sync_docs.py`
  (`state`: `team.asks`), `amemo/api.py`, `web/src/features/team/TeamSection.tsx`, `ConnectDialog.tsx`,
  `web/src/features/crystals/about/` (блок «Попросить» и состояния кнопок соседа; «Попросить здесь» на странице сервера
  `/about`; вопрос при закрытии ссылки), `web/src/features/settings/CrystalsSection.tsx`,
  `web/src/features/statusbar/StatusBar.tsx`, `docs/team-server.md`.
- **Миграция:** нет, `access_ask` и `asked` есть с `0062`.
- **Адреса сервера:** `POST /api/v1/asks`, `/asks/look`, `/asks/withdraw` (`PUBLIC`), `GET /api/v1/team/asks`,
  `POST /api/v1/team/asks/{id}` (`A`). **Своей службы:** `GET` и `POST /api/v1/asks`, `DELETE /api/v1/asks/{id}`,
  `POST /api/v1/asks/{id}/connect`.
- **Отметки:** `ask`; в `state` — `team.asks`. **Точки строки состояния:** места 2 и 3.

| Ключ | Русский | English |
|---|---|---|
| `team.ask.name`, `note`, `do` | «Имя», «Сообщение», «Попросить» | "Name", "Message", "Ask" |
| `team.ask.here` | «Попросить здесь» | "Ask here" |
| `about.close_asks`, `keep`, `close` | «Заявки по ней: {{count}}», «Оставить», «Закрыть» | "Requests by it: {{count}}", "Keep", "Close" |
| `team.ask.sent`, `off`, `old` | «Заявка отправлена», «Заявки не принимаются», «Сервер старее.» | "Request sent", "Requests are not accepted", "The server is older." |
| `team.ask.member` | «Вы уже здесь» | "You are here already" |
| `team.error.identity_taken_asked` | «Заявка ждёт администратора.» | "Your request waits for the administrator." |
| `team.ask.waiting`, `withdraw` | «{{crystal}} · ждёт ответа», «Отозвать» | "{{crystal}} · waiting", "Withdraw" |
| `team.ask.accepted`, `declined`, `closed`, `drop` | «{{crystal}} · вас приняли», «{{crystal}} · отказ», «{{crystal}} · заявка закрыта», «Убрать» | "{{crystal}} · accepted", "{{crystal}} · declined", "{{crystal}} · request closed", "Remove" |
| `team.asks.title`, `role` | «Заявки: {{count}}», «Роль: {{role}}» | "Requests: {{count}}", "Role: {{role}}" |
| `team.asks.accept`, `decline` | «Принять», «Отклонить» | "Accept", "Decline" |
| `team.asks.by_link`, `by_invite` | «по ссылке «{{label}}»», «по приглашению от {{date}}» | "by the link “{{label}}”", "by the invitation of {{date}}" |
| `team.asks.calls`, `claims_*` | «Называет себя: {{name}}», «Называет себя автором {{count}} записей» | "Calls themselves: {{name}}", "Claims to be the author of {{count}} records" |
| `team.asks.author_*`, `removed` | «{{name}} · автор {{count}} записей», «{{name}} · доступ закрыт {{date}}» | "{{name}} · author of {{count}} records", "{{name}} · access closed on {{date}}" |
| `team.asks.is_author`, `readmit` | «Это автор», «Вернуть» | "This is the author", "Readmit" |
| `team.asks.no_addresses` | «Сервер не видит адресов» | "The server does not see addresses" |
| `team.section.action.ask`, `ask_answer` | «заявка», «ответ на заявку» | "request", "request answered" |
| `statusbar.point.accepted`, `asks` | «Вас приняли: {{crystal}}», «Заявки: {{count}}» | "Accepted: {{crystal}}", "Requests: {{count}}" |

| Проверка | Что доказывает | Раздел «Доступа» |
|---|---|---|
| `tests/test_asks.py` | шестая заявка с адреса; двадцать первая по ссылке вытесняет ту, что без принятого id; сто первая; «автор N записей» только при принятом id; кода нет ни в базе, ни в журнале; второй раз тот же хэш ничего не меняет | «Заявки» |
| `tests/test_team_service.py` | модель и токен агента — 403 на `/asks` и `/team/asks` | «Агенты» |
| Vitest `Asks.test.tsx`, `ConnectDialog.test.tsx`, `CrystalsSection.test.tsx` | каждая строка заявки; адреса в сообщении не ссылки; «Попробуйте завтра.» | «Команда», «Окно» |
| Vitest `About.test.tsx` | в браузере: «Попросить здесь», закрыть вкладку, та же ссылка показывает ответ и «Войти»; закрытие ссылки с заявками спрашивает «Оставить» или «Закрыть» | «Человек в браузере», «Заявки» |
| `tests/cloud/s22_asks.py` | заявка по ссылке с третьего компьютера, «Принять», «Подключить»; в базе сервера только хэш; отказ знакомому uid становится строкой заявки, «Это автор» — та же ссылка срабатывает | «Стенд» |
| `cloud-small`, `tests/cloud/l01_exchange.py` | 100 ждущих заявок и 50 `asks/look` в минуту не меняют память заметно (`Server.peak()`) | «Стенд» |
| снимки `94-asks`, `95-ask-states` | две темы | «Команда» |

**Уже может.** Вставить ссылку на кристалл, нажать «Попросить», получить точку «Вас приняли» и «Подключить». Соседа на
странице кристалла попросить там же. Администратор видит заявку точкой и отвечает в «Команде».

**Не сломать.** Сервер без `ask` показывает «Сервер старее.» вместо кнопки. Фоновый запрос к чужому серверу один —
`asks/look`, и только после своего «Попросить». Отказ входа без `asked` в ответе показывает прежнюю строку «Напишите
администратору.».

### net-15. Общий текст: комната и служба

**Цель.** Сервер и своя служба умеют вести один текст двух людей, записать его и подписать честно.

- **Ветка:** `feat/net-15-room`. **Волна:** 5. **После:** net-7, net-11 (первый запрос). **Части спецификаций:**
  «Сейчас» 6, 7, 8 и 9.
- **Два запроса подряд.** Первый: комната и сервер, `s23` прямыми запросами. Второй: своя служба, черновики и последней
  — отметка `together`.
- **Повтор — тот же запрос.** Если `room` или `together` при повторе с тем же `client_key` могут стать другими,
  `api.submit` вынимает и их до хэша запроса, как `signature` (net-11).
- **Создаёт:** `amemo/live_room.py`, `web/src/features/live/liveSamples.json`, `tests/test_live_room.py`,
  `tests/test_live_write.py`, `tests/test_live_drafts.py`, `tests/cloud/s23_room.py`.
- **Меняет:** `amemo/live.py`, `amemo/service/http_live.py`, `live_relay.py`, `http_v1.py`, `amemo/records.py`,
  `amemo/check/__init__.py`, `amemo/api.py` (`submit`: поле `room`), `amemo/sync_docs.py`, `amemo/sync.py`,
  `amemo/versions/view.py`, `amemo/versions/actions.py` (`own` с текстом), `amemo/text_signatures.py` (`role`: файл
  `<state>/live/`), `amemo/limits.py`, `tests/test_text_signatures.py`.
- **Миграция:** нет, колонка есть с `0065`.
- **Адреса сервера:** `room.*`, `ask`, `answer` в `POST /api/v1/live`; `together {room, version}` у предложения в
  `POST /api/v1/submit`. **Своей службы:** `GET /api/v1/live/drafts`, `GET`, `PUT`, `DELETE
  /api/v1/live/drafts/{ref}`; `payload` и `base` у `POST /api/v1/records/{ref}/versions/own`; `room` у предложения.
- **Отметки:** `together` — последним коммитом второго запроса, когда запись общего текста работает целиком.
- **Слова:** нет, кроме `versions.with` «{{who}}, вместе: {{names}}» / "{{who}}, with: {{names}}" и
  `versions.with_others` «{{who}}, вместе: другие» / "{{who}}, with: others".

| Проверка | Что доказывает | Раздел «Сейчас» |
|---|---|---|
| `tests/test_live_room.py` | образцы `liveSamples.json` дают одно в CodeMirror и в Python: среди них эмодзи, буква с ударением двумя знаками, `\r\n`, пустой текст; случайный прогон трёх–пяти редакторов по таким же текстам, с потерями и перезапуском, — тексты равны, ни одно слово не пропало; комната без людей закрыта через 15 минут по часам теста | «Комната», «Времена» |
| `tests/test_live_write.py` | снимок, `room_moved`, `room_text`, `same`; повтор записи с тем же `client_key` — `replayed: true`, одна ревизия; чьи буквы: набрал и стёр — не в `with`, после разрыва — `unknown`; ревизия извне меняет название, у комнаты своё — «Не вошло» у всех | «Запись общего текста», «Правка со стороны» |
| `tests/test_live_drafts.py` | черновик удалён только по правилу; `room` снимает подпись и до сервера не доходит | «Разрывы» |
| `tests/test_text_signatures.py` | строки 8, 9 и 10 с настоящей комнатой | общая страница, 2 |
| `tests/cloud/s23_room.py` | без экрана, прямыми запросами: вопрос, ответ, набор с двух сторон, запись вторым; перезапуск сервера посреди набора; исключение за 5 с; со вторым запросом — подпись `together` принята | «Облачный стенд» |

**Уже может.** На экране одно: у общей ревизии в «Версиях» стоит «Борис, вместе: Анна». Прежний клиент видит её обычной
ревизией Бориса.

**Не сломать.** Сервер без комнаты и клиент без комнаты обмениваются как раньше: поле `together` в документе ревизии
необязательное. Запрос записи без `together` работает как сегодня.

**Без пустых кнопок.** Отметка `together` появляется, но кнопки ещё нет: приложение этой же сборки её не читает.

### net-16. Общий редактор

**Цель.** Двое пишут один текст, видят курсоры друг друга, а после разрыва ничего не теряют.

- **Ветка:** `feat/net-16-together`. **Волна:** 6. **После:** net-0 (`cloud-small`, задержка), net-15. **Части
  спецификаций:** «Сейчас» 10, 11 и 12.
- **Два запроса подряд.** Первый: `Together.tsx`, `collab.ts`, `cursors.ts` вместе с возвратом после разрыва; кнопки
  нет. Второй: «Не вошло» (`Left.tsx`), конец доступа, `SignIn.tsx`, `DraftsPage.tsx`, `l02`; кнопка «Вместе» —
  последним коммитом. Общий набор без возврата после разрыва вреден вполовину, поэтому до этого коммита его никто не
  видит.
- **Создаёт:** `web/src/features/live/Together.tsx`, `collab.ts`, `cursors.ts`, `Left.tsx`,
  `tests/cloud/s26_together.py`, `tests/cloud/l02_together.py`, сценарий в `web/e2e/service`.
- **Меняет:** `web/src/features/live/`, `web/src/features/write/BodyEditor.tsx`, `RecordEditor.tsx`, `fields.tsx`,
  `drafts.ts`, `web/src/features/record/RecordPage.tsx`, `web/src/app/shell/SignIn.tsx`,
  `web/src/features/drafts/DraftsPage.tsx`, `web/package.json` (`@codemirror/collab`), `web/.size-limit.json`,
  `web/tools/check-chunks.mjs`, `docs/team-server.md`, `README.md`, `README.ru.md`.
- **Миграция, адреса, отметки:** нет новых. Кнопка «Вместе» видна, когда сервер объявил `together`.

| Ключ (`live.`) | Русский | English |
|---|---|---|
| `together`, `no`, `full` | «Вместе», «Нет», «Мест нет» | "Together", "No", "Full" |
| `waiting`, `apart`, `agreed`, `ask` | «Ждём ответа: {{name}}», «{{name}} пишет отдельно», «{{name}}: да», «{{name}}: вместе?» | "Waiting for {{name}}", "{{name}} writes separately", "{{name}}: yes", "{{name}}: together?" |
| `save`, `leave`, `saved` | «Записать», «Выйти», «Записано: {{name}}, {{time}}» | "Save", "Leave", "Saved: {{name}}, {{time}}" |
| `not_saved`, `offline` | «Не записалось, текст у вас», «Нет связи, текст у вас» | "Not saved, your text is safe", "No connection, your text is safe" |
| `alone`, `new_edit`, `variants`, `rebuilt` | «Дальше вы одни», «Новая правка: {{name}}», «Два варианта: {{count}}», «Текст собран заново» | "You are on your own now", "New edit: {{name}}", "Two variants: {{count}}", "The text was put together again" |
| `left_out`, `show`, `now`, `yours` | «Не вошло: {{count}}», «Показать», «Сейчас», «Ваше» | "Left out: {{count}}", "Show", "Now", "Yours" |
| `private`, `too_long` | «Личное сюда нельзя», «Текст слишком длинный» | "Private text cannot go here", "The text is too long" |
| `closed`, `read_only`, `record_closed` | «Доступ закрыт, текст здесь», «Теперь только чтение, текст здесь», «Запись закрыта, текст здесь» | "Access closed, your text is here", "Read only now, your text is here", "The record was closed, your text is here" |
| `copy`, `download` | «Скопировать», «Скачать» | "Copy", "Download" |
| `unsaved`, `go_on`, `delete`, `delete_ask`, `keep` | «Есть незаписанный текст», «Продолжить», «Удалить», «Удалить текст?», «Оставить» | "Unsaved text", "Continue", "Delete", "Delete the text?", "Keep" |
| `unsaved_of`, `other_tab` | «Незаписанный текст: {{label}}», «Открыто в другой вкладке» | "Unsaved text: {{label}}", "Open in another tab" |

| Проверка | Что доказывает | Раздел «Сейчас» |
|---|---|---|
| Vitest `Together.test.tsx`, `collab.test.ts`, `RecordEditor.test.tsx` | каждая строка состояния; «Не вошло» у всех и у вошедшего позже; Ctrl+Z отменяет только своё; занятые поля читает диктор; `@codemirror/collab` только в ленивом куске | «Общий редактор» |
| Vitest `RecordPage.test.tsx`, `SignIn.test.tsx`, `DraftsPage.test.tsx` | «Есть незаписанный текст»; страница сервера не уходит на вход с незаписанным текстом; «Скачать» даёт `.md` | «Доступ кончился», «Версии, история, черновики» |
| `web/e2e/service` | два окна, один текст; закрыть и вернуться — «Продолжить» | «Проверка» |
| `tests/cloud/s26_together.py` | сеть отключена на 10 с (догнал) и на 45 с (один, с полным текстом) при `room=30`, `silence=5`; понижение роли и отзыв токена посреди набора; правка по-старому, ревизия модели, заменённая запись; прежний образ сервера с новым клиентом | «Облачный стенд» |
| `tests/cloud/l02_together.py` | 20 участников, пятеро набирают 60 с, задержка 100 и 300 мс, 1 ГБ. Полные установки — только у этих пятерых, остальные — `live.Light`. `anon` службы до и после растёт меньше чем на 40 МБ, 95 из 100 правок быстрее 0,5 и 1,2 с, ни одного 503 | «Облачный стенд» |
| снимки `113-together`, `114-left-out`, `115-access-ended` | две темы, компьютер и телефон | «Общий редактор», «Доступ кончился» |

**Уже может.** Спросить «Вместе», набирать вдвоём, записать одним нажатием: «Борис, вместе: Анна». После разрыва —
«Продолжить». Закрыли доступ — текст остаётся своей версией или файлом.

**Не сломать.** Обычный редактор работает как раньше, пока «Вместе» не нажали с двух сторон. Сервер без `together`
кнопки не даёт. Первый текст уходит на сервер только после «Вместе». `<private>` в общий текст не проходит.

### net-17. Кристалл переехал

**Цель.** Сервер сменил адрес или пропал — команда переходит на новый одним нажатием у каждого.

- **Ветка:** `feat/net-17-moved`. **Волна:** 6. **После:** net-8 (владелец, страница), net-10 (вход по ключу), net-14
  (заявка без ссылки). **Части спецификаций:** «Кристаллы» 9 и «Доступ» 8 — одним запросом: подпись адреса без «Перейти»
  бесполезна, «Перейти» без подписи опасно.
- **Создаёт:** `web/src/features/crystals/about/Moved.tsx`, `tests/test_moved.py`, `tests/cloud/s24_moved.py`.
- **Меняет:** `amemo/about.py`, `amemo/remote.py` (`taken`, `rebuilt`, `rebuild`), `amemo/asks.py`, `amemo/api.py`,
  `amemo/service/http_about.py`, `http_sync.py`, `amemo/cli/commands/team.py`,
  `web/src/features/team/RemoteRow.tsx`, `TeamSection.tsx`, `web/src/features/crystals/about/`, `docs/team-server.md`,
  `README.md`, `README.ru.md`.
- **Миграция:** нет, `moved_n` и `owner` живут в `crystal.mirror`, утверждение — в `crystal_about`.
- **Адреса сервера:** `PUT /api/v1/about/moved`, `GET /api/v1/about/moved` (`PUBLIC`). **Своей службы:**
  `POST /api/v1/crystals/{id}/moved {url}`, `POST /api/v1/crystals/{id}/about/moved {url}` (секрет — как у
  `/identity/…`), `moved` у `POST /api/v1/crystals/{id}/remote/key`.
- **Отметки:** `moved`.

| Ключ | Русский | English |
|---|---|---|
| `team.moved`, `go` | «Кристалл переехал: {{host}}», «Перейти» | "The crystal moved: {{host}}", "Go there" |
| `about.new_address`, `address`, `sign` | «Новый адрес», «Адрес», «Подписать» | "New address", "Address", "Sign" |
| `about.statement`, `copy` | «Заявление», «Скопировать» | "Statement", "Copy" |
| `team.moved_waits` | «{{crystal}} · ждёт ответа» | "{{crystal}} · waiting" |
| `team.ask_invite` | «Попросите приглашение» | "Ask for an invitation" |
| `team.section.action.moved_put` | «новый адрес» | "new address" |

| Проверка | Что доказывает | Раздел |
|---|---|---|
| `tests/test_moved.py` | принято с запомненным id и большим `n`; отказ при другом id, меньшем `n`, чужом кристалле, другом адресе, `at` послезавтра; ключ компьютера подписать не может; прежний токен на новый адрес не уходит | «Кристаллы», «Кристалл переехал» |
| `tests/test_team_service.py` | агент — 403 на «Подписать», «Перейти» и `/about/moved` | «Кристаллы», «Агенты» |
| Vitest `Moved.test.tsx`, `RemoteRow.test.tsx` | строка есть только при проверенном заявлении; прежний сервер жив и заявление принёс сосед — «Перейти» нет; сервер без `ask` или человек без ключа — «Попросите приглашение» | «Кристаллы», «Что видит человек» |
| `tests/cloud/s24_moved.py` | владелец подписал; сервер поднят под другим именем на том же томе; «Перейти»; в `Wire` участника прежнего токена нет ни в одном потоке с `host=moved.amemo.test`, а в потоках прежнего адреса он есть. Сервер заново из подборки: заявки без ссылки, «Это автор», копии продолжаются | «Кристаллы», «Облачный стенд»; «Доступ», «Стенд» |
| снимок `104-moved` | две темы | «Кристаллы», «Что видит человек» |

**Уже может.** Владелец подписывает новый адрес; у каждого участника строка «Кристалл переехал» и «Перейти». Вернуть
участников на сервер, созданный заново из подборки.

**Не сломать.** Сервер без `moved` — переезд как сегодня: новое приглашение и вопрос «Это кристалл «…», созданный
заново?». Новый адрес не отвечает — ничего не меняется, строка остаётся. Токен на новый адрес не уходит никогда.

## 5. Руками перед меткой

Всё остальное проверяет CI. Руками — один общий прогон, а не свой у каждой части. Делает координатор на сборке из CI.

**Неделя трёх человек на двух серверах**, со счётом нажатий против таблиц спецификаций:

1. **Ссылка.** Из Telegram, почты и заметок: Windows (приложение открыто и закрыто), macOS, Linux, WSL; Chrome, Edge,
   Firefox, Safari. «Открыть в amemo», а с телефона — «Войти здесь». После net-1.
2. **Ключ.** «Сохранить», отмена, снова «Сохранить» в оболочке Windows и в браузерах; файл с паролем кириллицей
   сохранён на Windows, введён на Mac; 12 слов с бумаги. После net-5.
3. **Компьютеры.** Windows и WSL одного человека: «Добавить компьютер» в три кристалла; забытый ноутбук отозван с
   другого; «Вы на другом компьютере». После net-10.
4. **Вместе.** Трое правят рядом и вместе; сон и пробуждение ноутбука; обновление приложения при открытом редакторе;
   экранный диктор в общем редакторе. После net-16.
5. **Два кристалла.** Сколько раз видели две строки одной записи; понятны ли «целиком» и «кратко» тому, кто не слышал о
   копиях; находит ли он «Искать в других». После net-9.
6. **Люди.** Латинская «Aннa» рядом с настоящей; «Проверить» с настоящим сайтом в прежней Pass Card; сколько чужих
   Pass Card пришло за неделю. После net-13.
7. **Человек, который о ключах не слышал**: ноль вопросов, на которые он не смог ответить.

**Снимки** всех новых экранов (80–119) просмотрены в обеих темах и на ширине телефона.

**Настоящий сервер владельца, один раз**, образ из колёс той же ветки (`AMEMO_WHEELS=1`): время миграций; восстановление
из копии и «Впустить»; другое имя сервера и «Перейти»; общий набор через настоящую сеть. Потом всё, что поставлено туда
ради amemo, убрано, и координатор пишет владельцу, что убрано.

Метку ставит координатор после «да» владельца. Выпуск — 0.1.0a19, это альфа.

## 6. Правила для исполнителей

1. **Место.** Своё рабочее дерево на каждую часть. Основную рабочую папку и базу владельца не трогать.
2. **Тесты.** Тесты, сборки, серверы и базы — только в GitHub Actions. На компьютере можно: проверку стиля,
   форматирование, типы, `tools/check_commits.py`, `npm --prefix web run api:types`,
   `tools/release.py constraints --check`.
3. **Коммиты.** Заголовок английский, Conventional Commits, до 100 знаков, без кириллицы. В теле кириллица — только в
   `коде` или в «кавычках», закрытых на той же строке.
4. **Ветки.** Без force-push, без переписывания истории, без закрытия чужих запросов. Опыты — в `probe/<часть>`. Сбой
   машины CI — `gh run rerun <id> --failed`. Отправлять редко: круг CI длинный.
5. **Слияние.** Исполнитель не сливает. Он пишет: номер запроса, последний коммит, проверки, что сделано, что осталось.
6. **Границы.** Чужой части не делать и её файлов не править. Не хватает чего-то — вопрос координатору.
7. **Слова.** Из таблиц плана, на двух языках. «Ключ» — только секрет, открытая часть — «id». Слов «агент»,
   «устройство», «командный» в новых строках нет.
8. **Личное.** Ничего о человеке не уходит без нажатия. Всё, что раскрывает или меняет данные, по умолчанию выключено.
9. **Текст.** Ни одна проверка не прячет и не теряет текст. Нет уверенности — оставить оба или спросить.
10. **Подпись и проверка** — только через `amemo/keys.py`. Своего вызова `cryptography` в другой части нет.
11. **Сеть.** Сервер без подключения — только `remote.outside()`. Пределы — строками в `amemo/limits.py`.
12. **Зависимость.** Новая вносится в `pyproject.toml`, `NOTICE.txt` и `constraints/amemo-release.txt`
    (`tools/release.py constraints`) одним запросом.
13. **Размеры.** Предел в `web/.size-limit.json` поднимается только до измеренного числа, с причиной в теле коммита.
14. **Секреты.** Токены и файлы ключей не читать. Платных запросов к моделям не делать. В образцах нет данных владельца.
15. **Каждая часть приносит сама:** сценарий, снимки, абзац в `docs/team-server.md`, до пяти строк в раздел 5 и строку в
    список состояния программы. Отложенного на другой выпуск нет.

## 7. Таблица частей

Размер стоит на числах, а не на времени. «Файлы» — сколько файлов часть создаёт и меняет, без тестов и без общих файлов
правил 3.6 и 3.7; папка считается за один. «Тесты» — файлы тестов и сценариев из таблицы «Проверка».

- Малая — до 10 файлов и до 5 тестов.
- Большая — больше 18 файлов; или от 14 файлов и от 7 тестов; или новая логика, которой в коде нет: приём
  ключей на сервере (net-6), комната общего текста (net-15).
- Средняя — остальные.

Малых частей нет: малое вошло в целые. Девять частей идут двумя запросами подряд, и второй может ждать больше первого.
Малы первые запросы net-1 и net-5: их сливают в первые дни.

| Часть | Волна | Размер | Файлы | Тесты | Ждёт |
|---|---|---|---|---|---|
| net-0. Выпуск | 1 | средняя, два запроса | 9 и три задания CI | 5 | стенд версий; 262 (слит) |
| net-1. Вход без тупиков | 1 | большая, два запроса | 26 | 15 | 264, 253, 260, 259, 258; первый запрос — 258 |
| net-2. Одна запись в двух кристаллах | 1 | большая, два запроса | 23 | 11 | net-0, 253; второй запрос — ещё 263, 259 и первый запрос net-1 |
| net-3. Токены и кто приглашает | 2 | средняя | 14 | 5 | net-1 |
| net-4. «Люди» и пузырёк «AI» | 2 | большая, половина — замена строк | 29 | 9 | net-1, 259, 258; в волне — net-3, net-5 |
| net-5. Личный ключ | 2 | большая, два запроса | 30 | 9 | net-1 и ворота подписи; первый запрос — ничего |
| net-6. Ключ на сервере и компьютеры | 3 | большая | 17 | 6 | net-1, net-3, net-5 |
| net-7. Кто правит | 3 | большая, два запроса | 27 | 9 | 260, 259, net-2, net-3, net-4 |
| net-8. Страница кристалла, ссылка, соседи | 3 | большая | 20 | 7 | net-1, net-2, net-4 |
| net-9. «Кратко» | 4 | большая | 21 | 7 | net-2, net-7 (первый запрос), net-8 |
| net-10. Вход по ключу и второй компьютер | 4 | большая, два запроса | 21 | 7 | net-2, net-3, net-6 |
| net-11. Подписи текстов и пометки | 4 | большая, два запроса | 17 | 8 | net-1, net-4, net-6 |
| net-12. Pass Card | 4 | средняя | 17 | 6 | net-1, net-4, net-6 |
| net-13. Чужие Pass Card, потерянный аккаунт | 5 | средняя | 13 | 7 | net-2, net-12 |
| net-14. Заявки | 5 | большая | 14 | 8 | net-1, net-8, net-10 |
| net-15. Общий текст: комната и служба | 5 | большая, два запроса | 15 | 5 | net-7, net-11 (первый запрос) |
| net-16. Общий редактор | 6 | большая, два запроса | 18 | 8 | net-0, net-15 |
| net-17. Кристалл переехал | 6 | средняя | 14 | 5 | net-8, net-10, net-14 |

## 8. Что ждёт ответа и что не проверено

### 8.1. Что решил план, а не спецификация

1. **Один список версий** — тот, что сделал запрос 262 (общая страница, раздел 12). Работа литературы дописывает в него
   же.
2. **1 ГБ** — пределы запроса 262 в `tests/cloud/compose.ci.yml`, своего файла пределов нет.
3. **Приглашение своего человека службы** из 262 (`detail.person`) переходит на `invitation.author`; случайный `uid`
   браузера уходит (net-1).
4. **Смена владельца** — в net-8, вместе со страницей, как и в части 5 «Кристаллов»: без неё отказ «Сначала назначьте
   другого владельца.» был бы тупиком.
5. **Снимки 80–119, сценарии `s10`–`s29`, `l01`–`l05`** розданы здесь.
6. **Стенд и руководство** — не отдельные части, а доля каждой.
7. **Порядок.** Обмен отдельной задачей — в net-7, а не в шаге 2: 260 уже дал четыре соединения и предел 10 с. «Кто
   приглашает» — в net-3, ссылка и соседи — в net-8, раньше шага 8: ждать им нечего. Равный текст («Сейчас» 1) — в
   net-4.

### 8.2. Что решает координатор

1. **Список частых паролей** (`amemo/common-passwords.txt`, net-5): откуда взят и под какой лицензией. Источник
   записывается в `NOTICE.txt`. До ответа часть берёт свой короткий список: цифры подряд, ряды клавиатуры, имя,
   слова `password`, `пароль`, `qwerty`, `admin`, `amemo` — также с цифрами в конце и с большой буквы.
2. **Точки 1 и 2** из `versions-open-points.md`: закрывает работа версий или net-2.
3. **Спецификация литературы**: её правит другой исполнитель. Предложения для неё отданы координатору отдельно.

### 8.3. Не проверено

- Вектор RFC 10073 никто из нас своими строками ещё не сверял: это ворота раздела 3.1.
- Запросы 259, 260 и 263 сейчас с конфликтами. Имена функций в частях взяты из этих веток и после слияния могут
  сдвинуться; исполнитель сверяет их с `main` перед началом.
- Сколько идёт задание `s10`–`s29` с двумя серверами: покажет первый прогон net-2. Дольше 15 минут — его делят на «один
  сервер» и «два сервера» (net-0).
- Время проверки подписи (0,3–0,5 мс) и размеры баз — оценки общей страницы; числа даст `l05_signatures`.
