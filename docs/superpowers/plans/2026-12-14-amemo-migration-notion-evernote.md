# amemo · Notion and Evernote as migration sources — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** two new sources for `amemo migrate` — a Notion «Markdown & CSV» export and Evernote `.enex` notebooks —
behind the interface of the Obsidian source, with the same preview, writer, background runs, HTTP API, CLI and
settings flow.

**Spec:** `docs/superpowers/specs/2026-12-14-amemo-migration-notion-evernote-design.md`.

**Architecture:** a source reads its export into `migrate.Source` (notes `Note`, attachments, dangling links,
not-carried counts). `amemo/migrate/notion.py` walks the unpacked export (part zips unpacked by `migrate.unpack_parts`
into a work folder); `amemo/migrate/evernote.py` streams `.enex` with `pyexpat` (entity declarations refused),
decodes resources into the work folder by MD5 and converts ENML with `amemo/migrate/enml.py` (stdlib
`html.parser`). The writer is unchanged except `Note.origin` (`import_url`, `import_author` in provenance).
`api._migration_source` picks the source by `source`, the work folder is the upload folder, a service-owned upload for
a folder path, or a temporary folder in the CLI.

**Tech stack:** Python 3.12 stdlib (`xml.parsers.expat`, `html.parser`, `zipfile`, `base64`), starlette service,
argparse CLI, React + HeroUI + react-aria-components, MSW, Vitest, Playwright (`web/tools/ui-review.mjs`).

**Rules of this repository:** tests are not run locally — every task ends with commit, `git push` and
`gh pr checks --watch`. Commit messages are Conventional Commits in English, written with `git commit -F`. Code
comments and docstrings in Russian; CLI and error text in English.

## Files

| File | Responsibility |
|------|----------------|
| `amemo/migrate/__init__.py` | `Note.origin`, `unpack_parts` (part zips → one folder, shared limits) |
| `amemo/migrate/writer.py` | `payload` puts `Note.origin` into provenance |
| `amemo/schema/amemo_v1.yaml` (+ generated `model_v1.py`, `amemo_v1.schema.json`) | `Provenance.import_url`, `import_author` |
| `amemo/migrate/enml.py` | ENML → Markdown |
| `amemo/migrate/evernote.py` | `.enex` → `Source` |
| `amemo/migrate/notion.py` | Notion export → `Source` |
| `amemo/api.py` | sources by kind, work folders, `.enex` uploads, CLI paths |
| `amemo/service/http-v1.openapi.yaml`, `docs/api/http-v1.openapi.yaml` | `source` enum, `upload_id` string or list |
| `amemo/cli/commands/migrate.py` | `amemo migrate notion`, `amemo migrate evernote` |
| `web/src/features/crystals/MigrationFlow.tsx`, `migration.css`, `web/src/api/queries/migrations.ts`, i18n, mocks | the app choice at the first step |
| `web/tools/ui-review.mjs` | scene `36-crystal-migration-sources` |
| `tests/fixtures/notion-export/`, `tests/fixtures/evernote/` | hand-built exports |

---
### Task 1: Shared pieces — origin in provenance, part zips

**Files:**
- Modify: `amemo/migrate/__init__.py`
- Modify: `amemo/migrate/writer.py`
- Modify: `amemo/schema/amemo_v1.yaml`
- Test: `tests/test_migrate_parts.py`
- Generated / fixture: `amemo/model_v1.py`
- Generated / fixture: `amemo/schema/amemo_v1.schema.json`

- [ ] **Step 1: Write the failing test**

Create `tests/test_migrate_parts.py`:

````python
"""Общее для новых источников (спецификация 2026-12-14-amemo-migration-notion-evernote-design): части выгрузки
распаковываются с проверками архива и общими пределами (migrate.unpack_parts), дополнительные поля происхождения
источника (Note.origin) попадают в provenance записи и проходят схему."""
import zipfile

import pytest

from amemo import bundle, model_v1
from amemo.migrate import MigrationError, Note, unpack_parts, writer


def test_parts_merge_into_one_folder(tmp_path):
    for n, name in ((1, "Страница.md"), (2, "Папка/Файл.txt")):
        with zipfile.ZipFile(tmp_path / f"Export-Part-{n}.zip", "w") as z:
            z.writestr(name, f"часть {n}")
    unpack_parts([tmp_path / "Export-Part-1.zip", tmp_path / "Export-Part-2.zip"], tmp_path / "out")
    assert sorted(p.relative_to(tmp_path / "out").as_posix() for p in (tmp_path / "out").rglob("*") if p.is_file()) \
        == ["Папка/Файл.txt", "Страница.md"]


def test_a_harmful_part_is_refused(tmp_path, monkeypatch):
    bad = tmp_path / "Export-Part-1.zip"
    with zipfile.ZipFile(bad, "w") as z:
        z.writestr("../вне.md", "# Вне\n")
    with pytest.raises(MigrationError, match="not allowed"):
        unpack_parts([bad], tmp_path / "out")
    assert not (tmp_path / "вне.md").exists() and not (tmp_path / "out").exists()
    big = tmp_path / "Export-Part-2.zip"
    with zipfile.ZipFile(big, "w") as z:
        z.writestr("a.md", "# A\n" * 20)                    # 80 байт: одна часть в пределе, две вместе — нет
    monkeypatch.setattr(bundle, "MAX_UNPACKED", 100)
    unpack_parts([big], tmp_path / "out1")
    with pytest.raises(MigrationError) as e:
        unpack_parts([big, big], tmp_path / "out2")
    assert e.value.code == "too_large" and not (tmp_path / "out2").exists()


def test_origin_fields_go_into_the_provenance():
    digest = "sha256:" + "0" * 64
    note = Note(path="Блокнот/- A", title="A", body="текст", hash=digest,
                origin={"import_url": "https://example.org/a", "import_author": "Анна"})
    provenance = writer.payload(note, "evernote")["provenance"]
    assert provenance == {"import_url": "https://example.org/a", "import_author": "Анна", "import_source": "evernote",
                          "import_path": "Блокнот/- A", "import_hash": digest}
    model_v1.Provenance.model_validate(provenance)
    assert "import_url" not in writer.payload(Note(path="b", title="B", body="", hash=digest), "obsidian")["provenance"]
````

- [ ] **Step 2: See it fail in CI** — push the test alone only if you want the red run; otherwise go on (tests are not run locally).

- [ ] **Step 3: Implement**

Change `amemo/migrate/__init__.py`:

````diff
diff --git a/amemo/migrate/__init__.py b/amemo/migrate/__init__.py
index 6ae1a85..50507f8 100644
--- a/amemo/migrate/__init__.py
+++ b/amemo/migrate/__init__.py
@@ -1,7 +1,7 @@
 """Перенос заметок из других программ (спецификация 2026-12-13-amemo-migration-obsidian-design).
 
-Чтение источника отделено от записи в amemo. Источник (amemo/migrate/obsidian.py; позже Notion, Evernote) читает
-свою папку и отдаёт Source — заметки Note в одном виде, вложения Attachment, ссылки в никуда, то, что не переносится,
+Чтение источника отделено от записи в amemo. Источник (amemo/migrate/obsidian.py, notion.py, evernote.py —
+спецификация 2026-12-14-amemo-migration-notion-evernote-design) читает свою выгрузку и отдаёт Source — заметки Note в одном виде, вложения Attachment, ссылки в никуда, то, что не переносится,
 и предупреждения. Запись (amemo/migrate/writer.py) одна для всех источников: просмотр без записи в базу, новый
 кристалл, атомы, связи, файлы, отчёт. Фоновые запуски службы — amemo/migrate/runs.py.
 
@@ -10,12 +10,17 @@
 с точкой) пропускаются, а число файлов и их общий размер ограничены теми же пределами, что распаковка архива
 (bundle.MAX_MEMBERS, bundle.MAX_UNPACKED). Файл читается с O_NOFOLLOW: подменённый ссылкой после обхода не
 прочитается.
+
+Notion и Evernote пишут на диск рабочую папку work (её даёт вызывающий: папка загрузки, служебная загрузка или
+временная папка CLI): части выгрузки Notion (unpack_parts) и ресурсы Evernote. Пользовательскую папку источники не
+меняют.
 """
 from __future__ import annotations
 
 import hashlib
 import os
 import stat
+import zipfile
 from dataclasses import dataclass, field
 from pathlib import Path, PurePosixPath
 
@@ -68,13 +73,14 @@ class Note:
     kind: str | None = None                 # вид атома из шапки (kind), иначе note
     summary: str | None = None              # «простыми словами» из шапки (summary, description)
     amemo_id: str | None = None             # заметка, выгруженная из amemo: та же запись
+    origin: dict[str, str] = field(default_factory=dict)    # ещё поля происхождения: import_url, import_author
 
 
 @dataclass
 class Source:
     """Что источник отдал записи: заметки, вложения, ссылки в никуда (путь заметки, как записана), неиспользуемые
     вложения, то, что не переносится (вид → число файлов или вхождений), предупреждения и предлагаемое имя кристалла."""
-    kind: str                               # obsidian
+    kind: str                               # obsidian, notion, evernote
     name: str
     notes: list[Note] = field(default_factory=list)
     attachments: list[Attachment] = field(default_factory=list)
@@ -170,3 +176,41 @@ def unpacked_root(root: Path) -> tuple[Path, str | None]:
 def posix_parent(path: str) -> str | None:
     parent = PurePosixPath(path).parent.as_posix()
     return None if parent == "." else parent
+
+
+def unpack_parts(zips: list[Path], dest: Path) -> None:
+    """Архивы-части одной выгрузки (Notion по частям: Export-…-Part-N.zip) → одна папка dest, деревья частей
+    сливаются. Каждая часть проверяется, как архив подборки (bundle._check_zip: имена без «..» и абсолютных путей,
+    без символических ссылок, сжатие не больше MAX_RATIO), а пределы bundle.MAX_MEMBERS и bundle.MAX_UNPACKED — на
+    все части вместе, до записи первого байта. Архивы внутри частей не раскрываются. Отказ — MigrationError."""
+    opened: list[zipfile.ZipFile] = []
+    try:
+        members = total = 0
+        for path in zips:
+            try:
+                z = zipfile.ZipFile(path)
+            except (OSError, zipfile.BadZipFile) as e:
+                raise MigrationError(f"{Path(path).name}: not readable as zip: {e}") from None
+            opened.append(z)
+            infos = z.infolist()
+            try:
+                bundle._check_zip(Path(path), infos)
+            except bundle.BundleError as e:
+                raise MigrationError(str(e), code="too_large" if "limit" in str(e) else "invalid") from None
+            members += len(infos)
+            total += sum(i.file_size for i in infos)
+            if members > bundle.MAX_MEMBERS:
+                raise MigrationError(f"the parts have more than {bundle.MAX_MEMBERS} files — over the limit",
+                                     code="too_large")
+            if total > bundle.MAX_UNPACKED:
+                raise MigrationError(f"the parts are over the limit of {bundle.MAX_UNPACKED} bytes unpacked",
+                                     code="too_large")
+        Path(dest).mkdir(parents=True, exist_ok=True)
+        for z in opened:
+            try:
+                z.extractall(dest)
+            except (OSError, zipfile.BadZipFile) as e:
+                raise MigrationError(f"{z.filename}: not readable as zip: {e}") from None
+    finally:
+        for z in opened:
+            z.close()
````

- [ ] **Step 4: Implement**

Change `amemo/migrate/writer.py`:

````diff
diff --git a/amemo/migrate/writer.py b/amemo/migrate/writer.py
index cda1727..f241733 100644
--- a/amemo/migrate/writer.py
+++ b/amemo/migrate/writer.py
@@ -20,7 +20,8 @@ write(conn, store, docs, source, crystal=…, agent=…) — перенос в 
 не трогаются и перечисляются в отчёте (missing). Так же продолжается прерванный перенос: записанное пропускается.
 
 В каждой записи — provenance: import_source, import_path, import_hash (sha256 исходного текста), import_created и
-import_updated (даты источника, если есть). Системные даты amemo не подделываются. Язык слотов названия и текста —
+import_updated (даты источника, если есть), и что источник добавил сам (Note.origin: import_url, import_author у
+Evernote). Системные даты amemo не подделываются. Язык слотов названия и текста —
 ru, если в названии или тексте есть кириллица, иначе en."""
 from __future__ import annotations
 
@@ -68,7 +69,7 @@ def payload(note: Note, kind: str, attachments: list[dict] | None = None) -> dic
         out["aliases"] = list(note.aliases)
     if attachments:
         out["attachments"] = attachments
-    provenance = {"import_source": kind, "import_path": note.path, "import_hash": note.hash,
+    provenance = {**note.origin, "import_source": kind, "import_path": note.path, "import_hash": note.hash,
                   "import_created": note.created, "import_updated": note.updated}
     out["provenance"] = {k: v for k, v in provenance.items() if v is not None}
     return out
````

- [ ] **Step 5: Implement**

Change `amemo/schema/amemo_v1.yaml`:

````diff
diff --git a/amemo/schema/amemo_v1.yaml b/amemo/schema/amemo_v1.yaml
index 4449cb6..907a5c0 100644
--- a/amemo/schema/amemo_v1.yaml
+++ b/amemo/schema/amemo_v1.yaml
@@ -638,7 +638,7 @@ classes:
         pattern: '^(person|model):[a-z0-9_.-]+$'
       import_source:
         description: >-
-          Программа, из которой заметка перенесена (amemo.migrate): obsidian. Пишет только перенос; автор записи —
+          Программа, из которой заметка перенесена (amemo.migrate): obsidian, notion, evernote. Пишет только перенос; автор записи —
           тот, кто переносит.
         pattern: '^[a-z][a-z0-9_]*$'
       import_path:
@@ -650,6 +650,10 @@ classes:
         description: Дата создания заметки в источнике, как она там записана; системные даты amemo не подделываются.
       import_updated:
         description: Дата изменения заметки в источнике, как она там записана.
+      import_url:
+        description: Адрес, откуда заметка была сохранена в источнике (Evernote source-url).
+      import_author:
+        description: Автор заметки, как он записан в источнике (Evernote author).
 
   AtomPayload:
     description: >-
````

- [ ] **Step 6: Generate**

Regenerate the model after the YAML change: `uv pip install --python .venv/bin/python -e '.[dev]'` once, then `.venv/bin/python tools/gen_schema.py` (writes `amemo/model_v1.py` and `amemo/schema/amemo_v1.schema.json`).

- [ ] **Step 7: Lint**

Run: `.venv/bin/ruff check amemo tests` and, for web files, `cd web && npx biome check src tools && npx tsc --noEmit -p .`
Expected: no errors.

- [ ] **Commit**

```bash
git add 'amemo/migrate/__init__.py' 'amemo/migrate/writer.py' 'amemo/schema/amemo_v1.yaml' 'tests/test_migrate_parts.py' 'amemo/model_v1.py' 'amemo/schema/amemo_v1.schema.json'
printf '%s\n\n%s\n' 'feat(migrate): origin fields in provenance and unpacking export parts' 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>' > /tmp/msg
git commit -F /tmp/msg
```

- [ ] **Push and watch CI**

Run (tests run only in GitHub Actions):

```bash
git push
gh pr checks --watch
```

Expected: all checks green. If checks hang without starting, close and reopen the draft PR.

### Task 2: ENML → Markdown

**Files:**
- Create: `amemo/migrate/enml.py`
- Test: `tests/test_migrate_enml.py`

- [ ] **Step 1: Write the failing test**

Create `tests/test_migrate_enml.py`:

````python
"""ENML → Markdown (amemo/migrate/enml.py, спецификация 2026-12-14-amemo-migration-notion-evernote-design): заголовки,
абзацы, выделение, списки с вложением, флажки, таблицы, код и блоки кода Evernote, цитаты, ссылки, вложения через
media, зашифрованный текст не переносится и считается; кривая разметка и сущности HTML не роняют разбор."""
from amemo.migrate import enml

DOC = ('<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd">'
       "<en-note>{}</en-note>")


def md(body: str, **hooks) -> str:
    return enml.to_markdown(DOC.format(body), enml.Hooks(**hooks))


def test_headings_paragraphs_and_emphasis():
    assert md("<h1>Снег</h1><div>Расчёт по <b>СП 20</b>, <i>кровля</i>&nbsp;и <s>старое</s>.</div>") == \
        "# Снег\n\nРасчёт по **СП 20**, *кровля* и ~~старое~~."
    assert md("<h3> Раздел </h3><p>a<br/>b</p>") == "### Раздел\n\na\nb"
    assert md("<div><b> жирный </b>текст</div>") == "**жирный** текст"


def test_lists_nested_and_ordered():
    assert md("<ul><li>один</li><li>два<ul><li>два-а</li></ul></li></ul>") == "- один\n- два\n    - два-а"
    assert md("<ol><li>первый</li><li>второй</li></ol>") == "1. первый\n2. второй"
    # Evernote кладёт вложенный список прямо в список
    assert md("<ul><li>a</li><ul><li>b</li></ul></ul>") == "- a\n    - b"


def test_todos_become_task_items():
    assert md('<div><en-todo checked="true"/>молоко</div><div><en-todo/>хлеб</div>') == "- [x] молоко\n\n- [ ] хлеб"
    assert md('<div><en-todo checked="true"/>a<br/><en-todo checked="false"/>b</div>') == "- [x] a\n- [ ] b"
    assert md('<ul><li><en-todo/>в списке</li></ul>') == "- [ ] в списке"


def test_tables_code_quotes_and_rules():
    table = md("<table><tr><td>Участок</td><td>A|B</td></tr><tr><td>1</td></tr></table>")
    assert table == "| Участок | A\\|B |\n| --- | --- |\n| 1 |  |"
    assert md("<pre>x = 1\n  y = 2</pre>") == "```\nx = 1\n  y = 2\n```"
    assert md('<div style="-en-codeblock: true;"><div>a()</div><div>  b()</div></div>') == "```\na()\n  b()\n```"
    assert md("<div>вызов <code>f(x)</code></div>") == "вызов `f(x)`"
    assert md("<blockquote>цитата</blockquote><hr/><div>конец</div>") == "> цитата\n\n---\n\nконец"


def test_links_images_media_and_encrypted_text():
    assert md('<a href="https://x.org">сайт</a> и <a href="https://y.org">https://y.org</a>') == \
        "[сайт](https://x.org) и <https://y.org>"
    assert md('<img src="https://x.org/a.png" alt="a"/><img src="data:image/png;base64,AAAA" alt="b"/>') == \
        "![a](https://x.org/a.png)b"
    seen = []
    assert md('<en-media type="image/png" hash="abc"/>', media=lambda a: seen.append(a["hash"]) or "![x](x.png)") \
        == "![x](x.png)"
    assert seen == ["abc"]
    counts: dict = {}
    assert md('<en-crypt hint="h" cipher="AES">QUJD</en-crypt>', counts=counts) == enml.ENCRYPTED
    assert counts == {"encrypted": 1}
    assert md('<a href="evernote:///view/1/s1/g/g/">Заметка</a>', link=lambda href, text: f"[[{text}]]") == \
        "[[Заметка]]"


def test_broken_markup_and_deep_nesting_do_not_break_it():
    assert md("<div>не закрыт <b>жирный</div><div>дальше</div>") == "не закрыт **жирный**\n\nдальше"
    deep = "<div>" * 500 + "дно" + "</div>" * 500
    assert md(deep) == "дно"
    assert md("<script>alert(1)</script><div>текст &amp; &lt;тег&gt;</div>") == "текст & <тег>"
````

- [ ] **Step 2: See it fail in CI** — push the test alone only if you want the red run; otherwise go on (tests are not run locally).

- [ ] **Step 3: Implement**

Create `amemo/migrate/enml.py`:

````python
"""ENML (текст заметки Evernote) → Markdown (спецификация 2026-12-14-amemo-migration-notion-evernote-design).

Своё маленькое преобразование: среди зависимостей amemo нет конвертера HTML → Markdown. ENML разбирается
html.parser стандартной библиотеки: он не читает DTD и не раскрывает объявленных сущностей (только именованные
сущности HTML — &nbsp;, &amp;), а кривую разметку принимает, как браузер. Глубина вложения ограничена MAX_DEPTH:
глубже элементы ложатся в последний допустимый уровень.

