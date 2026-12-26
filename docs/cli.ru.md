# Командная строка amemo

[Reference in English](cli.md) · [Назад к README](../README.ru.md)

Команда `amemo` появляется после установки через pipx, pip или uv (см. [README](../README.ru.md#скачать-и-установить));
в копии репозитория её ставит `pip install -e .`. После установщика для Windows она лежит в
`%LOCALAPPDATA%\amemo\bin\amemo.exe`. Команда работает с базой напрямую, служба ей не нужна. Адрес базы она берёт
из `AMEMO_DSN` или из `~/.config/amemo/amemo.toml`, куда его записывает `amemo init --dsn …`.

## Команды

```
# установка и запуск
amemo init [--dsn DSN] [--ocr ЯЗЫКИ]      база и хранилище файлов; --ocr rus,eng — распознавание сканов
amemo setup --pg-bin DIR [--data DIR]     свой PostgreSQL в папке данных, amemo.toml, база (--docs --embed --ocr --agents)
amemo pg start|stop|status                PostgreSQL, созданный amemo setup
amemo serve [--host --port --no-auth]     HTTP API, /mcp и веб-UI
amemo doctor [--project DIR]              проверка: база, хранилище, модель, документы, OCR, агенты, служба
amemo update [check|install|auto on|off]  обновления
amemo backup create|list|restore|verify   копии базы
amemo ocr install|list|remove             языки распознавания сканов
amemo embed enable|status                 смысловой поиск

# записи
amemo search ЗАПРОС [--kind --limit]      поиск, шаг 1
amemo timeline REF                        что вокруг записи, шаг 2
amemo get REF...                          полные записи, шаг 3
amemo card REF                            свойства записи
amemo submit FILE.json                    записать пакет: proposals, links, reason («-» — stdin)
amemo revert CHANGESET                    отменить пакет целиком (только человек)
amemo review list|claim|release|resolve|stats   очередь проверки
amemo duplicates scan|clear|undo|auto     найти дубликаты, объединить явные, отменить объединение
amemo folders tree|create|delete|rename|move    папки
amemo export|inspect|import FILE.zip      подборки (import без --apply — пробный)
amemo migrate obsidian|notion|evernote ПУТЬ     перенести заметки в новый кристалл (--into — в существующий, --dry-run)

# кристаллы и команда
amemo base [name [ИМЯ]]                   сводка и имя базы
amemo crystal [list]|create|rename|move|merge|publish|kinds   кристаллы этой базы
amemo news [КРИСТАЛЛ] [--topic --read]    что записали другие с прошлого прочтения
amemo project bind|show|trust|untrust     привязать репозиторий к кристаллу
amemo remote add|list|sync|status|remove  подключённые облачные кристаллы
amemo team init|invite|members|role|remove|log   сервер облачного кристалла (выполняют на сервере)
amemo identity [adopt UID] [--name ИМЯ]   ваш постоянный id и имя
amemo token create|list|revoke            токены общей службы

# агенты
amemo connect [ПРОГРАММА|all]             программы этого компьютера и их подключение
amemo install|uninstall АГЕНТ             подключить или отключить одного агента
amemo tasks list|cancel                   задачи агентам
amemo maintain enable|disable|pause|resume|status|now|configure   фоновая работа Каталиста
amemo mcp [--agent model:ИМЯ]             сервер MCP на stdio; его запускает агент
amemo hook СОБЫТИЕ                        хук; его запускает агент
```

Все параметры команды показывает `amemo КОМАНДА --help`. Служба, Docker, OCR и смысловой поиск описаны
в [service.ru.md](service.ru.md); `connect`, `install`, `mcp`, `hook` и `maintain` — в [agents.ru.md](agents.ru.md).

## Вывод

Текст для человека или `--json` с тем же объектом, что HTTP API отдаёт на ту же операцию. Сообщения команд —
на английском. Ошибка называет, что сделать: «set AMEMO_DSN or run amemo init». `--lang ru|en` выбирает язык подписей
и выдержек из записей.

## Коды выхода

| Код | Что значит |
|---|---|
| `0` | Успех |
| `1` | Окружение: нет базы, нет хранилища файлов |
| `2` | Неверный вызов или команда только для человека |
| `3` | Неоднозначный текст вместо ссылки; выведены кандидаты |
| `4` | Не найдено |
| `5` | Проверка отклонила пакет; выведен отчёт |
| `6` | Конфликт: пункт уже решён, папка занята, коллизия подборки |

`AMEMO_DEBUG=1` добавляет в stderr traceback внутренней ошибки.

## Кто пишет

В обычном терминале — человек `AMEMO_AGENT` (по умолчанию `person:` и имя пользователя ОС). В окружении агента
команда идёт от модели: `CLAUDECODE=1` — `model:claude-code`, переменные песочницы Codex — `model:codex`,
`AMEMO_AS_MODEL=имя` — `model:имя`. `--agent` задаёт агента явно, но `person:` в окружении агента не принимается.

Модели доступен `amemo backup create`, но без ротации: `--keep` и `restore` — только человеку. Только человек ставит
языки OCR, включает смысловой поиск, меняет кристаллы и выдаёт токены.

## Кристаллы

В одной базе — несколько кристаллов, каждая запись лежит в одном из них. В приложении ими управляет раздел
«Настройки → Кристаллы». Запись, для которой вы не выбрали кристалл, попадает во «Входящие», а запись подключённого
агента по MCP или HTTP — в «От агентов». Эти кристаллы amemo создаёт сам; другие можно выбрать в «Настройки →
Каталист → Куда идут записи». `amemo submit` пишет новые записи в основной кристалл.

`amemo crystal list` показывает кристаллы с числом записей. `create ИМЯ` создаёт кристалл, `rename ID ИМЯ`
переименовывает, `move ID REF...` переносит в него записи без новой ревизии. `merge ID --into ID` переносит все
записи в другой кристалл и закрывает первый. Удаления нет. Нельзя влить основной кристалл и кристаллы, куда идут
новые записи. `publish ID REF...` переносит личные записи в подключённый облачный кристалл, `kinds ID` показывает
и задаёт виды записей, которые кристалл принимает. Меняет кристаллы только человек. У основного кристалла и базы
одно имя: `amemo base name ИМЯ` меняет оба.

## Токены

`amemo token create person:ann` (или `model:…`, `--read-only`) показывает токен один раз. В файл `AMEMO_TOKENS` (или
`--file ФАЙЛ`) пишется только его хэш; без файла команда не работает. Служба читает файл при запуске, поэтому после
выдачи или отзыва перезапустите её. Выдаёт и отзывает токены только человек. На сервере облачного кристалла этот
файл не читается: людей приглашает `amemo team invite` ([team-server.md](team-server.md)).

## Бэкапы

`amemo backup create` делает копию базы, с `--snapshot` — вместе с файлами источников. `amemo backup verify`
восстанавливает копию во временную базу и проверяет её. `amemo backup restore ФАЙЛ` восстанавливает в пустую базу.
Бэкапу нужен клиент PostgreSQL 18 (`pg_dump`, `pg_restore`, `psql`) в `PATH`, в папке `AMEMO_PG_BIN` или в `pg_bin`
из `amemo.toml`.

## Настройки и окружение

Каждую настройку можно задать ключом в `amemo.toml` или переменной. Переменная сильнее файла.

| Ключ в `amemo.toml` | Переменная | Что задаёт |
|---|---|---|
| `dsn` | `AMEMO_DSN` | Строку подключения к PostgreSQL |
| — | `AMEMO_CONFIG` | Другой `amemo.toml` вместо `~/.config/amemo/amemo.toml` |
| `data` | `AMEMO_DATA` | Хранилище копий процитированных файлов (OCFL) |
| `docs` | `AMEMO_DOCS` | Папку документов, на которые ссылаются источники |
| `state` | `AMEMO_STATE` | Черновики, подборки, журнал запросов, обновления, модели диктовки (`~/.local/state/amemo`) |
| `state_quota` | `AMEMO_STATE_QUOTA` | Место под временные подборки на владельца (10 ГиБ) |
| `backups` | `AMEMO_BACKUPS` | Папку бэкапов |
| `pg_bin` | `AMEMO_PG_BIN` | Программы PostgreSQL 18 для бэкапов и `amemo setup` |
| `host`, `port` | `AMEMO_HOST`, `AMEMO_PORT` | Адрес службы (`127.0.0.1:8767`) |
| `tokens` | `AMEMO_TOKENS` | Файл токенов общей службы |
| `allowed_hosts` | `AMEMO_ALLOWED_HOSTS` | Другие имена, на которые отвечает служба |
| `ui_origins` | `AMEMO_UI_ORIGINS` | Другие страницы, разрешённые в `Origin` |
| `cloud_port` | `AMEMO_CLOUD_PORT` | Порт для облачных чатов (порт службы + 1; `off` выключает) |
| `agent` | `AMEMO_AGENT` | Человека, который пишет из терминала |
| `model_agent` | `AMEMO_MODEL_AGENT` | Имя модели для клиентов, которые его не назвали (`model:local`) |
| — | `AMEMO_AS_MODEL` | Писать как `model:ИМЯ` (ставит установщик для агентов) |
| `lang` | `AMEMO_LANG` | Язык подписей, если клиент его не просит |
| `query_log` | `AMEMO_QUERY_LOG` | `off` выключает журнал запросов |
| `auto_update` | `AMEMO_AUTO_UPDATE` | `false` выключает самообновление |
| `backend` | `AMEMO_BACKEND` | `none` выключает смысловой поиск |
| — | `AMEMO_MODELS` | Папку модели смыслового поиска |
| `ocr`, `ocr_languages`, `ocr_data` | `AMEMO_OCR`, `AMEMO_OCR_LANGUAGES`, `AMEMO_OCR_DATA` | Распознавание сканов |
| — | `AMEMO_PACKS` | Дополнительные пакеты домена через разделитель путей |
| — | `AMEMO_MCP_BRIDGE` | `0` — `amemo mcp` работает сам, без запущенной службы |
| — | `AMEMO_URL` | Адрес службы для плагина Claude |
| — | `AMEMO_DEBUG` | `1` печатает traceback внутренних ошибок |

Ключи `public_url` и `trusted_proxies` нужны серверу облачного кристалла ([team-server.md](team-server.md)).
