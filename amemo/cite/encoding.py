"""Кодировка файла ссылок (литература 8.2, lit-27): сначала метка порядка байтов, потом оценка UTF-8, Windows-1251 и
Windows-1252. Системная кодировка не используется никогда: файл из Windows и тот же файл в WSL читаются одинаково.

  decode(data, chosen=None) — (текст, имя кодировки); chosen — выбор человека в меню «Кодировка».
"""
from __future__ import annotations

import codecs

CHOICES = ("UTF-8", "UTF-16", "Windows-1251", "Windows-1252")
_CODEC = {"UTF-8": "utf-8", "UTF-16": "utf-16", "Windows-1251": "cp1251", "Windows-1252": "cp1252"}
_BOMS = ((codecs.BOM_UTF8, "UTF-8", "utf-8-sig"), (codecs.BOM_UTF16_LE, "UTF-16", "utf-16"),
         (codecs.BOM_UTF16_BE, "UTF-16", "utf-16"))
# letters Windows-1251 gives for bytes 0xC0-0xFF: Cyrillic; Windows-1252 gives Latin letters with signs there
_CYR = set(range(0xC0, 0x100)) | {0xA8, 0xB8}


def _utf16_plain(data: bytes) -> str | None:
    """UTF-16 без метки: в латинском тексте каждый второй байт — ноль."""
    sample = data[:4096]
    if len(sample) < 4:
        return None
    even, odd = sample[0::2].count(0), sample[1::2].count(0)
    if odd > len(sample) // 4 and even == 0:
        return "utf-16-le"
    if even > len(sample) // 4 and odd == 0:
        return "utf-16-be"
    return None


def _one_byte(data: bytes) -> str:
    """Windows-1251 или Windows-1252 по байтам выше 0x7F: кириллица идёт словами (подряд несколько таких байтов),
    латинская буква со знаком стоит одна среди ASCII («Müller»)."""
    high = runs = 0
    run = 0
    for b in data:
        if b >= 0x80:
            high += 1
            run += 1
        else:
            if run >= 3:
                runs += run
            run = 0
    if run >= 3:
        runs += run
    if not high:
        return "Windows-1252"
    cyr = sum(1 for b in data if b in _CYR)
    return "Windows-1251" if runs * 2 >= high and cyr * 3 >= high * 2 else "Windows-1252"


def decode(data: bytes, chosen: str | None = None) -> tuple[str, str]:
    """(текст, кодировка). chosen из CHOICES — как выбрал человек; байты, которых в ней нет, становятся «�»."""
    if chosen is not None:
        if chosen not in _CODEC:
            raise ValueError(f"encoding: one of {', '.join(CHOICES)}")
        for bom, name, codec in _BOMS:
            if data.startswith(bom) and name == chosen:
                return data.decode(codec, errors="replace").lstrip("\ufeff"), chosen
        codec = _CODEC[chosen]
        if chosen == "UTF-16":
            codec = _utf16_plain(data) or "utf-16-le"
        return data.decode(codec, errors="replace").lstrip("\ufeff"), chosen
    for bom, name, codec in _BOMS:
        if data.startswith(bom):
            return data.decode(codec, errors="replace").lstrip("\ufeff"), name
    plain16 = _utf16_plain(data)
    if plain16:
        return data.decode(plain16, errors="replace"), "UTF-16"
    try:
        return data.decode("utf-8"), "UTF-8"
    except UnicodeDecodeError:
        pass
    name = _one_byte(data)
    return data.decode(_CODEC[name], errors="replace"), name