Переводятся: заголовки h1–h6, p и div (абзацы), br, списки ul/ol (вложенные — отступом), li, b/strong, i/em,
s/del/strike, code, pre и блоки кода Evernote (div со стилем -en-codeblock), blockquote, hr, a, img с внешним
адресом, таблицы (первая строка — шапка, «|» в ячейке экранируется), en-todo (- [ ] / - [x]), en-media (через
media), en-crypt (не переносится: пометка в тексте и счёт encrypted). Остальные элементы (span, font, u, sup…) дают
свой текст."""
from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass, field
from html.parser import HTMLParser

MAX_DEPTH = 100
ENCRYPTED = "[зашифрованный фрагмент не перенесён]"
VOID = frozenset({"br", "hr", "img", "en-media", "en-todo", "meta", "input", "col", "area", "wbr"})
BLOCK = frozenset({"p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "table", "pre", "blockquote",
                   "hr", "en-note", "body", "html", "section", "article", "header", "footer", "center", "dl", "dt",
                   "dd", "address"})
_TODO = re.compile(r"\x00T([01])\x00")
_TODO_LINE = re.compile(r"^(\s*)(?:(?:[-*+]|\d+\.) )?\x00T([01])\x00 ?", re.M)


@dataclass
class _El:
    tag: str
    attrs: dict[str, str]
    children: list = field(default_factory=list)


class _Tree(HTMLParser):
    """Дерево элементов ENML; незакрытые закрываются по ближайшему открытому того же имени."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = _El("root", {})
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        el = _El(tag, {k: (v or "") for k, v in attrs})
        self.stack[-1].children.append(el)
        if tag not in VOID and len(self.stack) < MAX_DEPTH:
            self.stack.append(el)

    def handle_startendtag(self, tag, attrs):
        self.stack[-1].children.append(_El(tag, {k: (v or "") for k, v in attrs}))

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        self.stack[-1].children.append(data)


@dataclass
class Hooks:
    """Что решает вызывающий: media(атрибуты en-media) → Markdown вложения; link(href, текст) → Markdown ссылки;
    counts — счёт непереносимого (encrypted)."""
    media: Callable[[dict], str] = lambda attrs: ""
    link: Callable[[str, str], str] = lambda href, text: _plain_link(href, text)
    counts: dict[str, int] = field(default_factory=dict)


def _plain_link(href: str, text: str) -> str:
    if not href:
        return text
    if not text or text == href:
        return f"<{href}>" if re.match(r"^[a-z][a-z0-9+.-]*:", href, re.I) else href
    return f"[{text}]({href})"


def _wrap(mark: str, text: str) -> str:
    """**текст** с пробелами по краям снаружи: «** a **» Markdown не понимает."""
    core = text.strip()
    if not core:
        return text
    lead = text[:len(text) - len(text.lstrip())]
    tail = text[len(text.rstrip()):]
    return f"{lead}{mark}{core}{mark}{tail}"


def _clean(text: str) -> str:
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n (?=\S)", "\n", text)        # пробел от сжатия пробелов после br; отступы списков — по 4
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _raw(node) -> str:
    """Текст как есть (для кода): br и строки-div — переводы строк."""
    if isinstance(node, str):
        return node
    if node.tag == "br":
        return "\n"
    inner = "".join(_raw(c) for c in node.children)
    return inner + "\n" if node.tag in ("div", "p") and inner and not inner.endswith("\n") else inner


def _codeblock(node: _El) -> bool:
    return node.tag == "div" and "-en-codeblock" in node.attrs.get("style", "").replace(" ", "")


def _inline(children: list, hooks: Hooks) -> str:
    out = []
    for c in children:
        out.append(re.sub(r"\s+", " ", c.replace("\xa0", " ")) if isinstance(c, str) else _element(c, hooks))
    return "".join(out)


def _element(n: _El, hooks: Hooks) -> str:
    t = n.tag
    if t in ("b", "strong"):
        return _wrap("**", _inline(n.children, hooks))
    if t in ("i", "em"):
        return _wrap("*", _inline(n.children, hooks))
    if t in ("s", "del", "strike"):
        return _wrap("~~", _inline(n.children, hooks))
    if t == "code":
        text = _raw(n).replace("\n", " ")
        fence = "``" if "`" in text else "`"
        return f"{fence}{text}{fence}" if text.strip() else text
    if t == "br":
        return "\n"
    if t == "a":
        return hooks.link(n.attrs.get("href", "").strip(), _inline(n.children, hooks).strip())
    if t == "img":
        src, alt = n.attrs.get("src", "").strip(), n.attrs.get("alt", "").strip()
        return f"![{alt}]({src})" if re.match(r"^https?://", src, re.I) else alt
    if t == "en-media":
        return hooks.media(n.attrs)
    if t == "en-todo":
        return "\x00T1\x00" if n.attrs.get("checked", "").strip().lower() == "true" else "\x00T0\x00"
    if t == "en-crypt":
        hooks.counts["encrypted"] = hooks.counts.get("encrypted", 0) + 1
        return ENCRYPTED
    if t in ("script", "style", "head", "title"):
        return ""
    if t in BLOCK:
        return "\n\n" + _block(n, hooks) + "\n\n"
    return _inline(n.children, hooks)


def _list(n: _El, hooks: Hooks, depth: int) -> str:
    lines: list[str] = []
    number = 1
    for c in n.children:
        if isinstance(c, str):
            if c.strip():
                lines.append("    " * depth + "- " + c.strip())
            continue
        if c.tag in ("ul", "ol"):                 # Evernote кладёт вложенный список прямо в список
            lines.append(_list(c, hooks, depth + 1))
            continue
        parts, subs = [], []
        for x in (c.children if c.tag == "li" else [c]):
            if not isinstance(x, str) and x.tag in ("ul", "ol"):
                subs.append(_list(x, hooks, depth + 1))
            else:
                parts.append(x)
        text = re.sub(r"\s*\n\s*", " ", _clean(_inline(parts, hooks)))
        marker = f"{number}." if n.tag == "ol" else "-"
        number += 1
        lines.append("    " * depth + f"{marker} {text}".rstrip())
        lines += subs
    return "\n".join(x for x in lines if x.strip())


def _cell(n: _El, hooks: Hooks) -> str:
    return re.sub(r"\s*\n\s*", " ", _clean(_inline(n.children, hooks))).replace("|", "\\|")


def _rows(n: _El) -> list[_El]:
    out = []
    for c in n.children:
        if isinstance(c, str):
            continue
        if c.tag == "tr":
            out.append(c)
        elif c.tag in ("thead", "tbody", "tfoot"):
            out += _rows(c)
    return out


def _table(n: _El, hooks: Hooks) -> str:
    rows = [[_cell(c, hooks) for c in r.children if not isinstance(c, str) and c.tag in ("td", "th")]
            for r in _rows(n)]
    rows = [r for r in rows if r]
    if not rows:
        return ""
    width = max(len(r) for r in rows)
    rows = [r + [""] * (width - len(r)) for r in rows]
    lines = ["| " + " | ".join(rows[0]) + " |", "|" + " --- |" * width]
    lines += ["| " + " | ".join(r) + " |" for r in rows[1:]]
    return "\n".join(lines)


def _block(n: _El, hooks: Hooks) -> str:
    t = n.tag
    if t in ("h1", "h2", "h3", "h4", "h5", "h6"):
        text = re.sub(r"\s*\n\s*", " ", _clean(_inline(n.children, hooks)))
        return "#" * int(t[1]) + " " + text if text else ""
    if t == "pre" or _codeblock(n):
        code = _raw(n).strip("\n")
        return f"```\n{code}\n```" if code.strip() else ""
    if t in ("ul", "ol"):
        return _list(n, hooks, 0)
    if t == "li":
        return "- " + re.sub(r"\s*\n\s*", " ", _clean(_inline(n.children, hooks)))
    if t == "blockquote":
        inner = _clean(_inline(n.children, hooks))
        return "\n".join("> " + line if line else ">" for line in inner.split("\n"))
    if t == "hr":
        return "---"
    if t == "table":
        return _table(n, hooks)
    return _clean(_inline(n.children, hooks))


def to_markdown(enml: str, hooks: Hooks | None = None) -> str:
    """Документ ENML (с <?xml?> и DOCTYPE или без) → текст Markdown."""
    hooks = hooks or Hooks()
    tree = _Tree()
    tree.feed(enml)
    tree.close()
    text = _clean(_inline(tree.root.children, hooks))
    # флажок в начале строки — пункт списка задач, в середине строки — просто [ ] / [x]
    text = _TODO_LINE.sub(lambda m: f"{m.group(1)}- [{'x' if m.group(2) == '1' else ' '}] ", text)
    return _TODO.sub(lambda m: f"[{'x' if m.group(1) == '1' else ' '}] ", text).strip()
````

- [ ] **Step 4: Lint**

Run: `.venv/bin/ruff check amemo tests` and, for web files, `cd web && npx biome check src tools && npx tsc --noEmit -p .`
Expected: no errors.

- [ ] **Commit**

```bash
git add 'amemo/migrate/enml.py' 'tests/test_migrate_enml.py'
printf '%s\n\n%s\n' 'feat(migrate): convert ENML to Markdown' 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>' > /tmp/msg
git commit -F /tmp/msg
```

- [ ] **Push and watch CI**

Run (tests run only in GitHub Actions):

```bash
git push
gh pr checks --watch
```

Expected: all checks green. If checks hang without starting, close and reopen the draft PR.

### Task 3: Evernote source

**Files:**
- Create: `amemo/migrate/evernote.py`
- Test: `tests/test_migrate_evernote.py`
- Generated / fixture: `tests/fixtures/evernote`

- [ ] **Step 1: Write the failing test**

Create `tests/test_migrate_evernote.py`:

````python
"""Источник Evernote (amemo/migrate/evernote.py) без базы: образец tests/fixtures/evernote — два блокнота .enex;
ресурс по MD5, ресурс без ссылки, ресурс, которого нет, зашифрованный текст, флажки, таблица, ссылка, которая
находится по названию, и две, которые не находятся (нет такой заметки; название у двух заметок), напоминание, две
заметки с одним временем создания и названием. Недоверенный XML: объявления сущностей и внешние сущности
отвергаются, ресурс сверх предела не читается."""
import hashlib
import shutil
from pathlib import Path

import pytest

from amemo import bundle
from amemo.migrate import MigrationError, evernote

FIXTURE = Path(__file__).parent / "fixtures" / "evernote"
WORK = "Рабочий блокнот"
SNOW = f"{WORK}/20240115T093000Z Снеговая нагрузка"


@pytest.fixture
def books(tmp_path) -> Path:
    return Path(shutil.copytree(FIXTURE, tmp_path / "Выгрузка"))


def notes(source) -> dict:
    return {n.path: n for n in source.notes}


def test_the_sample_export_is_read_whole(books, tmp_path):
    source = evernote.read([books], tmp_path / "work")
    assert source.kind == "evernote" and source.name == "Evernote"
    assert sorted(notes(source)) == [
        "Личное/- Ветровая нагрузка", "Личное/20231201T190000Z Список покупок", SNOW,
        f"{WORK}/20240116T080000Z Ветровая нагрузка", f"{WORK}/20240117T100000Z Без названия",
        f"{WORK}/20240117T100000Z Без названия (2)"]
    assert source.unsupported == {"encrypted": 1, "reminder": 1, "missing_media": 1}
    assert source.dangling == [
        (SNOW, "[Ветровая нагрузка](evernote:///view/123/s1/bbbb-2222/bbbb-2222/)"),
        (SNOW, "[Старая заметка](evernote:///view/123/s1/cccc-3333/cccc-3333/)")]
    assert [a.path for a in source.attachments] == [f"{SNOW}/схема.png", f"{SNOW}/отчёт.pdf", f"{SNOW}/черновик.txt"]
    assert source.unused == [f"{SNOW}/черновик.txt"]
    assert len(source.warnings) == 1 and "same created time and title" in source.warnings[0]


def test_one_notebook_names_the_crystal_and_is_the_top_folder(books, tmp_path):
    source = evernote.read([books / "Личное.enex"], tmp_path / "work")
    assert source.name == "Личное"
    assert {n.folder for n in source.notes} == {"Личное"}


def test_titles_tags_dates_and_provenance(books, tmp_path):
    found = notes(evernote.read([books], tmp_path / "work"))
    snow = found[SNOW]
    assert (snow.title, snow.tags, snow.folder) == ("Снеговая нагрузка", ["снег", "расчёт"], WORK)
    assert (snow.created, snow.updated) == ("2024-01-15T09:30:00Z", "2024-03-01T12:00:00Z")
    assert snow.origin == {"import_url": "https://example.org/sp20", "import_author": "Анна Петрова"}
    assert snow.hash.startswith("sha256:")
    undated = found["Личное/- Ветровая нагрузка"]
    assert (undated.created, undated.updated, undated.origin) == (None, None, {})


def test_enml_becomes_markdown_with_attachments_by_md5(books, tmp_path):
    source = evernote.read([books], tmp_path / "work")
    body = notes(source)[SNOW].body
    assert body.startswith("# Снеговая нагрузка\n\nРасчёт по **СП 20.13330** для *кровли* корпуса А.")
    assert "- [x] Собрать нагрузки\n- [ ] Проверить мешки" in body
    assert "- район III\n- уклон 5°\n    - без снегозадержания" in body
    assert "| **Участок** | Нагрузка, кПа |\n| --- | --- |\n| А | 1,5 |\n| Б | 2,1 |" in body
    assert "![схема.png](<схема.png>)" in body and "[отчёт.pdf](<отчёт.pdf>)" in body
    assert "```\nq = mu * s0\nq = 1.5\n```" in body
    png = next(a for a in source.attachments if a.path.endswith("схема.png"))
    assert png.file.name == hashlib.md5(png.file.read_bytes()).hexdigest()
    assert png.file.read_bytes() == (Path(__file__).parent / "fixtures/obsidian-vault/Вложения/схема.png").read_bytes()
    shopping = notes(source)["Личное/20231201T190000Z Список покупок"].body
    assert "- [x] молоко" in shopping and "- [ ] хлеб" in shopping and evernote.MISSING_MEDIA in shopping
    assert "[зашифрованный фрагмент не перенесён]" in notes(source)[f"{WORK}/20240116T080000Z Ветровая нагрузка"].body


def test_links_resolve_only_by_a_unique_title(books, tmp_path):
    snow = notes(evernote.read([books], tmp_path / "work"))[SNOW]
    assert [(lk.target, lk.label) for lk in snow.links] == [
        ("Личное/20231201T190000Z Список покупок", None), (None, "Ветровая нагрузка"), (None, "Старая заметка")]
    assert "См. [[Список покупок]], [Ветровая нагрузка](evernote:///" in snow.body


def test_reading_again_gives_the_same_paths_and_hashes(books, tmp_path):
    first = {n.path: n.hash for n in evernote.read([books], tmp_path / "work").notes}
    assert {n.path: n.hash for n in evernote.read([books], tmp_path / "work").notes} == first
    text = (books / f"{WORK}.enex").read_text(encoding="utf-8").replace("Остальное — в отчёте.", "Остальное — позже.")
    (books / f"{WORK}.enex").write_text(text, encoding="utf-8")
    changed = {n.path: n.hash for n in evernote.read([books], tmp_path / "work").notes}
    assert [p for p in first if first[p] != changed[p]] == [f"{WORK}/20240116T080000Z Ветровая нагрузка"]


ENTITIES = """<?xml version="1.0"?>
<!DOCTYPE en-export [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]>
<en-export><note><title>&b;</title><content><![CDATA[<en-note/>]]></content></note></en-export>"""
EXTERNAL = """<?xml version="1.0"?>
<!DOCTYPE en-export [<!ENTITY secret SYSTEM "file:///etc/passwd">]>
<en-export><note><title>&secret;</title><content><![CDATA[<en-note/>]]></content></note></en-export>"""
PARAMETER = """<?xml version="1.0"?>
<!DOCTYPE en-export [<!ENTITY % remote SYSTEM "http://127.0.0.1:9/x.dtd"> %remote;]>
<en-export><note><title>x</title><content><![CDATA[<en-note/>]]></content></note></en-export>"""


@pytest.mark.parametrize("text", [ENTITIES, EXTERNAL, PARAMETER], ids=["expansion", "external", "parameter"])
def test_entity_declarations_are_refused(tmp_path, text):
    (tmp_path / "Злой.enex").write_text(text, encoding="utf-8")
    with pytest.raises(MigrationError, match="entity declaration"):
        evernote.read([tmp_path / "Злой.enex"], tmp_path / "work")


def test_not_an_export_and_broken_xml(tmp_path):
    (tmp_path / "a.enex").write_text("<html><body/></html>", encoding="utf-8")
    with pytest.raises(MigrationError, match="not an Evernote export"):
        evernote.read([tmp_path / "a.enex"], tmp_path / "work")
    (tmp_path / "b.enex").write_text("<en-export><note><title>x</note>", encoding="utf-8")
    with pytest.raises(MigrationError, match="not a readable Evernote export"):
        evernote.read([tmp_path / "b.enex"], tmp_path / "work")
    (tmp_path / "пусто").mkdir()
    with pytest.raises(MigrationError, match="no Evernote notebooks"):
        evernote.read([tmp_path / "пусто"], tmp_path / "work")


def test_resources_over_the_limit_or_broken_are_not_read(books, tmp_path, monkeypatch):
    monkeypatch.setattr(evernote, "MAX_RESOURCE", 50)          # схема 44 байта, отчёт 75, черновик 93
    source = evernote.read([books / f"{WORK}.enex"], tmp_path / "work")
    assert [a.path for a in source.attachments] == [f"{SNOW}/схема.png"]
    assert sum("over the limit of 50 bytes" in w for w in source.warnings) == 2
    assert source.unsupported["missing_media"] == 1                 # отчёт.pdf упомянут, но не прочитан
    assert not [f for f in (tmp_path / "work").iterdir() if f.name.startswith(".part-")]
    monkeypatch.setattr(bundle, "MAX_UNPACKED", 100)
    with pytest.raises(MigrationError) as e:
        evernote.read([books / f"{WORK}.enex"], tmp_path / "work3")
    assert e.value.code == "too_large"
````

- [ ] **Step 2: See it fail in CI** — push the test alone only if you want the red run; otherwise go on (tests are not run locally).

- [ ] **Step 3: Build the fixture**

Fixtures: `tests/fixtures/evernote/Рабочий блокнот.enex` and `tests/fixtures/evernote/Личное.enex`, generated once by the script below (it reuses the PNG of the Obsidian fixture so that the MD5 in `<en-media hash>` is real) and committed as files.

````python
import base64, hashlib, sys
from pathlib import Path
root = Path(sys.argv[1])
out = root / "tests/fixtures/evernote"
out.mkdir(parents=True, exist_ok=True)
png = (root / "tests/fixtures/obsidian-vault/Вложения/схема.png").read_bytes()
pdf = b"%PDF-1.4\n% amemo evernote fixture\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n"
txt = "Черновик расчёта, на который заметка не ссылается.\n".encode()
md5 = lambda b: hashlib.md5(b).hexdigest()
def b64(b):
    s = base64.b64encode(b).decode()
    return "\n".join(s[i:i+76] for i in range(0, len(s), 76))
HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE en-export SYSTEM "http://xml.evernote.com/pub/evernote-export3.dtd">\n<en-export export-date="20241201T100000Z" application="Evernote" version="10.0">\n'
ENML = '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd"><en-note>{}</en-note>'
def note(title, body, created, updated=None, tags=(), attrs="", resources=""):
    x = f"  <note>\n    <title>{title}</title>\n    <content><![CDATA[{ENML.format(body)}]]></content>\n"
    if created: x += f"    <created>{created}</created>\n"
    if updated: x += f"    <updated>{updated}</updated>\n"
    x += "".join(f"    <tag>{t}</tag>\n" for t in tags)
    x += f"    <note-attributes>{attrs}</note-attributes>\n"
    return x + resources + "  </note>\n"
def res(data, mime, name):
    return (f"    <resource>\n      <data encoding=\"base64\">\n{b64(data)}\n      </data>\n      <mime>{mime}</mime>\n"
            f"      <width>16</width><height>16</height>\n"
            f"      <resource-attributes><file-name>{name}</file-name></resource-attributes>\n    </resource>\n")
