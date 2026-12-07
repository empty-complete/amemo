"""Index repository text locally to complement the Graphify symbol graph."""
import argparse
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "graphify-out" / "text-index.sqlite"


def build() -> None:
    paths = subprocess.check_output(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"], cwd=ROOT
    ).split(b"\0")
    INDEX.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=INDEX.parent) as directory:
        temporary_index = Path(directory) / INDEX.name
        with sqlite3.connect(temporary_index) as connection:
            connection.execute("CREATE VIRTUAL TABLE files USING fts5(path, body)")
            for path in sorted(set(filter(None, paths))):
                name = os.fsdecode(path)
                file = ROOT / name
                if not file.is_file() or file.is_symlink():
                    continue
                data = file.read_bytes()
                body = "" if b"\0" in data else data.decode("utf-8", errors="replace")
                connection.execute("INSERT INTO files VALUES (?, ?)", (name, body))
            count = connection.execute("SELECT count(*) FROM files").fetchone()[0]
        temporary_index.replace(INDEX)
    print(f"Indexed {count} paths in {INDEX.relative_to(ROOT)}")


def search(terms: str) -> None:
    with sqlite3.connect(INDEX.as_uri() + "?mode=ro", uri=True) as connection:
        rows = connection.execute(
            """SELECT path, snippet(files, 1, '[', ']', ' … ', 18)
               FROM files WHERE files MATCH ? ORDER BY rank LIMIT 10""",
            (terms,),
        )
        for path, snippet in rows:
            print(f"{path}\t{' '.join(snippet.split())}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("build")
    commands.add_parser("search").add_argument("terms", help="SQLite FTS5 query")
    arguments = parser.parse_args()
    try:
        if arguments.command == "build":
            build()
        else:
            search(arguments.terms)
    except (OSError, sqlite3.Error, subprocess.CalledProcessError) as error:
        parser.exit(1, f"{error}\n")
