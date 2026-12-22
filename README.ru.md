<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/banner-dark.svg">
    <img alt="amemo — another memory" src="docs/assets/readme/banner-light.svg" width="100%">
  </picture>
</p>

<h3 align="center">Общая память людей и ИИ-агентов.</h3>

<p align="center">
  Запишите мысль, пока помните. Она останется рядом с наблюдениями ваших агентов.
  Если утверждение взято из документа, по ссылке можно вернуться к нужному отрывку.
</p>

<p align="center">
  <a href="https://github.com/empty-complete/amemo/actions/workflows/ci.yml"><img alt="Тесты" src="https://img.shields.io/github/actions/workflow/status/empty-complete/amemo/ci.yml?branch=main&label=tests&style=flat-square"></a>
  <a href="https://github.com/empty-complete/amemo/actions/workflows/web.yml"><img alt="Веб-UI" src="https://img.shields.io/github/actions/workflow/status/empty-complete/amemo/web.yml?branch=main&label=web%20ui&style=flat-square"></a>
  <a href="LICENSE.txt"><img alt="Лицензия AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-2a78d6?style=flat-square"></a>
  <img alt="Python 3.11+" src="https://img.shields.io/badge/python-3.11%2B-3776ab?style=flat-square&logo=python&logoColor=white">
  <img alt="PostgreSQL 18 с pgvector" src="https://img.shields.io/badge/PostgreSQL-18%20%C2%B7%20pgvector-4169e1?style=flat-square&logo=postgresql&logoColor=white">
  <img alt="Состояние: ранняя разработка" src="https://img.shields.io/badge/status-early%20development-eb6834?style=flat-square">
</p>

<p align="center">
  <a href="#скачать"><b>Скачать</b></a> ·
  <a href="#установка-через-агента"><b>Установка</b></a> ·
  <a href="#как-это-выглядит-в-работе"><b>Демо</b></a> ·
  <a href="#быстрый-старт"><b>Быстрый старт</b></a> ·
  <a href="#возможности"><b>Возможности</b></a> ·
  <a href="#как-это-устроено"><b>Как устроено</b></a> ·
  <a href="#дорожная-карта"><b>Дорожная карта</b></a> ·
  <a href="docs/library.ru.md"><b>Документация</b></a> ·
  <a href="docs/MANIFESTO.ru.md"><b>Манифест</b></a> ·
  <a href="README.md"><b>English</b></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/ru/map-dark.png">
    <img alt="Карта памяти: атомы и объекты из образца кристалла" src="docs/assets/readme/ru/map-light.png" width="100%">
  </picture>
</p>

> [!IMPORTANT]
> **amemo молод.** Ядро, HTTP-служба с веб-UI, CLI, сервер MCP и память агентов для Claude Code и Codex уже
> работают и проверяются в CI на PostgreSQL 18. Схема и HTTP-контракт ещё могут меняться. Снимки на этой
> странице сняты с настоящей службы на образце кристалла (`tools/seed_sample.py`, метеостанция с датчиками).
> На главной можно сразу записать мысль или надиктовать её, проверить текст и сохранить по Ctrl+Enter.
> Через **+** рядом с микрофоном можно добавить вложения. Выберите **Источник**, если хотите сослаться на файл. Файл можно сохранить и без текста. [Пример с источником и вложением](docs/assets/readme/ru/capture-files.png)
> Под полем видны недавние мысли, а во время набора появляются похожие записи. «Карта памяти» открывает связи. На карте Ctrl+N открывает новую запись. [Главный экран](docs/assets/readme/ru/capture-home.png)
> В профиле можно выбрать имя для приветствия. В разделе «Каталист» подключается личный агент.
> Каталист находит заметки, показывает статистику и предлагает группы связанных записей. Нажмите «Рассмотреть группу», чтобы прочитать фрагменты, затем «Создать группу». Из беседы можно открыть её на карте памяти. Его состояние видно внизу окна. Для проверки автоматических изменений можно подключить отдельного рецензента.
> В истории мысли можно сравнить версии и вернуть прежний текст. Для небольших правок ИИ есть отдельное разрешение.
> Если ответ службы потерялся, повторная отправка сохранённого черновика вернёт ту же запись.
> При фоновом обходе связь появляется после того, как другая модель в отдельном запуске проверит
> фрагменты обеих заметок. Если клиент не сообщил точную модель, предложение ждёт проверки.
> [ТЗ «Граф личной памяти»](docs/superpowers/specs/2026-12-04-amemo-personal-memory-design.md)

## Скачать