work = HEAD
work += note("Снеговая нагрузка",
    '<h1>Снеговая нагрузка</h1><div>Расчёт по <b>СП 20.13330</b> для <i>кровли</i>&nbsp;корпуса А.</div>'
    '<div><en-todo checked="true"/>Собрать нагрузки<br/><en-todo checked="false"/>Проверить мешки</div>'
    '<ul><li>район III</li><li>уклон 5°<ul><li>без снегозадержания</li></ul></li></ul>'
    '<table><tr><td><b>Участок</b></td><td>Нагрузка, кПа</td></tr><tr><td>А</td><td>1,5</td></tr><tr><td>Б</td><td>2,1</td></tr></table>'
    f'<div>Схема:</div><en-media type="image/png" hash="{md5(png)}"/>'
    f'<div>Отчёт: <en-media type="application/pdf" hash="{md5(pdf)}"/></div>'
    '<div>См. <a href="evernote:///view/123/s1/aaaa-1111/aaaa-1111/">Список покупок</a>, '
    '<a href="evernote:///view/123/s1/bbbb-2222/bbbb-2222/">Ветровая нагрузка</a> и '
    '<a href="evernote:///view/123/s1/cccc-3333/cccc-3333/">Старая заметка</a>.</div>'
    '<pre>q = mu * s0\nq = 1.5</pre>'
    '<div>Источник: <a href="https://example.org/sp20">СП 20</a></div>',
    "20240115T093000Z", "20240301T120000Z", ("снег", "расчёт"),
    "<author>Анна Петрова</author><source-url>https://example.org/sp20</source-url><source>web.clip</source>",
    res(png, "image/png", "схема.png") + res(pdf, "application/pdf", "отчёт.pdf") + res(txt, "text/plain", "черновик.txt"))
work += note("Ветровая нагрузка",
    '<div>Пароль от расчётной программы:</div><en-crypt hint="как обычно" cipher="AES" length="128">RU5DUllQVEVEIFRFWFQ=</en-crypt>'
    '<div>Остальное — в отчёте.</div>',
    "20240116T080000Z", None, ("ветер",), "<reminder-order>1704067200000</reminder-order><reminder-time>20240201T090000Z</reminder-time>")
work += note("Без названия", "<div>Первая заметка без названия.</div>", "20240117T100000Z")
work += note("Без названия", "<div>Вторая, созданная в ту же секунду.</div>", "20240117T100000Z")
work += "</en-export>\n"
(out / "Рабочий блокнот.enex").write_text(work, encoding="utf-8")
home = HEAD
home += note("Список покупок", '<div><en-todo checked="true"/>молоко</div><div><en-todo/>хлеб</div>'
    '<div>Пропавшая картинка: <en-media type="image/png" hash="00000000000000000000000000000000"/></div>',
    "20231201T190000Z", "20231202T080000Z", ("дом",))
home += note("Ветровая нагрузка", "<div>Однофамилица рабочей заметки: ссылка по названию неоднозначна.</div>", None)
home += "</en-export>\n"
(out / "Личное.enex").write_text(home, encoding="utf-8")
print(md5(png), md5(pdf), md5(txt))
````

Run: `python3 <script> .` from the repository root.

- [ ] **Step 4: Implement**

Create `amemo/migrate/evernote.py`:

````python
"""Источник Evernote: файлы .enex → Source (спецификация 2026-12-14-amemo-migration-notion-evernote-design).

Файл .enex — один блокнот; имя файла без .enex — имя блокнота и папка верхнего уровня. Заметка <note>: <title>,
<content> (ENML → Markdown, amemo/migrate/enml.py), <created>, <updated> (yyyymmddThhmmssZ → ISO 8601), <tag>,
<note-attributes> (source-url и author — в происхождение записи, reminder-* — считаются как непереносимые) и
<resource>: <data encoding="base64">, <mime>, <resource-attributes><file-name>. Ресурс декодируется потоком в
рабочую папку work под именем MD5 своих байтов; <en-media hash> находит его по MD5. Ресурс без <en-media> всё равно
привязывается к своей заметке и перечисляется в отчёте как неиспользуемый.

Ссылки evernote:///view/… названия цели не содержат, а guid заметки в выгрузке нет: ссылка становится связью, только
если её текст равен названию ровно одной заметки выгрузки (без учёта регистра); иначе остаётся текстом и считается
ссылкой в никуда. <en-crypt> не переносится (пометка в тексте, счёт encrypted).

Путь заметки (import_path) — «Блокнот/<created> Название»; совпавший — с « (2)», « (3)» по порядку в файле и с
предупреждением. Хэш — sha256 названия, ENML, тегов, дат, атрибутов и MD5 ресурсов.

Недоверенный ввод: XML читается потоком pyexpat без загрузки DTD и внешних сущностей, любое объявление сущности
(<!ENTITY …>) — отказ (нет XXE и раскрытия сущностей). Пределы: файлы и ресурсы в сумме — bundle.MAX_UNPACKED байт,
заметок и ресурсов — bundle.MAX_MEMBERS; ENML заметки больше MAX_CONTENT и ресурс больше MAX_RESOURCE не читаются
(предупреждение), base64 с ошибкой — тоже."""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import mimetypes
import os
import re
import unicodedata
import uuid
from pathlib import Path, PurePosixPath
from xml.parsers import expat

from .. import bundle, notes_md
from . import Attachment, Link, MigrationError, Note, Source, digest, walk
from . import enml

KIND = "evernote"
MAX_CONTENT = 32 << 20              # знаков ENML одной заметки
MAX_RESOURCE = 256 << 20            # байт одного ресурса после base64
MAX_FIELD = 64 << 10                # знаков в названии, теге, атрибуте
CHUNK = 1 << 20
UNTITLED = "Без названия"
MISSING_MEDIA = "[вложение не найдено]"
REMINDERS = ("reminder-time", "reminder-order", "reminder-done-time")
_DATE = re.compile(r"^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$")
_FIELDS = {"title", "created", "updated", "tag", "mime", "file-name"}


def _key(text: str) -> str:
    return unicodedata.normalize("NFC", text).strip().casefold()


def iso(value: str | None) -> str | None:
    """20240115T093000Z → 2024-01-15T09:30:00Z; иное — как записано (не длиннее 64 знаков)."""
    if not value or not value.strip():
        return None
    m = _DATE.match(value.strip())
    return f"{m[1]}-{m[2]}-{m[3]}T{m[4]}:{m[5]}:{m[6]}Z" if m else value.strip()[:64]


class _Base64:
    """Ресурс: base64 декодируется кусками во временный файл рабочей папки, затем файл получает имя MD5."""

    def __init__(self, work: Path):
        self.work = work
        self.part = work / f".part-{uuid.uuid4().hex}"
        self.file = open(self.part, "wb")
        self.md5 = hashlib.md5()
        self.carry = ""
        self.size = 0
        self.problem: str | None = None

    def feed(self, text: str) -> None:
        if self.problem:
            return
        data = self.carry + re.sub(r"\s+", "", text)
        whole = len(data) // 4 * 4
        chunk, self.carry = data[:whole], data[whole:]
        if not chunk:
            return
        try:
            raw = base64.b64decode(chunk, validate=True)
        except (binascii.Error, ValueError):
            self.problem = "the base64 data is broken"
            return
        self.size += len(raw)
        if self.size > MAX_RESOURCE:
            self.problem = f"over the limit of {MAX_RESOURCE} bytes"
            return
        self.md5.update(raw)
        self.file.write(raw)

    def close(self) -> tuple[str, int, Path] | str:
        """(md5, размер, файл) или причина, почему ресурс не прочитан."""
        self.file.close()
        if self.carry and not self.problem:
            self.problem = "the base64 data is cut short"
        if self.problem:
            self.part.unlink(missing_ok=True)
            return self.problem
        md5 = self.md5.hexdigest()
        target = self.work / md5
        if target.exists():
            self.part.unlink()
        else:
            os.replace(self.part, target)
        return md5, self.size, target


