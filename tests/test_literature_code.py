"""Проверки кода литературы (спецификация 2026-12-24-amemo-literature-design, глава 16). Каждая проверка — своя
функция: файл пишут несколько частей плана."""
import ast
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
_WEB_STRING = re.compile(r"""(["'`])(?:(?!\1).)*\bzotero\.org(?:(?!\1).)*\1""")


def _strings(tree: ast.AST):
    """Строковые значения модуля, кроме описаний (docstring): в них говорят о Zotero, а не обращаются к нему."""
    docs = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant):
                docs.add(id(first.value))
    for node in ast.walk(tree):
        if isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in docs:
            yield node


def test_p9_12_no_zotero_org_and_no_formatted_list():
    """П9.12. В коде нет обращений к zotero.org и api.zotero.org и нет запроса к Zotero с style= или format=bib."""
    found = []
    for path in sorted((ROOT / "amemo").rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        zotero = path.relative_to(ROOT).parts[:2] == ("amemo", "zotero")
        for node in _strings(tree):
            text = node.value
            if "zotero.org" in text.lower():
                found.append(f"{path.relative_to(ROOT)}:{node.lineno}: zotero.org")
            if zotero and ("style=" in text or "format=bib" in text):
                found.append(f"{path.relative_to(ROOT)}:{node.lineno}: a formatted list")
        if zotero:
            for node in ast.walk(tree):             # {"style": …} или {"format": "bib"} в параметрах запроса
                if isinstance(node, ast.Dict):
                    for k, v in zip(node.keys, node.values):
                        if isinstance(k, ast.Constant) and (k.value == "style" or (
                                k.value == "format" and isinstance(v, ast.Constant) and v.value in ("bib", "citation"))):
                            found.append(f"{path.relative_to(ROOT)}:{node.lineno}: a formatted list")
    for path in sorted((ROOT / "web" / "src").rglob("*")):
        if path.suffix in (".ts", ".tsx", ".js", ".mjs") and "node_modules" not in path.parts:
            for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                # the page to download Zotero opens in the browser, and only by a press
                if _WEB_STRING.search(line) and 'window.open("https://www.zotero.org/download/"' not in line:
                    found.append(f"{path.relative_to(ROOT)}:{n}: zotero.org")
    assert not found, found


_WATCHERS = {"watchdog", "watchfiles", "pyinotify", "inotify", "inotify_simple", "asyncinotify", "fsevents", "aionotify"}
_WATCHER_CRATES = re.compile(r"^\s*(notify|notify-debouncer-\w+|hotwatch|tauri-plugin-fs-watch)\s*=", re.M)
_WATCHER_PACKAGES = {"chokidar", "@parcel/watcher", "watchpack", "@tauri-apps/plugin-fs-watch"}
_WATCHER_WEB = re.compile(r"\bFileSystemObserver\b|\bwatchImmediate\b|\bwatch\(\s*['\"]")
_HELD_DEADLINE = re.compile(r"(?<![a-z])held\w{0,20}?(ttl|expir|max_age|days|keep_for|deadline)", re.I)
_SIDECAR = {".ris", ".bib", ".nbib", ".enw", ".xmp", ".csl", ".amemo"}
_PDF_WRITES = {"save", "saveIncr", "ez_save", "set_metadata", "set_xml_metadata", "embfile_add", "add_annot"}


def _python():
    for path in sorted((ROOT / "amemo").rglob("*.py")):
        yield path.relative_to(ROOT), ast.parse(path.read_text(encoding="utf-8"), filename=str(path))


def test_p15_1_no_folder_watcher_no_deadline_for_held_bytes_no_file_beside_the_pdf():
    """П15.1. В коде нет наблюдателя папок, срока у придержанных байт и записи файла рядом с PDF.

    Наблюдатель — библиотека слежения за папками в службе, в приложении для компьютера и в интерфейсе. Срок —
    удаление придержанных байт (таблица object_held, раздел 6.3) по времени или имя настройки срока. Запись рядом с
    PDF — файл ссылок или метаданных с тем же именем (with_suffix) и запись в сам PDF через pymupdf."""
    found = []
    for rel, tree in _python():
        for node in ast.walk(tree):
            if isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.name for a in node.names] if isinstance(node, ast.Import) else [node.module or ""]
                for name in names:
                    if name.split(".")[0] in _WATCHERS:
                        found.append(f"{rel}:{node.lineno}: a folder watcher ({name})")
            elif isinstance(node, ast.Constant) and isinstance(node.value, str):
                text = " ".join(node.value.split())
                if "object_held" in text and "DELETE" in text.upper() and re.search(r"held_at|interval|now\(\)", text):
                    found.append(f"{rel}:{node.lineno}: held bytes deleted by time")
            elif isinstance(node, ast.Name | ast.Attribute | ast.arg | ast.FunctionDef | ast.keyword):
                name = getattr(node, "id", None) or getattr(node, "attr", None) or getattr(node, "arg", None) or \
                    getattr(node, "name", None) or ""
                if _HELD_DEADLINE.search(name):
                    found.append(f"{rel}:{node.lineno}: a deadline for held bytes ({name})")
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                arg = node.args[0] if node.args else None
                if node.func.attr == "with_suffix" and isinstance(arg, ast.Constant) and \
                        str(arg.value).lower() in _SIDECAR:
                    found.append(f"{rel}:{node.lineno}: a file beside the document ({arg.value})")
        modules = {a.name for n in ast.walk(tree) if isinstance(n, ast.Import) for a in n.names} | \
            {n.module for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
        if modules & {"pymupdf", "fitz"}:
            for node in ast.walk(tree):
                if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in _PDF_WRITES:
                    found.append(f"{rel}:{node.lineno}: a write into the PDF ({node.func.attr})")
    cargo = (ROOT / "desktop" / "src-tauri" / "Cargo.toml").read_text(encoding="utf-8")
    found += [f"desktop/src-tauri/Cargo.toml: a folder watcher ({m})" for m in _WATCHER_CRATES.findall(cargo)]
    package = json.loads((ROOT / "web" / "package.json").read_text(encoding="utf-8"))
    found += [f"web/package.json: a folder watcher ({name})" for name in sorted(_WATCHER_PACKAGES & set(
        package.get("dependencies", {})))]
    for path in sorted((ROOT / "web" / "src").rglob("*")):
        if path.suffix in (".ts", ".tsx") and not path.name.endswith((".test.ts", ".test.tsx")):
            for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
                if _WATCHER_WEB.search(line):
                    found.append(f"{path.relative_to(ROOT)}:{n}: a folder watcher")
    assert not found, found


def test_store_add_version_is_called_only_by_copies():
    """lit-10a: store.add_version зовёт одна функция, amemo/copies.py, — она же пишет строку object_copy; забытый
    вызов прятал бы потерю копии от бэкапа. Само хранилище (amemo/ocfl_store.py) зовёт его для раскладки digest."""
    found = []
    for path in sorted((ROOT / "amemo").rglob("*.py")):
        rel = path.relative_to(ROOT).as_posix()
        if rel in ("amemo/copies.py", "amemo/ocfl_store.py"):
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"), filename=str(path))):
            if isinstance(node, ast.Attribute) and node.attr == "add_version":
                found.append(f"{rel}:{node.lineno}")
    assert not found, found
