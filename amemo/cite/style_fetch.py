"""«Ещё стили» (литература 8.7, lit-25): поиск по указателю amemo/packs/csl/index.json без сети и «Скачать» — один
запрос на файл в официальное хранилище CSL на GitHub.

  find(q, limit) — стили указателя, у которых имя или название содержит все слова q; сеть не трогается.
  entry(id) — строка указателя (по нынешнему или прежнему имени) или None.
  fetch(id) — файл стиля: GET https://raw.githubusercontent.com/citation-style-language/styles/master/<путь>, без
    переходов на другие адреса (ответ 3xx — отказ), не больше 1 МБ. Уходят имя стиля и адрес компьютера. Файла там
    нет — FetchError("style_not_found"); сети нет — FetchError("offline").

Стили сами не обновляются: новую версию человек берёт тем же нажатием. На zotero.org amemo не ходит.
"""
from __future__ import annotations

import json
import urllib.error
import urllib.request
from functools import lru_cache
from importlib.resources import files

HOST = "https://raw.githubusercontent.com/citation-style-language/styles/master"
MAX = 1 << 20
TIMEOUT = 20


class FetchError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


@lru_cache(maxsize=1)
def _index() -> dict:
    return json.loads(files("amemo").joinpath("packs/csl/index.json").read_text(encoding="utf-8"))


def _row(r: list) -> dict:
    return {"id": r[0], "title": r[1], "updated": r[2] or None, "parent": r[3] or None}


def entry(style_id: str) -> dict | None:
    index = _index()
    style_id = index["renamed"].get(style_id, style_id)
    for r in index["styles"]:
        if r[0] == style_id:
            return _row(r)
    return None


def find(q: str, limit: int = 50) -> list[dict]:
    words = [w for w in q.casefold().split() if w]
    out = []
    for r in _index()["styles"]:
        hay = f"{r[0]} {r[1]}".casefold()
        if all(w in hay for w in words):
            out.append(_row(r))
            if len(out) >= limit:
                break
    return out


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _open(url: str):
    return urllib.request.build_opener(_NoRedirect).open(url, timeout=TIMEOUT)


def fetch(style_id: str) -> bytes:
    found = entry(style_id)
    if found is None:
        raise FetchError("style_not_found", f"{style_id}: not in the index of styles")
    url = f"{HOST}/{'dependent/' if found['parent'] else ''}{found['id']}.csl"
    try:
        with _open(url) as answer:
            if answer.status != 200:
                raise FetchError("style_not_found", f"{url}: {answer.status}")
            data = answer.read(MAX + 1)
    except urllib.error.HTTPError as e:
        raise FetchError("style_not_found", f"{url}: {e.code}") from None
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise FetchError("offline", f"{url}: {e}") from None
    if len(data) > MAX:
        raise FetchError("style_not_found", f"{url}: larger than 1 MB")
    return data