class _Reader:
    """Потоковый разбор одного .enex: заметки как словари (title, content, tags, attrs, resources, …)."""

    def __init__(self, name: str, work: Path, totals: dict):
        self.name, self.work, self.totals = name, work, totals
        self.stack: list[str] = []
        self.notes: list[dict] = []
        self.warnings: list[str] = []
        self.note: dict | None = None
        self.res: dict | None = None
        self.data: _Base64 | None = None
        self.text: list[str] = []
        self.size = 0

    def _forbid(self, *args) -> None:
        raise MigrationError(f"{self.name}: an entity declaration in XML is not allowed")

    def parser(self):
        p = expat.ParserCreate()
        p.SetParamEntityParsing(expat.XML_PARAM_ENTITY_PARSING_NEVER)       # DTD снаружи не читается
        p.EntityDeclHandler = self._forbid
        p.UnparsedEntityDeclHandler = self._forbid
        p.ExternalEntityRefHandler = self._forbid
        p.StartElementHandler = self.start
        p.EndElementHandler = self.end
        p.CharacterDataHandler = self.chars
        p.buffer_text = True
        return p

    def start(self, name: str, attrs: dict) -> None:
        if not self.stack and name != "en-export":
            raise MigrationError(f"{self.name}: not an Evernote export (the root is <{name}>, <en-export> is expected)")
        self.stack.append(name)
        if name == "note" and len(self.stack) == 2:
            self.note = {"title": "", "content": [], "size": 0, "too_big": False, "tags": [], "attrs": {},
                         "resources": [], "created": None, "updated": None}
        elif name == "resource" and self.note is not None:
            self.res = {"mime": "", "file-name": None, "md5": None, "size": 0, "file": None}
        elif name == "data" and self.res is not None and self.stack[-2] == "resource":
            self.data = _Base64(self.work)
        self.text = []
        self.size = 0

    def chars(self, data: str) -> None:
        if self.data is not None:
            self.data.feed(data)
        elif self.note is not None and self.stack[-1] == "content":
            if self.note["too_big"]:
                return
            self.note["size"] += len(data)
            if self.note["size"] > MAX_CONTENT:
                self.note["too_big"] = True
                self.note["content"] = []
            else:
                self.note["content"].append(data)
        elif self.size < MAX_FIELD:
            self.text.append(data)
            self.size += len(data)

    def end(self, name: str) -> None:
        self.stack.pop()
        parent = self.stack[-1] if self.stack else ""
        value = "".join(self.text).strip()[:MAX_FIELD]
        self.text = []
        note, res = self.note, self.res
        if name == "data" and self.data is not None:
            got = self.data.close()
            self.data = None
            if isinstance(got, str):
                self.warnings.append(f"{self.name}: a resource of «{note['title']}» is not read: {got}")
            else:
                res["md5"], res["size"], res["file"] = got
                self.totals["bytes"] += res["size"]
                if self.totals["bytes"] > bundle.MAX_UNPACKED:
                    raise MigrationError(f"the resources are over the limit of {bundle.MAX_UNPACKED} bytes",
                                         code="too_large")
        elif name == "resource" and res is not None:
            if res["md5"]:
                note["resources"].append(res)
                self.totals["members"] += 1
            self.res = None
        elif name == "note" and note is not None and not self.stack[1:]:
            if note["too_big"]:
                self.warnings.append(f"{self.name}: «{note['title']}» is over {MAX_CONTENT} characters — not read")
            else:
                self.notes.append(note)
                self.totals["members"] += 1
            self.note = None
        elif note is not None and res is None:
            if parent == "note" and name in ("title", "created", "updated"):
                note[name] = value
            elif parent == "note" and name == "tag" and value:
                note["tags"].append(value)
            elif parent == "note-attributes" and value:
                note["attrs"][name] = value
        elif res is not None:
            if name == "mime" and parent == "resource":
                res["mime"] = value
            elif name == "file-name" and parent == "resource-attributes":
                res["file-name"] = value
        if self.totals["members"] > bundle.MAX_MEMBERS:
            raise MigrationError(f"more than {bundle.MAX_MEMBERS} notes and resources — over the limit",
                                 code="too_large")

    def read(self, file: Path) -> None:
        p = self.parser()
        fd = os.open(file, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_BINARY", 0))
        try:
            with os.fdopen(fd, "rb") as f:
                while chunk := f.read(CHUNK):
                    p.Parse(chunk, False)
                p.Parse(b"", True)
        except expat.ExpatError as e:
            raise MigrationError(f"{self.name}: not a readable Evernote export: {e}") from None
        finally:
            if self.data is not None:
                self.data.close()


def _files(paths: list[Path]) -> list[Path]:
    """Файлы .enex: сами файлы и .enex внутри папок (обход как у Obsidian — без ссылок, в пределах)."""
    out: list[Path] = []
    total = 0
    for path in paths:
        path = Path(path)
        if path.is_dir():
            found, _, _ = walk(path)
            for rel, file, size in found:
                if rel.lower().endswith(".enex"):
                    out.append(file)
                    total += size
        elif path.is_file() and not path.is_symlink():
            out.append(path)
            total += path.stat().st_size
        else:
            raise MigrationError(f"{path}: no such file", code="not_found")
        if total > bundle.MAX_UNPACKED:
            raise MigrationError(f"the .enex files are over the limit of {bundle.MAX_UNPACKED} bytes",
                                 code="too_large")
    if not out:
        raise MigrationError("no Evernote notebooks (.enex) are given")
    return out


def _resource_name(res: dict, taken: set[str]) -> str:
    name = PurePosixPath((res["file-name"] or "").replace("\\", "/")).name.strip()
    if not name or name in (".", ".."):
        ext = mimetypes.guess_extension(res["mime"] or "") or ""
        name = res["md5"][:12] + ext
    if name in taken:
        name = f"{res['md5'][:8]}-{name}"
    taken.add(name)
    return name


def _hash(raw: dict, content: str) -> str:
    data = json.dumps([raw["title"], content, raw["tags"], raw["created"], raw["updated"], raw["attrs"],
                       sorted(r["md5"] for r in raw["resources"])], ensure_ascii=False, sort_keys=True)
    return digest(data.encode("utf-8"))


def read(paths: list[Path], work: Path, *, name: str | None = None) -> Source:
    """Блокноты .enex (файлы или папки с ними) → Source; ресурсы — в рабочую папку work."""
    files = _files(paths)
    work = Path(work)
    work.mkdir(parents=True, exist_ok=True)
    totals = {"bytes": 0, "members": 0}
    books: list[tuple[str, list[dict]]] = []
    warnings: list[str] = []
    seen_books: dict[str, int] = {}
    for file in files:
        base = notes_md._safe(Path(file).stem, "Evernote")
        n = seen_books.get(_key(base), 0)
        seen_books[_key(base)] = n + 1
        book = base if not n else f"{base} ({n + 1})"
        if n:
            warnings.append(f"{Path(file).name}: a second notebook named «{base}» — read as «{book}»")
        reader = _Reader(Path(file).name, work, totals)
        reader.read(file)
        warnings += reader.warnings
        books.append((book, reader.notes))
    if len(books) == 1 and books[0][1]:
        proposed = books[0][0]
    else:
        proposed = "Evernote"
    source = Source(KIND, name or proposed, warnings=warnings)

    # пути заметок и названия для ссылок
    paths_of: list[tuple[str, str, dict]] = []
    used_paths: dict[str, int] = {}
    titles: dict[str, list[str]] = {}
    for book, notes in books:
        for raw in notes:
            title = re.sub(r"\s+", " ", raw["title"]).strip() or UNTITLED
            created = raw["created"] or "-"
            path = f"{book}/{created} {title}"
            if (n := used_paths.get(path, 0)):
                source.warnings.append(f"{path}: another note of the notebook has the same created time and title "
                                       f"— matched as «{path} ({n + 1})» by its order in the file")
                used_paths[path] = n + 1
                path = f"{path} ({n + 1})"
            else:
                used_paths[path] = 1
            paths_of.append((path, title, raw))
            titles.setdefault(_key(title), []).append(path)
    title_of = {p: t for p, t, _ in paths_of}

    for path, title, raw in paths_of:
        content = "".join(raw["content"])
        by_md5 = {r["md5"]: r for r in raw["resources"]}
        names: dict[str, str] = {}
        taken: set[str] = set()
        for r in raw["resources"]:
            if r["md5"] not in names:
                names[r["md5"]] = _resource_name(r, taken)
        used: set[str] = set()
        links: list[Link] = []

        def media(attrs: dict, by_md5=by_md5, names=names, used=used) -> str:
            h = attrs.get("hash", "").strip().lower()
            if h not in by_md5:
                source.unsupported["missing_media"] = source.unsupported.get("missing_media", 0) + 1
                return MISSING_MEDIA
            used.add(h)
            shown = names[h]
            image = (by_md5[h]["mime"] or attrs.get("type", "")).startswith("image/")
            return f"{'!' if image else ''}[{shown}](<{shown}>)"

        def link(href: str, text: str, path=path, links=links) -> str:
            if not re.match(r"^evernote:", href, re.I):
                return enml._plain_link(href, text)
            found = titles.get(_key(text), []) if text.strip() else []
            if len(found) == 1:
                target = found[0]
                links.append(Link(target, f"[{text}]({href})", None, len(links)))
                return f"[[{title_of[target]}]]"
            written = f"[{text}]({href})" if text else href
            source.dangling.append((path, written))
            links.append(Link(None, written, text or None, len(links)))
            return written

        hooks = enml.Hooks(media=media, link=link, counts=source.unsupported)
        body = enml.to_markdown(content, hooks)
        attachments = []
        for md5, shown in names.items():
            res = by_md5[md5]
            apath = f"{path}/{shown}"
            source.attachments.append(Attachment(apath, res["size"], res["file"]))
            attachments.append(apath)
            if md5 not in used:
                source.unused.append(apath)
        if any(raw["attrs"].get(k) for k in REMINDERS):
            source.unsupported["reminder"] = source.unsupported.get("reminder", 0) + 1
        origin = {}
        if raw["attrs"].get("source-url"):
            origin["import_url"] = raw["attrs"]["source-url"]
        if raw["attrs"].get("author"):
            origin["import_author"] = raw["attrs"]["author"]
        source.notes.append(Note(
            path=path, title=title, body=body, tags=notes_md._tags(raw["tags"]), links=links,
            attachments=attachments, created=iso(raw["created"]), updated=iso(raw["updated"]),
            hash=_hash(raw, content), folder=path.split("/", 1)[0], origin=origin))
    if not source.notes:
        raise MigrationError("no notes in the Evernote export")
    return source
````

- [ ] **Step 5: Lint**

Run: `.venv/bin/ruff check amemo tests` and, for web files, `cd web && npx biome check src tools && npx tsc --noEmit -p .`
Expected: no errors.

- [ ] **Commit**

```bash
git add 'amemo/migrate/evernote.py' 'tests/test_migrate_evernote.py' 'tests/fixtures/evernote'
printf '%s\n\n%s\n' 'feat(migrate): read Evernote .enex notebooks' 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>' > /tmp/msg
git commit -F /tmp/msg
```

- [ ] **Push and watch CI**

Run (tests run only in GitHub Actions):

```bash
git push
gh pr checks --watch
```

Expected: all checks green. If checks hang without starting, close and reopen the draft PR.

### Task 4: Notion source

**Files:**
- Create: `amemo/migrate/notion.py`
- Test: `tests/test_migrate_notion.py`
- Generated / fixture: `tests/fixtures/notion-export`

- [ ] **Step 1: Write the failing test**

Create `tests/test_migrate_notion.py`:

````python
"""Источник Notion (amemo/migrate/notion.py) без базы: образец tests/fixtures/notion-export — вложенные страницы,
база с CSV (и _all.csv), строки с Tags / Теги, вложения с ссылкой и без, ссылка с %-кодированной кириллицей,
ссылка на удалённую страницу и на CSV базы, встраивания, ссылка внутри кода. Выгрузка по частям (внешний zip с
Part-N.zip) читается как одна; id убирается из названий, папок и имени кристалла."""
import shutil
import zipfile
from pathlib import Path

import pytest

from amemo import bundle
from amemo.migrate import MigrationError, notion

FIXTURE = Path(__file__).parent / "fixtures" / "notion-export"
P = "Проекты 1a2b3c4d5e6f40718293a4b5c6d7e8f9"
K = "Кампус 2b3c4d5e6f70418293a4b5c6d7e8f9a0"
R = "Расчёт ветра 3c4d5e6f7081429384a5b6c7d8e9fa01"
D = "Задачи 4d5e6f708192434495a6b7c8d9eafb12"
I = "Входящие 708192a3b4c5467798d9eafb0c1d2e45"     # noqa: E741
ROW = f"{P}/{D}/Проверить снег 5e6f708192a3445596b7c8d9eafb0c23.md"
ROW2 = f"{P}/{D}/Заказать стекло 6f708192a3b4456697c8d9eafb0c1d34.md"


@pytest.fixture
def export(tmp_path) -> Path:
    return Path(shutil.copytree(FIXTURE, tmp_path / "Export-5f1e"))


def notes(source) -> dict:
    return {n.path: n for n in source.notes}


def parts(export: Path, dest: Path) -> Path:
    """Внешний zip из двух частей: «Проекты» в первой, «Входящие» во второй."""
    files = sorted(f for f in export.rglob("*") if f.is_file())
    groups = ([f for f in files if not f.relative_to(export).as_posix().startswith(I)],
              [f for f in files if f.relative_to(export).as_posix().startswith(I)])
    dest.mkdir()
    for n, group in enumerate(groups, 1):
        with zipfile.ZipFile(dest / f"Export-5f1e-Part-{n}.zip", "w") as z:
            for f in group:
                z.write(f, f.relative_to(export).as_posix())
    outer = dest / "Export-5f1e.zip"
    with zipfile.ZipFile(outer, "w") as z:
        for n in (1, 2):
            z.write(dest / f"Export-5f1e-Part-{n}.zip", f"Export-5f1e-Part-{n}.zip")
    return outer


def test_the_sample_export_is_read_whole(export, tmp_path):
    source = notion.read(export, tmp_path / "work", name=export.name)
    assert source.kind == "notion" and source.name == "Notion"          # «Export-…» — не имя
    assert sorted(notes(source)) == [f"{I}.md", f"{P}.md", ROW2, ROW, f"{P}/{K}.md", f"{P}/{K}/{R}.md"]
    assert source.unsupported == {"database": 1, "embed": 2}             # _all.csv — та же база
    assert source.dangling == [
        (f"{I}.md", "[Старое](Старое%208192a3b4c5d6478899eafb0c1d2e3f56.md)"),
        (f"{P}.md", f"[Задачи]({P.replace(' ', '%20')}/{D.replace(' ', '%20')}.csv)")]
    assert sorted(a.path for a in source.attachments) == [f"{I}/лишний.txt", f"{I}/отчёт.pdf", f"{P}/{K}/{R}/схема.png"]
    assert source.unused == [f"{I}/лишний.txt"]
    assert source.warnings == []


def test_titles_folders_without_ids_and_the_crystal_name(export, tmp_path):
    found = notes(notion.read(export, tmp_path / "work"))
    assert {p: (n.title, n.folder) for p, n in found.items()} == {
        f"{I}.md": ("Входящие", None), f"{P}.md": ("Проекты", None), f"{P}/{K}.md": ("Кампус", "Проекты"),
        f"{P}/{K}/{R}.md": ("Расчёт ветра", "Проекты/Кампус"), ROW: ("Проверить снег", "Проекты/Задачи"),
        ROW2: ("Заказать стекло", "Проекты/Задачи")}
    assert not found[f"{P}.md"].body.startswith("#")                     # «# Проекты» — название, не текст
    assert found[f"{P}.md"].hash.startswith("sha256:") and found[f"{P}.md"].created is None
    assert notion.read(export / P, tmp_path / "w2", name=P).name == "Проекты"
    assert notion.clean(f"{D}_all") == "Задачи" and notion.clean("Без id") == "Без id"


def test_database_rows_keep_properties_and_tags(export, tmp_path):
    found = notes(notion.read(export, tmp_path / "work"))
    row = found[ROW]
    assert row.tags == ["снег", "расчёт"]
    assert row.body.startswith("- Tags: снег, расчёт\n- Статус: Готово\n- Срок: 15 января 2024\n\nПроверить мешки")
    assert found[ROW2].tags == ["закупка"]
    assert found[ROW2].body == "- Теги: закупка\n- Статус: В работе\n\nТриплекс 8 мм."
    assert found[f"{P}/{K}.md"].tags == []                     # не строка базы: «Корпуса А и Б.» — не свойство


def test_links_become_wikilinks_and_attachments_stay(export, tmp_path):
    found = notes(notion.read(export, tmp_path / "work"))
    inbox = found[f"{I}.md"]
    assert [(lk.target, lk.label) for lk in inbox.links] == [(f"{P}/{K}.md", "кампус"), (None, "Старое")]
    assert "Ссылка с кириллицей: [[Кампус|кампус]]" in inbox.body            # %D0%9F… раскрыт
    assert inbox.attachments == [f"{I}/отчёт.pdf"] and f"({I.replace(' ', '%20')}/отчёт.pdf)" in inbox.body
    assert "https://www.youtube.com/watch?v=abc" in inbox.body and "[почту](mailto:team@example.org)" in inbox.body
    wind = found[f"{P}/{K}/{R}.md"]
    assert wind.links[0].target == f"{P}.md" and "Назад к [[Проекты|проектам]]." in wind.body
    assert wind.attachments == [f"{P}/{K}/{R}/схема.png"]
    campus = found[f"{P}/{K}.md"]
    assert [lk.target for lk in campus.links] == [f"{P}/{K}/{R}.md"]      # [не ссылка](Нет.md) — в коде
    assert "[[Расчёт ветра]]" in campus.body and "[не ссылка](Нет.md)" in campus.body


def test_an_export_in_parts_reads_as_one(export, tmp_path):
    outer = parts(export, tmp_path / "zips")
    unpacked = bundle.unpack(outer, tmp_path / "upload")
    work = tmp_path / "work"
    source = notion.read(unpacked, work, name=None)
    whole = notion.read(export, tmp_path / "w2")
    assert {n.path: n.hash for n in source.notes} == {n.path: n.hash for n in whole.notes}
    assert source.unsupported == whole.unsupported and len(source.attachments) == 3
    marker = (work / "notion.parts").read_text(encoding="utf-8")
    (work / "notion" / f"{I}.md").write_text("# Подмена\n", encoding="utf-8")     # второе чтение не распаковывает
    assert notes(notion.read(unpacked, work))[f"{I}.md"].title == "Подмена"
    assert (work / "notion.parts").read_text(encoding="utf-8") == marker


def test_deep_pages_keep_their_folders_and_no_pages_is_an_error(tmp_path):
    root = tmp_path / "deep"
    here = root
    for n in range(10):
        (here / f"Уровень{n} {n:032x}.md").parent.mkdir(parents=True, exist_ok=True)
        (here / f"Уровень{n} {n:032x}.md").write_text(f"# Уровень {n}\n", encoding="utf-8")
        here = here / f"Уровень{n} {n:032x}"
    found = notes(notion.read(root, tmp_path / "work"))
    deepest = next(n for n in found.values() if n.title == "Уровень 9")
    assert deepest.folder == "/".join(f"Уровень{n}" for n in range(9))    # writer.place кладёт глубже 8 в восьмую
    (tmp_path / "empty").mkdir()
    with pytest.raises(MigrationError, match="no Notion pages"):
        notion.read(tmp_path / "empty", tmp_path / "work")
````

- [ ] **Step 2: See it fail in CI** — push the test alone only if you want the red run; otherwise go on (tests are not run locally).

- [ ] **Step 3: Build the fixture**

Fixture: the folder `tests/fixtures/notion-export/`, generated once by the script below and committed; the tests build the single zip and the outer zip of two parts from it at run time.

````python
import sys
from pathlib import Path
from urllib.parse import quote
root = Path(sys.argv[1]) / "tests/fixtures/notion-export"
ids = dict(P="1a2b3c4d5e6f40718293a4b5c6d7e8f9", K="2b3c4d5e6f70418293a4b5c6d7e8f9a0",
           R="3c4d5e6f7081429384a5b6c7d8e9fa01", D="4d5e6f708192434495a6b7c8d9eafb12",
           A="5e6f708192a3445596b7c8d9eafb0c23", B="6f708192a3b4456697c8d9eafb0c1d34",
           I="708192a3b4c5467798d9eafb0c1d2e45", X="8192a3b4c5d6478899eafb0c1d2e3f56")
assert all(len(v) == 32 for v in ids.values())
P, K, R, D = f"Проекты {ids['P']}", f"Кампус {ids['K']}", f"Расчёт ветра {ids['R']}", f"Задачи {ids['D']}"
A, B, I = f"Проверить снег {ids['A']}", f"Заказать стекло {ids['B']}", f"Входящие {ids['I']}"
sp = lambda s: s.replace(" ", "%20")
def w(rel, text):
    f = root / rel; f.parent.mkdir(parents=True, exist_ok=True)
    f.write_bytes(text if isinstance(text, bytes) else text.encode("utf-8"))
w(f"{P}.md", f"# Проекты\n\nОбзор работ. Подстраница: [Кампус]({sp(P)}/{sp(K)}.md)\n\n"
             f"База задач: [Задачи]({sp(P)}/{sp(D)}.csv)\n")
w(f"{P}/{K}.md", f"# Кампус\n\nКорпуса А и Б. Расчёт: [Расчёт ветра]({sp(K)}/{sp(R)}.md).\n\n"
                 "```\n[не ссылка](Нет.md)\n```\n")
w(f"{P}/{K}/{R}.md", f"# Расчёт ветра\n\nСхема:\n\n![схема.png]({sp(R)}/схема.png)\n\n"
                     f"Назад к [проектам](../../{sp(P)}.md).\n")
w(f"{P}/{K}/{R}/схема.png", (Path(sys.argv[1]) / "tests/fixtures/obsidian-vault/Вложения/схема.png").read_bytes())
csv = 'Name,Tags,Статус,Срок\nПроверить снег,"снег, расчёт",Готово,15 января 2024\nЗаказать стекло,закупка,В работе,\n'
w(f"{P}/{D}.csv", csv)
w(f"{P}/{D}_all.csv", csv)
w(f"{P}/{D}/{A}.md", f"# Проверить снег\n\nTags: снег, расчёт\nСтатус: Готово\nСрок: 15 января 2024\n\n"
                     f"Проверить мешки у парапета, см. [Кампус](../{sp(K)}.md).\n")
w(f"{P}/{D}/{B}.md", "# Заказать стекло\n\nТеги: закупка\nСтатус: В работе\n\nТриплекс 8 мм.\n")
w(f"{I}.md", "# Входящие\n\n"
             f"Ссылка с кириллицей: [кампус]({quote(P)}/{quote(K)}.md)\n\n"
             f"Удалённая страница: [Старое]({sp('Старое ' + ids['X'])}.md)\n\n"
             "https://www.youtube.com/watch?v=abc\n\n"
             "[Макет](https://www.figma.com/file/xyz)\n\n"
             "https://www.notion.so/Other-page-0123\n\n"
             "Пишите на [почту](mailto:team@example.org).\n\n"
             f"Отчёт: [отчёт.pdf]({sp(I)}/отчёт.pdf)\n")
w(f"{I}/отчёт.pdf", b"%PDF-1.4\n% amemo notion fixture\n%%EOF\n")
w(f"{I}/лишний.txt", "Файл, на который не ссылается ни одна страница.\n")
````

Run: `python3 <script> .` from the repository root.

- [ ] **Step 4: Implement**

Create `amemo/migrate/notion.py`:

````python
"""Источник Notion: выгрузка «Markdown & CSV» → Source (спецификация 2026-12-14-amemo-migration-notion-evernote-design).

Страница — «Название <32 hex>.md», её подстраницы и файлы — в папке «Название <32 hex>/». Название — первая строка
«# …» (она из текста убирается), иначе имя файла; id убирается из названий, папок и имени кристалла. База данных —
«Имя <id>.csv» (и «Имя <id>_all.csv») и папка «Имя <id>/» со страницей на строку; CSV записью не становится и
считается (database — по одной на базу: виды и формулы не переносятся). Строка базы: после названия строки
«Свойство: значение» до пустой строки — в начало текста списком «- Свойство: значение»; свойство Tags / Теги /
Tag / Тег (значения через запятую) — ещё и теги.

Ссылки — Markdown с %-кодированным путём от папки страницы. На страницу выгрузки — связь, а в тексте
[[Название]] или [[Название|подпись]]; на файл выгрузки — вложение (текст не меняется); на страницу, которой нет,
на CSV базы или на файл, которого нет, — ссылка в никуда. Адреса со схемой (https:, mailto:) — не страницы; абзац
из одного внешнего адреса (не notion.so) — встраивание: адрес остаётся, счёт embed. Код не читается.

Большая выгрузка — внешний zip с частями «…Part-N.zip»: если в корне нет страниц, а есть архивы .zip, части
распаковываются (migrate.unpack_parts: те же проверки и общие пределы) в work/notion и читаются оттуда; повторное
чтение тех же частей их не распаковывает заново.

Путь заметки (import_path) — путь .md внутри выгрузки (с id), хэш — sha256 файла. Дат Notion в Markdown не
выгружает: created и updated пустые."""
from __future__ import annotations

import json
import re
import shutil
import unicodedata
from pathlib import Path, PurePosixPath
from urllib.parse import unquote

from .. import notes_md
from . import Attachment, Link, MigrationError, Note, Source, digest, posix_parent, read_bytes, unpack_parts, walk
from .obsidian import code_free

KIND = "notion"
TAG_PROPERTIES = frozenset({"tags", "теги", "tag", "тег"})
_ID = re.compile(r"\s+[0-9a-f]{32}$", re.I)
_LINK = re.compile(r"(!?)\[([^\]\n]*)\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+\"[^\"\n]*\")?\s*\)")
_SCHEME = re.compile(r"^[a-z][a-z0-9+.-]*:", re.I)
_PROPERTY = re.compile(r"^([^:\n]{1,100}):[ \t]?(.*)$")
_EMBED = re.compile(r"^[ \t]*(?:<?(https?://[^\s>]+)>?|\[[^\]\n]*\]\((https?://[^)\s]+)\))[ \t]*$", re.M | re.I)
_NOTION_HOST = re.compile(r"^https?://([a-z0-9-]+\.)*notion\.(so|site)(/|$)", re.I)


def clean(name: str) -> str:
    """Имя без id Notion: «Кампус 0123…cdef» → «Кампус»; «Задачи <id>_all» → «Задачи»."""
    base = name[:-4] if name.endswith("_all") and _ID.search(name[:-4]) else name
    return _ID.sub("", base).strip() or base


def _key(path: str) -> str:
    return unicodedata.normalize("NFC", path).casefold()


def _relative(here: str, target: str) -> str | None:
    """Путь цели от папки страницы; выше корня выгрузки — None."""
    parts: list[str] = list(PurePosixPath(here).parent.parts)
    for part in PurePosixPath(target).parts:
        if part == "..":
            if not parts:
                return None
            parts.pop()
        elif part not in (".", "/"):
            parts.append(part)
    return "/".join(parts)


def _parts_root(root: Path, work: Path) -> Path | None:
    """Выгрузка по частям: в корне нет страниц .md, есть архивы .zip → папка распакованных частей (work/notion)."""
    entries = [e for e in root.iterdir() if not e.name.startswith(".")]
    zips = sorted(e for e in entries if e.is_file() and not e.is_symlink() and e.suffix.lower() == ".zip")
    if not zips or any(e.suffix.lower() == ".md" for e in entries) or any(e.is_dir() for e in entries):
        return None
    dest = Path(work) / "notion"
    stamp = json.dumps([[z.name, z.stat().st_size, z.stat().st_mtime_ns] for z in zips])
    mark = Path(work) / "notion.parts"
    if not (dest.is_dir() and mark.is_file() and mark.read_text(encoding="utf-8") == stamp):
        shutil.rmtree(dest, ignore_errors=True)
        mark.unlink(missing_ok=True)
        unpack_parts(zips, dest)
        mark.write_text(stamp, encoding="utf-8")
    inner = [e for e in dest.iterdir() if not e.name.startswith(".")]
    if len(inner) == 1 and inner[0].is_dir() and not inner[0].is_symlink():
        return inner[0]
    return dest


def _properties(body: str) -> tuple[list[tuple[str, str]], str]:
    """Свойства строки базы в начале текста (до пустой строки) и остальной текст."""
    lines = body.split("\n")
    i = 0
    while i < len(lines) and not lines[i].strip():
        i += 1
    props: list[tuple[str, str]] = []
    while i < len(lines) and lines[i].strip() and (m := _PROPERTY.match(lines[i].strip())):
        props.append((m.group(1).strip(), m.group(2).strip()))
        i += 1
    if not props:
        return [], body
    return props, "\n".join(lines[i:]).strip("\n")


def read(root: Path, work: Path, *, name: str | None = None) -> Source:
    """Выгрузка Notion в папке root (распакованный zip или папка с частями) → Source. Нет страниц — MigrationError."""
    root = Path(root)
    parts = _parts_root(root, work)
    if parts is not None:
        root = parts
    found, warnings, _ = walk(root)
    pages: dict[str, tuple[Path, bytes]] = {}
    files: dict[str, tuple[Path, int]] = {}
    databases: set[str] = set()
    for rel, file, size in found:
        suffix = PurePosixPath(rel).suffix.lower()
        if suffix == ".md":
            pages[rel] = (file, read_bytes(file))
        elif suffix == ".csv":
            stem = re.sub(r"_all$", "", rel[:-4])
            databases.add(stem)
        else:
            files[rel] = (file, size)
    if not pages:
        raise MigrationError(f"{root.name}: no Notion pages (.md) in the export")

    top = [rel for rel in pages if "/" not in rel]
    if name and not name.lower().startswith("export-"):
        proposed = clean(name)
    elif len(top) == 1:
        proposed = clean(PurePosixPath(top[0]).stem)
    else:
        proposed = "Notion"
    source = Source(KIND, proposed, warnings=warnings)
    if databases:
        source.unsupported["database"] = len(databases)

    titles: dict[str, str] = {}
    texts: dict[str, str] = {}
    for rel, (_, data) in pages.items():
        text = data.decode("utf-8", errors="replace").lstrip("﻿").replace("\r\n", "\n")
        first, _, rest = text.partition("\n")
        if first.startswith("# ") and first[2:].strip():
            titles[rel], texts[rel] = first[2:].strip(), rest.lstrip("\n")
        else:
            titles[rel], texts[rel] = clean(PurePosixPath(rel).stem), text
    page_key = {_key(rel): rel for rel in pages}
    file_key = {_key(rel): rel for rel in files}
    db_key = {_key(d) for d in databases}
    used: set[str] = set()

    for rel in sorted(pages):
        body = texts[rel]
        tags: list[str] = []
        folder = posix_parent(rel)
        if folder is not None and _key(folder) in db_key:           # строка базы
            props, rest = _properties(body)
            if props:
                block = "\n".join(f"- {k}: {v}" if v else f"- {k}:" for k, v in props)
                body = block + ("\n\n" + rest if rest else "")
                for k, v in props:
                    if k.casefold() in TAG_PROPERTIES:
                        tags += [t.strip() for t in v.split(",") if t.strip()]
        scan = code_free(body)
        embeds = sum(1 for m in _EMBED.finditer(scan) if not _NOTION_HOST.match(m.group(1) or m.group(2)))
        if embeds:
            source.unsupported["embed"] = source.unsupported.get("embed", 0) + embeds
        links: list[Link] = []
        attached: list[str] = []
        edits: list[tuple[int, int, str]] = []
        for m in _LINK.finditer(scan):
            raw = m.group(3).strip("<>")
            if _SCHEME.match(raw):
                continue
            target = unquote(raw.partition("#")[0]).strip()
            if not target:                                          # [подпись](#раздел) — внутри страницы
                continue
            label = m.group(2).strip()
            written = body[m.start():m.end()]
            resolved = _relative(rel, target)
            key = _key(resolved) if resolved is not None else None
            if key in page_key:
                page = page_key[key]
                title = titles[page]
                links.append(Link(page, written, label or None, m.start()))
                shown = f"[[{title}]]" if not label or label == title else f"[[{title}|{label}]]"
                edits.append((m.start(), m.end(), shown))
            elif key in file_key:
                path = file_key[key]
                if path not in attached:
                    attached.append(path)
            else:
                source.dangling.append((rel, written))
                if not m.group(1):
                    links.append(Link(None, written, label or None, m.start()))
        for start, end, shown in reversed(edits):
            body = body[:start] + shown + body[end:]
        used.update(attached)
        source.notes.append(Note(
            path=rel, title=titles[rel], body=body, tags=notes_md._tags(tags), links=links, attachments=attached,
            hash=digest(pages[rel][1]),
            folder="/".join(clean(p) for p in folder.split("/")) if folder else None))
    source.attachments = [Attachment(rel, size, file) for rel, (file, size) in files.items()]
    source.unused = [rel for rel in files if rel not in used]
    return source
````

- [ ] **Step 5: Lint**

Run: `.venv/bin/ruff check amemo tests` and, for web files, `cd web && npx biome check src tools && npx tsc --noEmit -p .`
Expected: no errors.

- [ ] **Commit**

```bash
git add 'amemo/migrate/notion.py' 'tests/test_migrate_notion.py' 'tests/fixtures/notion-export'
printf '%s\n\n%s\n' 'feat(migrate): read Notion Markdown and CSV exports' 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>' > /tmp/msg
git commit -F /tmp/msg
```

- [ ] **Push and watch CI**

Run (tests run only in GitHub Actions):

```bash
git push
gh pr checks --watch
```

Expected: all checks green. If checks hang without starting, close and reopen the draft PR.

### Task 5: API, HTTP contract and CLI

**Files:**
- Modify: `amemo/api.py`
- Modify: `amemo/service/http-v1.openapi.yaml`
- Modify: `amemo/cli/commands/migrate.py`
- Test: `tests/test_service_migrate.py`
- Generated / fixture: `docs/api/http-v1.openapi.yaml`
- Generated / fixture: `web/src/api/schema.d.ts`

- [ ] **Step 1: Write the failing test**

Change `tests/test_service_migrate.py`:

````diff
diff --git a/tests/test_service_migrate.py b/tests/test_service_migrate.py
index 918ceac..f9c3de6 100644
--- a/tests/test_service_migrate.py
+++ b/tests/test_service_migrate.py
@@ -140,3 +140,122 @@ def test_amemo_migrate_obsidian(run, kb, vault):
     assert code == 2 and "--name" in err
     code, _, err = run("migrate", "obsidian", str(vault), "--name", "Модель", "--agent", "model:x")
     assert code == 2 and "only a person" in err
+
+
+# --- Notion и Evernote (спецификация 2026-12-14-amemo-migration-notion-evernote-design) ---
+
+FIXTURES = Path(__file__).parent / "fixtures"
+NOTION = FIXTURES / "notion-export"
+EVERNOTE = FIXTURES / "evernote"
+NOTION_COUNTS = {"notes": 6, "atoms": 6, "folders": 3, "tags": 3, "links": 5, "dangling": 2, "files": 3,
+                 "unused": 1, "rejected": 0}
+EVERNOTE_COUNTS = {"notes": 6, "atoms": 6, "folders": 2, "tags": 4, "links": 1, "dangling": 2, "files": 3,
+                   "unused": 1, "rejected": 0}
+
+
+def upload(client, path: Path, name: str, mime: str) -> dict:
+    with open(path, "rb") as f:
+        up = client.post(f"{V1}/bundles/inspect", files={"file": (name, f, mime)}, headers={"Origin": ORIGIN})
+    assert up.status_code == 200, up.text
+    return up.json()
+
+
+def payloads(kb, crystal: str) -> dict[str, dict]:
+    """Тела атомов кристалла по названию."""
+    found = kb.execute("SELECT r.payload FROM atom a JOIN atom_current r ON r.atom_id = a.id WHERE a.crystal = %s",
+                       (crystal,)).fetchall()
+    return {next(iter(p["label"].values())): p for (p,) in found}
+
+
+@pytest.fixture
+def notion_parts(tmp_path) -> Path:
+    from test_migrate_notion import parts
+    return parts(Path(shutil.copytree(NOTION, tmp_path / "Export-5f1e")), tmp_path / "zips")
+
+
+def test_a_notion_export_in_parts_through_the_upload(start, kb, notion_parts):
+    client = start(person=True)
+    up = upload(client, notion_parts, "Export-5f1e.zip", "application/zip")
+    assert up["report"]["format"] == "parts"
+    body = {"source": "notion", "upload_id": up["upload_id"]}
+    preview = contract.check(client.post(f"{V1}/migrations/inspect", json=body), "/migrations/inspect", "post")
+    assert preview["source"] == "notion" and preview["name"] == "Notion"
+    assert {k: preview["counts"][k] for k in NOTION_COUNTS} == NOTION_COUNTS
+    assert {u["kind"]: u["count"] for u in preview["unsupported"]} == {"database": 1, "embed": 2}
+    run = contract.check(client.post(f"{V1}/migrations", json={**body, "name": "Из Notion"}), "/migrations", "post")
+    done = wait(client, run["id"])
+    assert done["state"] == "done" and done["source"] == "notion", done
+    counts = done["report"]["counts"]
+    assert {k: counts[k] for k in ("atoms", "links", "files", "tags")} == {"atoms": 6, "links": 5, "files": 3,
+                                                                         "tags": 3}
+    found = payloads(kb, done["crystal"]["id"])
+    assert sorted(found) == ["Входящие", "Заказать стекло", "Кампус", "Проверить снег", "Проекты", "Расчёт ветра"]
+    assert {p["provenance"]["import_source"] for p in found.values()} == {"notion"}
+    assert found["Проверить снег"]["tags"] == ["снег", "расчёт"]
+    assert "[[Кампус|кампус]]" in found["Входящие"]["body"]["ru"]
+    assert [a["name"] for a in found["Расчёт ветра"]["attachments"]] == ["схема.png"]
+    again = wait(client, contract.check(client.post(f"{V1}/migrations", json={**body, "crystal": done["crystal"]["id"]}),
+                                        "/migrations", "post")["id"])
+    assert again["report"]["counts"]["same"] == 6 and again["report"]["counts"]["atoms"] == 0
+
+
+def test_evernote_notebooks_as_several_uploads(start, kb):
+    client = start(person=True)
+    ups = [upload(client, EVERNOTE / name, name, "application/xml") for name in ("Рабочий блокнот.enex", "Личное.enex")]
+    assert [u["report"]["format"] for u in ups] == ["enex", "enex"]
+    body = {"source": "evernote", "upload_id": [u["upload_id"] for u in ups]}
+    preview = contract.check(client.post(f"{V1}/migrations/inspect", json=body), "/migrations/inspect", "post")
+    assert preview["name"] == "Evernote"
+    assert {k: preview["counts"][k] for k in EVERNOTE_COUNTS} == EVERNOTE_COUNTS
+    assert {u["kind"]: u["count"] for u in preview["unsupported"]} == {"encrypted": 1, "missing_media": 1,
+                                                                       "reminder": 1}
+    assert any("same created time and title" in w for w in preview["warnings"])
+    done = wait(client, contract.check(client.post(f"{V1}/migrations", json={**body, "name": "Из Evernote"}),
+                                       "/migrations", "post")["id"])
+    assert done["state"] == "done" and done["report"]["counts"]["links"] == 1, done
+    snow = payloads(kb, done["crystal"]["id"])["Снеговая нагрузка"]
+    assert snow["provenance"]["import_url"] == "https://example.org/sp20"
+    assert snow["provenance"]["import_author"] == "Анна Петрова"
+    assert snow["provenance"]["import_created"] == "2024-01-15T09:30:00Z"
+    assert sorted(a["name"] for a in snow["attachments"]) == ["отчёт.pdf", "схема.png", "черновик.txt"]
+    single = contract.check(client.post(f"{V1}/migrations/inspect", json={**body, "upload_id": ups[1]["upload_id"]}),
+                            "/migrations/inspect", "post")
+    assert single["name"] == "Личное" and single["counts"]["notes"] == 2
+    problem(client.post(f"{V1}/migrations/inspect", json={"source": "notion", "upload_id": body["upload_id"]}), 400,
+            "bad_request", "/migrations/inspect", "post")
+
+
+def test_notion_and_evernote_folders_by_path(start, kb):
+    client = start(person=True)
+    notion = contract.check(client.post(f"{V1}/migrations/inspect", json={"source": "notion", "path": str(NOTION)}),
+                            "/migrations/inspect", "post")
+    assert notion["name"] == "notion-export" and notion["counts"]["atoms"] == 6
+    books = contract.check(client.post(f"{V1}/migrations/inspect", json={"source": "evernote",
+                                                                          "path": str(EVERNOTE)}),
+                           "/migrations/inspect", "post")
+    assert books["counts"]["atoms"] == 6 and books["counts"]["files"] == 3
+    problem(client.post(f"{V1}/migrations/inspect", json={"source": "onenote", "path": str(NOTION)}), 400,
+            "bad_request", "/migrations/inspect", "post")
+    assert "local service" in problem(start().post(f"{V1}/migrations/inspect", json={"source": "evernote",
+                                                                                      "path": str(EVERNOTE)}),
+                                      403, "forbidden", "/migrations/inspect", "post")["detail"]
+    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == 0
+
+
+def test_amemo_migrate_notion_and_evernote(run, kb, notion_parts):
+    code, out, err = run("migrate", "notion", str(notion_parts), "--dry-run")
+    assert code == 0, err
+    assert "notes 6, records to make 6" in out and "Not moved: database — 1" in out
+    assert kb.execute("SELECT count(*) FROM atom").fetchone()[0] == 0
+    code, out, err = run("migrate", "notion", str(notion_parts), "--name", "Из Notion", "--json")
+    assert code == 0, err
+    assert js(out)["counts"]["atoms"] == 6 and js(out)["counts"]["links"] == 5
+    books = [str(EVERNOTE / "Рабочий блокнот.enex"), str(EVERNOTE / "Личное.enex")]
+    code, out, err = run("migrate", "evernote", *books, "--name", "Из Evernote", "--json")
+    assert code == 0, err
+    done = js(out)
+    assert done["counts"]["atoms"] == 6 and done["counts"]["links"] == 1 and done["counts"]["files"] == 3
+    code, out, err = run("migrate", "evernote", *books, "--into", done["crystal"]["id"])
+    assert code == 0 and "unchanged 6" in out, err
+    code, _, err = run("migrate", "evernote", str(EVERNOTE / "нет.enex"), "--dry-run")
+    assert code != 0 and "no such file" in err
````

- [ ] **Step 2: See it fail in CI** — push the test alone only if you want the red run; otherwise go on (tests are not run locally).

- [ ] **Step 3: Implement**

Change `amemo/api.py`:

````diff
diff --git a/amemo/api.py b/amemo/api.py
index 14b2bd5..7f50a47 100644
--- a/amemo/api.py
+++ b/amemo/api.py
@@ -42,7 +42,8 @@ from psycopg.types.json import Jsonb
 from . import __version__, authorship, backup, bundle, check, db, folders, forms, lang, lookup, mine, objects, \
     private, profile, recipes, records, review, tasks, usefulness, vocab
 from . import attachments, crystals, identity, link_review, migrate, notes_md, verbatim
-from .migrate import obsidian as migrate_obsidian, writer as migrate_writer
+from .migrate import evernote as migrate_evernote, notion as migrate_notion, obsidian as migrate_obsidian, \
+    writer as migrate_writer
 from .anthology import default_title as default_anthology_title, export as anthology_export
 from .check import level1
 from .ids import uuid7
@@ -2408,7 +2409,8 @@ def upload_finish(state: Path, upload_id: str, part: Path, *, owner: str, quota:
     Не подборка (не zip, нет манифеста, вредный архив) — BundleError (422), и загрузка удаляется. Распакованная
     загрузка сверх предела места владельца (quota) — QuotaExceeded, и она тоже удаляется. Заметки Markdown — один
     .md (filename) или zip без манифеста с .md внутри (хранилище Obsidian, выгрузка notes_md): отчёт notes_md.inspect,
-    import_ потом вливает их как заметки."""
+    import_ потом вливает их как заметки. Выгрузки для переноса (POST /migrations): один .enex (filename) — файл в
+    папке загрузки как есть; zip с .enex или с частями .zip выгрузки Notion — отчёт _export_report."""
     folder = Path(state) / UPLOADS / upload_id
     try:
         folder.mkdir()
@@ -2416,11 +2418,15 @@ def upload_finish(state: Path, upload_id: str, part: Path, *, owner: str, quota:
             root = folder / UPLOAD_DIR
             root.mkdir()
             os.replace(part, root / (notes_md._safe(Path(filename).stem, "заметка") + ".md"))
+        elif filename and filename.lower().endswith(".enex") and not zipfile.is_zipfile(part):
+            root = folder / UPLOAD_DIR
+            root.mkdir()
+            os.replace(part, root / (notes_md._safe(Path(filename).stem, "Evernote") + ".enex"))
         else:
             root = bundle.unpack(part, folder / UPLOAD_DIR)
             Path(part).unlink()
         _within_quota(state, owner, quota, folder, "bundle upload")
-        report = notes_md.inspect(root) if notes_md.is_notes(root) else bundle.inspect(root)
+        report = notes_md.inspect(root) if notes_md.is_notes(root) else _export_report(root) or bundle.inspect(root)
         _write_meta(folder, {"owner": owner, "created_at": _now()})
     except BaseException:
         _remove(folder)
@@ -2429,6 +2435,20 @@ def upload_finish(state: Path, upload_id: str, part: Path, *, owner: str, quota:
     return {"upload_id": upload_id, "report": _jsonable(report)}
 
 
+def _export_report(root: Path) -> dict | None:
+    """Отчёт загрузки выгрузки другой программы (не подборки): блокноты Evernote (.enex) или части выгрузки Notion
+    (.zip наверху); иначе None — тогда это должна быть подборка."""
+    if (root / "manifest.json").is_file():
+        return None
+    top, _ = migrate.unpacked_root(root)
+    enex = [f for f in top.rglob("*.enex") if f.is_file() and not f.is_symlink()]
+    parts = [f for f in top.iterdir() if f.suffix.lower() == ".zip" and f.is_file() and not f.is_symlink()]
+    if not enex and not parts:
+        return None
+    return {"format": "enex" if enex else "parts", "counts": {"files": len(enex or parts)}, "ok": True,
+            "damaged": [], "unexpected": []}
+
+
 def bundle_import(conn: psycopg.Connection, store: ObjectStore, state: Path, upload_id, *, agent: str, owner: str,
                   trust=None, dry_run=None, can_write: bool = True, docs: Path | None = None, crystal=None) -> dict:
     """Imported: bundle.import_ своей загрузки. dry_run по умолчанию — да (план без записи). Настоящий импорт
@@ -2460,31 +2480,101 @@ def bundle_import(conn: psycopg.Connection, store: ObjectStore, state: Path, upl
 
 # --- перенос из других программ (amemo.migrate, спецификация 2026-12-13-amemo-migration-obsidian-design) ---
 
-MIGRATION_SOURCES = ("obsidian",)
+MIGRATION_SOURCES = ("obsidian", "notion", "evernote")
+MIGRATION_UPLOADS = 100             # загрузок .enex в одном переносе Evernote
+WORK_DIR = "work"                   # рабочая папка источника в папке загрузки: части Notion, ресурсы Evernote
+
+
+def _migration_work(state: Path, owner: str, key: str) -> Path:
+    """Рабочая папка чтения папки по пути: служебная загрузка владельца (живёт сутки, как загрузка; убирает sweep).
+    id — из владельца и пути, так что повторный просмотр той же папки её переиспользует."""
+    wid = str(uuid.uuid5(uuid.NAMESPACE_URL, f"amemo-migration\x00{owner}\x00{key}"))
+    folder = Path(state) / UPLOADS / wid
+    try:
+        _stored(state, UPLOADS, wid, owner)
+    except Missing:
+        _remove(folder)
+        folder.mkdir(parents=True)
+        _write_meta(folder, {"owner": owner, "created_at": _now()})
+    return folder / WORK_DIR
+
+
+def _read_kind(kind: str, roots: list[Path], work: Path, *, name: str | None = None) -> migrate.Source:
+    """Прочитать источник kind: Obsidian и Notion — одна папка (Notion — ещё и .zip выгрузки у CLI), Evernote —
+    файлы .enex и папки с ними."""
+    if kind == "evernote":
+        return migrate_evernote.read(roots, work, name=name)
+    root = roots[0]
+    if kind == "notion":
+        if root.is_file():                                  # CLI: amemo migrate notion export.zip
+            dest = work / "zip"
+            shutil.rmtree(dest, ignore_errors=True)
+            work.mkdir(parents=True, exist_ok=True)
+            try:
+                bundle.unpack(root, dest)
+            except bundle.BundleError as e:
+                raise migrate.MigrationError(str(e), code="too_large" if "limit" in str(e) else "invalid") from None
+            top, folder = migrate.unpacked_root(dest)
+            return migrate_notion.read(top, work, name=folder or root.stem)
+        return migrate_notion.read(root, work, name=name or root.name)
+    return migrate_obsidian.read(root, name=name)
+
+
+def _local_paths(paths) -> list[Path]:
+    """Пути CLI: абсолютные, существующие; иначе MigrationError."""
+    if not isinstance(paths, list) or not paths:
+        raise BadRequest("paths: one or more files or folders are required")
+    out = []
+    for p in paths:
+        if not isinstance(p, str) or not p.strip() or "\x00" in p:
+            raise BadRequest("paths: a file or folder path is required")
+        path = Path(p.strip()).expanduser()
+        if not path.is_absolute():
+            raise migrate.MigrationError(f"{p}: an absolute path is required")
+        if not path.exists():
+            raise migrate.MigrationError(f"{p}: no such file or folder", code="not_found")
+        out.append(path.resolve())
+    return out
 
 
-def _migration_source(state: Path, *, source, path, upload_id, owner: str, local_owner: bool) -> migrate.Source:
-    """Прочитать источник: папку на этой машине (path) или распакованную загрузку (upload_id, как у подборок).
+def _migration_source(state: Path, *, source, path, upload_id, owner: str, local_owner: bool, paths=None,
+                      work: Path | None = None) -> migrate.Source:
+    """Прочитать источник source (obsidian по умолчанию, notion, evernote): папку на этой машине (path), загрузку
+    (upload_id, как у подборок; у Evernote — и список загрузок .enex) или пути CLI (paths, с временной work).
     Папку по пути читает только владелец локальной службы (local_owner): у службы на сервере и у модели — 403."""
-    _enum(source, "source", MIGRATION_SOURCES, default="obsidian")
+    kind = _enum(source, "source", MIGRATION_SOURCES, default="obsidian")
+    if paths is not None:
+        if not local_owner or work is None:
+            raise Forbidden("files are read by their paths only by the command line on this machine")
+        return _read_kind(kind, _local_paths(paths), Path(work))
     if (path is None) == (upload_id is None):
         raise BadRequest("exactly one of path (a folder on this machine) and upload_id (POST /bundles/inspect) is "
                          "required")
     if path is not None:
         if not local_owner:
-            raise Forbidden("a folder is read by its path only for the owner of the local service: upload a .zip "
-                            "of the vault instead (POST /bundles/inspect, then upload_id)")
-        return migrate_obsidian.read(migrate.folder_root(_str(path, "path")))
-    folder, _ = _stored(state, UPLOADS, upload_id, owner)
-    root, top = migrate.unpacked_root(folder / UPLOAD_DIR)
+            raise Forbidden("a folder is read by its path only for the owner of the local service: upload the "
+                            "export instead (POST /bundles/inspect, then upload_id)")
+        root = migrate.folder_root(_str(path, "path"))
+        if kind == "obsidian":
+            return migrate_obsidian.read(root)
+        return _read_kind(kind, [root], _migration_work(state, owner, f"{kind}:{root}"))
+    ids = upload_id if isinstance(upload_id, list) else [upload_id]
+    if not ids or len(ids) > MIGRATION_UPLOADS or (len(ids) > 1 and kind != "evernote"):
+        raise BadRequest(f"upload_id: one upload, or for evernote a list of 1–{MIGRATION_UPLOADS} uploads")
+    folders = [_stored(state, UPLOADS, i, owner)[0] for i in ids]
+    if kind == "evernote":
+        return _read_kind(kind, [f / UPLOAD_DIR for f in folders], folders[0] / WORK_DIR)
+    root, top = migrate.unpacked_root(folders[0] / UPLOAD_DIR)
+    if kind == "notion":
+        return _read_kind(kind, [root], folders[0] / WORK_DIR, name=top)
     return migrate_obsidian.read(root, name=top or "Obsidian")
 
 
 def migration_inspect(conn: psycopg.Connection, state: Path, *, agent: str, owner: str, local_owner: bool,
-                      source=None, path=None, upload_id=None) -> dict:
+                      source=None, path=None, upload_id=None, paths=None, work: Path | None = None) -> dict:
     """MigrationPreview: что перенос заберёт и что не сможет; в базу ничего не пишет."""
     read = _migration_source(state, source=source, path=path, upload_id=upload_id, owner=owner,
-                             local_owner=local_owner)
+                             local_owner=local_owner, paths=paths, work=work)
     return _jsonable(migrate_writer.preview(conn, read, agent=agent))
 
 
@@ -2530,9 +2620,11 @@ def migration_stop(runs, run_id, *, owner: str) -> dict:
     return _jsonable(found)
 
 
-def migration_run(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, *, agent: str, path, name=None,
-                  crystal=None, source=None) -> dict:
-    """Перенос папки на этой машине сразу, без фона (CLI amemo migrate): ответ — итоговый отчёт writer.write."""
-    read = _migration_source(Path("."), source=source, path=path, upload_id=None, owner=agent, local_owner=True)
+def migration_run(conn: psycopg.Connection, store: ObjectStore, docs: Path | None, *, agent: str, path=None,
+                  name=None, crystal=None, source=None, paths=None, work: Path | None = None) -> dict:
+    """Перенос с этой машины сразу, без фона (CLI amemo migrate): папка path (Obsidian) или файлы и папки paths с
+    рабочей папкой work (Notion, Evernote); ответ — итоговый отчёт writer.write."""
+    read = _migration_source(Path("."), source=source, path=path, upload_id=None, owner=agent, local_owner=True,
+                             paths=paths, work=work)
     target = _migration_target(conn, agent=agent, can_write=True, name=name, crystal=crystal)
     return _jsonable(migrate_writer.write(conn, store, docs, read, crystal=target["id"], agent=agent))
````

- [ ] **Step 4: Implement**

Change `amemo/service/http-v1.openapi.yaml`:

````diff
diff --git a/amemo/service/http-v1.openapi.yaml b/amemo/service/http-v1.openapi.yaml
index 6e2d296..edc8d60 100644
--- a/amemo/service/http-v1.openapi.yaml
+++ b/amemo/service/http-v1.openapi.yaml
@@ -1604,7 +1604,7 @@ paths:
     post:
       tags: [bundles]
       operationId: inspectMigration
-      summary: "amemo.migrate: preview of moving an Obsidian vault into amemo — what is taken and what is not; writes nothing to the base. The source is a folder on this machine (path: only the owner of the local service, otherwise 403 forbidden) or an uploaded .zip (upload_id from POST /bundles/inspect)"
+      summary: "amemo.migrate: preview of moving an Obsidian vault, a Notion export or Evernote notebooks into amemo — what is taken and what is not; writes nothing to the base. The source is a folder on this machine (path: only the owner of the local service, otherwise 403 forbidden) or an upload (upload_id from POST /bundles/inspect: a .zip, or for evernote one or more .enex)"
       requestBody:
         required: true
         content:
@@ -1612,9 +1612,9 @@ paths:
             schema:
               type: object
               properties:
-                source: { type: string, enum: [obsidian], default: obsidian }
-                path: { type: string, description: "Absolute path of the vault folder on the machine of the service" }
-                upload_id: { type: string, description: "An uploaded .zip of the vault (POST /bundles/inspect)" }
+                source: { $ref: "#/components/schemas/MigrationSource" }
+                path: { type: string, description: "Absolute path of the folder on the machine of the service: the vault, the unpacked Notion export, or a folder of .enex files" }
+                upload_id: { $ref: "#/components/schemas/MigrationUpload" }
       responses:
         "200": { description: OK, content: { application/json: { schema: { $ref: "#/components/schemas/MigrationPreview" } } } }
         "403": { $ref: "#/components/responses/Problem" }
@@ -1626,7 +1626,7 @@ paths:
     post:
       tags: [bundles]
       operationId: startMigration
-      summary: "amemo.migrate: move a vault into a new crystal (name) or again into an existing one (crystal) to pull changes or continue an interrupted run. The source is read and the crystal is made before the answer; the notes are written in the background — GET /migrations/{id}. Only a person with a writable login (403 forbidden / read_only); a taken name — 409 crystal_exists"
+      summary: "amemo.migrate: move a vault, a Notion export or Evernote notebooks into a new crystal (name) or again into an existing one (crystal) to pull changes or continue an interrupted run. The source is read and the crystal is made before the answer; the notes are written in the background — GET /migrations/{id}. Only a person with a writable login (403 forbidden / read_only); a taken name — 409 crystal_exists"
       requestBody:
         required: true
         content:
@@ -1634,9 +1634,9 @@ paths:
             schema:
               type: object
               properties:
-                source: { type: string, enum: [obsidian], default: obsidian }
+                source: { $ref: "#/components/schemas/MigrationSource" }
                 path: { type: string }
-                upload_id: { type: string }
+                upload_id: { $ref: "#/components/schemas/MigrationUpload" }
                 name: { type: string, description: "Name of the new crystal" }
                 crystal: { type: string, format: uuid, description: "An existing crystal (repeated migration)" }
       responses:
@@ -3207,6 +3207,18 @@ components:
         report: { type: object }
         complete: { type: boolean }
 
+    MigrationSource:
+      type: string
+      enum: [obsidian, notion, evernote]
+      default: obsidian
+      description: "The program the notes come from: an Obsidian vault (a folder or .zip), a Notion «Markdown & CSV» export (.zip, also an outer .zip of Part-N.zip files), Evernote notebooks (.enex files or a .zip of them)"
+
+    MigrationUpload:
+      description: "An upload from POST /bundles/inspect; for evernote also a list of uploads (one .enex each)"
+      oneOf:
+        - { type: string }
+        - { type: array, minItems: 1, maxItems: 100, items: { type: string } }
+
     MigrationCounts:
       type: object
       description: "Numbers of a migration preview or report"
@@ -3226,7 +3238,7 @@ components:
 
     MigrationUnsupported:
       type: array
-      description: "What is not moved: a line per kind (canvas, base, dataview, templater, block_ref, settings) with the number of files or places"
+      description: "What is not moved: a line per kind with the number of files or places. Obsidian: canvas, base, dataview, templater, block_ref, settings; Notion: database (views, formulas and the CSV), embed; Evernote: encrypted, reminder, missing_media"
       items:
         type: object
         required: [kind, count]
@@ -3248,7 +3260,7 @@ components:
       required: [source, name, counts, dangling, unused, unsupported, rejected, warnings]
       properties:
         source: { type: string }
-        name: { type: string, description: "Suggested crystal name — the name of the vault folder" }
+        name: { type: string, description: "Suggested crystal name: the vault folder, the top Notion page or folder without its id, the notebook" }
         counts: { $ref: "#/components/schemas/MigrationCounts" }
         dangling:
           type: array
````

- [ ] **Step 5: Implement**

Change `amemo/cli/commands/migrate.py`:

````diff
diff --git a/amemo/cli/commands/migrate.py b/amemo/cli/commands/migrate.py
index 44b0285..c2bbb0b 100644
--- a/amemo/cli/commands/migrate.py
+++ b/amemo/cli/commands/migrate.py
@@ -1,25 +1,40 @@
-"""amemo migrate — перенос заметок из другой программы в кристалл (amemo.migrate, спецификация
-2026-12-13-amemo-migration-obsidian-design).
+"""amemo migrate — перенос заметок из другой программы в кристалл (amemo.migrate, спецификации
+2026-12-13-amemo-migration-obsidian-design и 2026-12-14-amemo-migration-notion-evernote-design).
 
 amemo migrate obsidian PATH --name ИМЯ — папка хранилища Obsidian на этой машине → новый кристалл, сразу, без фона
 службы; --into КРИСТАЛЛ — снова в существующий (подтянуть изменения или продолжить прерванный перенос); --dry-run —
-только просмотр, в базу ничего не пишется. Переносит только человек, как в службе (api.migration_run); ошибки — по
-общей таблице кодов. Архив .zip CLI не распаковывает: его загружает интерфейс (POST /bundles/inspect)."""
+только просмотр, в базу ничего не пишется. amemo migrate notion FILE — .zip выгрузки Notion (или её распакованная
+папка); amemo migrate evernote FILE... — блокноты .enex (или папки с ними). Части выгрузки Notion и ресурсы Evernote
+кладутся во временную папку, которая удаляется после команды. Переносит только человек, как в службе
+(api.migration_run); ошибки — по общей таблице кодов."""
 from __future__ import annotations
 
+import tempfile
 from pathlib import Path
 
 from ..errors import USAGE, CliError
 from . import add, group
 
 
+def _target(p) -> None:
+    p.add_argument("--name", metavar="NAME", help="the name of the new crystal")
+    p.add_argument("--into", metavar="CRYSTAL", help="an existing crystal: pull changes or continue a migration")
+    p.add_argument("--dry-run", action="store_true", help="only show what would be moved; nothing is written")
+
+
 def register(sub, shared) -> None:
     _, inner = group(sub, shared, "migrate", "Move notes from another program into a crystal")
     p = add(inner, shared, "obsidian", "Move an Obsidian vault folder into a new crystal (person only)", run_obsidian)
     p.add_argument("path", metavar="PATH", help="the vault folder on this machine")
-    p.add_argument("--name", metavar="NAME", help="the name of the new crystal")
-    p.add_argument("--into", metavar="CRYSTAL", help="an existing crystal: pull changes or continue a migration")
-    p.add_argument("--dry-run", action="store_true", help="only show what would be moved; nothing is written")
+    _target(p)
+    p = add(inner, shared, "notion", "Move a Notion export (Markdown & CSV) into a new crystal (person only)",
+            run_notion)
+    p.add_argument("path", metavar="FILE", help="the export .zip (or its unpacked folder) on this machine")
+    _target(p)
+    p = add(inner, shared, "evernote", "Move Evernote notebooks (.enex) into a new crystal (person only)",
+            run_evernote)
+    p.add_argument("paths", metavar="FILE", nargs="+", help="the .enex files (or folders of them) on this machine")
+    _target(p)
 
 
 def _preview(d: dict) -> str:
@@ -48,18 +63,36 @@ def _report(d: dict) -> str:
     return "\n".join(lines)
 
 
-def run_obsidian(ctx, args) -> int:
+def _run(ctx, args, *, source: str, path: str | None = None, paths: list[str] | None = None,
+         work: Path | None = None) -> int:
     from ... import api
 
-    path = str(Path(args.path).expanduser().absolute())
     conn = ctx.connect()
     if args.dry_run:
         ctx.emit(api.migration_inspect(conn, ctx.settings.state, agent=ctx.agent, owner=ctx.agent, local_owner=True,
-                                       path=path), _preview)
+                                       source=source, path=path, paths=paths, work=work), _preview)
         return 0
     if (args.name is None) == (args.into is None):
         raise CliError("exactly one of --name (a new crystal) and --into (an existing one) is required",
                        exit=USAGE, code="usage")
