"""Проверки кода литературы (спецификация 2026-12-24-amemo-literature-design, глава 16). Каждая проверка — своя
функция: файл пишут несколько частей плана."""
import ast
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
                if _WEB_STRING.search(line):
                    found.append(f"{path.relative_to(ROOT)}:{n}: zotero.org")
    assert not found, found
