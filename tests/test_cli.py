"""CLI (подпроект 4, часть 4b, задача 10): main(argv) с перехватом вывода на настоящей базе (PostgreSQL 18).

Каждая команда; коды выхода по разд. 5.1 на своих случаях; --json — тот же объект, что HTTP той же операции
(сверка с starlette.testclient); агент по окружению; токены — один показ, только хэш, права 0600; журнал запросов
пишет явный search; скрипт и python -m amemo.cli запускаются.
"""
import io
import json
import os
import re
import threading
import shutil
import stat
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import psycopg
import pytest
from psycopg.conninfo import conninfo_to_dict, make_conninfo

import contract
from amemo import api, backup, bundle, cli, db, folders, objects, records, review, settings
from amemo.cli import errors
from amemo.service import problems
from ontology_support import activate_library
from test_service_write import QUOTE, V1, fact, queued, written

pytest_plugins = ["test_service_write", "test_service_read"]     # fixtures kb, start and wind

PERSON = "person:ann"
AGENT_VARS = ("CLAUDECODE", "AMEMO_AS_MODEL", "CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED", "CODEX_HOME")


def _dsn_of(conn) -> str:
    params = conninfo_to_dict(conn.info.dsn)
    params["password"] = conn.info.password
    return make_conninfo(**params)


@pytest.fixture
def env(dsn, tmp_path, docs, monkeypatch):
    """Окружение команды: своя схема, папки во временной папке теста, обычный терминал человека ann."""
    monkeypatch.setenv("AMEMO_BACKEND", "none")
    return {"AMEMO_DSN": dsn, "HOME": str(tmp_path / "home"), "USER": "ann", "AMEMO_DATA": str(tmp_path / "objects"),
            "AMEMO_STATE": str(tmp_path / "state"), "AMEMO_BACKUPS": str(tmp_path / "backups"),
            "AMEMO_DOCS": str(docs), "PATH": os.environ.get("PATH", "")}


@pytest.fixture
def run(env, capsys, doctor_port):
    """run(*argv, env=…) → (код, stdout, stderr); extra окружения дополняет env фикстуры (None — убрать)."""
    def call(*argv, extra=None, runner=None):
        environ = dict(env)
        if argv[:1] == ("doctor",):
            environ["AMEMO_PORT"] = doctor_port
        for key, value in (extra or {}).items():
            if value is None:
                environ.pop(key, None)
            else:
                environ[key] = value
        code = cli.main(list(argv), env=environ, runner=runner)
        out, err = capsys.readouterr()
        return code, out, err
    return call


def js(out: str):
    return json.loads(out)


@pytest.fixture
def base(kb, run, docs, tmp_path):
    """База с образцом тела /submit (сущность @node, атомы @bracket и @anchor, связь), записанным через CLI."""
    body = tmp_path / "batch.json"
    body.write_text(json.dumps(contract.example("/submit", "post"), ensure_ascii=False), encoding="utf-8")
    code, out, err = run("submit", str(body), "--json")
    assert code == 0, err
    refs = {r["label"]: r["ref"] for r in js(out)["records"]}
    return refs


# --- вход ---