-    ctx.emit(api.migration_run(conn, ctx.store(), ctx.settings.docs, agent=ctx.agent, path=path, name=args.name,
-                               crystal=args.into), _report)
+    ctx.emit(api.migration_run(conn, ctx.store(), ctx.settings.docs, agent=ctx.agent, source=source, path=path,
+                               paths=paths, work=work, name=args.name, crystal=args.into), _report)
     return 0
+
+
+def _absolute(path: str) -> str:
+    return str(Path(path).expanduser().absolute())
+
+
+def run_obsidian(ctx, args) -> int:
+    return _run(ctx, args, source="obsidian", path=_absolute(args.path))
+
+
+def run_notion(ctx, args) -> int:
+    with tempfile.TemporaryDirectory(prefix="amemo-migrate-") as tmp:
+        return _run(ctx, args, source="notion", paths=[_absolute(args.path)], work=Path(tmp))
+
+
+def run_evernote(ctx, args) -> int:
+    with tempfile.TemporaryDirectory(prefix="amemo-migrate-") as tmp:
+        return _run(ctx, args, source="evernote", paths=[_absolute(p) for p in args.paths], work=Path(tmp))
````

- [ ] **Step 6: Generate**

Copy the contract to `docs/api/http-v1.openapi.yaml` (the two files are identical) and regenerate the web types: `cd web && npm ci && npm run api:types` (CI runs `npm run api:check`).

