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
amemo setup --pg-bin DIR [--data DIR]     свой PostgreSQL в папке данных, amemo.toml, база (--docs --restore --embed --ocr --agents)
amemo pg start|stop|status                PostgreSQL, созданный amemo setup
amemo serve [--host --port --no-auth]     HTTP API, /mcp и веб-UI
amemo doctor [--project DIR]              проверка: база, хранилище, модель, документы, OCR, агенты, служба
amemo update [check|install|auto on|off]  обновления
amemo backup create|list|restore|verify   копии базы
amemo ocr install|list|remove             языки распознавания сканов
amemo embed enable|status                 смысловой поиск

# записи
amemo search ЗАПРОС [--kind --limit --about --author]  поиск, шаг 1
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
amemo team init|invite|members|role|remove|log|admit   сервер облачного кристалла (выполняют на сервере)
amemo identity [adopt UID] [--name ИМЯ]   ваш постоянный id и имя
amemo token create|list|revoke            токены общей службы

# агенты
amemo connect [ПРОГРАММА|all]             список и подключение (у агента и общей службы all пропускает WSL)
amemo connect ПРОГРАММА@wsl:ИМЯ           подключить claude-code или codex в WSL (--dry-run покажет команду)
amemo disconnect ПРОГРАММА@wsl:ИМЯ        отключить программу в WSL (--dry-run покажет команду)
amemo install|uninstall АГЕНТ             подключить или отключить одного агента
amemo tasks list|cancel                   задачи агентам
amemo maintain enable|disable|pause|resume|status|now|configure   фоновая работа Каталиста
amemo mcp [--agent model:ИМЯ]             сервер MCP на stdio; его запускает агент (--place wsl:ИМЯ — из WSL)
amemo hook СОБЫТИЕ                        хук; его запускает агент
```

Все параметры команды показывает `amemo КОМАНДА --help`. Служба, Docker, OCR и смысловой поиск описаны
в [service.ru.md](service.ru.md). Про `connect`, `disconnect`, `install`, `mcp`, `hook` и `maintain` читайте
в [agents.ru.md](agents.ru.md).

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

Команда модели видит и меняет только то, что вы открыли её программе: по умолчанию свои кристаллы — читать и писать,
облачные — только читать ([agents.ru.md](agents.ru.md)). Личных записей и закрытых кристаллов для неё нет, в списках
и счётчиках тоже. Ваши собственные команды ничем не ограничены.

Модели доступен `amemo backup create`, но без ротации: `--keep` и `restore` — только человеку. Только человек ставит языки OCR,
включает смысловой поиск, меняет кристаллы и выдаёт токены.

## Кристаллы

В одной базе — несколько кристаллов, каждая запись лежит в одном из них. В приложении ими управляет раздел «Настройки
→ Кристаллы». Запись, для которой вы не выбрали кристалл, попадает во «Входящие», а запись подключённого агента по MCP
или HTTP — в «От агентов». Эти кристаллы amemo создаёт сам; другие можно выбрать в «Настройки → Каталист → Куда идут
записи». `amemo submit` пишет новые записи в основной кристалл.

`amemo crystal list` показывает кристаллы с числом записей. `create ИМЯ` создаёт кристалл, `rename ID ИМЯ`
переименовывает, `move ID REF...` переносит в него записи без новой ревизии. `merge ID --into ID` переносит все записи
в другой кристалл и закрывает первый. Удаления нет. Нельзя влить основной кристалл и кристаллы, куда идут новые
записи. `publish ID REF...` переносит личные записи в подключённый облачный кристалл, `kinds ID` показывает и задаёт
виды записей, которые кристалл принимает. Меняет кристаллы только человек. У основного кристалла и базы одно имя:
`amemo base name ИМЯ` меняет оба.

## Облачные кристаллы

`amemo remote add АДРЕС КОД` принимает приглашение (`-` читает код из stdin). Приглашение для другого id, например для
второго компьютера того же человека, отклоняется с `409 identity_mismatch` до того, как код потрачен; `--this-is-me`
берёт этот id, и свои записи этого компьютера переходят к нему. `--rebuilt` или `--not-rebuilt` отвечает, тот ли это
кристалл, созданный заново из копии, что хранится здесь.

`amemo remote sync [ИМЯ]` обменивается сейчас. `--off --confirm` хранит кристалл кратко: подключение остаётся, копия
на этом компьютере удаляется; `--move-to КРИСТАЛЛ` переносит неотправленные записи в личный кристалл. `--on` снова
делает копию. `--resend-lost` отправляет заново ревизии, которые сервер потерял после восстановления из бэкапа. `amemo
remote list --check` спрашивает у каждого сервера роль и состояние подключения.

`amemo search --about atm:…` ищет в записи и её частях; `--author` выбирает, чьи записи: `mine`, `agents`, `keeper`
(Каталист), `others` (другие люди и неизвестные авторы) или id автора, например `person:anna`. Для нескольких
авторов повторите его.

У документов, списков литературы, стилей и Zotero команд нет: они есть в приложении и в инструментах MCP
`amemo_references` и `amemo_document` ([agents.ru.md](agents.ru.md)).

## Токены

`amemo token create person:ann` (или `model:…`, `--read-only`) показывает токен один раз. В файл `AMEMO_TOKENS` (или
`--file ФАЙЛ`) пишется только его хэш; без файла команда не работает. Служба читает файл при запуске, поэтому после
выдачи или отзыва перезапустите её. Выдаёт и отзывает токены только человек. На сервере облачного кристалла этот файл
не читается: людей приглашает `amemo team invite` ([team-server.md](team-server.md)).

## Бэкапы

`amemo backup create` делает копию базы, с `--snapshot` — вместе с хранилищем файлов: в нём копии, которые хранит
amemo, а не файлы, лежащие на своём месте; `--snapshot --with-files` уносит и их, а после восстановления они
становятся копиями. `amemo backup verify` восстанавливает копию во временную базу и проверяет её. `amemo backup
restore ФАЙЛ` восстанавливает в пустую базу; `--objects ПАПКА` кладёт хранилище файлов снимка туда вместо
`AMEMO_DATA`. Бэкапу нужен клиент PostgreSQL 18 (`pg_dump`, `pg_restore`, `psql`) в `PATH`, в папке `AMEMO_PG_BIN` или
в `pg_bin` из `amemo.toml`.

**Автобэкап** (Настройки → Кристаллы) заводит в выбранной папке свою папку `amemo-…`. Файлы у её копий общие, поэтому
храните её целиком. Новый компьютер начинает с неё по ссылке «Восстановить из бэкапа» в установщике (шаг «Папка данных»)
или командой `amemo setup --restore ПАПКА`. Чтобы восстановить вручную, остановите службу, создайте пустую базу, укажите
её в `dsn`, а новую пустую папку — в `data` в `amemo.toml`, и выполните `amemo backup restore ПАПКА` с той папкой,
которую выбрали: вернётся последняя целая копия — и база, и файлы. Если вместо папки назвать `.json` копии постарше,
вернётся она.

## Настройки и окружение

Каждую настройку можно задать ключом в `amemo.toml` или переменной. Переменная сильнее файла.

| Ключ в `amemo.toml` | Переменная | Что задаёт |
|---|---|---|
| `dsn` | `AMEMO_DSN` | Строку подключения к PostgreSQL |
| — | `AMEMO_CONFIG` | Другой `amemo.toml` вместо `~/.config/amemo/amemo.toml` |
| `data` | `AMEMO_DATA` | Хранилище копий процитированных файлов (OCFL) |
| `docs` | `AMEMO_DOCS` | Папку документов, на которые ссылаются источники |
| `state` | `AMEMO_STATE` | Черновики, подборки, файлы Каталиста вне резервных копий, журнал запросов, обновления, модели диктовки, картинки из текстов (`~/.local/state/amemo`) |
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