def test_python_m_and_script_show_help():
    done = subprocess.run([sys.executable, "-m", "amemo.cli", "--help"], capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stderr
    assert "search" in done.stdout and "Exit codes" in done.stdout and "COMMAND" in done.stdout
    assert "language of record labels and excerpts" in done.stdout
    script = Path(sys.executable).with_name("amemo")
    if script.exists():                        # скрипт [project.scripts] установленного пакета
        done = subprocess.run([str(script), "token", "--help"], capture_output=True, text=True, timeout=60)
        assert done.returncode == 0 and "create" in done.stdout


def test_version(run):
    from amemo import __version__

    code, out, _ = run("--version")
    assert code == 0 and out == f"amemo {__version__}\n"


def test_usage_errors_exit_2(run):
    assert run()[0] == 2                                        # без команды — справка
    code, _, err = run("search")
    assert code == 2 and "hint: help: amemo search --help" in err
    assert run("nope")[0] == 2
    assert run("review")[0] == 2                                # группа без действия
    assert run("--help")[0] == 0
    assert run("search", "x", "--limit", "много")[0] == 2


def test_environment_errors_exit_1_with_hint(run, dsn):
    code, _, err = run("search", "x", extra={"AMEMO_DSN": None})
    assert code == 1 and "set AMEMO_DSN or run amemo init" in err
    code, out, err = run("search", "x", "--json", extra={"AMEMO_DSN": "postgresql://u:p@127.0.0.1:1/none"})
    assert code == 1 and js(out)["code"] == "db_unavailable" and "127.0.0.1:1" not in out
    code, _, err = run("folders", "tree")                       # схема пустая: amemo init не выполнялся
    assert code == 1 and "run amemo init" in err


def test_bad_settings_exit_2(run):
    code, _, err = run("search", "x", extra={"AMEMO_PORT": "порт"})
    assert code == 2 and "AMEMO_PORT" in err


# --- init, base, doctor ---

def test_init_prepares_base_and_store_and_is_repeatable(run, pg, tmp_path):
    code, out, _ = run("init", "--json")
    assert code == 0
    first = js(out)
    assert first["migrations_applied"] and first["base_id"]
    assert (tmp_path / "objects" / api.STORE_MARK).is_file()
    assert {r[0] for r in pg.execute("SELECT path FROM folder")} >= {"Проекты", "Архив"}
    code, out, _ = run("init")
    assert code == 0 and first["base_id"] in out and "Migrations applied: 0" in out


def test_init_new_store_forgets_the_copies_that_are_gone(run, pg, tmp_path, docs):
    """Reading copies-send-6: after the store is lost, amemo init --new-store takes away the rows of copies that are
    gone, so a full backup leaves their files outside instead of demanding them for ever."""
    from amemo import copies
    from amemo.ocfl_store import ObjectStore
    db.prepare(pg)
    store = ObjectStore(tmp_path / "objects", docs)
    v = objects.ingest(pg, store, docs, "Заметки/узел.md", agent="person:ann")
    objects.init_store(pg, store)
    store.add_version(v.object_id, 1, docs / "Заметки" / "узел.md", "узел.md", v.digest, user="person:ann",
                      message="amemo 0.1.0a18")
    assert copies.note_existing(pg, store) == 1
    shutil.rmtree(store.root)
    code, _, err = run("init", "--new-store")
    assert code == 0, err
    assert pg.execute("SELECT count(*) FROM object_copy").fetchone() == (0,)
    have = ObjectStore(store.root)
    kept, outside, _ = backup._split_versions(pg, have, backup._file_versions(pg), ObjectStore(store.root, docs))
    kept, outside = backup._required(pg, have, kept, outside)
    assert v.digest not in {x["digest"] for x in kept} and v.digest in {x["digest"] for x in outside}


def test_init_with_dsn_saves_config_0600(run, dsn, tmp_path):
    code, out, _ = run("init", "--dsn", dsn, "--json", extra={"AMEMO_DSN": None})
    assert code == 0
    saved = Path(js(out)["config_saved"])
    assert saved == tmp_path / "home" / ".config" / "amemo" / "amemo.toml"
    assert stat.S_IMODE(saved.stat().st_mode) == 0o600
    assert settings.load({"HOME": str(tmp_path / "home"), "USER": "ann"}).dsn == dsn
    assert run("folders", "tree", extra={"AMEMO_DSN": None})[0] == 0     # DSN теперь из amemo.toml


def test_init_with_ocr_installs_languages(run, pg, tmp_path, monkeypatch):
    """--ocr rus,eng: языки скачиваются (подменено, без сети) и OCR включается в amemo.toml; без флага и не в
    терминале — без вопроса; в терминале — вопрос, Enter пропускает; модель языки не ставит."""
    from amemo.cli.commands import ocr
    from test_ocr import traineddata

    calls = []
    monkeypatch.setattr(ocr, "fetch", lambda url, out: (calls.append(url), out.write(traineddata())))
    code, out, err = run("init")
    assert code == 0 and "Recognize text" not in err                              # stdin тестов — не терминал
    code, out, err = run("init", "--ocr", "rus,eng", "--json")
    assert code == 0, err
    assert [x["language"] for x in js(out)["ocr"]["installed"]] == ["rus", "eng"] and len(calls) == 2
    data = tmp_path / "home" / ".local" / "share" / "amemo" / "tessdata"
    assert (data / "rus.traineddata").is_file() and (data / "eng.traineddata").is_file()
    s = settings.load({"HOME": str(tmp_path / "home"), "USER": "ann"})
    assert (s.ocr, s.ocr_languages) == ("tesseract", ("rus", "eng"))
    code, _, err = run("init", "--ocr", "deu", extra={"CLAUDECODE": "1"})
    assert code == 2 and "only a person" in err and len(calls) == 2


class _Tty(io.StringIO):
    def isatty(self):
        return True


@pytest.mark.parametrize("answer, installed", [("deu\n", ["deu"]), ("\n", [])])
def test_init_asks_about_ocr_in_a_terminal(run, pg, tmp_path, monkeypatch, answer, installed):
    from amemo.cli.commands import ocr
    from amemo import sources
    from test_ocr import traineddata

    monkeypatch.setattr(ocr, "fetch", lambda url, out: out.write(traineddata()))
    monkeypatch.setattr(sources, "system_tessdata", lambda: None)
    monkeypatch.setattr(sys, "stdin", _Tty(answer))
    code, out, err = run("init")
    assert code == 0 and "Recognize text in scanned PDFs?" in err
    data = tmp_path / "home" / ".local" / "share" / "amemo" / "tessdata"
    assert sorted(p.name.removesuffix(".traineddata") for p in data.glob("*.traineddata")) == installed
    monkeypatch.setattr(sys, "stdin", _Tty("rus\n"))
    code, _, err = run("init", extra={"CI": "true"})                            # в CI — без вопроса
    assert code == 0 and "Recognize text" not in err


def test_init_refuses_empty_store_of_a_base_with_files(run, kb, store, docs, tmp_path):
    copied(kb, store, docs)
    shutil.rmtree(tmp_path / "objects")
    (tmp_path / "objects").mkdir()                               # пустой том на месте хранилища
    code, _, err = run("init")
    assert code == 1 and "not connected" in err
    assert not (tmp_path / "objects" / api.STORE_MARK).exists()


def test_base_summary_and_name(run, base, start):
    code, out, _ = run("base", "--json")
    assert code == 0
    assert js(out) == start(page=True).get(f"{V1}/base").json()
    code, out, _ = run("base", "name", "Рабочая база")
    assert code == 0 and "Рабочая база" in out
    assert js(run("base", "name", "--json")[1]) == {"name": "Рабочая база"}
    code, _, err = run("base", "name", "Чужое", extra={"CLAUDECODE": "1"})
    assert code == 2 and "only a person" in err
    assert run("base", "name", " ")[0] == 2                     # пустое имя — BaseNameError


def test_doctor_help_in_english():
    done = subprocess.run([sys.executable, "-m", "amemo.cli", "doctor", "--help"],
                          capture_output=True, text=True, timeout=60)
    assert done.returncode == 0
    assert "--project" in done.stdout and "semantic search" in done.stdout
    assert not re.search("[А-Яа-яЁё]", done.stdout)


@pytest.mark.parametrize("command, expected", [
    (["embed"], "status"), (["embed", "status"], "coverage"),
    (["embed", "enable"], "--yes"), (["ocr"], "list"), (["ocr", "list"], "languages"),
    (["ocr", "install"], "--quality"), (["ocr", "remove"], "--no-config"),
])
def test_diagnostic_help_in_english(command, expected, tmp_path, capsys):
    code = cli.main([*command, "--help"], env={"HOME": str(tmp_path), "AMEMO_LANG": "ru"})
    out = capsys.readouterr().out
    assert code == 0 and expected in out and "--lang" in out
    assert not re.search("[А-Яа-яЁё]", out)


def test_doctor(run, base, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)                                  # не корень git: проекта для агентов нет
    assert run("init")[0] == 0                                   # файлы на месте: корень хранилища делает init
    code, out, _ = run("doctor", "--json")
    report = js(out)
    assert code == 0 and report["ok"]
    assert {c["name"]: c["status"] for c in report["checks"]} == {
        "настройки": "ok", "база": "ok", "миграции": "ok", "id базы": "ok", "хранилище": "ok",
        "смысловой поиск": "warn", "документы": "ok", "OCR": "ok", "агенты": "warn"}
    assert base_id_of(report) == js(run("base", "--json")[1])["base_id"]
    assert {c["id"]: c["name"] for c in report["checks"]} == {
        "settings": "настройки", "database": "база", "migrations": "миграции", "base_id": "id базы",
        "file_store": "хранилище", "semantic_search": "смысловой поиск", "documents": "документы",
        "ocr": "OCR", "agents": "агенты"}
    code, out, _ = run("doctor", extra={"AMEMO_DSN": "postgresql://u:p@127.0.0.1:1/none"})
    assert code == 1 and "FAIL  database" in out


def test_doctor_plain_report_preserves_user_text(run, env, kb, tmp_path, doctor_port):
    assert run("base", "name", "Рабочая база")[0] == 0
    process_env = {k: v for k, v in os.environ.items() if k in ("PATH", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP")}
    process_env.update(env, PYTHONPATH=str(Path(__file__).resolve().parents[1]), USERPROFILE=env["HOME"],
                       AMEMO_DOCS=str(tmp_path / "Документы"), AMEMO_LANG="ru",
                       AMEMO_PORT=doctor_port, AMEMO_BACKEND="none", AMEMO_OCR="none")
    script = Path(sys.executable).with_name("amemo.exe" if os.name == "nt" else "amemo")
    command = [str(script)] if script.is_file() else [sys.executable, "-m", "amemo.cli"]
    done = subprocess.run([*command, "doctor", "--project", str(tmp_path)],
                          env=process_env, capture_output=True, encoding="utf-8", timeout=60)
    out = done.stdout
    assert done.returncode == 1 and "FAIL  documents" in out
    assert "semantic search: unavailable" in out and "AMEMO_BACKEND=none" in out
    assert "OCR: disabled" in out and "amemo install claude-code" in out
    assert "Рабочая база" in out and str(tmp_path / "Документы") in out
    operator_text = out.replace("Рабочая база", "").replace(str(tmp_path), "").replace("Документы", "")
    assert not re.search("[А-Яа-яЁё]", operator_text)


def test_doctor_reports_missing_store_of_a_base_with_files(run, kb, store, docs, tmp_path):
    code, out, _ = run("doctor", "--json")
    assert code == 0 and {c["name"]: c["status"] for c in js(out)["checks"]}["хранилище"] == "warn"   # ещё нет
    copied(kb, store, docs)
    shutil.rmtree(tmp_path / "objects")
    code, out, _ = run("doctor")
    assert code == 1 and "FAIL  file store" in out


def copied(kb, store, docs, name="Заметки/узел.md"):
    """База как после 0.1.0a18: у версии есть копия в хранилище, а файл на месте потом изменён — без хранилища версии
    больше нигде нет (lit-1 копий не делает, поэтому копия кладётся здесь)."""
    version = objects.ingest(kb, store, docs, name, agent=PERSON)
    kb.execute("DELETE FROM meta WHERE key = 'files_in_place'")     # 0.1.0a18 did not know this mark
    store.init(create=True)
    store.add_version(version.object_id, 1, docs / name, "узел.md", version.digest, user=PERSON, message="0.1.0a18")
    (docs / name).write_text("# Узел\n\nДругая редакция.\n", encoding="utf-8")
    return version


def base_id_of(report) -> str:
    return next(c["detail"] for c in report["checks"] if c["name"] == "id базы").split()[0]


def statuses(out: str) -> dict:
    return {c["name"]: c["status"] for c in js(out)["checks"]}


def test_doctor_documents_folder(run, kb, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    assert statuses(run("doctor", "--json", extra={"AMEMO_DOCS": None})[1])["документы"] == "warn"
    code, out, _ = run("doctor", extra={"AMEMO_DOCS": str(tmp_path / "нет")})
    assert code == 1 and "FAIL  documents" in out and "AMEMO_DOCS" in out


def test_doctor_checks_installed_agents_globally_and_in_project(run, env, kb, tmp_path, monkeypatch):
    from amemo.agents import install

    project = tmp_path / "proj"
    (project / ".git").mkdir(parents=True)
    work = project / "src"
    work.mkdir()
    monkeypatch.chdir(work)                                      # проект — корень git над текущей папкой
    env["PATH"] = str(Path(sys.executable).parent) + os.pathsep + env["PATH"]
    install.install("codex", env)
    install.install("claude-code", env, project)
    code, out, _ = run("doctor", "--json")
    found = statuses(out)
    assert code == 0, out
    assert found["агент codex"] == "ok" and found[f"агент claude-code (проект {project})"] == "ok"
    ids = {c["name"]: c["id"] for c in js(out)["checks"]}
    assert ids["агент codex"] == "agent.codex.global"
    assert ids[f"агент claude-code (проект {project})"] == "agent.claude-code.project"
    assert "агент claude-code" not in found and "агенты" not in found
    detail = next(c["detail"] for c in js(out)["checks"] if c["name"] == "агент codex")
    assert "MCP" in detail and "codex mcp list" in detail

    (project / ".claude" / "skills" / "amemo-link" / "SKILL.md").unlink()       # нет части — warn
    assert statuses(run("doctor", "--json")[1])[f"агент claude-code (проект {project})"] == "warn"

    mcp = project / ".mcp.json"                                  # команда не существует — fail, код 1
    data = json.loads(mcp.read_text(encoding="utf-8"))
    data["mcpServers"]["amemo"]["command"] = str(tmp_path / "нет" / "amemo")
    mcp.write_text(json.dumps(data), encoding="utf-8")
    code, out, _ = run("doctor", "--project", str(project))
    assert code == 1 and f"FAIL  agent claude-code (project {project})" in out and "command not found" in out
    assert str(tmp_path / "нет" / "amemo") in out
    assert run("doctor", "--project", str(tmp_path / "нет"))[0] == 1


def test_doctor_service_health(run, kb, tmp_path, monkeypatch, doctor_port):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

    class Health(BaseHTTPRequestHandler):
        status = 200

        def do_GET(self):
            body = b"ok" if self.path == "/health" else b""
            self.send_response(self.status if body else 404)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    server = ThreadingHTTPServer(("127.0.0.1", 0), Health)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        port = server.server_address[1]
        assert statuses(run("doctor", "--json", extra={"AMEMO_URL": f"http://127.0.0.1:{port}"})[1])["служба"] == "ok"
        assert statuses(run("doctor", "--json", extra={"AMEMO_PORT": str(port)})[1])["служба"] == "ok"   # порт слушает
        Health.status = 503
        for extra, exit_code, status in (({"AMEMO_PORT": str(port)}, 0, "warn"),
                                         ({"AMEMO_URL": f"http://127.0.0.1:{port}"}, 1, "fail")):
            code, out, _ = run("doctor", "--json", extra=extra)
            report = js(out)
            assert code == exit_code and report["ok"] == (exit_code == 0)
            check = next(c for c in report["checks"] if c["name"] == "служба")
            assert check["id"] == "service" and check["status"] == status
            assert "503" in check["detail"] and "service database is unavailable" in check["detail"]
    finally:
        server.shutdown()
        server.server_close()
    assert "служба" not in statuses(run("doctor", "--json")[1])
    code, out, _ = run("doctor", extra={"AMEMO_URL": f"http://127.0.0.1:{doctor_port}"})
    assert code == 1 and "FAIL  service" in out and "check AMEMO_URL" in out


# --- serve ---

def test_serve_calls_service_and_refuses_open_address(run, kb):
    calls = []
    code, _, _ = run("serve", "--port", "9123", runner=lambda app, **kw: calls.append(kw))
    assert code == 0 and calls[0]["host"] == "127.0.0.1" and calls[0]["port"] == 9123
    code, _, err = run("serve", "--host", "0.0.0.0", runner=lambda app, **kw: calls.append(kw))
    assert code == 2 and "AMEMO_TOKENS" in err and len(calls) == 1
    code, _, err = run("serve", "--host", "0.0.0.0", "--no-auth", runner=lambda app, **kw: calls.append(kw))
    assert code == 0 and "WITHOUT SIGN-IN" in err and calls[-1]["host"] == "0.0.0.0"
    assert run("serve", extra={"AMEMO_DSN": None}, runner=lambda app, **kw: None)[0] == 1
    assert run("serve", "--host", "a:1", runner=lambda app, **kw: None)[0] == 2


# --- чтение ---

@pytest.mark.parametrize("command, option", [("search", "--about"), ("get", "REF"),
                                            ("timeline", "--limit"), ("card", "--no-ancestors")])
def test_read_help_in_english(command, option, capsys, tmp_path):
    code = cli.main([command, "--lang", "ru", "--help"], env={"HOME": str(tmp_path)})
    out, err = capsys.readouterr()
    assert (code, err) == (0, "")
    assert option in out and "language of record labels and excerpts" in out
    assert not re.search("[А-Яа-яЁё]", out)


def test_search_english_captions_and_localized_snippets(run, kb, tmp_path):
    labels = {"ru": "Северная мачта", "en": "North mast"}
    summaries = {"ru": "Датчик стоит наверху.", "en": "The sensor is at the top."}
    row = records.Item("atom", {"ref": "@mast", "kind": "note", "label": labels, "summary_plain": summaries})
    ref = records.commit(kb, [row], agent=PERSON).refs["@mast"]
    for language in ("ru", "en"):
        args = ("search", "мачта", "--lang", language)
        code, out, err = run(*args, "--kind", "note")
        assert (code, err) == (0, "")
        assert f"1. {labels[language]}  [note]" in out and ref in out and summaries[language] in out
        last_entry = json.loads((tmp_path / "state" / "queries.jsonl").read_text().splitlines()[-1])
        assert f"Results: 1; semantic search not used; retrieval_id: {last_entry['retrieval_id']}" in out
        code, out, err = run(*args, "--kind", "fact")
        assert (code, err) == (0, "")
        assert out.startswith("No matches.\nResults: 0; semantic search not used")


def test_get_english_captions_with_russian_source(run, wind):
    code, out, err = run("get", wind.w0, "--lang", "en")
    assert (code, err) == (0, "")
    assert f"{wind.w0}  revision 1," in out and "Folder: Проекты/Ветер" in out
    assert f"About: Датчик ветра ({wind.sensor})" in out
    assert "Source: СП 99.pdf (version 1, unchecked) — «Ветровой район II: w0 = 0,30 кПа»" in out
    assert f"Pending review: audit queued  {wind.item}" in out and "Usefulness: 0.0" in out


def test_get_plain_text_keeps_the_full_note_including_paragraphs(run, kb):
    body = "  Сравнил два эскиза.\n\n  Во втором лучше видно вход.  "
    created = records.commit(kb, [records.Item("atom", {
        "ref": "@sketch", "kind": "note", "label": {"ru": "Два эскиза"},
        "summary_plain": {"ru": "Сравнение входов"}, "body": {"ru": body},
    })], agent=PERSON)
    for language in ("ru", "en"):
        code, out, err = run("get", created.refs["@sketch"], "--lang", language)
        assert (code, err) == (0, "")
        assert "Сравнение входов\n" + body + "\n" in out


def test_timeline_english_captions_with_russian_folder(run, wind):
    code, out, err = run("timeline", wind.w0, "--lang", "ru", "--limit", "1")
    assert (code, err) == (0, "")
    assert "Folder: Проекты/Ветер" in out and "Events (latest 1 of " in out
    assert f"Links:\n  ← depends_on  Порывы сильнее среднего  ({wind.gusts})" in out
    assert "verified — сверено" in out
    code, out, err = run("timeline", wind.w0)
    assert (code, err) == (0, "")
    assert f"revision  {PERSON}  1" in out
    assert f"{wind.gusts} → {wind.w0}" in out


def test_card_english_caption_with_russian_ancestors(run, wind):
    code, out, err = run("card", wind.sensor, "--lang", "en")
    assert (code, err) == (0, "")
    assert f"Датчик ветра  [artifact]  ({wind.sensor})" in out
    assert "Part of: Площадка / Метеостанция" in out
    code, flat, err = run("card", wind.sensor, "--no-ancestors", "--lang", "en")
    assert (code, err) == (0, "") and wind.sensor in flat and "Part of:" not in flat


def test_search_text_json_and_journal(run, base, start, tmp_path):
    code, out, _ = run("search", "анкер", "М10")
    assert code == 0 and "Анкер М10 держит кронштейн КБ-14" in out and base["@anchor"] in out
    code, out, _ = run("search", "анкер М10", "--json", "--limit", "5")
    mine = js(out)
    client = start({"AMEMO_STATE": str(tmp_path / "state")}, page=True)
    http = client.get(f"{V1}/search", params={"q": "анкер М10", "limit": 5}).json()
    for body in (mine, http):
        assert body.pop("retrieval_id")
        body["channels"].pop("durations_ms", None)
    assert mine == http
    lines = [json.loads(line) for line in (tmp_path / "state" / "queries.jsonl").read_text().splitlines()]
    assert [(l["query"], l["agent"]) for l in lines] == [("анкер М10", PERSON), ("анкер М10", PERSON),
                                                         ("анкер М10", "model:local")]
    assert run("search", "секрет <private>скрытое</private>")[0] == 0
    assert "скрытое" not in (tmp_path / "state" / "queries.jsonl").read_text()


def test_search_without_journal_when_off(run, base, tmp_path):
    assert run("search", "анкер", extra={"AMEMO_QUERY_LOG": "off"})[0] == 0
    assert not (tmp_path / "state" / "queries.jsonl").exists()


def test_journal_only_for_explicit_search(run, base, tmp_path):
    """Шаги 2 и 3 и карточка журнал не пишут; поиск из окружения агента пишется от модели."""
    path = tmp_path / "state" / "queries.jsonl"
    assert run("timeline", base["@bracket"])[0] == 0
    assert run("get", base["@bracket"], base["@node"])[0] == 0
    assert run("card", base["@node"])[0] == 0
    assert not path.exists()
    assert run("search", "кронштейн", extra={"CLAUDECODE": "1"})[0] == 0
    lines = [json.loads(line) for line in path.read_text().splitlines()]
    assert [(l["recipe"], l["agent"], l["query"]) for l in lines] == [("exact_fact", "model:claude-code", "кронштейн")]


def test_get_timeline_card(run, base, start):
    code, out, _ = run("get", base["@bracket"], "--json")
    assert code == 0
    http = start(page=True).get(f"{V1}/records/{base['@bracket']}").json()
    assert js(out) == [http]
    code, out, _ = run("get", base["@bracket"], base["@node"])
    assert code == 0 and "Кронштейн крепится к закладной анкером" in out and "Узел крепления" in out
    assert "Source: узел.md" in out

    code, out, _ = run("timeline", base["@bracket"], "--json")
    view = js(out)
    assert code == 0 and view["record"]["ref"] == base["@bracket"] and view["events"]
    assert [link["rel"] for link in view["links"]] == ["depends_on"]
    code, out, _ = run("timeline", base["@bracket"])
    assert "depends_on" in out and "Анкер М10" in out

    code, out, _ = run("card", base["@node"], "--json")
    assert code == 0 and js(out) == start(page=True).get(f"{V1}/entities/{base['@node']}/card").json()
    code, out, _ = run("card", "Узел крепления")                 # текст с явным лидером
    assert code == 0 and "Узел крепления  [artifact]" in out


def test_ambiguous_text_exits_3_with_candidates(run, base):
    code, out, err = run("get", "кронштейн")
    assert code == 3 and "no clear leader" in err
    assert base["@bracket"] in err and base["@anchor"] in err and out == ""     # всё об ошибке — в stderr
    for command in ("timeline", "card"):
        code, out, _ = run(command, "кронштейн", "--json")
        body = js(out)
        assert code == 3 and body["code"] == "ambiguous"
        assert {c["ref"] for c in body["candidates"]} >= {base["@bracket"], base["@anchor"]}


def test_not_found_exits_4(run, base):
    code, _, err = run("get", "atm:019a0000-0000-7000-8000-000000000000")
    assert code == 4 and "amemo search" in err
    assert run("timeline", "несуществующее слово ъъъ")[0] == 4
    assert run("card", "ent:no.such.key")[0] == 4
    assert run("card", "ent:нет-такого")[0] == 2                # не ссылка: ключ — латиница


# --- submit ---

def test_write_and_task_help_in_english(capsys, tmp_path):
    commands = {
        "submit": "Read the batch from FILE.json",
        "revert": "Reason for reverting the changeset",
        "review": "Manage the review queue",
        "review list": "Maximum number of items",
        "review claim": "Repeat to include multiple reasons",
        "review release": "Review item ID",
        "review resolve": "OUTCOME",
        "review stats": "Reporting window in days",
        "folders": "Manage folders",
        "folders tree": "Show the folder tree",
        "folders create": "Create a folder",
        "folders delete": "Delete an empty folder",
        "folders rename": "NEW_PATH",
        "folders move": "Move a record",
        "tasks": "Manage agent tasks",
        "tasks list": "Filter by object UUID",
        "tasks cancel": "Cancel an open or claimed task",
    }
    for command, phrase in commands.items():
        code = cli.main([*command.split(), "--help"], env={"HOME": str(tmp_path), "AMEMO_LANG": "ru"})
        out, err = capsys.readouterr()
        assert code == 0 and phrase in out and not re.search("[А-Яа-яЁё]", out), (command, out, err)


def test_submit_rejected_exits_5_with_report(run, kb, tmp_path):
    bad = tmp_path / "bad.json"
    bad.write_text(json.dumps({"proposals": [{"target": "atom", "payload": {"ref": "@x", "kind": "fact"}}]}),
                   encoding="utf-8")
    code, out, err = run("submit", str(bad))
    assert code == 5 and "rejected the batch" in err and "violation" in err and "@x" in err and out == ""
    code, out, _ = run("submit", str(bad), "--json")
    body = js(out)
    assert code == 5 and body["code"] == "check_rejected" and body["issues"] and body["changeset_id"]


def test_submit_judges_how_a_program_writes(run, kb, tmp_path):
    path = tmp_path / "long.json"
    path.write_text(json.dumps({"proposals": [{"target": "atom", "payload": fact(label="К" * 81)}]}), encoding="utf-8")
    code, _, err = run("submit", str(path), "--agent", "model:author")
    assert code == 5 and "violation  label_long  @a: label.ru" in err
    assert run("submit", str(path))[0] == 0                                       # человека не судят


def test_submit_text_uses_english_rule_messages_with_russian_records(run, kb, start, tmp_path):
    payload = fact(label="Размер １２ мм")
    del payload["sources"]
    body = {"proposals": [{"target": "atom", "payload": payload}]}
    path = tmp_path / "замер.json"
    path.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
    code, out, err = run("submit", str(path), "--lang", "ru")
    assert code == 5 and out == "" and "violation  template  @a: sources: The atom needs a source or a basis." in err
    localized = "У атома нет источника и не задано основание basis."
    assert localized not in err
    stored = kb.execute("SELECT check_report FROM changeset WHERE state = 'rejected'").fetchone()[0]
    assert any(issue["message"] == localized for issue in stored["issues"])
    code, out, _ = run("submit", str(path), "--lang", "ru", "--json")
    assert code == 5 and js(out)["code"] == "check_rejected"
    response = start(person=True).post(f"{V1}/submit", json=body, headers={"Accept-Language": "ru"})
    assert response.status_code == 422 and response.json()["issues"] == js(out)["issues"]
    assert any(issue["message"] == localized for issue in js(out)["issues"])


def test_submit_text_keeps_custom_rule_guidance(run, kb, start, tmp_path, monkeypatch):
    from amemo import crystals
    from check_support import pack

    note = "Назовите  оба обозначения — по чертежу １２."
    translated = {"ru": 'Укажите  «A: B» и `field["code"]`.', "en": 'Give  “A: B” and `field["code"]`.'}
    english_only = 'Keep "A: １２" in `part.code`.'
    rule_pack = pack(tmp_path / "guidance", "guidance", {"fact_guidance": {
        "code": "fact_guidance", "version": "1.0.0", "target": "atom", "applies_to": "fact",
        "fields": [{"path": "codes", "required": True, "message": {"ru": note}},
                   {"path": "summary_plain", "required": True, "message": translated},
                   {"path": "tags", "required": True, "message": {"en": english_only}}]}})
    monkeypatch.setenv("AMEMO_PACKS", str(rule_pack))
    db.load_vocab(kb)
    main = crystals.main_id(kb)
    activate_library(kb, crystal=main)
    payload = fact()
    del payload["summary_plain"]
    body = {"proposals": [{"target": "atom", "payload": payload}]}
    path = tmp_path / "образец.json"
    path.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
    code, _, err = run("submit", str(path), "--lang", "ru")
    assert code == 5 and translated["en"] in err and translated["ru"] not in err
    assert f"The field codes is empty. Template fact_guidance@1.0.0: {note}" in err
    client = start(person=True)
    for locale in ("en", "ru"):
        code, out, _ = run("submit", str(path), "--json", "--lang", locale)
        response = client.post(f"{V1}/submit", json={**body, "crystal": str(main)}, headers={"Accept-Language": locale})
        assert code == 5 and response.status_code == 422 and response.json()["issues"] == js(out)["issues"]
        assert {issue["message"] for issue in js(out)["issues"]} >= {note, translated[locale], english_only}


def test_submit_bad_files_exit_2(run, kb, tmp_path):
    (tmp_path / "x.json").write_text("{не json", encoding="utf-8")
    assert run("submit", str(tmp_path / "x.json"))[0] == 2
    (tmp_path / "y.json").write_text('{"proposals": [], "agent": "person:x"}', encoding="utf-8")
    code, _, err = run("submit", str(tmp_path / "y.json"))
    assert code == 2 and "agent" in err
    assert run("submit", str(tmp_path / "нет.json"))[0] == 2
    (tmp_path / "z.json").write_text('{"proposals": []}', encoding="utf-8")
    assert run("submit", str(tmp_path / "z.json"))[0] == 2      # BadRequest api


def test_submit_text_and_secret_like_warning(run, kb, tmp_path):
    key = "AKIA" + "Q" * 16
    path = tmp_path / "b.json"
    title = "Кронштейн  крепится к закладной"
    reason = "Замер — этап ２"
    summary = f"Доступ к щиту: ключ {key}"
    payload = fact(label=title, summary_plain={"ru": summary + "<private>скрыто</private>"})
    path.write_text(json.dumps({"proposals": [{"target": "atom", "payload": payload}], "reason": reason},
                               ensure_ascii=False), encoding="utf-8")
    code, out, err = run("submit", str(path), "--lang", "ru", "--agent", "model:author")
    assert code == 0, err
    assert "Changeset " in out and "@a → atm:" in out and "(new)" in out and "Queued for review: semantic" in out
    assert "Warning secret_like  @a: summary_plain.ru — Looks like a secret" in out
    assert "Warning private_removed  @a: summary_plain.ru" in out and key not in out and "скрыто" not in out
    stored, why = kb.execute("SELECT ar.payload, c.reason FROM atom_revision ar "
                             "JOIN changeset c ON c.id = ar.changeset_id WHERE ar.payload->>'kind' = 'fact'").fetchone()
    assert (stored["label"]["ru"], stored["summary_plain"]["ru"], stored["sources"][0]["quote"], why) == (
        title, summary, QUOTE, reason)


def test_revert_report_and_reason(run, kb, store, docs):
    made = written(kb, store, docs, fact(), agent=PERSON)
    changeset = str(made.changeset_id)
    reason = "Перепроверить  размер — １２"
    code, out, _ = run("revert", changeset, "--agent", "model:reader", "--json")
    assert code == 2 and js(out)["code"] == "forbidden"
    code, out, err = run("revert", changeset, "--reason", reason, "--lang", "ru")
    assert code == 0, err
    assert f"Reverted changeset {changeset}" in out and "retired 1, restored 0, declined 0, links 0" in out
    assert kb.execute("SELECT count(*) FROM changeset WHERE reason = %s", (reason,)).fetchone() == (1,)
    ref = f"atm:{made.records[0]['record_id']}"
    assert f"Skipped {ref}: retired" in run("revert", changeset)[1]
    assert js(run("revert", changeset, "--json")[1])["skipped"] == [{"ref": ref, "why": "retired"}]


# --- агент по окружению ---

@pytest.mark.parametrize("extra, agent", [
    ({}, PERSON),
    ({"AMEMO_AGENT": "person:boris"}, "person:boris"),
    ({"CLAUDECODE": "1"}, "model:claude-code"),
    ({"CODEX_SANDBOX": "seatbelt"}, "model:codex"),
    ({"CODEX_HOME": "/tmp/codex"}, PERSON),                     # настройка, а не признак запуска из Codex
    ({"AMEMO_AS_MODEL": "night-judge", "CLAUDECODE": "1"}, "model:night-judge"),
])
def test_agent_from_environment(run, kb, tmp_path, extra, agent):
    path = tmp_path / "b.json"
    path.write_text(json.dumps({"proposals": [{"target": "atom", "payload": fact()}]}, ensure_ascii=False),
                    encoding="utf-8")
    code, out, err = run("submit", str(path), "--json", extra=extra)
    assert code == 0, err
    changeset = js(out)["changeset_id"]
    assert kb.execute("SELECT agent FROM changeset WHERE id = %s", (changeset,)).fetchone()[0] == agent


def test_explicit_agent_and_person_in_agent_environment(run, kb, tmp_path):
    path = tmp_path / "b.json"
    path.write_text(json.dumps({"proposals": [{"target": "atom", "payload": fact()}]}, ensure_ascii=False),
                    encoding="utf-8")
    code, _, err = run("submit", str(path), "--agent", "person:x", extra={"CLAUDECODE": "1"})
    assert code == 2 and "CLAUDECODE=1" in err
    assert run("--agent", "person:x", "folders", "tree", extra={"CODEX_SANDBOX": "seatbelt"})[0] == 2
    assert run("folders", "tree", "--agent", "Кто-то")[0] == 2
    assert run("folders", "tree", extra={"AMEMO_AS_MODEL": "Не Имя"})[0] == 2
    code, out, _ = run("submit", str(path), "--json", "--agent", "model:helper", extra={"CLAUDECODE": "1"})
    assert code == 0
    assert kb.execute("SELECT agent FROM changeset WHERE id = %s",
                      (js(out)["changeset_id"],)).fetchone()[0] == "model:helper"
    code, out, _ = run("--agent", "person:vera", "submit", str(path), "--json")
    assert code == 0
    assert kb.execute("SELECT agent FROM changeset WHERE id = %s",
                      (js(out)["changeset_id"],)).fetchone()[0] == "person:vera"


# --- очередь ---

def test_review_list_claim_release_resolve_stats(run, kb, store, docs, start):
    by_bot = written(kb, store, docs, fact(label="Анкер ставят в бетон класса B25"))
    item = queued(by_bot, "semantic")
    judge = {"AMEMO_AS_MODEL": "judge"}
    code, out, _ = run("review", "list", "--json", "--reason", "semantic")
    http = start(page=True).get(f"{V1}/review/items", params={"reason": "semantic"}).json()
    assert code == 0 and js(out) == http
    assert f"{item}  semantic  queued  Анкер ставят в бетон класса B25" in run("review", "list", "--lang", "ru")[1]
    assert run("review", "list", "--state", "done")[1] == "No review items.\n"

    # a program gets nothing to confirm here and decides nothing: Catalyst compares, the person confirms
    assert run("review", "claim", "--json", extra=judge)[:2] == (0, "[]\n")
    assert run("review", "claim", extra=judge)[1] == "No review items available for this agent.\n"
    code, _, err = run("review", "resolve", item, "confirmed", "--confidence", "0.95", extra=judge)
    assert code == 2 and "Catalyst compares records" in err                         # review_forbidden (403)
    assert kb.execute("SELECT count(*) FROM verification").fetchone() == (0,)

    code, out, _ = run("review", "claim", "--json")
    [claimed] = js(out)
    assert code == 0 and claimed["id"] == item and claimed["claimed_by"] == PERSON
    assert claimed["payload"]["label"]["ru"] == "Анкер ставят в бетон класса B25" and claimed["sources"]
    assert claimed["payload"]["sources"][0]["quote"] == QUOTE
    code, _, _ = run("review", "release", item, extra=judge)
    assert code == 2                                            # держит другой — review_forbidden (403)
    assert run("review", "release", item)[:2] == (0, f"Returned item {item} to the queue.\n")
    assert kb.execute("SELECT state FROM review_item WHERE id = %s", (item,)).fetchone()[0] == "queued"

    code, out, _ = run("review", "claim")
    assert code == 0 and "Анкер ставят в бетон класса B25" in out and "until " in out
    code, out, _ = run("review", "resolve", item, "confirmed", "--json")
    assert code == 0 and js(out)["status"] == "verified"
    code, _, err = run("review", "resolve", item, "refuted")
    assert code == 6 and f"resolved by {PERSON}" in err              # пункт уже решён
    assert run("review", "resolve", "019a0000-0000-7000-8000-000000000000", "confirmed")[0] == 4
    assert run("review", "resolve", "не-uuid", "confirmed")[0] == 2

    code, out, _ = run("review", "stats", "--json")
    mine, http = js(out), start(page=True).get(f"{V1}/review/stats").json()
    mine.pop("now"), http.pop("now")
    assert code == 0 and mine == http
    assert "days: 7" in run("review", "stats")[1]

    second = queued(written(kb, store, docs, fact(label="Крепление анкера")), "semantic")
    note = "Сверено  по цитате."
    code, out, err = run("review", "resolve", second, "refuted", "--note", note)
    assert code == 0 and out == "Resolved. Record status: rejected\n", err
    assert kb.execute("SELECT note FROM verification WHERE review_item_id = %s", (second,)).fetchone() == (note,)


# --- задачи агентам ---

def test_tasks_list_and_cancel(run, kb, store, docs, start):
    from amemo import tasks

    version = objects.ingest(kb, store, docs, "Заметки/узел.md", agent=PERSON)
    task, _ = tasks.create(kb, "parse", version.object_id, version.n, agent="model:bot", note="разобрать узел")
    task_id = str(task["id"])
    code, out, _ = run("tasks", "list", "--json")
    assert code == 0 and js(out) == start(page=True).get(f"{V1}/tasks").json()
    assert task_id in run("tasks")[1] and "(created by model:bot) — разобрать узел" in run("tasks", "list")[1]
    tasks.claim(kb, task_id, agent="model:reader")
    assert "claimed by model:reader until " in run("tasks", "list", "--state", "claimed")[1]
    assert js(run("tasks", "list", "--state", "done", "--json")[1]) == []
    assert run("tasks", "list", "--state", "busy")[0] == 2
    assert "No tasks." in run("tasks", "list", "--object", str(objects.ingest(
        kb, store, docs, "заметка.md", agent=PERSON).object_id))[1]
    code, _, err = run("tasks", "cancel", task_id, extra={"AMEMO_AS_MODEL": "other"})
    assert code == 2 and "cancel" in err                        # чужая модель — forbidden (403)
    code, out, _ = run("tasks", "cancel", task_id, "--json")       # человек — любую
    assert code == 0 and js(out)["state"] == "cancelled"
    code, _, err = run("tasks", "cancel", task_id)
    assert code == 6 and "closed" in err                          # уже закрыта — task_closed (409)
    assert run("tasks", "cancel", "019a0000-0000-7000-8000-000000000000")[0] == 4
    assert run("tasks", "cancel", "не-uuid")[0] == 2
    second, _ = tasks.create(kb, "parse", version.object_id, version.n, agent="model:bot")
    assert run("tasks", "cancel", str(second["id"]))[:2] == (0, f"Cancelled task {second['id']}.\n")


# --- папки ---

def test_folders(run, base, start):
    code, out, _ = run("folders", "--json")
    assert code == 0 and js(out) == start(page=True).get(f"{V1}/folders").json()
    tree = run("folders", "tree")[1]
    # карточка документа — в «Документах», не в библиотеке: счёт папок её не называет
    assert "Проекты  (0)" in tree and "Unfiled: 3" in tree and "Total records: 3" in tree
    assert run("folders", "create", "Проекты/Узлы")[:2] == (0, "Created folder: Проекты/Узлы\n")
    code, _, err = run("folders", "create", "Проекты/Узлы")
    assert code == 6 and "already exists" in err
    code, _, err = run("folders", "create", "Проекты/Модель", extra={"CLAUDECODE": "1"})
    assert code == 2 and "only a person" in err
    code, out, _ = run("folders", "move", base["@bracket"], "Проекты/Узлы", "--json", extra={"CLAUDECODE": "1"})
    assert code == 0 and js(out)["folder"] == "Проекты/Узлы"      # переносить в существующую вправе и модель
    label = js(out)["label"]
    assert run("folders", "move", base["@anchor"], "Новая", extra={"CLAUDECODE": "1"})[0] == 4
    code, _, _ = run("folders", "delete", "Проекты/Узлы")
    assert code == 6                                            # в папке запись
    code, out, _ = run("folders", "rename", "Проекты/Узлы", "Проекты/Крепёж")
    assert code == 0 and "Renamed folder: Проекты/Узлы → Проекты/Крепёж" in out
    code, out, _ = run("folders", "move", base["@bracket"], "-", "--lang", "ru")
    assert code == 0 and out == f"{label} ({base['@bracket']}) → Unfiled\n"
    assert run("folders", "delete", "Проекты/Крепёж")[:2] == (0, "Deleted folder: Проекты/Крепёж\n")
    assert run("folders", "delete", "Проекты/Крепёж")[0] == 4
    assert run("folders", "create", "a/../b")[0] == 2           # folder_invalid (422)


# --- подборки ---

@pytest.mark.parametrize("command", [
    "backup", "backup create", "backup list", "backup restore", "backup verify",
    "update", "update check", "update install", "update auto", "export", "inspect", "import",
    "token", "token create", "token list", "token revoke",
])
def test_maintenance_command_help_is_english(command, capsys, tmp_path):
    code = cli.main([*command.split(), "--help"], env={"HOME": str(tmp_path), "AMEMO_LANG": "ru"})
    out, err = capsys.readouterr()
    assert (code, err) == (0, "")
    assert "--json" in out and "--lang" in out
    assert not re.search("[А-Яа-яЁё]", out)


def test_export_inspect_import(run, base, pg2, tmp_path):
    out_zip = tmp_path / "out" / "подборка.zip"
    code, out, _ = run("export", str(out_zip), "--json")
    made = js(out)
    assert code == 0 and out_zip.is_file() and made["summary"]["counts"]["atoms"] == 4   # с объектом @node и карточкой
    assert not any((tmp_path / "state" / api.BUNDLES).iterdir())     # папка состояния убрана
    assert run("export", str(out_zip))[0] == 2                         # файл не перезаписывается

    code, out, _ = run("inspect", str(out_zip), "--json")
    assert code == 0 and js(out)["report"]["ok"]
    code, out, err = run("inspect", str(out_zip))
    assert code == 0 and "Bundle" in out and "intact" in out, err
    (tmp_path / "junk.zip").write_bytes(b"not a zip")
    assert run("inspect", str(tmp_path / "junk.zip"))[0] == 2

    other = {"AMEMO_DSN": _dsn_of(pg2), "AMEMO_DATA": str(tmp_path / "objects2")}
    assert run("init", extra=other)[0] == 0
    code, out, _ = run("import", str(out_zip), "--json", extra=other)
    plan = js(out)
    assert code == 0 and plan["changeset_id"] is None
    code, out, err = run("import", str(out_zip), extra=other)
    assert code == 0 and "Import preview" in out and "--apply" in out, err
    assert pg2.execute("SELECT count(*) FROM atom").fetchone()[0] == 0
    code, _, err = run("import", str(out_zip), "--apply", extra={**other, "CLAUDECODE": "1"})
    assert code == 2 and "only a person" in err
    code, out, _ = run("import", str(out_zip), "--apply", extra=other)
    assert code == 0 and "Imported in changeset" in out
    assert pg2.execute("SELECT count(*) FROM atom").fetchone()[0] == 4
    assert not any((tmp_path / "state" / api.UPLOADS).iterdir())

    anthology = tmp_path / "антология.zip"
    code, out, _ = run("export", str(anthology), "--anthology", "--title", "Узлы", "--json")
    assert code == 0 and Path(js(out)["report_file"]).read_text(encoding="utf-8").lstrip().startswith("<")
    other_zip = tmp_path / "Вторая подборка.zip"
    code, out, err = run("export", str(other_zip), "--anthology")
    assert code == 0 and f"Bundle written to {other_zip}" in out, err
    assert f"Report: {other_zip.with_suffix('.html')}" in out


# --- бэкап ---

def test_backup_create_list_verify_restore(run, pgdb, tmp_path, monkeypatch):
    if not os.environ.get("AMEMO_PG_BIN") and shutil.which("pg_dump") is None:
        pytest.fail("нужен клиент PostgreSQL 18: AMEMO_PG_BIN или pg_dump в PATH", pytrace=False)
    source, target = pgdb(), pgdb()
    with db.connect(source) as conn:
        db.prepare(conn)
    folder = tmp_path / "копии"
    extra = {"AMEMO_DSN": source, "AMEMO_BACKUPS": str(folder)}
    assert run("backup", "list", extra=extra)[:2] == (0, f"No backups in {folder}.\n")
    from amemo import identity, keyfile, keys
    with db.connect(source) as conn:                     # личный ключ есть: его секрета в копии быть не должно
        keyfile.make(conn, tmp_path / "state", identity.ensure(conn, "person:ann"))
    person = json.loads((keyfile.folder(tmp_path / "state") / keyfile.NAME).read_text(encoding="utf-8"))["person"]
    secret = keys.unb64url(person["secret"])
    code, out, err = run("backup", "create", extra=extra)
    assert code == 0 and "Backup created" in out, err
    assert backup.KEYS_NOTE in err and not list(folder.rglob("person.json"))   # <state>/keys в копию не идёт
    printed = Path(out.split("Backup created: ", 1)[1].splitlines()[0])   # сама копия, не папка
    assert printed.parent == folder and printed.suffix == ".dump" and printed.is_file()
    assert f"amemo backup restore {printed.with_suffix('.json')}" in out
    for copied in folder.rglob("*"):
        if copied.is_file():
            body = copied.read_bytes()
            assert secret not in body and person["secret"].encode() not in body and secret.hex().encode() not in body
    code, out, err = run("backup", "list", extra=extra)
    assert code == 0 and " bytes" in out, err
    code, out, err = run("backup", "create", "--json", extra={"AMEMO_DSN": source})
    assert code == 0, err
    made = js(out)
    code, out, _ = run("backup", "list", "--json", extra={"AMEMO_DSN": source})
    assert code == 0 and [b["name"] for b in js(out)] == [Path(made["manifest"]).stem]
    code, out, err = run("backup", "verify", made["manifest"], extra={"AMEMO_DSN": source})
    assert code == 0, err
    assert "Backup verified" in out and "no search probe" in out
    code, out, err = run("backup", "restore", made["dump"], extra={"AMEMO_DSN": pgdb()})   # the .dump finds its .json
    assert code == 0 and f"Restored database {made['base_id']}" in out, err
    code, out, err = run("backup", "restore", made["manifest"], "--json", extra={"AMEMO_DSN": target})
    assert code == 0, err
    assert js(out)["base_id"] == made["base_id"]
    code, _, err = run("backup", "restore", made["manifest"], extra={"AMEMO_DSN": target})
    assert code == 1 and "not empty" in err


def test_model_backup_adds_a_copy_but_never_rotates_or_restores(run, pgdb, tmp_path):
    """Ревью задачи 10: модель (CLAUDECODE=1) с --keep 1 стирала прежние дампы. Теперь модели — только create без
    ротации; --keep и restore — только человек (код 2)."""
    source, target = pgdb(), pgdb()
    with db.connect(source) as conn:
        db.prepare(conn)
    folder = tmp_path / "backups"
    for day in (1, 2):
        backup.create(source, folder, keep=None, now=datetime(2026, 1, day, tzinfo=timezone.utc))
    old = [b["name"] for b in backup.backups(folder)]
    model = {"AMEMO_DSN": source, "CLAUDECODE": "1"}
    code, _, err = run("backup", "create", "--keep", "1", extra=model)
    assert code == 2 and "only a person" in err and "hint: this action is for a person" in err
    assert [b["name"] for b in backup.backups(folder)] == old
    code, out, err = run("backup", "create", "--json", extra=model)
    assert code == 0, err
    names = [b["name"] for b in backup.backups(folder)]
    assert names[:2] == old and len(names) == 3
    code, _, err = run("backup", "restore", js(out)["manifest"], extra={"AMEMO_DSN": target, "CLAUDECODE": "1"})
    assert code == 2 and "only a person" in err
    with db.connect(target) as conn:
        assert conn.execute("SELECT count(*) FROM pg_tables WHERE schemaname = 'public'").fetchone()[0] == 0


# --- токены ---

def test_token_create_list_revoke(run, tmp_path):
    path = tmp_path / "настройки" / "amemo-tokens.toml"
    extra = {"AMEMO_TOKENS": str(path)}
    assert run("token", "list", extra=extra)[:2] == (0, "No tokens.\n")
    code, out, _ = run("token", "create", "person:anna", "--json", extra=extra)
    made = js(out)
    token = made["token"]
    assert code == 0 and token.startswith("amemo_") and len(token) == len("amemo_") + 43
    assert stat.S_IMODE(path.stat().st_mode) == 0o600
    text = path.read_text(encoding="utf-8")
    assert token not in text and settings.token_hash(token) in text
    [entry] = settings.load_tokens(path)
    assert (entry.agent, entry.write) == ("person:anna", True)
    assert settings.match_token(settings.load_tokens(path), token) == entry

    code, out, _ = run("token", "create", "model:reader", "--read-only", extra=extra)
    second = out.splitlines()[0]
    assert code == 0 and second.startswith("amemo_") and second != token
    assert "read-only" in out and "shown once" in out and str(path) in out
    assert [t.write for t in settings.load_tokens(path)] == [True, False]
    code, out, _ = run("token", "list", "--json", extra=extra)
    listed = js(out)
    assert [(t["agent"], t["write"]) for t in listed] == [("person:anna", True), ("model:reader", False)]
    full = settings.token_hash(token).removeprefix("sha256:")
    assert full not in out and listed[0]["id"] == full[:12]
    code, out, err = run("token", "list", extra=extra)
    assert code == 0 and full not in out and token not in out and second not in out, err
    assert "read/write" in out and "read-only" in out

    assert run("token", "revoke", "ffffff", extra=extra)[0] == 4
    assert run("token", "revoke", "x", extra=extra)[0] == 2
    code, out, err = run("token", "revoke", listed[0]["id"], extra=extra)
    assert code == 0 and f"Revoked token {listed[0]['id']} (person:anna)" in out, err
    assert [t.agent for t in settings.load_tokens(path)] == ["model:reader"]
    assert stat.S_IMODE(path.stat().st_mode) == 0o600


def test_token_rules(run, tmp_path):
    path = tmp_path / "amemo-tokens.toml"
    code, _, err = run("token", "create", "person:anna")
    assert code == 2 and "AMEMO_TOKENS" in err
    code, _, err = run("token", "create", "person:anna", extra={"AMEMO_TOKENS": str(path), "CLAUDECODE": "1"})
    assert code == 2 and "only a person" in err and not path.exists()
    assert run("token", "create", "anna", "--file", str(path))[0] == 2
    assert run("token", "create", "person:anna", "--file", str(path))[0] == 0
    path.chmod(0o666)                                            # файл, в который пишут другие, — отказ
    code, _, err = run("token", "list", "--file", str(path))
    assert code == 2 and "chmod 600" in err


def test_the_options_of_export_make_a_selection():
    from amemo.cli.commands import bundles

    args = cli.parser().parse_args(["export", "b.zip", "--crystal", "c1", "--project", "atm:p", "--project", "atm:q",
                                    "--author", "mine", "--author", "agents", "--tag", "x", "--tag", "y", "--all-tags"])
    assert bundles._selection(args) == {"crystals": ["c1"], "projects": ["atm:p", "atm:q"], "tags": ["x", "y"],
                                        "authors": ["mine", "agents"], "tags_mode": "all"}


# --- таблица кодов ---

@pytest.mark.parametrize("exc, code", [
    (api.BadRequest("x"), 2),
    (api.Forbidden("x"), 2),
    (api.Ambiguous("x", candidates=[]), 3),
    (records.RecordNotFound("x"), 4),
    (api.Missing("x"), 4),
    (api.CheckRejected("x", changeset_id="c", issues=[], warnings=[]), 5),
    (review.ReviewError("x", code="closed"), 6),
    (review.ReviewError("x", code="not_found"), 4),
    (review.ReviewError("x", code="forbidden"), 2),
    (folders.FolderError("x", code="exists"), 6),
    (folders.FolderError("x", code="not_empty"), 6),
    (folders.FolderError("x", code="not_found"), 4),
    (folders.FolderError("x", code="invalid"), 2),
    (bundle.BundleError("x", code="bundle_key_collision"), 6),
    (bundle.BundleError("x", code="bundle_pack_missing"), 1),
    (bundle.BundleError("x", code="bundle_empty"), 2),
    (bundle.BundleError("x"), 2),
    (api.StoreUnavailable("x", where="w"), 1),
    (api.QuotaExceeded("x"), 1),
    (psycopg.OperationalError("x"), 1),
    (ValueError("x"), 2),
    (RuntimeError("x"), 1),
])
def test_exit_code_follows_service_table(exc, code):
    problem = problems.to_problem(exc)
    assert errors.exit_code(problem.status, problem.code) == code


# --- ревью задачи 10 ---

def test_closed_pipe_is_not_an_error():
    """amemo … | head: читатель закрыл конвейер — код 0 и ни строки шума в stderr."""
    proc = subprocess.Popen([sys.executable, "-m", "amemo.cli", "--help"], stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE)
    proc.stdout.close()                       # закрыт до первой записи: запись — BrokenPipeError
    err = proc.stderr.read().decode()
    assert proc.wait(timeout=60) == 0 and err == ""


def test_json_error_without_http_status_has_no_status(run):
    code, out, _ = run("search", "x", "--json", extra={"AMEMO_DSN": None})
    body = js(out)
    assert code == 1 and body["code"] == "no_dsn" and "status" not in body
    code, out, _ = run("search", "x", "--json", extra={"AMEMO_DSN": "postgresql://u:p@127.0.0.1:1/none"})
    assert js(out)["status"] == 503                            # у HTTP-аналога статус есть


def test_wrong_password_is_told_apart_from_a_stopped_server(run, dsn):
    params = conninfo_to_dict(dsn)
    params["password"] = "не-тот-пароль"
    wrong = make_conninfo(**params)
    detail = "database login failed: the server rejected the user or password"
    code, _, err = run("folders", "tree", extra={"AMEMO_DSN": wrong})
    assert code == 1 and detail in err and "check the user and the password in AMEMO_DSN" in err
    assert params["password"] not in err and params["host"] not in err
    code, out, err = run("folders", "tree", "--json", extra={"AMEMO_DSN": wrong})
    assert code == 1 and not err
    assert js(out)["code"] == "db_auth" and js(out)["detail"] == detail
    assert params["password"] not in out and params["host"] not in out
    code, out, _ = run("doctor", extra={"AMEMO_DSN": wrong})
    assert code == 1 and "user and password" in out and "не-тот-пароль" not in out


def test_amemo_debug_prints_traceback_of_internal_error():
    for env, shown in (({"AMEMO_DEBUG": "1"}, True), ({}, False)):
        out, err = io.StringIO(), io.StringIO()
        try:
            raise RuntimeError("сломалось")
        except RuntimeError as e:
            code = cli.report(e, as_json=False, out=out, err=err, env=env)
        assert code == 1 and "internal error: RuntimeError: сломалось" in err.getvalue()
        assert ("Traceback" in err.getvalue()) is shown


def test_ambiguous_at_channel_limit_says_at_least(run, kb, store, docs):
    written(kb, store, docs, *[fact(ref=f"@a{i}", label=f"Кронштейн номер {i}") for i in range(55)])
    code, out, err = run("get", "кронштейн")
    assert code == 3 and "at least" in err


def test_base_rename_refusal_has_its_own_message(run, kb):
    code, _, err = run("base", "name", "Чужое", extra={"CLAUDECODE": "1"})
    assert code == 2 and "changes the name of the crystal" in err and "folder" not in err


def test_anthology_report_does_not_overwrite_html_zip(run, base, tmp_path):
    out_html = tmp_path / "x.html"
    code, out, _ = run("export", str(out_html), "--anthology", "--lang", "en", "--title", "Антология <１２>", "--json")
    made = js(out)
    assert code == 0 and made["report_file"] == str(tmp_path / "x.report.html")
    assert out_html.read_bytes()[:2] == b"PK"
    assert "<title>Антология &lt;１２&gt;</title>" in Path(made["report_file"]).read_text(encoding="utf-8")


@pytest.mark.parametrize("language,title,group,basis,page,sheet,sources,lead", [
    ("en", "Anthology", "No object", "basis", "p.", "sheet", "Sources", "2 records · verified and preferred"),
    ("ru", "Антология", "Без объекта", "основание", "с.", "лист", "Источники",
     "2 записи · проверенное и предпочтительное"),
], ids=["English", "Russian"])
def test_offline_anthology_report_language(run, kb, store, docs, tmp_path, language, title, group, basis,
                                          page, sheet, sources, lead):
    from check_support import PDF, atom, source_pdf
    from samples import make_xlsx

    book = "Расчёт.xlsx"
    tab = "Давление １２"
    quote = "Нормативное значение ветрового давления"
    make_xlsx(docs / book, {tab: [["Значение"]]})
    original = "Замер <A> & １２"
    written(kb, store, docs, atom("@reading", label={"ru": original}, sources=[
        source_pdf(PDF, 2, quote), {"path": book, "selectors": [{"type": "sheet", "value": tab}]}]),
        atom("@note", kind="note", basis="author", sources=None, body={"ru": "Заметка."}), agent=PERSON)
    path = tmp_path / "Подборка.zip"
    code, out, err = run("export", str(path), "--anthology", "--lang", language, "--json")
    assert code == 0, err
    html = Path(js(out)["report_file"]).read_text(encoding="utf-8")
    assert f"<html lang={language}>" in html and f"<title>{title}</title>" in html and f"<h1>{title}</h1>" in html
    assert lead in html and f"<h2>{group}</h2>" in html and f"{basis}: author" in html
    assert f'aria-label="{sources}"' in html and f"{page} 2" in html and f"{sheet} {tab}" in html
    assert f"«{quote}»" in html and book in html and "Замер &lt;A&gt; &amp; １２" in html


@pytest.mark.parametrize("count,russian", [(0, "записей"), (1, "запись"), (2, "записи"), (5, "записей"),
                                           (11, "записей"), (21, "запись"), (22, "записи")])
def test_offline_anthology_count(run, kb, store, docs, tmp_path, count, russian):
    from amemo import anthology, lang

    if count:
        written(kb, store, docs, *(fact(ref=f"@r{i}", label=f"Fixture {i}") for i in range(count)), agent=PERSON)
    for locale, noun in [("ru", russian), ("en", "record" if count == 1 else "records")]:
        path = tmp_path / f"{locale}.zip"
        code, out, err = run("export", str(path), "--anthology", "--lang", locale, "--json")
        if count:
            assert code == 0, err
            page = Path(js(out)["report_file"]).read_text(encoding="utf-8")
        else:
            assert code != 0 and "the anthology is empty" in js(out)["detail"]
            assert not path.exists() and not path.with_suffix(".html").exists()
            with lang.using(locale):
                page = anthology.report(kb, [])
        assert page.count("<article>") == count
        assert f"<p class=lead>{count} {noun} ·" in page


def test_repeated_init_with_dsn_warns_that_it_is_not_saved(run, dsn, tmp_path):
    config = tmp_path / "Настройки １２.toml"
    original = 'lang = "ru"\n# Личный комментарий\n'
    config.write_text(original, encoding="utf-8")
    extra = {"AMEMO_CONFIG": str(config), "AMEMO_DSN": None}
    code, _, err = run("init", "--dsn", dsn, extra=extra)
    assert code == 0 and f"--dsn was not saved (the settings file {config} already exists)" in err
    assert config.read_text(encoding="utf-8") == original
    code, _, err = run("init", "--dsn", dsn)
    assert code == 0 and "--dsn was not saved (AMEMO_DSN is set)" in err
    assert not (tmp_path / "home" / ".config" / "amemo" / "amemo.toml").exists()


def test_token_file_symlink_is_edited_in_its_target(run, tmp_path):
    real = tmp_path / "real" / "amemo-tokens.toml"
    run("token", "create", "person:anna", "--file", str(real))
    link = tmp_path / "link.toml"
    link.symlink_to(real)
    code, _, _ = run("token", "create", "model:bot", "--file", str(link))
    assert code == 0 and link.is_symlink()
    assert [t.agent for t in settings.load_tokens(real)] == ["person:anna", "model:bot"]
    assert stat.S_IMODE(real.stat().st_mode) == 0o600
    dangling = tmp_path / "dangling.toml"
    dangling.symlink_to(tmp_path / "нет" / "tokens.toml")
    code, _, err = run("token", "create", "person:anna", "--file", str(dangling))
    assert code == 2 and "a missing" in err and not (tmp_path / "нет").exists()


def test_parallel_token_create_keeps_every_entry(env, tmp_path, capsys):
    path = tmp_path / "amemo-tokens.toml"
    codes = []

    def create(i):
        codes.append(cli.main(["token", "create", f"model:bot{i}", "--file", str(path)], env=env))
    threads = [threading.Thread(target=create, args=(i,)) for i in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    capsys.readouterr()
    assert codes == [0] * 8
    assert sorted(t.agent for t in settings.load_tokens(path)) == sorted(f"model:bot{i}" for i in range(8))
