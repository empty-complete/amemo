"""Обновление базы, которую создал выпущенный amemo, нынешним кодом (задание upgrade в .github/workflows/ci.yml).

  python tools/upgrade_check.py releases VERSION   — выпуски, базы которых могут быть у пользователей: метки v* от FIRST
                                                     до VERSION, кроме метки на HEAD (её колеса ещё нет на PyPI)
  python -I upgrade_check.py create DSN            — интерпретатором выпуска: db.prepare и одна запись (atom вида note)
  python -I upgrade_check.py upgrade DSN           — интерпретатором этого кода: db.prepare и проверка состояния

Запуск — с -I и не из корня репозитория: иначе import amemo взял бы рабочую копию, а не поставленный выпуск. Ошибка —
код выхода 1 и причина в stderr. Скрипт не зависит от рабочей копии: выпуск запускает его как есть.
"""
from __future__ import annotations

import subprocess
import sys

FIRST = "0.1.0a14"          # раньше — ядро 1.x и другие правила; пользователи этих версий уже обновились
AGENT = "person:upgrade-check"
LABEL = "Запись выпуска, переживающая обновление"


def releases(current: str) -> list[str]:
    """Метки v* от FIRST до версии этого кода включительно, кроме метки на самом HEAD: её прогон — выпуск этой версии,
    колеса на PyPI ещё нет, а база той же версии — это тот же код."""
    from packaging.version import InvalidVersion, Version

    def git(*args) -> str:
        return subprocess.run(["git", *args], check=True, capture_output=True, text=True).stdout

    head = git("rev-parse", "HEAD").strip()
    out = []
    for tag in git("tag", "--list", "v*").split():
        try:
            version = Version(tag[1:])
        except InvalidVersion:
            continue
        if Version(FIRST) <= version <= Version(current) and git("rev-list", "-n", "1", tag).strip() != head:
            out.append(str(version))
    return sorted(out, key=Version)


def create(dsn: str) -> None:
    import psycopg

    from amemo import __version__, db, records

    with psycopg.connect(dsn, autocommit=True) as conn:
        db.prepare(conn)
        records.commit(conn, [records.Item("atom", {"kind": "note", "label": {"ru": LABEL}, "sources": []})],
                       agent=AGENT)
        packs = conn.execute("SELECT name, version, digest FROM pack ORDER BY name, version").fetchall()
    print(f"amemo {__version__}: the base is prepared; packs {packs}")


def upgrade(dsn: str) -> None:
    import psycopg

    from amemo import __version__, db, packs

    with psycopg.connect(dsn, autocommit=True) as conn:
        db.prepare(conn)
        db.prepare(conn)                         # второй раз — без ошибок и перемен
        loaded = {p.name: p for p in packs.load_packs()}
        rows = conn.execute("SELECT name, version, digest FROM pack ORDER BY name, version").fetchall()
        current = [(n, v, d) for n, v, d in rows if n in loaded and v == loaded[n].version]
        assert sorted(current) == sorted((p.name, p.version, p.digest) for p in loaded.values()), rows
        core = loaded["core"]
        concepts = {tuple(r) for r in conn.execute("SELECT scheme, code FROM concept WHERE origin = 'core'")}
        assert concepts == {(c.scheme, c.code) for c in core.concepts}, "the core concepts differ from the pack"
        active = conn.execute("SELECT code, version FROM template_active ORDER BY code").fetchall()
        expected = sorted((t.code, t.version) for p in loaded.values() for t in p.templates)
        assert [tuple(r) for r in active] == expected, (active, expected)
        found = conn.execute("SELECT count(*) FROM atom WHERE kind = 'note'").fetchone()[0]
        assert found >= 1, "the record made by the release is gone"
    print(f"amemo {__version__}: the base is upgraded; packs {rows}")


def main(argv: list[str]) -> int:
    command, *rest = argv
    try:
        if command == "releases":
            print(" ".join(releases(rest[0])))
        elif command == "create":
            create(rest[0])
        elif command == "upgrade":
            upgrade(rest[0])
        else:
            raise SystemExit(f"unknown command {command}")
    except Exception as e:  # noqa: BLE001 — причина в stderr, код 1
        print(f"{command}: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
