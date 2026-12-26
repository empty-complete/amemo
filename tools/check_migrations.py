"""Два файла миграций с одним номером — отказ (П2.8; задание upgrade в .github/workflows/ci.yml).

  python tools/check_migrations.py [папка]   — по умолчанию amemo/sql

Номера с 0061 раздают части, которые пишутся одновременно: 0061–0069 — «ключи, люди, сеть», 0070–0079 — литература.
Две ветки могут взять один номер, и после слияния db._plan применил бы оба файла в порядке имён, а база, где уже
стоит один, получила бы второй позже, чем у других. Старые номера не проверяются: 0045 занят дважды с давних пор, а
применённый файл не переименовывают. Ошибка — код выхода 1 и список номеров в stderr.
"""
from __future__ import annotations

import re
import sys
from collections import defaultdict
from pathlib import Path

FROM = 61
MIGRATION = re.compile(r"^(\d{4})_.+\.sql$")
SQL_DIR = Path(__file__).resolve().parent.parent / "amemo" / "sql"


def duplicates(names) -> dict[str, list[str]]:
    """Номер с FROM и дальше → файлы, если их два и больше."""
    by_number = defaultdict(list)
    for name in names:
        match = MIGRATION.match(name)
        if match and int(match.group(1)) >= FROM:
            by_number[match.group(1)].append(name)
    return {n: sorted(files) for n, files in sorted(by_number.items()) if len(files) > 1}


def main(argv: list[str]) -> int:
    folder = Path(argv[0]) if argv else SQL_DIR
    found = duplicates(p.name for p in folder.iterdir())
    if found:
        for number, files in found.items():
            print(f"migration {number} is taken by {len(files)} files: {', '.join(files)} — "
                  "give one of them the next free number", file=sys.stderr)
        return 1
    print(f"migrations from {FROM:04d}: every number is taken once")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