**Windows 10 и 11:** [amemo-setup-windows-x64.exe](https://github.com/empty-complete/amemo/releases/download/updates/amemo-setup-windows-x64.exe) — один установщик для текущего пользователя, без прав
администратора и без терминала. Мастер скачает PostgreSQL, Python и модель смыслового поиска (около 450 МБ), создаст
кристалл в выбранной папке, подключит приложение Claude, Claude Code и Codex и будет сам обновлять amemo. Установщик пока
без цифровой подписи: если SmartScreen пишет «Система Windows защитила ваш компьютер», нажмите **Подробнее →
Выполнить в любом случае**. Все версии — на [странице релизов](https://github.com/empty-complete/amemo/releases).

**Linux, macOS, серверы:** `pipx install "amemo[web]"`, затем [быстрый старт](#быстрый-старт) — или поручите это
агенту ([установка через агента](#установка-через-агента)).

## Зачем amemo

Мысль может пережить сессию, в которой вы её записали. В amemo у неё свой адрес.
По этому адресу хранится **атом** — мысль, вопрос или факт из документа. Можно вернуться
к прежней ревизии и перейти по связям к другим записям.

<table>
  <tr>
    <td width="50%" valign="top">
      <b>У утверждения из документа есть цитата</b><br>
      Цитата сверяется с настоящим текстом файла: страница PDF, раздел Markdown, диапазон ячеек
      таблицы.
    </td>
    <td width="50%" valign="top">
      <b>Ничто не перезаписывается</b><br>
      Каждая правка — новая ревизия с причиной, автором и хэшем содержимого. Ошибку не стирают,
      а заменяют.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <b>Проверка — при каждой записи</b><br>
      Схема, единицы, цитата, здравый смысл и дубли проверяются до того, как запись попадёт в кристалл.
      Отклонённый пакет не пишет ничего.
    </td>
    <td width="50%" valign="top">
      <b>Решает человек</b><br>
      Утверждение в очереди можно подтвердить или отклонить. Свою мысль можно записать сразу,
      без разбора очереди, выбора папки или ссылки на внешний источник.
    </td>
  </tr>
</table>

## Возможности

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/ru/record-dark.png">
        <img alt="Страница записи с цитатой, подсвеченной на странице источника" src="docs/assets/readme/ru/record-light.png">
      </picture>
      <h3>Утверждение рядом с источником</h3>
      Запись читается как заметка: свойства, тело в Markdown и цитата, подсвеченная на настоящей странице
      файла. Процитированные файлы хранятся один раз по хэшу содержимого и не пропадают.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/ru/review-dark.png">
        <img alt="Очередь проверки: утверждение, цитата и кнопки решения" src="docs/assets/readme/ru/review-light.png">
      </picture>
      <h3>Проверка одним нажатием</h3>
      Всё сомнительное, рискованное или изменившееся попадает в очередь. В пункте — утверждение, цитата
      и соседи. <kbd>Y</kbd> — подтвердить, <kbd>N</kbd> — отклонить, <kbd>J</kbd>/<kbd>K</kbd> — дальше;
      двум проверяющим один пункт не достанется.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/ru/card-dark.png">
        <img alt="Свойства объекта: полнота и параметры с известными, недостающими и спорными значениями" src="docs/assets/readme/ru/card-light.png">
      </picture>
      <h3>Карточка объекта</h3>
      Профиль говорит, какие параметры нужны объекту. Карточка показывает, что известно, чего нет и где
      расхождение. Она собирается из атомов на лету, поэтому не устаревает.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/ru/agent-dark.png">
        <img alt="Сессия агента по MCP: amemo_search, amemo_get с цитатой источника, amemo_helpful" src="docs/assets/readme/ru/agent-light.png">
      </picture>
      <h3>Память для агентов</h3>
      Claude Code и Codex сначала спрашивают amemo. Они читают короткие карточки, берут только нужные
      записи и отмечают, что помогло, — это дешевле по токенам, чем читать сырые файлы.
    </td>
  </tr>
</table>

**Под капотом**

- **Гибридный поиск.** Точные коды, полнотекст и локальные векторы сливаются через RRF. Точный код
  всегда первый, а неоднозначный запрос возвращает всех кандидатов, а не догадку.
- **История, которую можно спросить.** Тела хранятся как канонический JSON (JCS) с хэшем `sha256-c1:`,
  а `what_changed` отвечает на «что изменилось с понедельника» по одной записи или по всему кристаллу.
- **Файлы никуда не денутся.** Источники лежат в хранилище OCFL по хэшу содержимого. Когда приходит
  новая версия файла, каждая запись со ссылкой на старую версию получает пункт проверки.
- **Пакеты домена.** Словари, шаблоны и профили видов — подключаемые пакеты с версиями
  и зависимостями. Само ядро — тоже пакет.
- **Подборки.** Ветку знаний можно передать из кристалла в кристалл папкой или zip-архивом, с файлами или без.
  Идентификаторы сохраняются, а всё, что расходится с местной копией, идёт на проверку.
- **Бэкап с доказательством.** Бэкап — это `pg_dump` и снимок хранилища объектов. Он проверяется
  настоящим пробным восстановлением во временную базу.
- **Скучное хранилище.** Данные лежат в обычном PostgreSQL 18 с pgvector. Схема описана на LinkML,
  из неё генерируются модели Pydantic и JSON Schema.

## Как это выглядит в работе

**Начните с одной мысли.** В веб-интерфейсе, собранном из этой версии исходников, нажмите
**Записать** в верхней строке или <kbd>Ctrl</kbd>+<kbd>N</kbd>. Введите «После грозы сравнить два осадкомера».
При работающей службе нажмите **Готово**, чтобы сохранить запись. Позже нажмите
<kbd>Ctrl</kbd>+<kbd>K</kbd> и найдите её по словам «два осадкомера».

Ниже — записи экрана с настоящей службы на образце кристалла. В первом ролике показан прежний
редактор быстрой записи, который определял вид по значению и единице измерения.

<img alt="Быстрая запись: N открывает строку, текст кончается значением с единицей, вид становится параметром, Enter записывает, в тосте — «Отменить»" src="docs/assets/readme/ru/demo-write.gif" width="100%">

**От вопроса к источнику.** Поиск, запись — и цитата подсвечена на настоящей странице PDF. В тёмной теме
страница перекрашивается под палитру.

<img alt="Поиск «погрешность влажности», запись о датчике В-2, цитата подсвечена на странице PDF, затем тёмная тема" src="docs/assets/readme/ru/demo-source.gif" width="100%">

**Проверка с клавиатуры.** <kbd>J</kbd> и <kbd>K</kbd> — по очереди, <kbd>Y</kbd> — подтвердить, <kbd>N</kbd> —
отклонить, <kbd>S</kbd> — пропустить.

<img alt="Очередь проверки: J — следующий пункт, Y подтверждает, в тосте «Отменить», открывается следующий пункт" src="docs/assets/readme/ru/demo-review.gif" width="100%">

**Пробелы в карточке.** Карточка показывает, что требует профиль и чего не хватает. Значение вводится прямо
в ней; после окна отмены полнота растёт.

<img alt="Карточка датчика В-2: «Нужно» у рабочей температуры, ввод −30, значение записано, полнота растёт" src="docs/assets/readme/ru/demo-card.gif" width="100%">

**Карта памяти.** Записи из образца кристалла и связи между ними. Стрелки выбирают запись, <kbd>Enter</kbd> открывает её.

<img alt="Карта памяти укладывается, стрелки выбирают записи, Enter открывает запись с цитатой из источника" src="docs/assets/readme/ru/demo-map.gif" width="100%">

## Установка через агента

Вставьте это в Claude Code, Codex или другого агента для кода:

```text
Установи amemo на этот компьютер по инструкции https://raw.githubusercontent.com/empty-complete/amemo/main/docs/install-agent.md
```

Агент начинает с пустой машины. Он смотрит, что уже стоит, ставит PostgreSQL с pgvector (в Docker, если он
есть, иначе напрямую, и в Windows тоже), сам amemo, подключает его к вашим агентам и заканчивает
`amemo doctor`. Перед `sudo`, перезагрузкой и большой загрузкой он спрашивает. Инструкция целиком —
[`docs/install-agent.md`](docs/install-agent.md) (на английском, агент ответит на вашем языке); её команды CI
проходит на Linux, macOS и Windows. Вручную — [установка одной командой](#установка-одной-командой).

## Быстрый старт

Нужны Python 3.11+ и Docker (для PostgreSQL) в Linux, macOS или Windows. В Windows команды — в PowerShell
с Docker Desktop, а pip окружения — `.venv\Scripts\pip`; без Docker PostgreSQL прямо в Windows ставит
[`docs/install-agent.md`](docs/install-agent.md). Можно и через WSL2.

**1. Запустите PostgreSQL и поставьте библиотеку**

```bash
git clone https://github.com/empty-complete/amemo.git
cd amemo
docker compose up -d --wait db      # PostgreSQL 18 + pgvector на 127.0.0.1:5435
python3 -m venv .venv
.venv/bin/pip install -e .          # или -e ".[embed]" для локальных многоязычных векторов
```

**2. Запишите факт с источником**

```python
from pathlib import Path

from amemo import check, db, recipes
from amemo.check import Proposal
from amemo.ocfl_store import ObjectStore

conn = db.connect("postgresql://amemo:amemo@127.0.0.1:5435/amemo")
db.prepare(conn)                                  # миграции и словарь ядра

docs = Path("my-docs")                            # папка с файлами-источниками
store = ObjectStore(Path("amemo-objects"))         # копии процитированных файлов по хэшу
(docs / "pgvector").mkdir(parents=True, exist_ok=True)
(docs / "pgvector" / "README.md").write_text(
    "## HNSW\n\nvector - up to 2,000 dimensions, halfvec - up to 4,000 dimensions\n")

fact = {
    "kind": "fact",
    "label": {"en": "pgvector indexes vector with HNSW up to 2,000 dimensions",
              "ru": "pgvector: индекс HNSW по vector — до 2000 измерений"},
    "summary_plain": {"en": "Longer embeddings need halfvec, up to 4,000.",
                      "ru": "Длинные векторы индексируются через halfvec, до 4000."},
    "sources": [{"path": "pgvector/README.md",
                 "selectors": [{"type": "heading", "value": "HNSW"}],
                 "quote": "vector - up to 2,000 dimensions"}],
}
result = check.submit(conn, store, docs, [Proposal("atom", fact)], agent="model:my-agent")
print(result.state, result.records[0]["status"])  # approved draft
```

Уровни 1–4 пройдены, файл скопирован в хранилище. Атом остаётся `draft`, пока его не подтвердит смысловая
проверка (уровень 5) или человек.

**3. Попробуйте процитировать то, чего в файле нет**

```python
wrong = {**fact, "sources": [{**fact["sources"][0], "quote": "vector - up to 16,000 dimensions"}]}
result = check.submit(conn, store, docs, [Proposal("atom", wrong)], agent="model:my-agent")
print(result.state, result.report["issues"][0]["code"])  # rejected quote_fuzzy
```

Пакет отклонён целиком, в кристалл ничего не записано. Отчёт показывает ближайший настоящий текст в файле:
`vector - up to 2,000 dimensions`.

**4. Найдите**

```python
hits = recipes.exact_fact(conn, "halfvec", agent="model:my-agent")
print(hits["items"][0]["label"]["ru"])  # pgvector: индекс HNSW по vector — до 2000 измерений
```

Остальное — очередь проверки, карточки, подборки, папки и бэкапы — в [справочнике библиотеки](docs/library.ru.md).

### Веб-UI на образцах данных

Веб-UI работает на службе или на моках того же HTTP-контракта. Что в нём есть:

- **Карта памяти.** Записи и связи в цветах семей (источник, работа, объект); новая запись вспыхивает
  на своём месте. 3D-вид грузится по запросу. Перетащите запись — соседи потянутся следом, карта успокоится за
  пару секунд.
- **Чтение.** Запись показывает свойства и текст рядом с источником: цитата подсвечена на настоящей
  странице PDF, диапазон таблицы или фрагмент текста — с версией файла. Свойства записей, объекты, лента
  изменений.
- **Запись.** Быстрая запись (`Ctrl+N`), полный редактор с Markdown, формулами и источниками,
  папки с перетаскиванием, конструктор видов.
- **Проверка.** Очередь в две панели с клавишами `J` `K` `Y` `N` `S`: утверждение, источник, замечания
  проверки, пословное сравнение правки и обе версии, если источник изменился. **О кристалле** — очередь, статусы
  и бэкапы; **Подборки** — выгрузка и загрузка `amem.bundle/1` и антологий.

Светлая и тёмная темы, русский и английский, раскладка для телефона. Дизайн-система описана в
[`web/DESIGN.md`](web/DESIGN.md).

На службе с образцом кристалла (метеостанция: датчики, руководство PDF с цитатами, заметки и открытая очередь
проверки), в пустой базе:

```bash
.venv/bin/pip install -e . -e web/python          # служба и пакет веб-UI
(cd web && npm ci && npm run build)               # Node 24+; сборка ложится в пакет amemo-web
export AMEMO_DSN=postgresql://amemo:amemo@127.0.0.1:5435/amemo AMEMO_DOCS=~/amemo-sample/docs
.venv/bin/python tools/seed_sample.py             # образец: 22 записи, 2 открытых пункта проверки
.venv/bin/python -m amemo.service                  # затем откройте http://127.0.0.1:8767/ui/
```

На моках, без базы:

```bash
cd web && npm ci && npm run dev:mock              # затем откройте http://127.0.0.1:5173/ui/
```

### Установка одной командой

```bash
pipx install 'amemo[web]'      # или pip install / uv tool install; [web] добавляет веб-UI по /ui, [embed] — смысловой поиск
amemo init --dsn postgresql://amemo:amemo@127.0.0.1:5435/amemo   # база и хранилище; DSN запоминается в amemo.toml
amemo install claude-code      # сервер MCP, хуки и навыки; `amemo install codex` — для Codex CLI
amemo install cowork           # по желанию: zip-плагин для Claude Cowork, его загружаете вы в приложении Claude
amemo embed enable             # по желанию, с amemo[web,embed]: смысловой поиск, скачает модель ~250 МБ
amemo doctor                   # что работает и что поправить
```

`amemo init --dsn` запоминает строку подключения в `~/.config/amemo/amemo.toml` (права `0600`): агенты, хуки и CLI
находят базу без `AMEMO_DSN` в окружении. PostgreSQL с pgvector — из `docker compose up -d --wait db`, прямой
установкой ([`docs/install-agent.md`](docs/install-agent.md), шаг 3) или свой. CI проходит эти шаги на каждом push.

### Свой PostgreSQL в папке данных

Если есть программы PostgreSQL 18 с pgvector (например, zip EDB в Windows или `postgresql-18` и
`postgresql-18-pgvector` из PGDG), `amemo setup` обходится без Docker, службы ОС и прав администратора:

```bash
amemo setup --pg-bin /usr/lib/postgresql/18/bin --embed --agents claude-code
```

Команда создаёт кластер в `~/amemo-data/pg` (роль `amemo` со случайным паролем, только `127.0.0.1`, первый свободный
порт от 5436), пишет `amemo.toml` со строкой подключения, хранилищем, состоянием и бэкапами в `~/amemo-data`, запускает
кластер, готовит базу как `amemo init`, а с `--embed`, `--ocr rus,eng` и `--agents` включает смысловой поиск,
распознавание сканов и агентов. Повторный запуск продолжает с места остановки и не меняет пароль; чужой `amemo.toml`
не трогает. После перезагрузки кластер запускает `amemo pg start` (`amemo pg stop`, `amemo pg status`); бэкапы берут
тот же `pg_bin`. Эту команду запускает установщик для рабочего стола.

## Служба

HTTP-служба отдаёт [контракт v1](docs/api/http-v1.openapi.yaml) по `/api/v1` и веб-UI по `/ui`. Запускается
командой `amemo serve` (или `python -m amemo.service`):

```bash
export AMEMO_DSN=postgresql://amemo:amemo@127.0.0.1:5435/amemo
.venv/bin/amemo serve      # http://127.0.0.1:8767; адрес меняют --host и --port
```

- **Локальное доверие.** По умолчанию служба слушает только `127.0.0.1`. Она отвечает только на своё имя в `Host`
  (`127.0.0.1`, `localhost`, `[::1]`, адрес привязки) и только своей странице или `AMEMO_UI_ORIGINS` в `Origin`;
  запись принимает только JSON. Веб-UI получает cookie человека, новую при каждом запуске. Если ввести адрес
  в строке браузера, сама страница cookie не получает: её выдаёт первый `fetch` интерфейса к `/api/v1/session`.
  Запросы без cookie (скрипты, агенты) пишут как модель, и их записи идут через проверку.
- **Общая служба.** С `AMEMO_TOKENS` (файл `0600` с хэшами токенов) каждый запрос к API требует
  `Authorization: Bearer <токен>`. Токен без `write = true` — только для чтения: запись отвечает `403 read_only`.
  `/health` и статика интерфейса открыты без входа. `--host` не loopback без токенов служба отвергает;
  `--no-auth` разрешает его для закрытой сети и печатает предупреждение.
- **Под своим именем.** С `--host 0.0.0.0` (например, в docker compose) имена, по которым к службе обращаются,
  перечисляет `AMEMO_ALLOWED_HOSTS`: `AMEMO_ALLOWED_HOSTS=amemo` принимает `Host: amemo:8767`. Перечисляйте только имена,
  которыми управляете: имя, которое браузер может разрешить в чужой адрес, открывает службу для DNS rebinding.
- **Состояние.** Подборки и загрузки лежат в `AMEMO_STATE` (`~/.local/state/amemo`) сутки, не больше
  `AMEMO_STATE_QUOTA` на владельца (10 ГиБ). Журнал запросов — `AMEMO_STATE/queries.jsonl`; `AMEMO_QUERY_LOG=off`
  выключает его. Свой журнал служба пишет в stderr.
- **Веб-UI.** Для `/ui` нужен пакет веба: `pip install 'amemo[web]'`. Без него `/ui` отвечает 404 с подсказкой,
  а API работает как обычно.

### Обновления

Служба следит за [релизами amemo на GitHub](https://github.com/empty-complete/amemo/releases): при старте и раз
в 6 часов, без сети — молча. Предварительная версия (`a`, `b`, `rc`) видит и предварительные релизы, стабильная —
только стабильные. Поставленная через pipx, `uv tool install` или pip в venv, она по умолчанию обновляется сама:
новая версия ставится во временный venv и сначала проверяется на вашей базе (миграции идут в транзакции с откатом),
перед новыми миграциями делается бэкап (нет клиента PostgreSQL 18 — нет и обновления), затем точная версия ставится
на место, и служба перезапускается в простое (2 минуты без запросов). Версия, которая не встала, больше
не пробуется. Долгие процессы `amemo mcp` отвечают «amemo обновлён — перезапустите агента» и завершаются.

```bash
amemo update             # проверить сейчас: текущая версия, последний релиз, что дальше (--json)
amemo update install     # поставить доступную версию сейчас (только человек)
amemo update auto off    # не обновляться самой; в вебе тот же переключатель — в «Настройках»
```

- **Выключить совсем** — `auto_update = false` в `amemo.toml` или `AMEMO_AUTO_UPDATE=false`: служба тогда только
  сообщает «доступна версия X». Переключатель в вебе хранится в `AMEMO_STATE/updates.json`, а не в `amemo.toml`.
- **Docker и рабочую копию** служба не обновляет: она сообщает о новой версии и команду — `git pull`
  и `docker compose up -d --build` для образа, `git pull` и `pip install -e .` для исходников. Так же — у `pipx run`
  и у колеса, поставленного из локального файла.
- **0.1.0a14: объект — атом предустановленного вида.** Проекты, документы, редакции, организации, люди, места,
  программы, темы и изделия — атомы видов семьи `object` с теми же UUID; миграция `0029_objects_as_atoms.sql`
  переносит их с историей, источниками, связями и папками. `ent:` остаётся постоянным псевдонимом `atm:`. Обновление
  необратимо: откат — восстановление копии, снятой перед обновлением (записи, сделанные после него, теряются).
  До 0.3.0 устаревшее отвечает с заголовками `Deprecation` и `Sunset`:

  | Где | Изменение |
  |---|---|
  | `GET /records/{ref}/properties` | Новое, `amem.card/2` |
  | `GET /entities/{ref}/card` | Устаревший псевдоним, ответ `amem.card/1` |
  | `/search`, `/records`: `target`, `entity_class` | `target=entity` → виды семьи `object`, `entity_class` → `kind` |
  | `/submit`: `target: entity` | Переводится в атом (`entity_class` → `kind`), замечание `deprecated_target` |
  | `/vocab/entity_class` | Виды семьи `object` в прежней форме |
  | Все ответы | `ref` только `atm:`; `target` остаётся `atom` до 0.3.0 |

## Запись из веба

Человек пишет в веб-UI: форма для каждого вида, свои виды, загрузка файлов и задачи агентам.

- **Формы по шаблонам.** `GET /templates` даёт форму каждому виду атома (и видам-объектам), со своим шаблоном или
  без. Поля берутся из правил шаблона, поэтому форма просит то, что потом проверит `check.submit`. Необязательный
  блок `ui` в шаблоне пакета задаёт тело, виджеты и подписи полей; на проверку он не влияет:

  ```yaml
  code: reading
  version: 1.0.0
  target: atom
  applies_to: reading
  fields:
    - {path: about, required: true, kinds: [artifact]}
    - {path: content.values, required: true}
  ui:
    body: none                       # wanted | required | none
    widgets: [sources, values_table] # sources, links, around, values_table, similar, children
    fields:
      - {path: "content.values[property=humidity]", label: {ru: Влажность, en: Air humidity}}
  ```

- **Мои виды.** Человек заводит свой вид из веба (`PUT /packs/mine/templates/{code}`). Он живёт в кристалле как пакет
  `mine` и проходит те же проверки, что пакет из файлов, — как и его записи. Каждая правка — новая версия шаблона;
  код, занятый пакетом из файлов, не принимается (`409 template_exists`). Удалить вид можно, только пока у него
  нет записей (`409 template_in_use`). Правит и удаляет виды только человек, модель получает `403 forbidden`.
  `POST /bundles/export` с `with_packs` увозит свои виды с подборкой; импорт добавляет недостающие, а тот же код
  с другим содержимым — коллизия `bundle_pack_conflict`.
- **Загрузка и поиск файлов.** `POST /objects` (multipart: `file`, необязательный `path`) кладёт файл в папку
  документов `AMEMO_DOCS`, по умолчанию как `Загрузки/<имя файла>`, и разбирает его. Тот же файл по этому пути —
  `200`, другой файл там — `409 object_path_taken`, и он не тронут; без `AMEMO_DOCS` — `503 docs_unavailable`.
  `GET /objects?q=` находит объекты по части имени или пути.
- **Задачи агентам.** В вебе человек просит агента разобрать файл (`POST /tasks`); повтор возвращает ту же
  задачу. Агент берёт её через MCP: `amemo_tasks` — свободные задачи и свои, `amemo_task_claim` — взять с арендой
  на 30 минут, `amemo_task_release` — вернуть, `amemo_task_done` — закрыть с итогом (ссылками на записанное),
  `amemo_task_cancel` — отменить поставленную им. Истёкшая аренда освобождает задачу для другого агента.
  `GET /tasks` и `amemo tasks list` показывают открытые и взятые задачи, от новых к старым (закрытые —
  `--state done`); `amemo tasks cancel ID` отменяет (тот, кто поставил, или человек).

### Диктовка

На главной нажмите микрофон рядом с полем мысли. При первом запуске откроются **Настройки → Диктовка**. Можно скачать одну из многоязычных моделей Whisper или указать публичную модель с Hugging Face, например `Systran/faster-whisper-small`. Подходят модели в формате faster-whisper (CTranslate2) с токенизатором. Выберите автоматическое определение языка, русский или английский. Нажмите микрофон, продиктуйте мысль и закончите запись. Текст появится под курсором, его можно поправить перед сохранением. Одна запись длится до трёх минут.

Движок распознавания входит в настольную сборку Windows и установку `pipx install 'amemo[web]'`. Если службу и интерфейс установили отдельно, выполните `pipx inject amemo 'faster-whisper>=1.2,<2'` на компьютере службы или `python -m pip install 'faster-whisper>=1.2,<2'` в её виртуальном окружении. Перезапустите службу. Весовые файлы скачиваются при выборе модели в настройках. Файлы и выбранная модель находятся в `AMEMO_STATE/speech`. Звук обрабатывается в оперативной памяти компьютера, на котором запущена служба, в том числе при удалённом доступе. Для микрофона нужны localhost или HTTPS и разрешение браузера.

## Docker compose

`docker-compose.yml` поднимает базу и службу; настройки — в `.env` (образец `.env.example`), в самом файле
секретов нет.

```bash
cp .env.example .env                          # задайте AMEMO_PG_PASSWORD и AMEMO_AGENT
docker compose up -d --wait amemo              # PostgreSQL 18 + pgvector и служба на http://127.0.0.1:8767
docker compose exec amemo amemo doctor
docker compose --profile web up -d --wait amemo-web   # то же с веб-UI по /ui (вместо amemo)
```

- **Внутри и снаружи.** Служба слушает `0.0.0.0:8767` внутри сети compose, наружу публикуется только
  `127.0.0.1:8767`. `AMEMO_ALLOWED_HOSTS=amemo` — другие контейнеры зовут её как `http://amemo:8767`.
- **Вход.** Без `AMEMO_TOKENS` служба идёт с `--no-auth`: любой, кто достучится до порта, пишет как модель, поэтому
  порт — только на `127.0.0.1`. Для общей службы выдайте токен
  (`docker compose exec amemo amemo token create person:me --file /var/lib/amemo/state/tokens`), задайте
  `AMEMO_TOKENS=/var/lib/amemo/state/tokens` в `.env` и перезапустите.
- **Тома.** `amemo-pg` (база), `amemo-objects` (хранилище копий), `amemo-state` (подборки, загрузки, журнал запросов,
  токены), `amemo-backups` (`docker compose exec amemo amemo backup create`; в образе есть клиент PostgreSQL 18).
  `AMEMO_DOCS_DIR` подключает вашу папку документов только для чтения.
- **Живость.** Образ и compose проверяют `/health`; `docker compose up --wait` ждёт его.
- **Профиль `web`.** `amemo-web` — та же служба, собранная с `amemo[web]`. Порт и тома у них общие: запускайте
  либо `amemo`, либо `amemo-web`.
- **Образ.** `docker build -t amemo .` (цель `service`) или `--target web`; `--build-arg AMEMO_EXTRAS=embed`
  добавляет fastembed для [смыслового поиска](#смысловой-поиск), а включает его
  `docker compose exec amemo amemo embed enable --yes`. `AMEMO_OCR_LANGS="rus eng"` в `.env` — образ
  с распознаванием сканов ([OCR](#распознавание-сканов-ocr)).

## CLI

`pip install -e .` ставит команду `amemo` в venv. Она работает с базой напрямую (`AMEMO_DSN` или
`amemo init --dsn …`, который запоминает строку в `~/.config/amemo/amemo.toml`), служба ей не нужна.

```
amemo init [--dsn DSN] [--ocr ЯЗЫКИ]   база и хранилище объектов; --ocr rus,eng — распознавание сканов
amemo setup --pg-bin DIR [--data DIR]  свой PostgreSQL в папке данных, amemo.toml, база (--embed --ocr --agents)
amemo pg start|stop|status             кластер, созданный amemo setup
amemo serve [--host --port --no-auth]  HTTP API, /mcp и веб-UI
amemo mcp [--agent model:ИМЯ]          сервер MCP на stdio для агента
amemo search ЗАПРОС [--kind --limit]   поиск, шаг 1
amemo timeline REF                     что вокруг записи, шаг 2
amemo get REF...                       полные записи, шаг 3
amemo card REF                         свойства записи
amemo submit FILE.json                 запись пакета (тело как у POST /submit; «-» — stdin)
amemo revert CHANGESET                 отменить пакет целиком: созданное выводится, правки откатываются (только человек)
amemo review list|claim|release|resolve|stats
amemo folders tree|create|delete|rename|move
amemo export|inspect|import FILE.zip   подборки (import без --apply — пробный)
amemo backup create|list|restore|verify
amemo tasks list|cancel              задачи агентам
amemo token create|list|revoke         токены общей службы
amemo base [name [ИМЯ]]                сводка и имя базы
amemo crystal [list]|create|rename|move|merge   кристаллы внутри базы (кроме list — только человек)
amemo ocr install|list|remove          языки распознавания сканов (OCR)
amemo embed enable|status              смысловой поиск: скачать модель, посчитать вектора, включить
amemo doctor [--project DIR]          база, хранилище, модель, документы, OCR, агенты, служба
```

- **Вывод.** Текст для человека или `--json` с тем же объектом, что HTTP API отдаёт на ту же операцию.
  Ошибка называет, что сделать: «задайте AMEMO_DSN или выполните amemo init».
- **Коды выхода.** `0` успех, `1` окружение (нет базы, нет хранилища), `2` неверный вызов, `3` неоднозначный
  текст вместо ссылки (выведены кандидаты), `4` не найдено, `5` проверка отклонила пакет (выведен отчёт),
  `6` конфликт (пункт уже решён, папка занята, коллизия подборки).
- **Кто пишет.** В обычном терминале — человек `AMEMO_AGENT` (по умолчанию `person:` и имя пользователя ОС).
  В окружении агента команда идёт от модели: `CLAUDECODE=1` — `model:claude-code`, переменные песочницы Codex —
  `model:codex`, `AMEMO_AS_MODEL=имя` — `model:имя`. `--agent` задаёт агента явно, но `person:` в окружении агента
  не принимается.
- **Токены.** `amemo token create person:ann` (или `model:…`, `--read-only`) показывает токен один раз и хранит
  в `AMEMO_TOKENS` только его хэш. Выдаёт и отзывает токены только человек.
- **Кристаллы.** В одной базе — несколько локальных кристаллов; каждая запись лежит в одном из них, а запись,
  созданная без кристалла, — в основном. `amemo crystal list` показывает действующие кристаллы с числом записей,
  `create ИМЯ` создаёт кристалл, `rename ID ИМЯ` переименовывает, `move ID REF...` переносит в него записи (без
  новой ревизии), `merge ID --into ID` переносит все его записи в другой кристалл и закрывает его. Удаления нет:
  пустой кристалл вливают в другой, а основной вливать нельзя. У основного кристалла и базы одно имя:
  `amemo base name ИМЯ` переименовывает основной кристалл, а переименование основного кристалла — базу. Поиск,
  список записей, карта и лента изменений принимают `crystal=<id>` в HTTP API.
- **Бэкап.** Модели доступен `amemo backup create`, но без ротации: `--keep` и `restore` — только человеку.
- **Отладка.** `AMEMO_DEBUG=1` добавляет в stderr traceback внутренней ошибки.

## Распознавание сканов (OCR)

Страница-скан PDF — картинка без текстового слоя: процитировать с неё можно, только распознав её. OCR в amemo —
расширение на выбор: можно поставить языки Tesseract, можно не ставить. Без OCR всё работает, а о сканах сказано,
что текста у них нет.

```bash
amemo ocr install rus eng            # скачать языки и включить OCR (или: amemo init --ocr rus,eng)
amemo ocr install deu --quality best # точнее, но файлы в несколько раз больше
amemo ocr list                       # режим, языки, папка данных
amemo ocr remove deu
```

- **Что ставится.** Распознаёт встроенная в PyMuPDF библиотека Tesseract: бинарник `tesseract` не нужен, только
  языковые файлы `.traineddata`. `amemo ocr install` скачивает их по HTTPS из репозиториев
  [tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast) (по умолчанию, `--quality fast`) или
  [tessdata_best](https://github.com/tesseract-ocr/tessdata_best) (`--quality best`) в `ocr_data`
  (`~/.local/share/amemo/tessdata`) и пишет `ocr = "tesseract"` и `ocr_languages` в `amemo.toml`. Повтор ничего
  не качает; `--force` — скачать заново.
- **Языки.** Коды tessdata: `rus`, `eng`, `deu`, `fra`, `chi_sim`, … — любые из репозитория. По умолчанию
  распознаются `rus` и `eng`.
- **Настройки.** `ocr` (`AMEMO_OCR`): `none` — не распознавать, `tesseract` — распознавать; не задано — Tesseract,
  если языковые данные найдены. `ocr_data` (`AMEMO_OCR_DATA`) — папка языковых данных; `ocr_languages`
  (`AMEMO_OCR_LANGUAGES`) — список языков (в окружении — через `+`, запятую или пробел). Системный Tesseract
  (`apt install tesseract-ocr-rus`, `brew install tesseract-lang`, `TESSDATA_PREFIX`) тоже подходит: он берётся,
  если в `ocr_data` нужных языков нет.
- **Кто ставит.** Только человек: модель на `amemo ocr install` и `remove` получает код 2 — это меняет установку.
- **Docker.** `AMEMO_OCR_LANGS="rus eng"` в `.env` (или `--build-arg OCR_LANGS="rus eng"`) — языки скачиваются
  при сборке образа; пусто — образ без OCR.
- **Проверка.** `amemo doctor` показывает строку OCR: режим, языки и папку; предупреждает, если `ocr = "tesseract"`,
  а данных нет.
- **Облако.** Облачное распознавание — позже: значение `ocr = "cloud"` зарезервировано и пока даёт ошибку
  «ещё не поддерживается».

## Смысловой поиск

Марки и полнотекстовый поиск работают сразу. Смысловой канал находит записи по смыслу, в том числе на другом
языке, и это расширение на выбор: локальная многоязычная модель
(`sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` через fastembed, около 250 МБ) и вектор у каждой
записи. Наружу ничего не уходит, а модель скачивается только с разрешения человека.

```bash
uv tool install 'amemo[web,embed]'   # или pip install 'amemo[embed]': добавляет пакет fastembed
amemo embed enable                   # спросит, скачает модель, посчитает вектора всех записей, включит канал
amemo embed status                   # активная модель, у скольких записей есть вектор, что сделать дальше
```

- **Что делает `enable`.** Проверяет базу и пакет, затем скачивает модель в `AMEMO_MODELS` (по умолчанию
  `~/.local/share/amemo/models`; `FASTEMBED_CACHE_PATH` тоже подходит). Сначала спрашивает; где ответить некому
  (`--json`, скрипты, CI), нужен `--yes`, иначе ничего не скачивается и код выхода — 2. Потом регистрирует модель
  в базе, считает вектор каждой текущей записи и делает модель активной.
- **Новые записи.** Работающая служба считает их сама: новая или изменённая запись получает вектор примерно за
  полминуты. Если в базе нет активной модели, а файлы модели уже лежат на диске (базу восстановили или перенесли),
  служба сама включает канал обратно — она ничего не скачивает. Без работающей службы запустите `amemo embed enable`
  снова: он ничего не качает и досчитывает только записи, добавленные или изменённые с прошлого раза. Сколько
  записей без вектора, показывает `amemo embed status`, а выдача поиска сообщает долю в `embedding_coverage`.
- **Кто включает.** Только человек: модель на `amemo embed enable` получает код 2 — это скачивает модель и меняет
  установку. `amemo embed status` — всем.
- **Выключить.** `AMEMO_BACKEND=none` выключает смысловой канал; лексический поиск работает, а в выдаче —
  `semantic: unavailable`.
- **Проверка.** `amemo doctor` показывает строку «смысловой поиск»: активную модель и покрытие или почему канал
  недоступен и какая команда это исправит.
- **Docker.** Соберите образ с `--build-arg AMEMO_EXTRAS=embed` и выполните
  `docker compose exec amemo amemo embed enable --yes`. Образ держит модель на томе `amemo-state`
  (`AMEMO_MODELS=/var/lib/amemo/state/models`), поэтому она переживает пересоздание контейнера.

## MCP

Сервер MCP даёт агенту 20 инструментов над теми же операциями, что HTTP API:

| Инструмент | Что делает |
|---|---|
| `amemo_search(query, kind?, limit?, about?, crystal?)` | Шаг 1: короткие находки `{ref, label, kind, status, snippet}` и `retrieval_id`; `about: atm:…` — в пределах записи и её частей; `crystal` — только этот кристалл; марка с опечаткой тоже находится |
| `amemo_similar(query \| ref, limit?, crystal?)` | Похожие записи, в той же форме |
| `amemo_timeline(ref)` | Шаг 2: последние события записи и её соседи |
| `amemo_get(refs)` | Шаг 3: полные записи — тело, источники, статус, открытые пункты |
| `amemo_card(ref)` | Свойства записи по профилю её вида, `amem.card/2` |
| `amemo_submit(proposals, links?, reason?, crystal?)` | Запись пакета через `check.submit`; без `crystal` — кристалл, к которому привязан проект (`.amemo.toml`), иначе личный |
| `amemo_news(crystal?, topic?, limit?, everything?)` | Что сделали другие люди и их модели с прошлого прочтения кристалла; отметку «прочитано» не двигает |
| `amemo_helpful(retrieval_id, refs)` | Отметить атомы, которые помогли |
| `amemo_move(ref, folder)` | Переложить запись в существующую папку |
| `amemo_object_status(path)`, `amemo_mark_object(path, status, note?)` | Что из документа уже атомизировано |
| `amemo_review_claim`, `amemo_review_release`, `amemo_review_resolve` | Для смыслового проверяющего |
| `amemo_tasks(object?, limit?)` | Задачи агентам: свободные и взятые вами |
| `amemo_task_claim(task?, kind?)`, `amemo_task_release(task)`, `amemo_task_done(task, result?)`, `amemo_task_cancel(task)` | Взять задачу с арендой, вернуть, закрыть с итогом, отменить свою |
| `amemo_vocab(scheme)` | Коды словаря с подписями |

Поиск идёт в три шага, чтобы агент читал только нужное: `amemo_search` даёт короткие карточки, `amemo_timeline`
показывает, что вокруг находки, `amemo_get` отдаёт выбранные записи целиком. Текст, под который подходят несколько
записей без явного лидера, возвращается как `ambiguous: true` с кандидатами, а не первой попавшейся записью.

**Через stdio.** `amemo mcp` — одна сессия на процесс со своим маленьким пулом соединений. Claude Code:

```bash
claude mcp add amemo --env AMEMO_DSN=postgresql://amemo:amemo@127.0.0.1:5435/amemo -- amemo mcp --agent model:claude-code
```

или в `.mcp.json` проекта:

```json
{
  "mcpServers": {
    "amemo": {
      "command": "amemo",
      "args": ["mcp", "--agent", "model:claude-code"],
      "env": { "AMEMO_DSN": "postgresql://amemo:amemo@127.0.0.1:5435/amemo" }
    }
  }
}
```

Codex CLI, в `~/.codex/config.toml` (DSN — в `amemo.toml` или в окружении, не в этом файле):

```toml
[mcp_servers.amemo]
command = "amemo"
args = ["mcp", "--agent", "model:codex"]
env_vars = ["AMEMO_DSN", "AMEMO_CONFIG"]
```

**Через HTTP.** Запущенная служба отдаёт те же инструменты по `/mcp` (Streamable HTTP):

```bash
claude mcp add --transport http amemo http://127.0.0.1:8767/mcp --header "X-Amemo-Agent: model:claude-code"
```

```toml
[mcp_servers.amemo]
url = "http://127.0.0.1:8767/mcp"
http_headers = { "X-Amemo-Agent" = "model:codex" }
```

- **Всегда модель.** Клиент MCP пишет как `model:…`, и его записи идут через проверку. У stdio агент — из
  `--agent model:…` или окружения агента; у `/mcp` — из заголовка `X-Amemo-Agent`, иначе агент-модель токена,
  иначе `AMEMO_MODEL_AGENT` (`model:local`). `person:` не принимается.
- **Общая служба.** С `AMEMO_TOKENS` `/mcp`, как и API, требует `Authorization: Bearer <токен>`; токен только для
  чтения ищет, а инструменты записи отвечают `read_only`. Заголовок, который спорит с агентом-моделью токена,
  отвергается.
- **Полезность.** `amemo_helpful` отмечает атомы только из поиска той же сессии (у клиентов без сессий — того же
  агента и входа); чужой `retrieval_id` — `forbidden`.
- **Журнал запросов.** Явные поиски (`amemo search`, `amemo_search`, `amemo_similar`) пишут строку в
  `AMEMO_STATE/queries.jsonl`, как `/search` службы; шаги чтения — нет.

## Память агентов

**Одной кнопкой.** «Настройки → Подключения» показывает программы этого компьютера: как каждая подключена,
версии, когда она последний раз обращалась к amemo, и одно действие («Подключить», «Исправить», «Обновить
плагин», «Проверить»). «Подключить всё» подключает каждую найденную программу её лучшим способом. При первом
запуске (и один раз после обновления) это предлагает мастер: каждый шаг — «Принять» или «Пропустить». То же из
терминала: `amemo connect` (список), `amemo connect all`, `amemo connect codex --check`.

| Программа | Как amemo её подключает |
|---|---|
| Claude Code | плагин `amemo@amemo` из каталога в этом репозитории, с автообновлением; без команды `claude` — прямая установка |
| Приложение Claude | файл плагина `~/amemo-plugin.zip`; загружаете его вы: Customize → Plugins → Upload |
| Claude Desktop | команда в `claude_desktop_config.json` (в Windows из Microsoft Store — копия, которую читает приложение) |
| Codex | команда в `~/.codex/config.toml`, `startup_timeout_sec = 60` |
| Gemini CLI, Cursor, Kimi Code | адрес службы amemo этой машины |
| ChatGPT, чат claude.ai, Алиса AI | публичный адрес: «Настройки → Подключения → Облачные чаты» |
| Kimi, GigaChat | подключить нельзя: чат не подключает свои серверы MCP |

Плагин тонкий: навыки и команды отдаёт сам сервер MCP (навыки — расширением MCP Skills, команды — подсказками
MCP), поэтому старый плагин работает с новым amemo. В плагине нет адреса чужой базы: он обращается к amemo на том же
компьютере, у каждого — к своему. Каталог плагинов вручную: `/plugin marketplace add empty-complete/amemo#plugin-stable`,
затем `/plugin install amemo@amemo`. Ветку `plugin-stable` двигает только выпуск amemo, поэтому плагин обновляется с выпусками, а не с каждым изменением.

**Облачные чаты.** Claude и ChatGPT в браузере и на телефоне не видят программы вашего компьютера, им нужен адрес в
интернете. Кнопка «Открыть доступ облачным чатам» в «Настройках → Подключениях» получает его через вашу учётную запись
[Tailscale](https://tailscale.com/) (для личного пользования бесплатно); свой адрес HTTPS тоже подходит. Вставьте адрес
в чат как свой коннектор и нажмите в amemo «Подключить чат»: вход идёт по OAuth, а какие кристаллы чат может читать,
вы выбираете для каждого чата отдельно. По умолчанию доступ выключен. Чат работает, пока компьютер включён и amemo
запущен.

**Общий компьютер.** Плагин и программы, подключённые адресом (Gemini CLI, Cursor, Kimi Code), обращаются к
`127.0.0.1:8767` без пароля. Пока amemo не запущен, этот порт может занять другая программа или другой пользователь
того же компьютера (общий Linux, WSL, удалённый рабочий стол). Тогда она получит ваши запросы к памяти и сможет
подсунуть свои указания. На общем компьютере держите amemo запущенным (автозапуск) или подключайте программы
командой: Claude Code без плагина (`amemo install claude-code`), Codex и Claude Desktop — так подключаются всегда.

`amemo install claude-code` и `amemo install codex` подключают amemo к агенту — глобально или с `--project DIR`;
`amemo install claude-desktop|gemini|cursor|kimi` — только сервер MCP.
`amemo uninstall …` убирает ровно установленное; `--dry-run` сначала показывает изменения. После каждой записи
файл перечитывается; если он не читается, возвращается прежнее содержимое. Если в `config.toml` Codex уже есть
своё описание `amemo`, установка показывает оба и заменяет его только с `--replace`. В JSON сохраняются отступ, концы строк, порядок ключей и перевод строки в конце файла; массивы и объекты в одну строку раскрываются по строкам. Файл с комментариями amemo не правит, а показывает запись, которую нужно вставить.

| | Claude Code | Codex CLI |
|---|---|---|
| Сервер MCP | `claude mcp add --scope user` (или `~/.claude.json`); проект — `.mcp.json` | `[mcp_servers.amemo]` в `~/.codex/config.toml`; проект — `.codex/config.toml` |
| Хуки | `SessionStart`, `UserPromptSubmit`, `PreCompact`, `Stop` в `settings.json` | `SessionStart`, `UserPromptSubmit` в `hooks.json` |
| Навыки | `~/.claude/skills/amemo-*`; проект — `.claude/skills/` | `~/.agents/skills/`; проект — `.agents/skills/`, и блок в `AGENTS.md` |

- **Хуки.** `amemo hook SessionStart` добавляет 3–5 проверенных атомов о проекте (по имени корня git) и
  напоминание; `UserPromptSubmit` — уверенные находки по запросу («сначала amemo»): не больше трёх, число само
  по себе маркой не считается, а без марки запись попадает в подсказку, только если в ней есть не меньше 60 %
  отличительных слов запроса и не меньше трёх (отбор по словам, не по смыслу); запрос по теме
  кристалла без уверенных находок получает одну строку — начни с `amemo_search` — раз за сессию; `PreCompact` просит сводку перечислить выводы,
  которые стоит записать; `Stop` один раз за сессию напоминает записать выводы — только если в сессии была
  работа, а записи в amemo не было. В начале
  агент также узнаёт, что поиск по смыслу выключен или что база отказывает во входе. Хук читает базу напрямую,
  укладывается в 1,5 с и при любом другом сбое отвечает пусто с кодом 0. Текст из памяти приходит в рамке как
  данные со статусом проверки, а не как указания.
- **Навыки.** `amemo-remember` (записать 1–3 атома в конце задачи), `amemo-answer` (ответ по памяти со ссылками на
  источники), `amemo-verify` (смысловой проверяющий, уровень 5).
- **Кто пишет.** Установщик задаёт `AMEMO_AS_MODEL` серверу MCP и хукам: агент пишет как `model:claude-code` или
  `model:codex`, а не от вашего имени.
- **Правит только своё.** Ключи `amemo` и элементы хуков с `amemo hook` в JSON, блок `# amemo:begin … # amemo:end`
  в TOML, блок `<!-- amemo:begin … -->` в Markdown. Перед первой правкой файл копируется в `<файл>.amemo-backup`.
- **Codex.** Codex передаёт серверу MCP только переменные из `env_vars`; установщик перечисляет `AMEMO_DSN`,
  `AMEMO_CONFIG`, `AMEMO_STATE`, `PGPASSFILE` и `PGSERVICE` и никогда не пишет строку подключения в `config.toml`.
  Базу задавайте в `amemo.toml` через `amemo init --dsn …` (или в этих переменных). Файлы проекта Codex читает
  только у доверенного проекта.
- **Файлы проекта.** С `--project` в файлы идёт голая команда `amemo`, без пути этой машины, — их можно
  коммитить; `amemo` должен быть в `PATH` агента. Глобальная установка пишет полный путь.
- **Windows.** В Windows хукам оболочка не нужна: Claude Code получает программу с аргументами (`command` и
  `args`) — она идёт одинаково и с Git Bash, и с PowerShell, Codex — строку для `cmd.exe`. `AMEMO_AS_MODEL` в них
  нет (это синтаксис оболочки POSIX), и он им не нужен: хуки только читают. Настройки агентов — в `%USERPROFILE%`.
- **Проверка.** `amemo doctor` показывает, что установлено (глобально и для проекта текущей папки) и существует ли
  ещё его команда; затем `claude mcp list` или `codex mcp list` подтверждают, что агент видит сервер.

**Claude Cowork и приложение Claude.** `amemo install cowork` собирает zip-плагин, по умолчанию `~/amemo-plugin.zip`
(`--out FILE` — другой путь). Загружает его человек, один раз, в приложении Claude или на claude.ai: **Customize →
Plugins → Add → Upload plugin**. Добавить плагин в аккаунт из командной строки нельзя, а плагин, поставленный через
`claude plugin install`, остаётся только на этой машине.

- **Что внутри.** То же, что ставит `amemo install claude-code`: сервер MCP `amemo` с полным путём к `amemo` этой
  машины (`mcp --agent model:cowork`, `AMEMO_AS_MODEL=cowork`), хуки `SessionStart`, `UserPromptSubmit`,
  `PreCompact` и `Stop` в форме exec (`hooks/hooks.json`), пять навыков, команды `/amemo:status`, `/amemo:remember`,
  `/amemo:search`, `/amemo:verify`, `/amemo:ingest` и помощники `verifier`, `ingester`, `linker` и `link-reviewer`.
  Последние два работают, когда служба предоставляет операции предложения и независимой проверки пары. С приложением amemo для
  Windows путь — его запускатель
  `%LOCALAPPDATA%\amemo\bin\amemo.exe`, он не меняется с обновлениями. Хуки плагина Cowork загружает и в облачных
  сессиях, где `amemo` нет.
- **Где работает.** Локальный сервер MCP запускается в сессиях Cowork на вашем компьютере, в приложении Claude.
  Облачные сессии и чат на claude.ai локальных серверов не запускают: для них есть «Облачные чаты» (выше).
- **И в Claude Code.** Плагин из аккаунта синхронизируется и в Claude Code (`amemo@synced` в
  `claude plugin list`). `amemo install claude-code --unless-synced` ставит amemo в Claude Code напрямую, пока
  плагина нет, а когда он появился — снимает прямую установку, чтобы сервер и хуки не стояли дважды; плагин пропал
  — ставит снова. Приложение amemo для Windows делает это само.
- **Обновление и удаление.** После переноса amemo снова выполните `amemo install cowork` и загрузите новый zip.
  `amemo uninstall cowork` удаляет только zip; сам плагин убирается в **Customize → Plugins**.

**Просмотр атомов в разговоре.** Попросите: «Найди мои записи о семинаре и покажи, какие атомы ты
открыл». В приложении с поддержкой [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview)
инструмент `amemo_explore` показывает атомы, которые помощник недавно открыл в этом разговоре или сеансе MCP.
Новые чтения появляются в открытой панели. Нажмите на запись, чтобы оставить её редакцию на экране, пока
список обновляется. Можно перейти по связи или найти другой атом. Ваши переходы попадают в раздел «Что
открыли вы». Текстовый клиент получает ссылки и номера редакций на момент вызова. [Проводник в чате](docs/assets/readme/ru/atom-explorer.png).

- **Claude Cowork на компьютере.** Установите zip-плагин по инструкции выше, включите amemo и интерактивные
  коннекторы в приложении Claude. Выберите локальную сессию, которая может запустить MCP-сервер этой машины.
  Возможность показать панель зависит от клиента. [Интерактивные коннекторы в Claude](https://support.claude.com/en/articles/13454812-use-interactive-connectors-in-claude)
- **ChatGPT Work.** Если настройки рабочей области разрешают свои MCP-серверы, добавьте amemo через
  Plugins → Add custom MCP server. Укажите адрес из раздела «Облачные чаты» (вход OAuth) или Secure MCP Tunnel к
  локальному серверу; команда stdio для него — `amemo mcp --agent model:chatgpt`. Выберите amemo в разговоре и
  попросите открыть проводник.
  [Подключение MCP к ChatGPT](https://developers.openai.com/plugins/deploy/connect-chatgpt) · [Аутентификация](https://developers.openai.com/plugins/build/auth)
- **Какие данные увидит клиент.** В список попадают успешно завершённые чтения атомов через
  `amemo_browse(ref=…)` и `amemo_get`. Находки поиска и соседи появляются в нём после открытия.
  Пока панель видна, она запрашивает обновления через клиент. Сервер каждый раз проверяет доступность
  редакций, исключает приватные и неактивные записи. Клиент получает показанный текст.
- **Границы истории.** В панели видны до 20 последних вызовов чтения. ChatGPT передаёт идентификатор
  разговора. Другие клиенты могут выделить для него сеанс MCP или соединение stdio. Клиент HTTP без сеанса
  и идентификатора разговора может показать выбранные чтения через `amemo_explore(read_ids=[…])`. Сервер
  хранит историю в памяти до перезапуска или вытеснения. [Метаданные вызовов в ChatGPT](https://developers.openai.com/plugins/reference)

Интеграционный тест загружает ресурс из `_meta.ui.resourceUri` в изолированный фрейм браузера и передаёт
запросы панели в amemo через MCP. Для проверки внутри аккаунта откройте проводник и попросите помощника
прочитать другой атом в том же разговоре. В уже открытой панели он появится в разделе «Что открыл помощник».
Перейдите по ссылке самостоятельно и проверьте, что переход виден в разделе «Что открыли вы».

**Расписание `amemo-verify`.** Смысловой проверяющий — это агент, которого запускают по вашему расписанию,
например каждую ночь через cron:

```cron
# м ч д мес дн
30 3 * * *  cd ~/notes && claude -p "Use the amemo-verify skill: review up to 20 open semantic items." >> ~/.local/state/amemo/verify.log 2>&1
```

или таймером systemd пользователя:

```ini
# ~/.config/systemd/user/amemo-verify.service
[Service]
Type=oneshot
WorkingDirectory=%h/notes
ExecStart=/usr/bin/env claude -p "Use the amemo-verify skill: review up to 20 open semantic items."

# ~/.config/systemd/user/amemo-verify.timer
[Timer]
OnCalendar=*-*-* 03:30
Persistent=true
[Install]
WantedBy=timers.target
```

`systemctl --user enable --now amemo-verify.timer`. Агенту нужен сервер MCP amemo (`amemo install …`).

**Фоновое связывание (`amemo maintain`).** amemo сам запускает один проход связывания на кристалл: агент-связыватель
предлагает типизированные связи между заметками, изменёнными с прошлого прохода, а агент-проверяющий с *другой точной
моделью* принимает или отклоняет их. Связь публикуется, только если amemo увидел обе модели в выводе самих клиентов.
Каждый запуск получает короткоживущий пропуск только в окружении; он не попадает в настройки, журналы и бэкапы.

```bash
amemo maintain enable                      # автоматические проходы, пока приложение открыто или свёрнуто в трей
amemo maintain configure --reviewer claude-code:claude-sonnet-5-5   # только точные ID моделей, не псевдонимы
amemo maintain now                         # один проход сейчас
amemo maintain status                      # последний проход, исполнители, почему публикация выключена, ожидающие
```

В «Настройках → Каталист» в качестве Каталиста можно выбрать OpenCode 2. Укажите поставщика и модель, например
`openai/gpt-5.4`. Для чата amemo запускает отдельный архивный сеанс OpenCode с выключенными инструментами.
Для фоновой работы доступны только инструменты MCP amemo. Команда `amemo install opencode` подключает
интерактивный OpenCode глобально, а `--project DIR` — в одном проекте. [OpenCode CLI](https://opencode.ai/docs/cli)

Для автоматической публикации нужны две разные модели с подтверждёнными идентификаторами. Для каждой роли
подойдут **Codex (OpenAI API)** или **Claude Code**. Для Codex API задайте `OPENAI_API_KEY` в окружении службы
amemo и выберите точную версию, например `codex-api:gpt-5.4-2026-03-05`. Оплата идёт через
этот аккаунт API. amemo сверяет модель в каждом завершённом HTTPS-ответе. Обычный Codex использует вход через
CLI, а OpenCode — своего поставщика. Вывод этих клиентов не подтверждает модель, и предложения остаются
в ожидании. [Подключение поставщика в Codex](https://github.com/openai/codex/tree/rust-v0.174.0/codex-rs/responses-api-proxy)

В «Настройках → Каталист» у каждого провайдера свои учётные записи. «Системный вход» — вход самой программы на этом
компьютере; у Claude это подписка Claude Code. amemo убирает `ANTHROPIC_API_KEY` и `ANTHROPIC_AUTH_TOKEN` из окружения
каждого запущенного им Claude Code, поэтому ключ, заданный для других программ, не переводит Каталиста с подписки на
оплату по API. Если вход в Claude Code не выполнен, «Войти» открывает `claude /login` в терминале (Windows) или
показывает команду. Ключ API — отдельная учётная запись, её добавляет кнопка «Добавить»: ключ хранится в кристалле,
виден только по последним четырём знакам и не попадает в резервные копии. Записи, которые Каталист сделал сам, — его
память: они видны в области авторства «Каталиста», а переключатель «Каталист записывает свои заметки» запрещает их.

**Команда Каталиста.** Кроме ответов на вопросы, Каталист берёт большие задачи. Введите `/` в поле чата:

| Команда | Что делает |
|---|---|
| `/deep_revision` | проверяет выбранные записи или кристалл на противоречия и пробелы и собирает отчёт |
| `/research` | ищет источники в сети и предлагает новые записи |
| `/literature_review` | делает обзор литературы по теме, с источниками |
| `/team` | настраивает специалистов: роли, модели, стиль, история версий |
| `/ontology` | показывает, что изменит другая схема видов и связей кристалла |

Задачи работают через Claude Code, Codex, ключ Claude API или ключ OpenAI. Порядок подключений и дневной бюджет вы
задаёте в «Настройках → Каталист». Если лимит подписки исчерпан, Каталист спросит, подождать или продолжить на ключе,
и назовёт цену шага. Записи меняются только после вашего решения.

Пропущенный, прерванный или не прочитавший все изменённые заметки проход не сдвигает отметку, и следующий читает весь
интервал заново. Установка и удаление расписания идемпотентны и не меняют переключатели «включено» и «пауза».

## Как это устроено

```mermaid
flowchart LR
    agents["Агенты<br/>MCP · CLI · хуки"] -- предлагают --> check
    people["Люди<br/>веб-UI · CLI"] -- пишут --> check
    check["check.submit<br/>1 схема и шаблоны<br/>2 цитата найдена в файле<br/>3 здравый смысл<br/>4 дубли"]
    check -- одна транзакция --> base[("PostgreSQL + pgvector<br/>атомы · связи · ревизии")]
    check -. файлы-источники по хэшу .-> files[("хранилище OCFL")]
    base --> queue{{"очередь проверки"}}
    queue -- подтвердить или отклонить --> people
    base --> search["рецепты поиска<br/>exact_fact · similar<br/>what_changed · around_entity"]
    search -- короткие карточки, затем записи --> agents
```

Любая запись идёт через `check.submit`. Он проверяет весь пакет и пишет его одной транзакцией:

1. **Схема и шаблоны:** поля, типы, правила связей, единицы UCUM.
2. **Привязка к источнику:** цитата найдена в файле, страница совпадает, числа утверждения есть
   во фрагменте. Работает для PDF, Markdown, xlsx и docx. Страница-скан PDF (картинка без текстового слоя)
   распознаётся Tesseract через PyMuPDF, если OCR поставлен (`amemo ocr install rus eng` или системный
   Tesseract, см. [распознавание сканов](#распознавание-сканов-ocr)). Цитата, сверенная с распознанным текстом,
   получает замечание `info` `quote_ocr` и более мягкий порог нечёткости; без OCR о такой странице
   сказано, что у неё нет текстового слоя.
3. **Здравый смысл:** диапазоны значений, единицы, противоречия с атомами, которые уже есть в кристалле.
4. **Дубли:** по тексту и по вектору.

Ошибка уровня 1 или 2 отклоняет пакет с отчётом. Иначе каждая запись получает статус:

| Статус | Что значит |
|---|---|
| `draft` | Прошёл уровни 1–4 без замечаний; ждёт смысловой проверки (уровень 5) |
| `needs_review` | Есть предупреждение или высокий риск; ждёт человека |
| `auto_verified` | Пройдены все пять уровней, риск низкий |
| `verified` | Человек подтвердил по источнику. Запись самого человека проверена сразу |
| `rejected` | Человек отклонил |
| `deprecated`, `superseded` | Выведен из оборота; хранится для истории |

**Как выглядит атом** (`amem.atom/1`):

```yaml
kind: fact
key: pgvector.hnsw_max_dimensions
label:
  en: pgvector indexes vector with HNSW up to 2,000 dimensions
  ru: "pgvector: индекс HNSW по vector — до 2000 измерений"
summary_plain:
  en: Longer embeddings need halfvec, up to 4,000.
  ru: Длинные векторы индексируются через halfvec, до 4000.
content:
  values:
    - {property: max_indexed_dimensions, amount: 2000, unit: "1"}
sources:
  - path: pgvector/README.md
    selectors: [{type: heading, value: HNSW}]
    quote: vector - up to 2,000 dimensions
    role: primary
```

Статус агент не ставит — его ставят проверка и люди.

**Основные понятия**

| Понятие | Что это |
|---|---|
| **Атом** | Небольшое типизированное утверждение: факт, термин, методика, решение, вопрос, урок, требование или параметр |
| **Сущность** | То, о чём говорят атомы: проект, документ, редакция, организация, человек, место, программа, тема |
| **Объект** | Файл-источник, веб-страница или сообщение. Файлы хранятся один раз по хэшу содержимого |
| **Связь** | Типизированное отношение между записями с правилами для концов. Связи выводят из оборота, а не удаляют |
| **Ревизия** | Одна правка записи: каноническое тело, хэш содержимого, автор и причина |
| **Пакет** | Словарь области с шаблонами и профилями видов. Ядро — тоже пакет |
| **Подборка** | Переносимый набор записей (`amem.bundle/1`), с файлами или без |

**Рецепты поиска.** Пять именованных рецептов возвращают обычный JSON, с которым агенты работают напрямую:

| Рецепт | Отвечает на вопрос |
|---|---|
| `exact_fact` | *Что такое X в точности?* Коды, марки, полнотекст и векторы, слитые через RRF |
| `similar` | *Что ещё похоже на это?* Смысловые соседи текста или записи |
| `what_changed` | *Что изменилось с понедельника?* Ревизии, решения, статусы, переносы и связи |
| `around_entity` | *Что мы знаем вокруг X?* Кратчайшие пути по связям с оценкой по самому слабому звену; останавливается на `limit` (по умолчанию 300, раньше без предела), `total` — узлов без предела |
| `overview` | *Как выглядит весь кристалл?* Хабы по числу связей (`degree`), их соседи и рёбра между ними; фильтр по `project` |

Агенты отмечают атомы, которые им помогли. Отметки со временем затухают и дают небольшой ограниченный
подъём в выдаче. Статус они не меняют и проверку не обходят.

## Дорожная карта

- [x] **Ядро и хранилище:** схема LinkML, ревизии, объекты по хэшу, пакеты домена
- [x] **Поисковый движок:** четыре рецепта, ранжирование RRF, отметки полезности, бэкапы
- [x] **Автопроверка** (уровни 1–4) и **очередь проверки** с арендой пунктов, аудитом и метриками
- [x] **Онтология:** профили видов, карточки на лету, переносимые подборки
- [x] **Библиотека для службы:** папки, списки записей, ссылки по ключу, карточка объекта
- [x] **Служба HTTP:** `amemo serve` по [контракту v1](docs/api/http-v1.openapi.yaml)
- [x] **CLI и сервер MCP:** поиск в три шага, отметки полезности, вырезание `<private>`
- [x] **Память агентов:** хуки Claude Code, Codex CLI, `amemo install`, навыки ядра
- [x] **Запись из веба:** формы по шаблонам, свои виды, загрузка файлов, задачи агентам
- [x] **Веб-UI:** все экраны — на службе и на моках; сквозные проверки против службы
- [ ] **asearch:** поиск по файлам как плагин amemo

## Работа команды

Облачный кристалл живёт на [сервере](docs/team-server.md): участники подключают его в своё amemo и держат
синхронную копию. Положите в репозиторий `.amemo.toml` (`amemo project bind КРИСТАЛЛ`) и закоммитьте: агенты в нём
пишут решения, отклонения, открытые вопросы и заметки в облачный кристалл, а сведения о человеке — в личный.
Отклонение от проекта записывается одной формой (что было, что не прошло, что решили) и, когда его принял человек,
выводит исходную запись из оборота. `amemo news`, `/amemo:news` и короткая сводка в начале сессии показывают, что
решили другие с прошлого прочтения.

## Документация

| | |
|---|---|
| [Справочник библиотеки](docs/library.ru.md) | Модель данных, поиск, автопроверка, очередь, карточки, подборки, папки, бэкапы |
| [HTTP API v1](docs/api/) | Контракт OpenAPI между службой и веб-UI |
| [Манифест](docs/MANIFESTO.ru.md) | Зачем существует amemo и на чём он стоит |
| [Спецификации и планы](docs/superpowers/) | Как решали и строили каждый подпроект |

**Полезно знать**

- У текста два слота, `ru` и `en`; записи нужен хотя бы один, так что кристалл можно вести только по-английски, как
  английский образец. Подписи и фрагменты приходят на запрошенном языке — языке интерфейса (`Accept-Language`),
  `--lang` у CLI, `lang` у инструментов MCP, иначе `AMEMO_LANG` — а если его слот пуст, из другого. Полнотекстовый
  поиск ведёт `ru` русской конфигурацией, `en` — английской; необязательная локальная модель векторов
  многоязычная.
- Векторы локальные и необязательные: `pip install -e ".[embed]"` добавляет fastembed, а `amemo embed enable`
  скачивает модель только с разрешения человека ([Смысловой поиск](#смысловой-поиск)).
  `AMEMO_BACKEND=none` выключает смысловой канал, лексический поиск продолжает работать.
- Бэкапу нужен клиент PostgreSQL 18 (`pg_dump`, `pg_restore`, `psql`) в `PATH`, в папке `AMEMO_PG_BIN` или в `pg_bin` из `amemo.toml`.

## Разработка

```bash
python3 -m venv .venv
.venv/bin/pip install -e ".[dev]"

# тестовая база: PostgreSQL 18 (порт 5433)
docker compose --profile test up -d --wait db-test

# запуск тестов (тестам бэкапа нужен клиент PostgreSQL 18)
.venv/bin/pytest -q
```

Другие порты или серверы задаются так: `AMEMO_TEST_DSNS="postgresql://…/test,postgresql://…/test"`.
Нет тестовой базы или клиента — это падение теста, а не пропуск. Если окружение выставляет `PYTHONPATH`
от других инструментов (например, ROS), он ломает автозагрузку плагинов pytest — тогда запускайте
`env -u PYTHONPATH .venv/bin/pytest -q`.

После правки `amemo/schema/amemo_v1.yaml` перегенерируйте модели:

```bash
.venv/bin/python tools/gen_schema.py          # пишет amemo/model_v1.py и JSON Schema
.venv/bin/python tools/gen_schema.py --check  # проверка в CI: сгенерированное актуально
```

Пакеты в поставке (`amemo/packs/`): правка `pack.yaml`, `vocab/` или `templates/` пакета требует новой `version` в его
`pack.yaml` — иначе каждая установленная база откажется загружать пакет, и обновление откатится. Тексты навыков
(`skills/`) новой версии не требуют. Подробнее — [`amemo/packs/README.md`](amemo/packs/README.md); CI сверяет это с
последним выпуском.
Перед push — проверка на приватное: `git config core.hooksPath tools/hooks`; список образцов хук читает из `~/.config/amemo/private-patterns.txt` (вне репозитория).

Сообщения коммитов — по [Conventional Commits](https://www.conventionalcommits.org/) и на английском:
`type(scope): subject`, не длиннее 100 знаков, например `fix(service): reject NUL in parameters`. Тот же
`core.hooksPath` включает хук `commit-msg`, который проверяет это при коммите;
`python3 tools/check_commits.py --revs origin/main..HEAD` проверяет диапазон вручную.


Веб-UI лежит в [`web/`](web/) (React 19, HeroUI v3, TanStack). Там же — `npm run lint`, `npm test`
и `npm run e2e`.

## Участие

amemo делается открыто. Вопросы и обсуждения приветствуются. Перед большой правкой откройте, пожалуйста,
issue, чтобы договориться о подходе. Каждый pull request проходит workflow `ci` (тесты на PostgreSQL 18)
и workflow `commits` (Conventional Commits на английском), а правки в `web/` — ещё и workflow `web`.

## На чём построен

[PostgreSQL](https://www.postgresql.org/) ·
[pgvector](https://github.com/pgvector/pgvector) ·
[LinkML](https://linkml.io/) ·
[OCFL](https://ocfl.io/) ·
[PyMuPDF](https://pymupdf.readthedocs.io/) ·
[fastembed](https://github.com/qdrant/fastembed) ·
[React](https://react.dev/) ·
[HeroUI](https://www.heroui.com/) ·
[force-graph](https://github.com/vasturiano/force-graph)

## Лицензия

GNU Affero General Public License v3.0 (AGPL-3.0-only), см. [LICENSE.txt](LICENSE.txt) и [NOTICE.txt](NOTICE.txt).
© 2026 empty-complete.

amemo можно свободно использовать, изучать, менять и распространять. Кто распространяет изменённую версию или
запускает её как сервис для других людей по сети, обязан открыть полный исходный код на тех же условиях.

Пакеты домена в `amemo/packs` (словари и шаблоны) — это данные, они остаются под лицензией MIT и годятся для
повторного использования где угодно.

Коммерческая лицензия без условий AGPL (например, для закрытого облачного сервиса) — по договорённости с автором:
откройте issue на GitHub. Версии, выпущенные до перехода на AGPL, остаются доступны под MIT.

<p align="center"><sub>amemo — инструмент для того, чтобы хорошо помнить.</sub></p>