- [ ] **Step 7: Lint**

Run: `.venv/bin/ruff check amemo tests` and, for web files, `cd web && npx biome check src tools && npx tsc --noEmit -p .`
Expected: no errors.

- [ ] **Commit**

```bash
git add 'amemo/api.py' 'amemo/service/http-v1.openapi.yaml' 'amemo/cli/commands/migrate.py' 'tests/test_service_migrate.py' 'docs/api/http-v1.openapi.yaml' 'web/src/api/schema.d.ts'
printf '%s\n\n%s\n' 'feat(migrate): Notion and Evernote in the migrations API and CLI' 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>' > /tmp/msg
git commit -F /tmp/msg
```

- [ ] **Push and watch CI**

Run (tests run only in GitHub Actions):

```bash
git push
gh pr checks --watch
```

Expected: all checks green. If checks hang without starting, close and reopen the draft PR.

### Task 6: Settings flow — choose the app first

**Files:**
- Modify: `web/src/api/queries/migrations.ts`
- Modify: `web/src/features/crystals/MigrationFlow.tsx`
- Modify: `web/src/features/crystals/migration.css`
- Modify: `web/src/i18n/ru.json`
- Modify: `web/src/i18n/en.json`
- Modify: `web/src/mocks/crystals.ts`
- Test: `web/src/features/crystals/MigrationFlow.test.tsx`

- [ ] **Step 1: Write the failing test**

Change `web/src/features/crystals/MigrationFlow.test.tsx`:

````diff
diff --git a/web/src/features/crystals/MigrationFlow.test.tsx b/web/src/features/crystals/MigrationFlow.test.tsx
index 076b1e7..59c8216 100644
--- a/web/src/features/crystals/MigrationFlow.test.tsx
+++ b/web/src/features/crystals/MigrationFlow.test.tsx
@@ -18,8 +18,8 @@ afterEach(() => {
 async function openFlow() {
   const user = userEvent.setup();
   await renderWithApp(<CrystalsSection />);
-  await user.click(await screen.findByRole("button", { name: "Переехать из Obsidian" }));
-  expect(await screen.findByRole("heading", { name: "Переезд из Obsidian" })).toBeInTheDocument();
+  await user.click(await screen.findByRole("button", { name: "Переехать из другого приложения" }));
+  expect(await screen.findByRole("heading", { name: "Переезд из другого приложения" })).toBeInTheDocument();
   return user;
 }
 
@@ -30,12 +30,95 @@ test("the folder path is offered only to the owner of the local service; a .zip
   expect(screen.getByRole("button", { name: "Выбрать файл" })).toBeInTheDocument();
 });
 
+test("the first step offers three apps; Obsidian is chosen, the others change the texts and the files taken", async () => {
+  const user = await openFlow();
+  const apps = screen.getByRole("radiogroup", { name: "Откуда переезжаем" });
+  expect(
+    within(apps)
+      .getAllByRole("radio")
+      .map((r) => r.getAttribute("value")),
+  ).toEqual(["obsidian", "notion", "evernote"]);
+  expect(within(apps).getByRole("radio", { name: /Obsidian/ })).toBeChecked();
+  expect(screen.getByText("Папки .obsidian, .trash и .git пропускаются.")).toBeInTheDocument();
+  await user.click(within(apps).getByRole("radio", { name: /Notion/ }));
+  expect(screen.getByText("Архив выгрузки .zip")).toBeInTheDocument();
+  expect(screen.getByLabelText("Архив выгрузки .zip")).toHaveAttribute("accept", ".zip,application/zip");
+  await user.click(within(apps).getByRole("radio", { name: /Evernote/ }));
+  const files = screen.getByLabelText("Файлы .enex");
+  expect(files).toHaveAttribute("accept", ".enex,.zip,application/zip");
+  expect(files).toHaveAttribute("multiple");
+  expect(
+    screen.getByText("Зашифрованный текст, напоминания и история заметок не переносятся."),
+  ).toBeInTheDocument();
+});
+
+test("several .enex files are uploaded one by one and previewed as one Evernote source", async () => {
+  const sent: unknown[] = [];
+  let n = 0;
+  server.use(
+    http.post("*/api/v1/bundles/inspect", () => HttpResponse.json({ upload_id: `up-${++n}`, report: {} })),
+    http.post("*/api/v1/migrations/inspect", async ({ request }) => {
+      sent.push(await request.json());
+      return HttpResponse.json({
+        source: "evernote",
+        name: "Evernote",
+        counts: {
+          notes: 6,
+          atoms: 6,
+          folders: 2,
+          tags: 4,
+          links: 1,
+          dangling: 2,
+          files: 3,
+          unused: 1,
+          rejected: 0,
+        },
+        dangling: [],
+        unused: [],
+        unsupported: [
+          { kind: "encrypted", count: 1 },
+          { kind: "reminder", count: 1 },
+        ],
+        rejected: [],
+        warnings: [],
+      });
+    }),
+  );
+  const user = await openFlow();
+  await user.click(screen.getByRole("radio", { name: /Evernote/ }));
+  await user.upload(screen.getByLabelText("Файлы .enex"), [
+    new File(["<en-export/>"], "Работа.enex", { type: "application/xml" }),
+    new File(["<en-export/>"], "Личное.enex", { type: "application/xml" }),
+  ]);
+  expect(await screen.findByRole("heading", { name: "Переезд из Evernote" })).toBeInTheDocument();
+  expect(sent).toEqual([{ source: "evernote", upload_id: ["up-1", "up-2"] }]);
+  expect(screen.getByText("Работа.enex, Личное.enex")).toBeInTheDocument();
+  expect(screen.getByText("Зашифрованный текст")).toBeInTheDocument();
+  expect(screen.getByText("Напоминания")).toBeInTheDocument();
+  expect(screen.getByLabelText("Имя нового кристалла")).toHaveValue("Evernote");
+});
+
+test("a Notion folder: the preview names the app and its not-carried kinds", async () => {
+  asLocalOwner();
+  const user = await openFlow();
+  await user.click(screen.getByRole("radio", { name: /Notion/ }));
+  await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Export-1");
+  await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
+  expect(await screen.findByRole("heading", { name: "Переезд из Notion" })).toBeInTheDocument();
+  expect(screen.getByText("2 заметки не пройдут проверку и останутся в Notion")).toBeInTheDocument();
+  expect(screen.getByText("Базы данных: виды, формулы и сам CSV")).toBeInTheDocument();
+  expect(screen.getByText("Встраивания внешних сервисов")).toBeInTheDocument();
+  await user.click(screen.getByRole("button", { name: "Изменить" }));
+  expect(screen.getByRole("radio", { name: /Notion/ })).toBeChecked();
+});
+
 test("preview with the service's numbers, the name of the new crystal, the run and «Остановить»", async () => {
   asLocalOwner();
   const user = await openFlow();
   await user.type(await screen.findByLabelText("Папка на этом компьютере"), "/home/sample/Vault");
   await user.click(screen.getByRole("button", { name: "Выбрать папку" }));
   expect(await screen.findByText("Шаг 2 из 3 · Просмотр")).toBeInTheDocument();
+  expect(screen.getByRole("heading", { name: "Переезд из Obsidian" })).toBeInTheDocument();
   const notes = screen.getByText("Заметки").closest(".migr__line") as HTMLElement;
   expect(notes).toHaveTextContent("208 из 212");
   expect(screen.getByText("2 заметки не пройдут проверку и останутся в Obsidian")).toBeInTheDocument();
````

- [ ] **Step 2: See it fail in CI** — push the test alone only if you want the red run; otherwise go on (tests are not run locally).

- [ ] **Step 3: Implement**

Change `web/src/api/queries/migrations.ts`:

````diff
diff --git a/web/src/api/queries/migrations.ts b/web/src/api/queries/migrations.ts
index 227afdc..1e1d8bd 100644
--- a/web/src/api/queries/migrations.ts
+++ b/web/src/api/queries/migrations.ts
@@ -1,18 +1,22 @@
-// Moving an Obsidian vault into a new crystal (spec 2026-12-13-amemo-migration-obsidian-design): the source is a
-// folder on the machine of the service (the person of the local service only) or an uploaded .zip; a preview writes
-// nothing; the run goes in the background and can be stopped and continued into the same crystal.
+// Moving notes from another app into a new crystal (specs 2026-12-13-amemo-migration-obsidian-design and
+// 2026-12-14-amemo-migration-notion-evernote-design): Obsidian, Notion or Evernote. The source is a folder on the
+// machine of the service (the person of the local service only) or uploaded files (.zip; for Evernote one or more
+// .enex); a preview writes nothing; the run goes in the background and can be stopped and continued into the same
+// crystal.
 import { queryOptions } from "@tanstack/react-query";
 import { apiFetch } from "../auth";
 import { api, data, langHeaders } from "../client";
 import { problemFromResponse } from "../errors";
 import type { components } from "../schema";
 
-export type MigrationSource = { path: string } | { upload_id: string };
+export type MigrationKind = "obsidian" | "notion" | "evernote";
+export const MIGRATION_KINDS: MigrationKind[] = ["obsidian", "notion", "evernote"];
+export type MigrationSource = { path: string } | { upload_id: string | string[] };
 export type MigrationPreview = components["schemas"]["MigrationPreview"];
 export type Migration = components["schemas"]["Migration"];
 
 export const migrationApi = {
-  /** Upload a .zip of the vault (POST /bundles/inspect); the answer's upload_id is the source. */
+  /** Upload one file of the source (POST /bundles/inspect); the answer's upload_id is (a part of) the source. */
   upload: async (file: File): Promise<string> => {
     const fd = new FormData();
     fd.append("file", file);
@@ -24,11 +28,14 @@ export const migrationApi = {
     if (!res.ok) throw await problemFromResponse(res);
     return ((await res.json()) as { upload_id: string }).upload_id;
   },
-  inspect: async (source: MigrationSource) =>
-    data(await api.POST("/migrations/inspect", { body: { source: "obsidian", ...source } })),
+  inspect: async (kind: MigrationKind, source: MigrationSource) =>
+    data(await api.POST("/migrations/inspect", { body: { source: kind, ...source } })),
   /** Into a new crystal (name) or again into an existing one (crystal) to continue or pull changes. */
-  start: async (source: MigrationSource, target: { name: string } | { crystal: string }) =>
-    data(await api.POST("/migrations", { body: { source: "obsidian", ...source, ...target } })),
+  start: async (
+    kind: MigrationKind,
+    source: MigrationSource,
+    target: { name: string } | { crystal: string },
+  ) => data(await api.POST("/migrations", { body: { source: kind, ...source, ...target } })),
   stop: async (id: string) => data(await api.POST("/migrations/{id}/stop", { params: { path: { id } } })),
 };
 
````

- [ ] **Step 4: Implement**

Change `web/src/features/crystals/MigrationFlow.tsx`:

````diff
diff --git a/web/src/features/crystals/MigrationFlow.tsx b/web/src/features/crystals/MigrationFlow.tsx
index 91f302e..3100940 100644
--- a/web/src/features/crystals/MigrationFlow.tsx
+++ b/web/src/features/crystals/MigrationFlow.tsx
@@ -1,17 +1,20 @@
-// «Переезд из Obsidian» in the settings section «Кристаллы» (Figma M-01…M-07): source (a folder on the machine of
-// the local service, or a .zip), a preview of what is taken and what cannot be carried, the name of the new crystal,
+// «Переезд из другого приложения» in the settings section «Кристаллы» (Figma M-01…M-07): the app (Obsidian, Notion,
+// Evernote) and its source (a folder on the machine of the local service, or uploaded files), a preview of what is taken and what cannot be carried, the name of the new crystal,
 // the run in the background with «Остановить», the result and the notes that were not accepted. A stopped or broken
 // run continues by starting it again into the same crystal. Numbers are the service's.
 import { Button } from "@heroui/react";
 import { useQuery, useQueryClient } from "@tanstack/react-query";
 import { useNavigate } from "@tanstack/react-router";
 import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
+import { Radio, RadioGroup } from "react-aria-components";
 import { useTranslation } from "react-i18next";
 import { ApiError, errorText } from "../../api/errors";
 import { q } from "../../api/queries";
 import { refreshCrystals } from "../../api/queries/crystals";
 import {
+  MIGRATION_KINDS,
   type Migration,
+  type MigrationKind,
   type MigrationPreview,
   type MigrationSource,
   migrationApi,
@@ -26,10 +29,11 @@ import { settingsWindow } from "../settings/store";
 import { rememberCrystal, useCrystal } from "./choice";
 import "./migration.css";
 
-/** What was chosen: the source as the service takes it and how to show it. */
-type Picked = { source: MigrationSource; label: string; zip: boolean };
+/** What was chosen: the app, the source as the service takes it and how to show it (kind is absent in a run saved
+ * before Notion and Evernote — it was Obsidian). */
+type Picked = { kind?: MigrationKind; source: MigrationSource; label: string; zip: boolean };
 type Step =
-  | { kind: "source" }
+  | { kind: "source"; app?: MigrationKind }
   | { kind: "busy"; picked?: Picked }
   | { kind: "preview"; picked: Picked; preview: MigrationPreview }
   | { kind: "run"; picked: Picked; id: string; rejected?: boolean }
@@ -73,7 +77,32 @@ export const useMigrationOpen = () =>
     () => false,
   );
 
-const UNSUPPORTED = ["dataview", "templater", "canvas", "base", "block_ref", "settings"];
+const UNSUPPORTED = [
+  "dataview",
+  "templater",
+  "canvas",
+  "base",
+  "block_ref",
+  "settings",
+  "database",
+  "embed",
+  "encrypted",
+  "reminder",
+  "missing_media",
+];
+/** App names are names, not words: the same in every language. */
+export const APP: Record<MigrationKind, string> = {
+  obsidian: "Obsidian",
+  notion: "Notion",
+  evernote: "Evernote",
+};
+/** What the file picker takes for each app: Evernote takes several .enex at once. */
+const ACCEPT: Record<MigrationKind, string> = {
+  obsidian: ".zip,application/zip",
+  notion: ".zip,application/zip",
+  evernote: ".enex,.zip,application/zip",
+};
+const kindOf = (picked?: Picked): MigrationKind => picked?.kind ?? "obsidian";
 
 export function MigrationFlow({ onExit }: { onExit: () => void }) {
   const { t } = useTranslation();
@@ -89,24 +118,31 @@ export function MigrationFlow({ onExit }: { onExit: () => void }) {
   const inspect = async (picked: Picked) => {
     setStep({ kind: "busy", picked });
     try {
-      setStep({ kind: "preview", picked, preview: await migrationApi.inspect(picked.source) });
+      setStep({
+        kind: "preview",
+        picked,
+        preview: await migrationApi.inspect(kindOf(picked), picked.source),
+      });
     } catch (e) {
       fail(e, picked, () => void inspect(picked));
     }
   };
-  const upload = async (file: File) => {
-    setStep({ kind: "busy" });
+  // one upload per file; several .enex make one Evernote source
+  const upload = async (app: MigrationKind, files: File[]) => {
+    setStep({ kind: "busy", picked: { kind: app, source: { upload_id: "" }, label: "", zip: true } });
     try {
-      const id = await migrationApi.upload(file);
-      await inspect({ source: { upload_id: id }, label: file.name, zip: true });
+      const ids: string[] = [];
+      for (const file of files) ids.push(await migrationApi.upload(file));
+      const source = { upload_id: ids.length === 1 ? (ids[0] as string) : ids };
+      await inspect({ kind: app, source, label: files.map((f) => f.name).join(", "), zip: true });
     } catch (e) {
-      fail(e, undefined, () => void upload(file));
+      fail(e, undefined, () => void upload(app, files));
     }
   };
   const start = async (picked: Picked, target: { name: string } | { crystal: string }) => {
     setStep({ kind: "busy", picked });
     try {
-      const run = await migrationApi.start(picked.source, target);
+      const run = await migrationApi.start(kindOf(picked), picked.source, target);
       saveRun({ id: run.id, picked });
       setStep({ kind: "run", picked, id: run.id });
     } catch (e) {
@@ -138,8 +174,19 @@ export function MigrationFlow({ onExit }: { onExit: () => void }) {
                 ? t("migrate.rejected", { count: rejected })
                 : t("migrate.state_done")
               : t(run.data.state === "failed" ? "migrate.state_failed" : "migrate.state_stopped");
+  const app: MigrationKind | undefined =
+    step.kind === "source" ? undefined : "picked" in step && step.picked ? kindOf(step.picked) : undefined;
   let body: ReactNode;
-  if (step.kind === "source") body = <SourceStep local={local} onFolder={inspect} onZip={upload} />;
+  if (step.kind === "source")
+    body = (
+      <SourceStep
+        local={local}
+        app={step.app ?? "obsidian"}
+        onApp={(next) => setStep({ kind: "source", app: next })}
+        onFolder={inspect}
+        onFiles={upload}
+      />
+    );
   else if (step.kind === "busy") body = <RegionState state="loading" />;
   else if (step.kind === "error")
     body = (
@@ -151,7 +198,7 @@ export function MigrationFlow({ onExit }: { onExit: () => void }) {
           <Button size="sm" variant="secondary" onPress={step.retry}>
             {t("region.retry")}
           </Button>
-          <Button size="sm" variant="ghost" onPress={() => setStep({ kind: "source" })}>
+          <Button size="sm" variant="ghost" onPress={() => setStep({ kind: "source", app })}>
             {t("migrate.change")}
           </Button>
         </div>
@@ -163,8 +210,8 @@ export function MigrationFlow({ onExit }: { onExit: () => void }) {
         picked={step.picked}
         preview={step.preview}
         local={local}
-        onChange={() => setStep({ kind: "source" })}
-        onZip={upload}
+        onChange={() => setStep({ kind: "source", app: kindOf(step.picked) })}
+        onFiles={(files) => upload(kindOf(step.picked), files)}
         onStart={(name) => start(step.picked, { name })}
       />
     );
@@ -172,6 +219,7 @@ export function MigrationFlow({ onExit }: { onExit: () => void }) {
     body = (
       <RunStep
         id={step.id}
+        app={kindOf(step.picked)}
         rejected={!!step.rejected}
         onRejected={(on) => setStep({ ...step, rejected: on })}
         onAgain={(crystal) => void start(step.picked, { crystal })}
@@ -187,7 +235,7 @@ export function MigrationFlow({ onExit }: { onExit: () => void }) {
           className="migr__back"
           onPress={step.kind === "run" && step.rejected ? () => setStep({ ...step, rejected: false }) : leave}
         />
-        <h3 id="migr-title">{t("migrate.title")}</h3>
+        <h3 id="migr-title">{app ? t("migrate.title_from", { app: APP[app] }) : t("migrate.title")}</h3>
         {status && <span className="migr__status">{status}</span>}
       </div>
       {body}
@@ -197,35 +245,63 @@ export function MigrationFlow({ onExit }: { onExit: () => void }) {
 
 function SourceStep({
   local,
+  app,
+  onApp,
   onFolder,
-  onZip,
+  onFiles,
 }: {
   local: boolean;
+  app: MigrationKind;
+  onApp: (app: MigrationKind) => void;
   onFolder: (picked: Picked) => void;
-  onZip: (file: File) => void;
+  onFiles: (app: MigrationKind, files: File[]) => void;
 }) {
   const { t } = useTranslation();
   const [path, setPath] = useState("");
   const file = useRef<HTMLInputElement>(null);
+  // the keys of Obsidian are the first ones of the flow; the other apps add their suffix
+  const k = (key: string) => (app === "obsidian" ? `migrate.${key}` : `migrate.${key}_${app}`);
   return (
     <div className="migr__body">
-      <p className="migr__muted">{t("migrate.intro")}</p>
+      <RadioGroup
+        aria-label={t("migrate.app_label")}
+        className="migr__apps"
+        orientation="horizontal"
+        value={app}
+        onChange={(v) => onApp(v as MigrationKind)}
+      >
+        {MIGRATION_KINDS.map((kind) => (
+          <Radio key={kind} value={kind} className="migr__app">
+            {({ isSelected }) => (
+              <>
+                <span className="migr__appname">
+                  {APP[kind]}
+                  {isSelected && <Icon name="check" />}
+                </span>
+                <span className="migr__muted migr__meta">{t(`migrate.app_hint_${kind}`)}</span>
+              </>
+            )}
+          </Radio>
+        ))}
+      </RadioGroup>
+      <p className="migr__muted">{t(k("intro"))}</p>
       {local && (
         <form
           className="migr__tile"
           onSubmit={(e) => {
             e.preventDefault();
-            if (path.trim()) onFolder({ source: { path: path.trim() }, label: path.trim(), zip: false });
+            if (path.trim())
+              onFolder({ kind: app, source: { path: path.trim() }, label: path.trim(), zip: false });
           }}
         >
           <Icon name="folder" />
           <span className="migr__tiletext">
             <label htmlFor="migr-path">{t("migrate.folder")}</label>
-            <span className="migr__muted migr__meta">{t("migrate.folder_hint")}</span>
+            <span className="migr__muted migr__meta">{t(k("folder_hint"))}</span>
             <input
               id="migr-path"
               className="fld migr__path"
-              placeholder={t("migrate.folder_placeholder")}
+              placeholder={t(k("folder_placeholder"))}
               value={path}
               spellCheck={false}
               autoComplete="off"
@@ -240,8 +316,8 @@ function SourceStep({
       <div className="migr__tile">
         <Icon name="zip" />
         <span className="migr__tiletext">
-          <span>{t("migrate.zip")}</span>
-          <span className="migr__muted migr__meta">{t("migrate.zip_hint")}</span>
+          <span>{t(k("zip"))}</span>
+          <span className="migr__muted migr__meta">{t(k("zip_hint"))}</span>
         </span>
         <Button size="sm" variant="secondary" onPress={() => file.current?.click()}>
           {t("migrate.zip_pick")}
@@ -249,16 +325,17 @@ function SourceStep({
         <input
           ref={file}
           type="file"
-          accept=".zip,application/zip"
+          accept={ACCEPT[app]}
+          multiple={app === "evernote"}
           hidden
-          aria-label={t("migrate.zip")}
+          aria-label={t(k("zip"))}
           onChange={(e) => {
-            const f = e.target.files?.[0];
-            if (f) onZip(f);
+            const files = Array.from(e.target.files ?? []);
+            if (files.length) onFiles(app, files);
           }}
         />
       </div>
-      <p className="migr__muted migr__meta">{t("migrate.skipped")}</p>
+      <p className="migr__muted migr__meta">{t(k("skipped"))}</p>
     </div>
   );
 }
@@ -329,14 +406,14 @@ function PreviewStep({
   preview,
   local,
   onChange,
-  onZip,
+  onFiles,
   onStart,
 }: {
   picked: Picked;
   preview: MigrationPreview;
   local: boolean;
   onChange: () => void;
-  onZip: (file: File) => void;
+  onFiles: (files: File[]) => void;
   onStart: (name: string) => Promise<void>;
 }) {
   const { t, i18n } = useTranslation();
@@ -345,6 +422,8 @@ function PreviewStep({
   const [name, setName] = useState(preview.name);
   const [failure, setFailure] = useState("");
   const file = useRef<HTMLInputElement>(null);
+  const kind = kindOf(picked);
+  const app = APP[kind];
   const c = preview.counts;
   const n = (x: number | undefined) => (x ?? 0).toLocaleString(lang);
   if (!c.notes) {
@@ -354,7 +433,11 @@ function PreviewStep({
         <div className="migr__empty">
           <Icon name="warn" />
           <strong>{t(picked.zip ? "migrate.empty_zip" : "migrate.empty")}</strong>
-          <p>{t("migrate.empty_text", { count: c.files ?? 0 })}</p>
+          <p>
+            {kind === "obsidian"
+              ? t("migrate.empty_text", { count: c.files ?? 0 })
+              : t("migrate.empty_text_export", { count: c.files ?? 0 })}
+          </p>
           <div className="migr__actions">
             {local && (
               <Button size="sm" variant="secondary" onPress={onChange}>
@@ -362,17 +445,18 @@ function PreviewStep({
               </Button>
             )}
             <Button size="sm" variant="ghost" onPress={() => file.current?.click()}>
-              {t("migrate.zip_upload")}
+              {t(kind === "evernote" ? "migrate.files_upload" : "migrate.zip_upload")}
             </Button>
             <input
               ref={file}
               type="file"
-              accept=".zip,application/zip"
+              accept={ACCEPT[kind]}
+              multiple={kind === "evernote"}
               hidden
-              aria-label={t("migrate.zip")}
+              aria-label={t("migrate.zip_pick")}
               onChange={(e) => {
-                const f = e.target.files?.[0];
-                if (f) onZip(f);
+                const files = Array.from(e.target.files ?? []);
+                if (files.length) onFiles(files);
               }}
             />
           </div>
@@ -424,7 +508,7 @@ function PreviewStep({
           <h4 className="migr__sub">{t("migrate.attention")}</h4>
           {(c.rejected ?? 0) > 0 && (
             <Warning
-              text={t("migrate.rejected_warn", { count: c.rejected })}
+              text={t("migrate.rejected_warn", { count: c.rejected, app })}
               example={rejected[0]}
               all={rejected}
             />
@@ -493,12 +577,14 @@ function PreviewStep({
 
 function RunStep({
   id,
+  app,
   rejected,
   onRejected,
   onAgain,
   onLeave,
 }: {
   id: string;
+  app: MigrationKind;
   rejected: boolean;
   onRejected: (on: boolean) => void;
   onAgain: (crystal: string) => void;
@@ -618,7 +704,7 @@ function RunStep({
     const list = notAccepted.map((r) => `${r.path} — ${r.reason}`).join("\n");
     return (
       <div className="migr__body">
-        <p className="migr__muted">{t("migrate.rejected_intro")}</p>
+        <p className="migr__muted">{t("migrate.rejected_intro", { app: APP[app] })}</p>
         <ul className="migr__rejected">
           {notAccepted.map((r) => (
             <li key={r.path}>
````

- [ ] **Step 5: Implement**

Change `web/src/features/crystals/migration.css`:

````diff
diff --git a/web/src/features/crystals/migration.css b/web/src/features/crystals/migration.css
index 7f7ef40..8f4caa3 100644
--- a/web/src/features/crystals/migration.css
+++ b/web/src/features/crystals/migration.css
@@ -252,3 +252,47 @@
     flex-direction: row-reverse;
   }
 }
+/* the app to move from: three tiles in a row, one column on a phone */
+.migr__apps {
+  display: grid;
+  grid-template-columns: repeat(3, minmax(0, 1fr));
+  gap: var(--s-xs);
+  min-width: 0;
+}
+.migr__app {
+  display: grid;
+  align-content: start;
+  gap: 2px;
+  min-width: 0;
+  padding: var(--s-sm) var(--s-md);
+  border: 1px solid var(--separator);
+  border-radius: 12px;
+  background: var(--surface);
+  color: var(--foreground);
+  cursor: pointer;
+  outline: none;
+}
+.migr__app[data-hovered] {
+  background: var(--surface-secondary);
+}
+.migr__app[data-selected] {
+  border-color: var(--accent);
+}
+.migr__app[data-focus-visible] {
+  box-shadow: 0 0 0 2px var(--focus);
+}
+.migr__appname {
+  display: flex;
+  align-items: center;
+  justify-content: space-between;
+  gap: var(--s-xs);
+  font-weight: 600;
+}
+.migr__appname svg {
+  color: var(--accent);
+}
+@media (max-width: 40rem) {
+  .migr__apps {
+    grid-template-columns: minmax(0, 1fr);
+  }
+}
````

- [ ] **Step 6: Implement**

Change `web/src/i18n/ru.json`:

````diff
diff --git a/web/src/i18n/ru.json b/web/src/i18n/ru.json
index 9305c64..212dbf3 100644
--- a/web/src/i18n/ru.json
+++ b/web/src/i18n/ru.json
@@ -1867,8 +1867,13 @@
     "move_menu": "Перенести в кристалл"
   },
   "migrate": {
-    "entry": "Переехать из Obsidian",
-    "title": "Переезд из Obsidian",
+    "entry": "Переехать из другого приложения",
+    "title": "Переезд из другого приложения",
+    "title_from": "Переезд из {{app}}",
+    "app_label": "Откуда переезжаем",
+    "app_hint_obsidian": "Хранилище с заметками .md",
+    "app_hint_notion": "Выгрузка «Markdown & CSV»",
+    "app_hint_evernote": "Блокноты .enex",
     "back": "Назад",
     "step_source": "Шаг 1 из 3 · Источник",
     "step_preview": "Шаг 2 из 3 · Просмотр",
@@ -1877,15 +1882,28 @@
     "state_stopped": "Остановлено",
     "state_failed": "Ошибка",
     "intro": "Укажите хранилище Obsidian. Сначала amemo покажет, что заберёт и что перенести не сможет, и только потом создаст новый кристалл. В самом хранилище Obsidian ничего не изменится.",
+    "intro_notion": "В Notion выберите «Export» → «Markdown & CSV» вместе с подстраницами и загрузите полученный архив. Сначала amemo покажет, что заберёт и что перенести не сможет, и только потом создаст новый кристалл. В самом Notion ничего не изменится.",
+    "intro_evernote": "Выгрузите блокноты Evernote в файлы .enex (по файлу на блокнот) и загрузите их — можно несколько сразу. Сначала amemo покажет, что заберёт и что перенести не сможет, и только потом создаст новый кристалл. В самом Evernote ничего не изменится.",
     "folder": "Папка на этом компьютере",
     "folder_hint": "Служба amemo прочитает папку хранилища по пути.",
     "folder_placeholder": "/home/…/Obsidian/Хранилище",
+    "folder_hint_notion": "Служба amemo прочитает распакованную выгрузку по пути.",
+    "folder_hint_evernote": "Служба amemo прочитает файлы .enex в этой папке.",
+    "folder_placeholder_notion": "/home/…/Загрузки/Export-…",
+    "folder_placeholder_evernote": "/home/…/Evernote",
     "folder_pick": "Выбрать папку",
     "zip": "Архив .zip",
     "zip_hint": "Когда хранилище лежит на другом компьютере: упакуйте папку и загрузите архив.",
     "zip_pick": "Выбрать файл",
     "zip_upload": "Загрузить архив .zip",
+    "zip_notion": "Архив выгрузки .zip",
+    "zip_hint_notion": "Файл, который прислал Notion. Большая выгрузка из нескольких частей — тоже одним архивом.",
+    "zip_evernote": "Файлы .enex",
+    "zip_hint_evernote": "Один или несколько блокнотов, или архив .zip с ними.",
+    "files_upload": "Загрузить файлы .enex",
     "skipped": "Папки .obsidian, .trash и .git пропускаются.",
+    "skipped_notion": "Виды и формулы баз данных, комментарии и встраивания внешних сервисов не переносятся.",
+    "skipped_evernote": "Зашифрованный текст, напоминания и история заметок не переносятся.",
     "change": "Изменить",
     "taken": "Будет перенесено",
     "not_taken": "Не переносится",
@@ -1908,11 +1926,16 @@
     "kind_base": "Базы .base",
     "kind_block_ref": "Ссылки на блоки",
     "kind_settings": "Настройки Obsidian",
+    "kind_database": "Базы данных: виды, формулы и сам CSV",
+    "kind_embed": "Встраивания внешних сервисов",
+    "kind_encrypted": "Зашифрованный текст",
+    "kind_reminder": "Напоминания",
+    "kind_missing_media": "Вложения, которых нет в выгрузке",
     "kind_other": "{{kind}}",
-    "rejected_warn_one": "{{count}} заметка не пройдёт проверку и останется в Obsidian",
-    "rejected_warn_few": "{{count}} заметки не пройдут проверку и останутся в Obsidian",
-    "rejected_warn_many": "{{count}} заметок не пройдут проверку и останутся в Obsidian",
-    "rejected_warn_other": "{{count}} заметки не пройдут проверку и останутся в Obsidian",
+    "rejected_warn_one": "{{count}} заметка не пройдёт проверку и останется в {{app}}",
+    "rejected_warn_few": "{{count}} заметки не пройдут проверку и останутся в {{app}}",
+    "rejected_warn_many": "{{count}} заметок не пройдут проверку и останутся в {{app}}",
+    "rejected_warn_other": "{{count}} заметки не пройдут проверку и останутся в {{app}}",
     "dangling_warn_one": "{{count}} связь ведёт в никуда и останется текстом",
     "dangling_warn_few": "{{count}} связи ведут в никуда и останутся текстом",
     "dangling_warn_many": "{{count}} связей ведут в никуда и останутся текстом",
@@ -1924,7 +1947,7 @@
     "show_all_other": "Показать все {{count}}",
     "show_less": "Свернуть",
     "name": "Имя нового кристалла",
-    "name_hint": "Имя предложено по названию папки. Оно будет в переключателе и в метке у каждой записи; потом его можно изменить.",
+    "name_hint": "Имя предложено по источнику. Оно будет в переключателе и в метке у каждой записи; потом его можно изменить.",
     "start_one": "Перенести {{count}} заметку",
     "start_few": "Перенести {{count}} заметки",
     "start_many": "Перенести {{count}} заметок",
@@ -1935,6 +1958,10 @@
     "empty_text_few": "Похоже, выбрано не хранилище: в хранилище Obsidian лежат файлы .md и папка .obsidian. Найдено: 0 заметок, {{count}} других файла.",
     "empty_text_many": "Похоже, выбрано не хранилище: в хранилище Obsidian лежат файлы .md и папка .obsidian. Найдено: 0 заметок, {{count}} других файлов.",
     "empty_text_other": "Похоже, выбрано не хранилище: в хранилище Obsidian лежат файлы .md и папка .obsidian. Найдено: 0 заметок, {{count}} других файла.",
+    "empty_text_export_one": "Похоже, это не та выгрузка. Найдено: 0 заметок, {{count}} другой файл.",
+    "empty_text_export_few": "Похоже, это не та выгрузка. Найдено: 0 заметок, {{count}} других файла.",
+    "empty_text_export_many": "Похоже, это не та выгрузка. Найдено: 0 заметок, {{count}} других файлов.",
+    "empty_text_export_other": "Похоже, это не та выгрузка. Найдено: 0 заметок, {{count}} других файла.",
     "other_folder": "Выбрать другую папку",
     "failed": "Не получилось",
     "running": "Переносим в кристалл «{{crystal}}»",
@@ -1963,7 +1990,7 @@
     "rejected_few": "{{count}} заметки не приняты",
     "rejected_many": "{{count}} заметок не принято",
     "rejected_other": "{{count}} заметки не приняты",
-    "rejected_intro": "Эти заметки остались в Obsidian. Исправьте их там и запустите переезд ещё раз с той же папкой: уже перенесённые заметки не задвоятся.",
+    "rejected_intro": "Эти заметки остались в {{app}}. Исправьте их там и запустите переезд ещё раз с тем же источником: уже перенесённые заметки не задвоятся.",
     "copy": "Скопировать список",
     "copied": "Список скопирован",
     "copy_failed": "Не удалось скопировать",
````

- [ ] **Step 7: Implement**

Change `web/src/i18n/en.json`:

````diff
diff --git a/web/src/i18n/en.json b/web/src/i18n/en.json
index cae4b28..469d0d9 100644
--- a/web/src/i18n/en.json
+++ b/web/src/i18n/en.json
@@ -1867,8 +1867,13 @@
     "move_menu": "Move to a crystal"
   },
   "migrate": {
-    "entry": "Move from Obsidian",
-    "title": "Moving from Obsidian",
+    "entry": "Move from another app",
+    "title": "Moving from another app",
+    "title_from": "Moving from {{app}}",
+    "app_label": "Where from",
+    "app_hint_obsidian": "A vault of .md notes",
+    "app_hint_notion": "A “Markdown & CSV” export",
+    "app_hint_evernote": ".enex notebooks",
     "back": "Back",
     "step_source": "Step 1 of 3 · Source",
     "step_preview": "Step 2 of 3 · Preview",
@@ -1877,15 +1882,28 @@
     "state_stopped": "Stopped",
     "state_failed": "Error",
     "intro": "Point to an Obsidian vault. amemo first shows what it takes and what it cannot carry, and only then makes a new crystal. Nothing changes in the Obsidian vault itself.",
+    "intro_notion": "In Notion choose “Export” → “Markdown & CSV” with subpages and upload the archive you get. amemo first shows what it takes and what it cannot carry, and only then makes a new crystal. Nothing changes in Notion itself.",
+    "intro_evernote": "Export your Evernote notebooks to .enex files (one file per notebook) and upload them — several at once is fine. amemo first shows what it takes and what it cannot carry, and only then makes a new crystal. Nothing changes in Evernote itself.",
     "folder": "A folder on this computer",
     "folder_hint": "The amemo service reads the vault folder by its path.",
     "folder_placeholder": "/home/…/Obsidian/Vault",
+    "folder_hint_notion": "The amemo service reads the unpacked export by its path.",
+    "folder_hint_evernote": "The amemo service reads the .enex files in this folder.",
+    "folder_placeholder_notion": "/home/…/Downloads/Export-…",
+    "folder_placeholder_evernote": "/home/…/Evernote",
     "folder_pick": "Choose folder",
     "zip": ".zip archive",
     "zip_hint": "When the vault is on another computer: pack the folder and upload the archive.",
     "zip_pick": "Choose file",
     "zip_upload": "Upload a .zip archive",
+    "zip_notion": "Export .zip archive",
+    "zip_hint_notion": "The file Notion sent you. A large export made of several parts is one archive too.",
+    "zip_evernote": ".enex files",
+    "zip_hint_evernote": "One or more notebooks, or a .zip archive of them.",
+    "files_upload": "Upload .enex files",
     "skipped": "The .obsidian, .trash and .git folders are skipped.",
+    "skipped_notion": "Database views and formulas, comments and embeds of external services are not moved.",
+    "skipped_evernote": "Encrypted text, reminders and note history are not moved.",
     "change": "Change",
     "taken": "Will be moved",
     "not_taken": "Not moved",
@@ -1908,11 +1926,16 @@
     "kind_base": ".base databases",
     "kind_block_ref": "Block references",
     "kind_settings": "Obsidian settings",
+    "kind_database": "Databases: views, formulas and the CSV",
+    "kind_embed": "Embeds of external services",
+    "kind_encrypted": "Encrypted text",
+    "kind_reminder": "Reminders",
+    "kind_missing_media": "Attachments missing from the export",
     "kind_other": "{{kind}}",
-    "rejected_warn_one": "{{count}} note will not pass the check and stays in Obsidian",
-    "rejected_warn_few": "{{count}} notes will not pass the check and stay in Obsidian",
-    "rejected_warn_many": "{{count}} notes will not pass the check and stay in Obsidian",
-    "rejected_warn_other": "{{count}} notes will not pass the check and stay in Obsidian",
+    "rejected_warn_one": "{{count}} note will not pass the check and stays in {{app}}",
+    "rejected_warn_few": "{{count}} notes will not pass the check and stay in {{app}}",
+    "rejected_warn_many": "{{count}} notes will not pass the check and stay in {{app}}",
+    "rejected_warn_other": "{{count}} notes will not pass the check and stay in {{app}}",
     "dangling_warn_one": "{{count}} link leads nowhere and stays text",
     "dangling_warn_few": "{{count}} links lead nowhere and stay text",
     "dangling_warn_many": "{{count}} links lead nowhere and stay text",
@@ -1924,7 +1947,7 @@
     "show_all_other": "Show all {{count}}",
     "show_less": "Show less",
     "name": "Name of the new crystal",
-    "name_hint": "The name comes from the folder. It shows in the switcher and in the label of each record; you can change it later.",
+    "name_hint": "The name comes from the source. It shows in the switcher and in the label of each record; you can change it later.",
     "start_one": "Move {{count}} note",
     "start_few": "Move {{count}} notes",
     "start_many": "Move {{count}} notes",
@@ -1935,6 +1958,10 @@
     "empty_text_few": "This does not look like a vault: an Obsidian vault holds .md files and an .obsidian folder. Found: 0 notes, {{count}} other files.",
     "empty_text_many": "This does not look like a vault: an Obsidian vault holds .md files and an .obsidian folder. Found: 0 notes, {{count}} other files.",
     "empty_text_other": "This does not look like a vault: an Obsidian vault holds .md files and an .obsidian folder. Found: 0 notes, {{count}} other files.",
+    "empty_text_export_one": "This does not look like the right export. Found: 0 notes, {{count}} other file.",
+    "empty_text_export_few": "This does not look like the right export. Found: 0 notes, {{count}} other files.",
+    "empty_text_export_many": "This does not look like the right export. Found: 0 notes, {{count}} other files.",
+    "empty_text_export_other": "This does not look like the right export. Found: 0 notes, {{count}} other files.",
     "other_folder": "Choose another folder",
     "failed": "It did not work",
     "running": "Moving into the crystal “{{crystal}}”",
@@ -1963,7 +1990,7 @@
     "rejected_few": "{{count}} notes not accepted",
     "rejected_many": "{{count}} notes not accepted",
     "rejected_other": "{{count}} notes not accepted",
-    "rejected_intro": "These notes stayed in Obsidian. Fix them there and run the move again with the same folder: notes already moved are not doubled.",
+    "rejected_intro": "These notes stayed in {{app}}. Fix them there and run the move again with the same source: notes already moved are not doubled.",
     "copy": "Copy the list",
     "copied": "List copied",
     "copy_failed": "Could not copy",
````

- [ ] **Step 8: Implement**

Change `web/src/mocks/crystals.ts`:

````diff
diff --git a/web/src/mocks/crystals.ts b/web/src/mocks/crystals.ts
index d7a0713..a91fd2f 100644
--- a/web/src/mocks/crystals.ts
+++ b/web/src/mocks/crystals.ts
@@ -1,5 +1,5 @@
 // Crystals in the mocks (spec 2026-12-13-amemo-crystals-design): list, create, rename, move, merge, the crystal
-// filter of reading requests, and Obsidian migrations with a run that can be stopped.
+// filter of reading requests, and migrations from Obsidian, Notion or Evernote with a run that can be stopped.
 import { HttpResponse, http } from "msw";
 import { db, MAIN_CRYSTAL, newId } from "./db";
 
@@ -115,28 +115,29 @@ export const handlersCrystals = [
     db.save();
     return HttpResponse.json({ from: c.id, into: view(target), atoms });
   }),
-  // Obsidian migration: «пустое» is a vault with nothing to take, «нет» is a missing folder
+  // a migration: «пустое» is a source with nothing to take, «нет» is a missing folder
   http.post("/api/v1/migrations/inspect", async ({ request }) => {
-    const body = (await request.json()) as { path?: string; upload_id?: string };
+    const body = (await request.json()) as { source?: string; path?: string; upload_id?: string | string[] };
+    const source = body.source ?? "obsidian";
     const path = body.path ?? "";
     if (!path && !body.upload_id) return problem(400, "bad_request", "path or upload_id is required");
     if (path.includes("нет")) return problem(404, "not_found", `no folder ${path}`);
     const empty = path.includes("пусто");
-    const name = path.split(/[\\/]/).filter(Boolean).pop() ?? "Obsidian";
+    const name =
+      source === "obsidian"
+        ? (path.split(/[\\/]/).filter(Boolean).pop() ?? "Obsidian")
+        : source === "notion"
+          ? "Notion"
+          : "Evernote";
     return HttpResponse.json({
-      source: "obsidian",
+      source,
       name,
       counts: empty
         ? { notes: 0, atoms: 0, folders: 0, tags: 0, links: 0, dangling: 0, files: 0, unused: 0, rejected: 0 }
         : { ...VAULT, files_size: 18_400_000, unused: 5, rejected: 2 },
       dangling: empty ? [] : [{ path: "Проекты/Мачта.md", text: "[[Растяжки]]" }],
       unused: empty ? [] : ["Вложения/скан-01.png"],
-      unsupported: empty
-        ? []
-        : [
-            { kind: "canvas", count: 3 },
-            { kind: "dataview", count: 9 },
-          ],
+      unsupported: empty ? [] : (UNSUPPORTED[source] ?? []),
       rejected: empty
         ? []
         : [
@@ -147,7 +148,12 @@ export const handlersCrystals = [
     });
   }),
   http.post("/api/v1/migrations", async ({ request }) => {
-    const body = (await request.json()) as { name?: string; crystal?: string; path?: string };
+    const body = (await request.json()) as {
+      source?: string;
+      name?: string;
+      crystal?: string;
+      path?: string;
+    };
     let crystal = body.crystal ? db.crystals.find((c) => c.id === body.crystal) : undefined;
     if (!crystal) {
       const name = (body.name ?? "").trim();
@@ -159,7 +165,7 @@ export const handlersCrystals = [
     }
     const run: Run = {
       id: uuid(),
-      source: "obsidian",
+      source: body.source ?? "obsidian",
       state: "running",
       crystal: { id: crystal.id, name: crystal.name },
       progress: { phase: "notes", done: 0, total: VAULT.notes },
@@ -199,6 +205,22 @@ export const handlersCrystals = [
   }),
 ];
 
+/** What each source cannot carry, as the service counts it. */
+const UNSUPPORTED: Record<string, { kind: string; count: number }[]> = {
+  obsidian: [
+    { kind: "canvas", count: 3 },
+    { kind: "dataview", count: 9 },
+  ],
+  notion: [
+    { kind: "database", count: 4 },
+    { kind: "embed", count: 7 },
+  ],
+  evernote: [
+    { kind: "encrypted", count: 2 },
+    { kind: "reminder", count: 5 },
+  ],
+};
+
 function publicRun(run: Run) {
   const { polls: _p, error, ...rest } = run;
   const done = run.state === "done";
````

- [ ] **Step 9: Lint**

Run: `.venv/bin/ruff check amemo tests` and, for web files, `cd web && npx biome check src tools && npx tsc --noEmit -p .`
Expected: no errors.

- [ ] **Commit**

```bash
git add 'web/src/api/queries/migrations.ts' 'web/src/features/crystals/MigrationFlow.tsx' 'web/src/features/crystals/migration.css' 'web/src/i18n/ru.json' 'web/src/i18n/en.json' 'web/src/mocks/crystals.ts' 'web/src/features/crystals/MigrationFlow.test.tsx'
printf '%s\n\n%s\n' 'feat(web): choose Obsidian, Notion or Evernote when moving notes' 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>' > /tmp/msg
git commit -F /tmp/msg
```

- [ ] **Push and watch CI**

Run (tests run only in GitHub Actions):

```bash
git push
gh pr checks --watch
```

Expected: all checks green. If checks hang without starting, close and reopen the draft PR.

### Task 7: ui-review scenes

**Files:**
- Modify: `web/tools/ui-review.mjs`

- [ ] **Step 1: Implement**

Change `web/tools/ui-review.mjs`:

````diff
diff --git a/web/tools/ui-review.mjs b/web/tools/ui-review.mjs
index ac140d5..b556cea 100644
--- a/web/tools/ui-review.mjs
+++ b/web/tools/ui-review.mjs
@@ -877,6 +877,38 @@ const scenes = {
     await shot(page, "35-move-dialog-many", { dialog: await box(page.locator(".crymove")) });
     await page.keyboard.press("Escape");
   },
+  // 36. переезд: выбор приложения и просмотр выгрузок Notion и Evernote по образцам tests/fixtures/notion-export и
+  // tests/fixtures/evernote (папки по пути). Только просмотр: кристалл не создаётся.
+  async "36-crystal-migration-sources"(page) {
+    await ensureCrystals(page);
+    await open(page, "/ui/");
+    await openSettings(page);
+    await page
+      .locator(".setview__sec")
+      .filter({ hasText: t("settings.s_storage") })
+      .first()
+      .click();
+    await page.getByRole("button", { name: t("migrate.entry") }).click();
+    await page.locator(".migr__apps").waitFor();
+    await page.locator(".migr__app", { hasText: "Notion" }).click();
+    await page.waitForTimeout(300);
+    await shot(page, "36-migration-choice", { apps: await box(page.locator(".migr__apps")) });
+    const fixtures = join(here, "..", "..", "tests", "fixtures");
+    await page.locator("#migr-path").fill(join(fixtures, "notion-export"));
+    await page.getByRole("button", { name: t("migrate.folder_pick") }).click();
+    await page.locator("#migr-name").waitFor();
+    await page.waitForTimeout(300);
+    await shot(page, "36-migration-preview-notion");
+    await page.locator(".migr__source").getByRole("button", { name: t("migrate.change") }).click();
+    await page.locator(".migr__app", { hasText: "Evernote" }).click();
+    await page.locator("#migr-path").fill(join(fixtures, "evernote"));
+    await page.getByRole("button", { name: t("migrate.folder_pick") }).click();
+    await page.locator("#migr-name").waitFor();
+    await page.waitForTimeout(300);
+    await shot(page, "36-migration-preview-evernote");
+    await page.locator(".migr__back").click();
+    await page.locator(".migr").waitFor({ state: "detached" });
+  },
   // 36. переезд из Obsidian (образец tests/fixtures/obsidian-vault): источник, пустая папка, просмотр, имя занято,
   // перенос, итог и непринятые заметки. Последняя сцена: она добавляет кристалл «Хранилище».
   async "36-crystal-migration"(page) {
````

- [ ] **Step 2: Lint**

Run: `.venv/bin/ruff check amemo tests` and, for web files, `cd web && npx biome check src tools && npx tsc --noEmit -p .`
Expected: no errors.

- [ ] **Commit**

```bash
git add 'web/tools/ui-review.mjs'
printf '%s\n\n%s\n' 'test(web): ui-review scenes for the migration sources' 'Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>' > /tmp/msg
git commit -F /tmp/msg
```

- [ ] **Push and watch CI**

Run (tests run only in GitHub Actions):

```bash
git push
gh pr checks --watch
```

Expected: all checks green. If checks hang without starting, close and reopen the draft PR.

- [ ] **Look at the screenshots**

```bash
RUN=$(gh run list --workflow ui-review --branch feat/migrate-notion-evernote --limit 1 --json databaseId -q '.[0].databaseId')
gh run download "$RUN" -D /tmp/ui-review
```

Open `36-migration-choice`, `36-migration-preview-notion`, `36-migration-preview-evernote` and `36-migration-source` in `ui-review-{light,dark}-{desktop,phone}`: the three app tiles fit (one column on the phone), the not-carried lines of each app are named, nothing overflows.

## Self-review against the spec

- Formats and the «source → amemo» tables: tasks 2–4 (fixtures cover every row and every not-carried case).
- Preview reports what is not carried: `unsupported` kinds `database`, `embed`, `encrypted`, `reminder`,
  `missing_media`; dangling links; unused files (tasks 3–4), shown with names in the flow (task 6).
- Decisions: one note — one atom; ids stripped; `import_source` notion / evernote; the repeat keys and the Evernote
  collision suffix (task 3); uploads and folder paths (task 5); safe XML and limits (tasks 1, 3); own ENML
  converter (task 2); writer unchanged but `Note.origin` (task 1).
- HTTP/CLI keep `obsidian` as the default `source` (task 5, the Obsidian tests stay as they are).
- Web: three apps at the first step, the entry «Переехать из другого приложения», ru and en, ui-review scenes
  (tasks 6–7).
