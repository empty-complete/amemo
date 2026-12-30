"""Секрет человека на диске, файл ключа и 12 слов (net-5; спецификация 2026-12-24-amemo-person-keys-design, «Ключ
дома», «Файл ключа», «Сохранить», «Ввести ключ», «Новый ключ»).

`<state>/keys/person.json` (папка 0700, файл 0600) пишет только служба: временный файл, fsync, замена. В базе секрета
нет: там только id и открытые ключи (0061_keys.sql). Секрет покидает компьютер одним путём — файлом ключа или 12
словами по нажатию человека; ни одна строка этого модуля его не пишет в журнал, текст ошибки или ответ, кроме
`save_document` (файл под паролем) и `words` (слова у `locked`).

Состояния секрета: `none` (ключа нет), `open` (16 байт открыто), `locked` (под паролем, тот же документ, что файл
ключа), `absent` (компьютер добавлен ссылкой). Профилю отдаются ещё `missing` («Ключа здесь нет») и `no_work`
(подпись на этом компьютере не работает).

Подпись и шифр — только через amemo/keys.py (правило 10 плана): здесь нет своего вызова `cryptography`.
"""
from __future__ import annotations

import json
import logging
import math
import os
import re
import secrets
import threading
import time
import unicodedata
import uuid
from datetime import datetime, timezone
from functools import cache
from importlib import resources
from pathlib import Path
from typing import Any

from . import keys
from .portable import fsync_path, shared

FORMAT = "amem.keys/1"
SECRET_FORMAT = "amem.secret/1"
NAME = "person.json"
PERSON_SECRET = 16
COMPUTER_SECRET = 32
# Argon2id файла ключа: 256 МиБ, 3 прохода, 1 линия (до cryptography 51.0.0 несколько линий из разных потоков могли
# встать намертво). При чтении чужого файла: до 64 КБ, память 64 МиБ–1 ГиБ, 3–10 проходов.
KDF = {"name": "argon2id", "memory": 262144, "passes": 3, "lanes": 1}
READ_MEMORY = (65536, 1048576)
READ_PASSES = (3, 10)
READ_LANES = (1, 1)
MAX_FILE = 64 * 1024
MIN_PASSWORD = 12
MAX_PASSWORD = 1024
WRONG_LIMIT, PAUSE = 5, 60.0              # 5 неверных паролей — пауза в минуту
WINDOW = 600.0                            # одноразовое значение окна: 10 минут, одно действие
WORDS_ASKED = 3
STATES = ("none", "open", "locked", "absent", "missing", "no_work")
_log = logging.getLogger("amemo.keys")
# Один писатель person.json за раз (make, saved, enter, _place, renew и привязка в settle): чтение, сравнение и запись
# идут под ним. RLock — make, enter и renew сами зовут settle и view. Argon2id — вне его: GET /identity не ждёт секунд.
_WRITING = threading.RLock()


class KeyfileError(Exception):
    """Отказ с кодом для HTTP. Текст — постоянный и по-английски: ни секрета, ни пароля, ни слов в нём нет."""

    def __init__(self, code: str, message: str, status: int = 409, **extra: Any) -> None:
        super().__init__(message)
        self.code, self.status, self.extra = code, status, extra


# --- время, base64url ---

def _now() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)


def _iso(at: datetime) -> str:
    return at.strftime("%Y-%m-%dT%H:%M:%SZ")


def _b64(data: bytes) -> str:
    return keys.b64url(data)


def _bytes(text: Any, size: int | None = None) -> bytes:
    """base64url строго; size — ровно столько байт. Иначе ValueError (секрет в текст не попадает)."""
    try:
        data = keys.unb64url(text)
    except keys.KeyProblem:
        raise ValueError("not base64url") from None
    if size is not None and len(data) != size:
        raise ValueError("wrong size")
    return data


# --- подпись на этом компьютере ---

@cache
def works() -> bool:
    """Образец RFC подписан и проверен здесь (keys.self_check). Нет — ключей нет, Профиль: «На этом компьютере не
    работает»; причина — в журнале службы (без секрета: образец публичный)."""
    try:
        keys.self_check()
        return True
    except Exception as e:  # noqa: BLE001 — любой сбой значит одно: подпись здесь не работает
        _log.warning("signatures do not work on this computer: %s: %s", type(e).__name__, e)
        return False


def _need_work() -> None:
    if not works():
        raise KeyfileError("no_work", "signatures do not work on this computer", 503)


# --- person.json ---

def folder(state: Path | str) -> Path:
    return Path(state) / "keys"


def _valid_person(person: Any) -> bool:
    if not isinstance(person, dict) or not keys.valid_id(person.get("id")):
        return False
    kind = person.get("state")
    try:
        if kind == "open":
            secret = _bytes(person.get("secret"), PERSON_SECRET)
            return keys.derive(secret, "identity").id() == person["id"]
        if kind == "locked":
            locked = person.get("locked")
            return isinstance(locked, dict) and _file_fields(locked) is not None and locked["id"] == person["id"]
        return kind == "absent"
    except (ValueError, keys.KeyProblem):
        return False


def _valid(doc: Any) -> bool:
    if not isinstance(doc, dict) or doc.get("format") != FORMAT or doc.get("set") != keys.SET:
        return False
    if not isinstance(doc.get("base"), str):
        return False
    computer = doc.get("computer")
    try:
        if not isinstance(computer, dict) or not keys.valid_id(computer.get("id")):
            return False
        _bytes(computer.get("secret"), COMPUTER_SECRET)
    except ValueError:
        return False
    return "person" not in doc or _valid_person(doc["person"])


def _cannot(action: str, e: OSError) -> KeyfileError:
    """Папку ключей не прочесть или не записать: «На этом компьютере не работает» (дизайн, «Сбои»); причина — в
    журнале службы. В тексте только вид сбоя и папка: секрета в нём нет."""
    _log.warning("the keys folder cannot be %s: %s: %s", action, type(e).__name__, getattr(e, "filename", "") or "")
    return KeyfileError("no_work", f"the keys folder cannot be {action}", 503)


def _aside(path: Path, why: str) -> None:
    """person.json — рядом, с датой в имени: why = broken (повреждён) или other (файл другой базы). Ничего не стирается."""
    aside = path.with_name(f"person-{_now().strftime('%Y-%m-%dT%H-%M-%SZ')}.{why}.json")
    n = 1
    while aside.exists():
        aside = path.with_name(f"person-{_now().strftime('%Y-%m-%dT%H-%M-%SZ')}-{n}.{why}.json")
        n += 1
    try:
        shared(os.replace, path, aside)
    except OSError as e:
        raise _cannot("written", e) from None


def read(state: Path | str) -> dict | None:
    """person.json или None. Повреждённый файл (и не UTF-8) откладывается рядом с датой в имени, дальше — как «файла
    нет». Файл или папку не прочесть — no_work: такой файл может хранить ключ, поверх него ничего не пишется."""
    path = folder(state) / NAME
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        return None
    except OSError as e:
        raise _cannot("read", e) from None
    try:
        doc = json.loads(raw.decode("utf-8"))
    except (ValueError, RecursionError):
        doc = None
    if _valid(doc):
        return doc
    _aside(path, "broken")
    return None


def peek(state: Path | str) -> dict:
    """Состояние и id ключа для `amemo identity`: только чтение файла — без записи в базу и без откладывания
    повреждённого (это делает служба). Секрета в ответе нет."""
    try:
        doc = json.loads((folder(state) / NAME).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {"state": "none", "id": None, "shown": None}
    except (OSError, ValueError, RecursionError):
        doc = None
    person = doc.get("person") if _valid(doc) else None
    if person is None:
        return {"state": "none" if doc is not None and _valid(doc) else "missing", "id": None, "shown": None}
    return {"state": person["state"], "id": person["id"], "shown": keys.shown(person["id"])}


def open_to_others(state: Path | str) -> str | None:
    """Папка ключей, которую видят другие пользователи (права группы или прочих не нули), — её путь; иначе None.
    Так бывает, где chmod ничего не делает (WSL на диске Windows без metadata). `amemo.service --check` называет её."""
    where = folder(state)
    if os.name != "posix":
        return None
    try:
        return str(where) if os.stat(where).st_mode & 0o077 else None
    except OSError:
        return None


DOOR = "door"
DESKTOP_WORD = "desktop-word"
_VALUE = re.compile(r"[A-Za-z0-9_-]{43}")


def door(state: Path | str) -> str:
    """Значение двери (N5B-ACC-1): файл 0600 в папке ключей, его читает только пользователь системы, чья служба.
    Адреса с секретом ждут его в заголовке X-Amemo-Door: cookie общего компьютера одна его не даёт. Нет — сделать."""
    return _value(state, DOOR)


def desktop_word(state: Path | str) -> str:
    """Слово, с которым страница зовёт команды приложения для Windows (main.rs, from_page): файл рядом с дверью.
    Мост приложения виден любой рамке в окне, а слово служба отдаёт только своей странице."""
    return _value(state, DESKTOP_WORD)


def _value(state: Path | str, name: str) -> str:
    where = folder(state)
    path = where / name
    try:
        value = path.read_text("ascii").strip()
        if _VALUE.fullmatch(value):
            return value
    except (OSError, UnicodeDecodeError):
        pass
    try:
        where.mkdir(mode=0o700, parents=True, exist_ok=True)
        if os.name == "posix":
            os.chmod(where, 0o700)
        value = secrets.token_urlsafe(32)
        tmp = where / f".{name}.{secrets.token_hex(6)}.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="ascii") as f:
            f.write(value + "\n")
        os.replace(tmp, path)
    except OSError as e:
        raise _cannot("written", e) from None
    return value


def write(state: Path | str, doc: dict) -> None:
    """Временный файл 0600 в той же папке, fsync, замена, fsync папки. Сбой посреди — прежний файл цел, временный
    убран. Папку не записать — no_work."""
    where = folder(state)
    try:
        where.mkdir(mode=0o700, parents=True, exist_ok=True)
        if os.name == "posix":
            os.chmod(where, 0o700)
            if open_to_others(state):
                _log.warning("the keys folder %s is open to other users: chmod has no effect there", where)
        tmp = where / f".{NAME}.{secrets.token_hex(6)}.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
    except OSError as e:
        raise _cannot("written", e) from None
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(json.dumps(doc, ensure_ascii=False, indent=1, sort_keys=True).encode("utf-8") + b"\n")
            f.flush()
            os.fsync(f.fileno())
        shared(os.replace, tmp, where / NAME)
    except OSError as e:
        tmp.unlink(missing_ok=True)
        raise _cannot("written", e) from None
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    fsync_path(where)


def _for_write(conn, state: Path | str) -> dict | None:
    """person.json перед записью. Файл другой базы не стирается: он откладывается рядом с датой (person-….other.json),
    ключ компьютера берётся из него (документ в памяти). Зовётся под _WRITING."""
    doc = read(state)
    if doc is not None and doc["base"] != _base(conn) and doc.get("person") is not None:
        _aside(folder(state) / NAME, "other")
    return doc


def _ours(conn, doc: dict | None) -> dict | None:
    """Часть person документа этой базы; у файла другой базы — None (его made, секрет и замена не берутся)."""
    return doc.get("person") if doc is not None and doc["base"] == _base(conn) else None


def _computer() -> dict:
    secret = secrets.token_bytes(COMPUTER_SECRET)
    return {"secret": _b64(secret), "id": keys.derive(secret, "computer").id(), "made": _iso(_now())}


def _base(conn) -> str:
    row = conn.execute("SELECT value FROM meta WHERE key = 'base_id'").fetchone()
    if row is None:
        raise KeyfileError("no_base", "the base has no base_id yet", 503)
    return str(row[0])


def _fresh(doc: dict | None, base: str) -> dict:
    """Документ этого компьютера для новой записи: свой ключ компьютера сохраняется, база — эта."""
    computer = doc["computer"] if doc else _computer()
    return {"format": FORMAT, "base": base, "set": keys.SET, "computer": computer}


def _person_open(secret: bytes, *, made: str | None = None) -> dict:
    return {"id": keys.derive(secret, "identity").id(), "state": "open", "secret": _b64(secret),
            "made": made or _iso(_now()), "saved": None, "locked": None}


def _person_locked(document: dict, *, made: str | None = None) -> dict:
    return {"id": document["id"], "state": "locked", "secret": "", "made": made or document["at"],
            "saved": document["at"], "locked": document}


# --- строка own в базе и таблица «файл и база» ---

def _own(conn) -> tuple[str, uuid.UUID] | None:
    row = conn.execute("SELECT id, person FROM person_key WHERE state = 'own'").fetchone()
    return (row[0], row[1]) if row else None


def _public(conn, secret: bytes) -> str:
    pair = keys.derive(secret, "identity")
    id_ = pair.id()
    conn.execute("INSERT INTO key_public (id, set, public) VALUES (%s, %s, %s) ON CONFLICT (id) DO NOTHING",
                 (id_, keys.SET, pair.public()))
    return id_


def _vouch(conn, doc: dict, uid: uuid.UUID, secret: bytes) -> None:
    """The secret is open on one action: sign `computer` for this computer (spec «Ввести ключ»), or a locked key
    never lets this computer log in by key (read-7 keys-people-1)."""
    from . import person_keys

    computer = keys.derive(_bytes(doc["computer"]["secret"], COMPUTER_SECRET), "computer")
    person_keys.vouch_this(conn, uid, secret, computer)


def _bind(conn, uid: uuid.UUID, id_: str, by: str = "here") -> None:
    """id становится своим: прежняя строка own — replaced (next_id — новый), новая — own. На строке, которая
    становится своей, не остаётся заявления против неё: next_signed, next_sig, next_sig_to и stolen сбрасываются."""
    own = _own(conn)
    if own is not None and own[0] == id_:
        return
    if own is not None:
        conn.execute("UPDATE person_key SET state = 'replaced', since = now(), next_id = %s "
                     "WHERE state = 'own'", (id_,))
    conn.execute("INSERT INTO person_key (person, crystal, id, state, by) VALUES (%s, NULL, %s, 'own', %s) "
                 "ON CONFLICT (person, crystal, id) DO UPDATE SET state = 'own', since = now(), next_id = NULL, "
                 "next_signed = NULL, next_sig = NULL, next_sig_to = NULL, stolen = false",
                 (uid, id_, by))


def settle(conn, state: Path | str, uid: uuid.UUID) -> dict:
    """Таблица «файл и строка own»: привести базу к файлу и вернуть состояние для Профиля.

    | Файл | База | Что делаем |
    | есть | строки нет, base совпал | привязываем ключ к своему uid |
    | есть | строка с другим id | верим файлу; прежний id базы — replaced |
    | есть, base другой | любая | не подписываем: missing |
    | нет | строка есть | нового не делаем: missing |
    | нет | строки нет | none |
    | повреждён | любая | read() откладывает его, дальше как «нет» |
    """
    if not works():
        return {"state": "no_work", "id": None, "saved": None}
    with _WRITING:
        doc = read(state)
        own = _own(conn)
        person = doc.get("person") if doc else None
        if doc is not None and doc["base"] != _base(conn):
            return {"state": "missing", "id": own[0] if own else None, "saved": None}
        if person is None:
            return {"state": "missing" if own else "none", "id": own[0] if own else None, "saved": None}
        if own is None or own[0] != person["id"]:
            with conn.transaction():
                if person["state"] == "open":          # у locked открытый ключ ляжет, когда секрет откроют
                    _public(conn, _bytes(person["secret"], PERSON_SECRET))
                _bind(conn, uid, person["id"])
    return {"state": person["state"], "id": person["id"], "saved": person.get("saved")}


def view(conn, state: Path | str, uid: uuid.UUID) -> dict:
    """Поля GET /identity: id, key {state, saved}, was (прежние свои id), waiting, computers, asks (net-6),
    personal — число записей личных кристаллов в библиотеке."""
    found = settle(conn, state, uid)
    was = [r[0] for r in conn.execute(
        "SELECT id FROM person_key WHERE person = %s AND crystal IS NULL AND state = 'replaced' "
        "ORDER BY since DESC, id", (uid,))]
    id_ = found["id"]
    return {"id": id_, "shown": keys.shown(id_) if id_ else None,
            "key": {"state": found["state"], "saved": found["saved"], "made": _made(state, conn)},
            "was": [{"id": w, "shown": keys.shown(w)} for w in was if w != id_],
            "personal": personal_records(conn), **_computers(conn, state, uid, id_)}


def _made(state, conn) -> str | None:
    """Когда сделан ключ человека здесь (person.made): «Новое» просит его сохранить со следующего дня (net-6)."""
    try:
        person = _ours(conn, read(state))
    except KeyfileError:
        return None
    return person.get("made") if person else None


def _computers(conn, state, uid: uuid.UUID, id_: str | None) -> dict:
    """waiting, computers и asks (net-6, person_keys.computers)."""
    from . import person_keys

    return person_keys.computers(conn, state, uid, id_)


# --- сделать ---

def make(conn, state: Path | str, uid: uuid.UUID, *, by: str = "here") -> dict:
    """«Сделать»: новые 16 байт, `open`. Только из `none`: ключ в базе без файла — «Ввести ключ» или «Новый ключ».
    Файл пишется раньше строки: служба упала между ними — settle привяжет ключ при следующем чтении. by replace —
    «Сделать новый» вместо ключа другого компьютера: такой ключ никому не уступает (loose)."""
    _need_work()
    with _WRITING:
        found = settle(conn, state, uid)
        if found["state"] != "none":
            raise KeyfileError("key_exists", "there is a key here already: enter it or make a new one")
        secret = secrets.token_bytes(PERSON_SECRET)
        doc = _fresh(read(state), _base(conn))
        doc["person"] = _person_open(secret)
        write(state, doc)
        with conn.transaction():
            _public(conn, secret)
            _bind(conn, uid, doc["person"]["id"], by=by)
    return view(conn, state, uid)


# --- второй компьютер того же человека ---

def take(conn, state: Path | str, uid: uuid.UUID, id_: Any) -> bool:
    """«Ваш id сделан на «Ноутбуке». Это вы?» — «Да», или «Подключить» у ссылки «Добавить компьютер»: id другого
    компьютера становится своим без секрета (`absent`). Свой у этого компьютера только ключ компьютера: он уходит под
    этим id неподписанным, а подписывает его первый компьютер («Ноутбук ваш?»). Зовётся только по нажатию человека —
    сервер один id сюда не ставит. True — id взят сейчас; свой другой id не меняется (key_exists), кроме двух: id без
    секрета (`absent`) ничего не держит, и его сменяет новый id первого компьютера («Новый ключ» там); ключ, о котором
    ещё никто не знает (loose), уступает. Что сервер назвал новый id вместо прежнего, проверил тот, кто зовёт
    (person_keys.answer, pair._take_id)."""
    _need_work()
    if not keys.valid_id(id_):
        raise KeyfileError("bad_request", "id: the id of a person is required", 400)
    with _WRITING:
        found = settle(conn, state, uid)
        if found["id"] == id_ and found["state"] != "missing":
            return False
        ids = _loose_ids(conn) if found["id"] != id_ else []
        if found["id"] not in (None, id_) and found["state"] != "absent" and not ids:
            raise KeyfileError("key_exists", "there is a key here already: enter it or make a new one")
        doc = _fresh(_for_write(conn, state), _base(conn))
        doc["person"] = {"id": id_, "state": "absent", "made": _iso(_now()), "saved": None, "locked": None}
        write(state, doc)
        with conn.transaction():
            if ids:
                _give_way(conn, uid, ids)
            _bind(conn, uid, id_, by="import")                                   # ключ сделан не здесь
            conn.execute("DELETE FROM meta WHERE key LIKE 'keys_ask:%%'")        # ответ дан
    return True


# --- пароль ---

def password_bytes(password: Any) -> bytes:
    if not isinstance(password, str) or not password or len(password) > MAX_PASSWORD:
        raise KeyfileError("bad_request", "a password is required", 400)
    return unicodedata.normalize("NFC", password).encode("utf-8")


_ROWS = ("qwertyuiop", "asdfghjkl", "zxcvbnm", "1234567890", "0123456789", "abcdefghijklmnopqrstuvwxyz",
         "йцукенгшщзхъ", "фывапролджэ", "ячсмитьбю", "абвгдеёжзийклмнопрстуфхцчшщъыьэюя",
         "!@#$%^&*()", "qazwsxedcrfvtgbyhnujmikolp")


@cache
def _common() -> frozenset[str]:
    text = resources.files("amemo").joinpath("common-passwords.txt").read_text(encoding="utf-8")
    return frozenset(line.strip().casefold() for line in text.splitlines()
                     if line.strip() and not line.lstrip().startswith("#"))


def _longest_run(text: str) -> int:
    """Самый длинный кусок text, идущий подряд по ряду клавиатуры или алфавиту (в любую сторону)."""
    best = 0
    for row in _ROWS:
        for line in (row, row[::-1]):
            for i in range(len(text)):
                j = i
                while j < len(text) and text[i:j + 1] in line:
                    j += 1
                best = max(best, j - i)
    return best


def password_problem(password: str, name: str | None = None) -> dict | None:
    """Простой пароль — {"code": "short", "count": недостаёт} или {"code": "simple"}; годный — None."""
    text = unicodedata.normalize("NFC", password)
    if len(text) < MIN_PASSWORD:
        return {"code": "short", "count": MIN_PASSWORD - len(text)}
    low = text.casefold()
    if low.isdigit() or len(set(low)) < 5 or _longest_run(low) * 2 > len(low):
        return {"code": "simple"}
    if low in _common() or low.rstrip("0123456789!.") in _common():
        return {"code": "simple"}
    for part in {"".join((name or "").split()).casefold(), *(name or "").casefold().split()}:
        if len(part) >= 3 and part in low and len(low) - len(part) <= 4:
            return {"code": "simple"}
    return None


class _Guard:
    """Одна проверка пароля за раз; 5 неверных подряд — пауза в минуту. quiet — проверка, пока человек ещё
    набирает: отказ не считается, и она не встаёт в очередь — идёт другая проверка, ответ busy (429) сразу, без
    ожидания с занятым соединением базы; окно проверит снова."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.wrong = 0
        self.until = 0.0

    def run(self, check, *, quiet: bool = False):
        if not self.lock.acquire(blocking=not quiet):
            raise KeyfileError("busy", "another password check is running", 429)
        try:
            return self._run(check, quiet)
        finally:
            self.lock.release()

    def _run(self, check, quiet: bool):
        now = time.monotonic()
        if now < self.until:
            raise KeyfileError("paused", "too many wrong passwords: wait a minute", 429,
                               seconds=math.ceil(self.until - now))
        try:
            result = check()
        except keys.KeyProblem:
            if not quiet:
                self.wrong += 1
                if self.wrong >= WRONG_LIMIT:
                    self.wrong, self.until = 0, now + PAUSE
            raise KeyfileError("wrong_password", "the password does not fit", 400) from None
        self.wrong = 0
        return result


GUARD = _Guard()


# --- файл ключа amem.secret/1 ---

def _file_fields(document: Any) -> dict | None:
    """Открытые поля файла ключа, проверенные по пределам чтения; None — это не файл ключа этой версии."""
    if not isinstance(document, dict) or document.get("format") != SECRET_FORMAT:
        return None
    kdf = document.get("kdf")
    try:
        if document.get("set") != keys.SET or not keys.valid_id(document.get("id")) \
                or not _when(document.get("at")) or not isinstance(kdf, dict) \
                or set(document) != {"format", "set", "id", "at", "kdf", "nonce", "box"} \
                or set(kdf) != {"name", "memory", "passes", "lanes", "salt"} or kdf["name"] != "argon2id":
            return None
        numbers = (kdf["memory"], kdf["passes"], kdf["lanes"])
        if any(isinstance(n, bool) or not isinstance(n, int) for n in numbers):
            return None
        if not (READ_MEMORY[0] <= kdf["memory"] <= READ_MEMORY[1] and READ_PASSES[0] <= kdf["passes"] <= READ_PASSES[1]
                and READ_LANES[0] <= kdf["lanes"] <= READ_LANES[1]):
            return None
        _bytes(kdf["salt"], 16)
        _bytes(document["nonce"], 12)
        _bytes(document["box"])
    except (ValueError, KeyError, TypeError):
        return None
    return {k: v for k, v in document.items() if k != "box"}


def _when(at: Any) -> bool:
    """`at` файла ключа — время вида 2026-12-24T05:02:11Z: иначе это не файл ключа, и Argon2id не запускается."""
    if not isinstance(at, str):
        return False
    try:
        datetime.strptime(at, "%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return False
    return True


def parse_file(data: Any) -> dict:
    """Файл ключа из окна «Ввести ключ»: текст, байты или уже объект. Отказы: not_file, update (новее этой версии)."""
    if isinstance(data, (bytes, bytearray)):
        if len(data) > MAX_FILE:
            raise KeyfileError("not_file", "this is not a key file", 400)
        try:
            data = bytes(data).decode("utf-8")
        except UnicodeError:
            raise KeyfileError("not_file", "this is not a key file", 400) from None
    if isinstance(data, str):
        if len(data.encode("utf-8", "surrogatepass")) > MAX_FILE:
            raise KeyfileError("not_file", "this is not a key file", 400)
        try:
            data = json.loads(data)
        except (ValueError, RecursionError):
            raise KeyfileError("not_file", "this is not a key file", 400) from None
    if not isinstance(data, dict):
        raise KeyfileError("not_file", "this is not a key file", 400)
    form = data.get("format")
    if isinstance(form, str) and form.startswith("amem.secret/") and form != SECRET_FORMAT:
        raise KeyfileError("update", "this key file is newer than this amemo: update amemo", 400)
    if form == SECRET_FORMAT and isinstance(data.get("set"), str) and data["set"] != keys.SET:
        raise KeyfileError("update", "this key file is newer than this amemo: update amemo", 400)
    if _file_fields(data) is None:
        raise KeyfileError("not_file", "this is not a key file", 400)
    return data


def _seal(secret: bytes, password: bytes, inner: dict) -> dict:
    kdf = {**KDF, "salt": _b64(secrets.token_bytes(16))}
    fields = {"format": SECRET_FORMAT, "set": keys.SET, "id": keys.derive(secret, "identity").id(),
              "at": _iso(_now()), "kdf": kdf, "nonce": _b64(secrets.token_bytes(12))}
    plain = json.dumps({**inner, "secret": _b64(secret)}, ensure_ascii=False, sort_keys=True).encode("utf-8")
    box = keys.lock(password, plain, fields, salt=_bytes(kdf["salt"]), nonce=_bytes(fields["nonce"]),
                    memory=kdf["memory"], passes=kdf["passes"], lanes=kdf["lanes"])
    return {**fields, "box": _b64(box)}


def open_file(document: dict, password: Any, *, quiet: bool = False) -> dict:
    """Содержимое файла ключа: {secret (байты), uid, name, crystals}. id, посчитанный из секрета, обязан совпасть с
    открытым; иначе not_file. Неверный пароль — wrong_password (идёт в счёт пяти, кроме quiet)."""
    fields = _file_fields(document)
    if fields is None:
        raise KeyfileError("not_file", "this is not a key file", 400)
    raw = password_bytes(password)
    kdf = fields["kdf"]

    def check() -> bytes:
        return keys.unlock(raw, _bytes(document["box"]), fields, salt=_bytes(kdf["salt"]),
                           nonce=_bytes(fields["nonce"]), memory=kdf["memory"], passes=kdf["passes"],
                           lanes=kdf["lanes"])
    plain = GUARD.run(check, quiet=quiet)
    try:
        inner = json.loads(plain.decode("utf-8"))
        secret = _bytes(inner.get("secret"), PERSON_SECRET)
        if keys.derive(secret, "identity").id() != fields["id"]:
            raise ValueError("the id does not fit the secret")
    except (ValueError, AttributeError, UnicodeError):
        raise KeyfileError("not_file", "this is not a key file", 400) from None
    uid = inner.get("uid")
    try:
        uid = uuid.UUID(str(uid)) if uid is not None else None
    except ValueError:
        uid = None
    listed = inner.get("crystals")
    crystals = [c for c in listed if isinstance(c, dict)] if isinstance(listed, list) else []
    name = inner.get("name") if isinstance(inner.get("name"), str) else None
    return {"secret": secret, "uid": uid, "name": name, "crystals": crystals}


def file_name(id_: str) -> str:
    return f"amemo-key-{keys.shown(id_)[:4]}.json"


def _crystals(conn) -> list[dict]:
    return [{"id": str(r[0]), "name": r[1] or "", "url": r[2]} for r in conn.execute(
        "SELECT crystal, crystal_name, url FROM remote WHERE crystal IS NOT NULL ORDER BY added_at, id")]


def save_document(conn, state: Path | str, uid: uuid.UUID, name: str | None, password: Any) -> dict:
    """POST /identity/save: документ файла ключа в памяти; на диске ничего не меняется. У `open` — новый под
    паролем (простой пароль — short или simple), у `locked` — тот же документ (пароль не нужен)."""
    _need_work()
    found = settle(conn, state, uid)
    doc = read(state)
    if found["state"] == "locked" and doc:
        return doc["person"]["locked"]
    if found["state"] != "open" or not doc:
        raise KeyfileError("not_open", "there is no unsaved key here")
    raw = password_bytes(password)
    problem = password_problem(password, name)
    if problem is not None:
        raise KeyfileError(problem["code"], "the password is too simple", 400,
                           **({"count": problem["count"]} if "count" in problem else {}))
    secret = _bytes(doc["person"]["secret"], PERSON_SECRET)
    return _seal(secret, raw, {"uid": str(uid), "name": name or "", "crystals": _crystals(conn)})


def saved(conn, state: Path | str, uid: uuid.UUID, document: dict, password: Any) -> dict:
    """POST /identity/saved: пароль из «Ещё раз» открывает тот же документ, id сверяется с секретом здесь, и только
    тогда person.json — `locked`. Другой пароль — wrong_password, файл не принят, секрет остаётся `open`."""
    _need_work()
    before = _ours(conn, read(state))
    if before is None or before["state"] not in ("open", "locked"):
        raise KeyfileError("not_open", "there is no unsaved key here")
    opened_ = open_file(document, password)        # Argon2id — до чтения, что пишется: другое окно могло сменить ключ
    with _WRITING:
        doc = read(state)
        person = _ours(conn, doc)
        if person is None or person["state"] not in ("open", "locked") \
                or keys.derive(opened_["secret"], "identity").id() != person["id"]:
            raise KeyfileError("changed", "the key changed while the file was being saved: save again")
        if person["state"] == "open":
            with conn.transaction():
                _vouch(conn, doc, uid, opened_["secret"])
                doc["person"] = _person_locked(document, made=person.get("made"))
                write(state, doc)
    return view(conn, state, uid)


# --- 12 слов ---

@cache
def _mnemonic():
    from mnemonic import Mnemonic

    return Mnemonic("english")


def to_words(secret: bytes) -> list[str]:
    return _mnemonic().to_mnemonic(secret).split(" ")


def from_words(text: Any) -> bytes:
    """12 слов → секрет. Регистр и лишние пробелы не важны. Слова нет в списке — word_wrong {n}; не сошлась сумма
    или слов не 12 — words_wrong."""
    if isinstance(text, (list, tuple)):
        text = " ".join(str(w) for w in text)
    if not isinstance(text, str):
        raise KeyfileError("words_wrong", "the words do not fit", 400)
    words = unicodedata.normalize("NFKD", text).casefold().split()
    known = _mnemonic().wordlist
    for n, word in enumerate(words, 1):
        if word not in known:
            raise KeyfileError("word_wrong", "a word is not in the list", 400, n=n)
    if len(words) != 12:
        raise KeyfileError("words_wrong", "the words do not fit", 400)
    try:
        return bytes(_mnemonic().to_entropy(words))
    except (ValueError, LookupError):
        raise KeyfileError("words_wrong", "the words do not fit", 400) from None


def words(state: Path | str, password: Any) -> dict:
    """POST /identity/words: только у `locked` (иначе not_saved); пароль открывает свой документ. Ответ — слова, id
    и номера трёх для проверки; ничего не меняется."""
    _need_work()
    doc = read(state)
    person = doc.get("person") if doc else None
    if person is None or person["state"] != "locked":
        raise KeyfileError("not_saved", "save the key as a file first")
    secret = open_file(person["locked"], password)["secret"]
    asked = sorted(secrets.SystemRandom().sample(range(1, 13), WORDS_ASKED))
    return {"id": person["id"], "shown": keys.shown(person["id"]), "words": to_words(secret), "check": asked}


def asked_words(shown: dict) -> dict[int, str]:
    """Что служба держит до проверки: только три спрошенных слова {номер: слово}, не все 12 (они и есть секрет)."""
    return {n: shown["words"][n - 1] for n in shown["check"]}


def check_words(expected: dict[int, str], answers: Any) -> dict:
    """POST /identity/words/check: {"ok": true} или {"ok": false, "n": номер неверного}. Ничего не пишет. expected —
    три спрошенных слова (asked_words)."""
    if not isinstance(answers, dict):
        raise KeyfileError("bad_request", "words are required", 400)
    for n in sorted(expected):
        given = answers.get(str(n), answers.get(n))
        if not isinstance(given, str) or unicodedata.normalize("NFKD", given).casefold().strip() != expected[n]:
            return {"ok": False, "n": n}
    return {"ok": True}


# --- открыть свой ключ (opener) ---

def opened(state: Path | str, opener: Any, *, quiet: bool = False) -> bytes:
    """Секрет своего ключа на одно действие; состояние не меняется. `open` — opener не нужен; иначе {password} (к
    своему `locked`), {words} или {file, password}: введённый id обязан быть своим. У `absent` пароль открыть нечего:
    без слов и файла — key_elsewhere, и окно пароля не спрашивает."""
    doc = read(state)
    person = doc.get("person") if doc else None
    if person is None:
        raise KeyfileError("no_key", "there is no key here")
    if person["state"] == "open":
        return _bytes(person["secret"], PERSON_SECRET)
    if person["state"] == "absent" and not (isinstance(opener, dict)
                                            and (opener.get("words") is not None or opener.get("file") is not None)):
        raise KeyfileError("key_elsewhere", "the key of this person is on another computer: enter it here")
    if isinstance(opener, dict) and opener.get("file") is not None \
            and parse_file(opener["file"])["id"] != person["id"]:
        raise KeyfileError("not_own", "this is not your key here", 400)   # чужой id — отказ до Argon2id
    secret = _entered(opener, own=person, quiet=quiet)["secret"]
    if keys.derive(secret, "identity").id() != person["id"]:
        raise KeyfileError("not_own", "this is not your key here", 400)
    return secret


def _entered(opener: Any, *, own: dict | None = None, quiet: bool = False) -> dict:
    """opener → {secret, id, source: file|words, document?, uid?, name?, crystals}."""
    if not isinstance(opener, dict):
        raise KeyfileError("bad_request", "a password, the words or a key file is required", 400)
    if opener.get("words") is not None:
        secret = from_words(opener["words"])
        return {"secret": secret, "id": keys.derive(secret, "identity").id(), "source": "words", "uid": None,
                "name": None, "crystals": []}
    if opener.get("file") is not None:
        document = parse_file(opener["file"])
    elif own is not None and own.get("state") == "locked":
        document = own["locked"]
    else:
        raise KeyfileError("bad_request", "a password, the words or a key file is required", 400)
    inner = open_file(document, opener.get("password"), quiet=quiet)
    return {**inner, "id": document["id"], "source": "file", "document": document}


# --- ввести ключ ---

def _records(conn, uid: uuid.UUID | None) -> int:
    if uid is None:
        return 0
    return conn.execute("SELECT count(DISTINCT r.atom_id) FROM atom_revision r JOIN changeset c ON c.id = "
                        "r.changeset_id WHERE c.person = %s", (uid,)).fetchone()[0]


def personal_records(conn) -> int:
    """«Все записи» только в личных кристаллах, без карточек документов и заметок из памяти Каталиста.
    По этому числу, неизвестному серверу, своё окно «Ввести ключ» отличают от подделки на странице сервера."""
    from . import folders, visibility
    from .versions.store import PERSONAL_CRYSTAL

    params = {}
    chosen, once, _ = folders.count_conditions(conn, crystal=None, scope="library", owner=None, params=params)
    return conn.execute(
        "SELECT count(*) FROM atom a JOIN crystal cr ON cr.id = a.crystal "
        f"WHERE {PERSONAL_CRYSTAL} AND {visibility.sql('a')} AND {chosen} AND {once}", params
    ).fetchone()[0]


def _accepted(conn, id_: str) -> bool:
    return conn.execute("SELECT 1 FROM person_key WHERE id = %s AND state IN ('bound', 'accepted') LIMIT 1",
                        (id_,)).fetchone() is not None


def takes_uid(conn) -> bool:
    """Whether a key file entered here brings its uid (enter): not when the own id is accepted somewhere (the entered
    one only becomes a former id) and not when a connected crystal knows this computer under the present uid."""
    from . import identity

    own = _own(conn)
    if own is not None and _accepted(conn, own[0]):
        return False
    return not identity._remote_conflicts(conn, uuid.UUID(int=0))       # nobody's uid: every connected crystal counts


def _loose_ids(conn) -> list[str]:
    """Свой id и прежние свои, если ключ ещё никому не известен, иначе пусто: он сделан здесь («Сделать», «Готово»
    визитки), ни один кристалл этих id не знает, и визитку ни с одним из них никому не показали. «Сделать новый»
    вместо ключа другого компьютера (by replace) и прежний ключ, введённый сюда, — решения человека: свой после них
    остаётся."""
    from . import people

    return [r[0] for r in conn.execute(
        "WITH mine AS (SELECT m.id, m.state, m.by, m.since FROM person_key o JOIN person_key m ON m.person = o.person "
        "AND m.crystal IS NULL AND m.state IN ('own', 'replaced') WHERE o.state = 'own') SELECT id FROM mine "
        "WHERE NOT EXISTS (SELECT 1 FROM mine m WHERE m.by <> 'here' "
        "OR EXISTS (SELECT 1 FROM person_key k WHERE k.id = m.id AND k.crystal IS NOT NULL) "
        "OR EXISTS (SELECT 1 FROM people_there t WHERE t.id = m.id) "
        f"OR EXISTS (SELECT 1 FROM people_card c WHERE c.id = m.id AND c.signed IS NOT NULL AND NOT {people.HIDDEN})) "
        "ORDER BY (state = 'own') DESC, since DESC, id").fetchall()]


def loose(conn) -> str | None:
    """Свой id, о котором ещё никто не знает (_loose_ids): он уступает id другого своего компьютера — ссылке «Добавить
    компьютер», «Да», файлу ключа и 12 словам. Иначе «Готово» визитки в первом запуске заперло бы второй компьютер."""
    return next(iter(_loose_ids(conn)), None)


def _give_way(conn, uid: uuid.UUID, ids: list[str]) -> None:
    """ids (_loose_ids) уходят без следа: «Раньше» о них не говорит, ни один сервер о них не услышит. Текст визитки
    остаётся в черновике (people.unseen). В транзакции того, кто сразу привяжет новый id."""
    from . import people

    people.unseen(conn, str(uid), ids)
    conn.execute("DELETE FROM computer_key WHERE id = ANY(%s)", (ids,))
    conn.execute("DELETE FROM person_key WHERE person = %s AND crystal IS NULL AND id = ANY(%s)", (uid, ids))


def _former_here(conn, uid: uuid.UUID, id_: str) -> bool:
    """id, который эта база уже пометила replaced (потерян, украден, заменён): нынешним он снова не становится
    (общая страница, раздел 3: «Старый ключ нынешним не становится: возможно, он украден»)."""
    return conn.execute("SELECT 1 FROM person_key WHERE person = %s AND crystal IS NULL AND id = %s "
                        "AND state = 'replaced'", (uid, id_)).fetchone() is not None


def _name(conn, uid: uuid.UUID) -> str | None:
    row = conn.execute("SELECT name FROM person WHERE uid = %s", (uid,)).fetchone()
    return row[0] if row else None


def _person_of(conn, id_: str) -> tuple[uuid.UUID, str | None] | None:
    row = conn.execute("SELECT k.person, p.name FROM person_key k LEFT JOIN person p ON p.uid = k.person "
                       "WHERE k.id = %s ORDER BY (k.state = 'own') DESC, (k.by = 'import'), "
                       "min(k.seen) OVER (PARTITION BY k.id, k.crystal), k.since LIMIT 1",
                       (id_,)).fetchone()                             # the holder: presented first (people.holder)
    return (row[0], row[1]) if row else None


def _is_you(conn, uid: uuid.UUID, other: uuid.UUID | None, id_: str) -> tuple[str | None, int] | None:
    """Под uid из файла здесь записи с другим ключом (строка человека без агента, записи есть, id из файла ему не
    известен) — вопрос «Это вы?». До «Да» uid не берётся."""
    if other is None or other == uid:
        return None
    row = conn.execute("SELECT name, agent FROM person WHERE uid = %s", (other,)).fetchone()
    if row is None or row[1] is not None:
        return None
    count = _records(conn, other)
    if count == 0:
        return None
    if conn.execute("SELECT 1 FROM person_key WHERE person = %s AND id = %s", (other, id_)).fetchone():
        return None
    return row[0], count


def enter(conn, state: Path | str, agent: str, uid: uuid.UUID, opener: Any, *, own: Any = None, yes: bool = False,
          without: bool = False, quiet: bool = False) -> dict:
    """POST /identity/enter. Без yes — «что найдено», ничего не записано; с yes — записать.

    Итог (общая страница, раздел 4; «Личность», «Ввести ключ»):
    - тот же id, что здесь: absent или «Ключа здесь нет» — секрет ложится сюда (файл — locked, слова — open);
      locked и слова — open; иначе same_key;
    - свой id принят где-то, или введённый эта база уже пометила replaced, — свой остаётся, введённый — «раньше»: оба
      секрета подписывают replace введённый → свой (why merge), введённый забыт, своё состояние прежнее. Кроме id без
      секрета (absent), о смене которого на введённый спрашивает подключённый кристалл: секрет решает (read-21 keys-0);
    - иначе введённый становится своим, прежний (нигде не принятый) — replaced, а тот, о котором никто не знает
      (loose), уходит совсем; uid из файла берётся через identity.adopt (вопрос «Это вы?», если под ним здесь записи с
      другим ключом).
    without — «Без пароля»: id из файла (пароль не подошёл) идёт в «Раньше» без подписи.
    """
    from . import person_keys

    _need_work()
    found = settle(conn, state, uid)
    own_id = found["id"]
    if without:
        return _without(conn, state, uid, opener, own_id, yes)
    entered = _entered(opener, quiet=quiet)
    id_ = entered["id"]
    here = found["state"]
    base = {"id": id_, "shown": keys.shown(id_), "personal": personal_records(conn)}
    if id_ == own_id:
        if here in ("absent", "missing") or (here == "locked" and entered["source"] == "words"):
            if not yes:
                return {**base, "case": "place", "name": entered["name"] or _name(conn, uid),
                        "count": _records(conn, uid)}
            _place(conn, state, uid, entered)
            return {**base, "case": "place", "done": True, "identity": view(conn, state, uid),
                    "join": _offer(conn, uid, entered["crystals"])}
        raise KeyfileError("same_key", "this key is already here")
    asked = here == "absent" and any(q.get("id") == id_ for q in person_keys.asked_by(conn).values())
    if own_id is not None and (_former_here(conn, uid, id_) or (_accepted(conn, own_id) and not asked)):
        return _before(conn, state, uid, entered, own_id, own, yes, base)
    # введённый становится своим
    other = entered["uid"]
    name, count = entered["name"], _records(conn, other)
    known = _person_of(conn, id_) if entered["source"] == "words" else None
    if known is not None:
        other, name = known
        count = _records(conn, other)
    question = _is_you(conn, uid, other, id_)
    case = "is_you" if question else ("yours" if entered["source"] == "words" and known is None else "connect")
    if not yes:
        out = {**base, "case": case, "name": name, "count": count or None,
               "crystals": [c.get("name") for c in entered["crystals"] if isinstance(c.get("name"), str)]}
        if question:
            out.update(name=question[0], count=question[1])
        return out
    ids = _loose_ids(conn)
    uid = _take_uid(conn, agent, uid, other)
    with _WRITING:
        doc = _fresh(_for_write(conn, state), _base(conn))
        doc["person"] = (_person_locked(entered["document"]) if entered["source"] == "file"
                         else _person_open(entered["secret"]))
        write(state, doc)
        with conn.transaction():
            if ids:
                _give_way(conn, uid, ids)
            _public(conn, entered["secret"])
            _bind(conn, uid, id_, by="import")
            _vouch(conn, doc, uid, entered["secret"])
    return {**base, "case": case, "done": True, "identity": view(conn, state, uid),
            "join": _offer(conn, uid, entered["crystals"])}


def _offer(conn, uid: uuid.UUID, crystals: list[dict]) -> list[dict]:
    """The crystals of the entered key file: their pairs (address, crystal) are good for the login by key for 10 minutes
    (key_join.offer, in memory only), so POST /remotes/key takes the address of the file and never one of a page. One
    row per crystal; connected — this computer is connected to it already. Nothing goes out before «Подключить»."""
    from . import key_join, remote, sync

    rows, pairs = [], []
    for c in crystals:
        try:
            url = remote.base_url(c.get("url") if isinstance(c.get("url"), str) else "")
            crystal = str(uuid.UUID(str(c.get("id"))))
        except (remote.RemoteError, ValueError):
            continue
        if any(r["id"] == crystal for r in rows):
            continue
        pairs.append((url, crystal))
        here = conn.execute("SELECT 1 FROM remote WHERE crystal::text = %s AND token <> '' "
                            "AND coalesce(sync_state, '') <> ALL(%s)", (crystal, list(sync.STOPPED))).fetchone()
        rows.append({"id": crystal, "name": c.get("name") if isinstance(c.get("name"), str) else "", "url": url,
                     "connected": here is not None})
    key_join.offer(pairs, uid=str(uid))
    return rows


def _place(conn, state, uid: uuid.UUID, entered: dict) -> None:
    with _WRITING:
        doc = _for_write(conn, state)
        mine = _ours(conn, doc)
        keep = mine.get("made") if mine else None          # made файла другой базы не берётся
        doc = _fresh(doc, _base(conn))
        doc["person"] = (_person_locked(entered["document"], made=keep) if entered["source"] == "file"
                         else _person_open(entered["secret"], made=keep))
        write(state, doc)
        with conn.transaction():
            _public(conn, entered["secret"])
            _bind(conn, uid, entered["id"], by="import")
            _vouch(conn, doc, uid, entered["secret"])


def _take_uid(conn, agent: str, uid: uuid.UUID, other: uuid.UUID | None) -> uuid.UUID:
    """uid из файла: identity.adopt. Подключённый кристалл знает меня под нынешним (identity_remote) — uid остаётся,
    второй идёт в person_was. Прежний uid после adopt кладёт в person_was сам adopt (в своей транзакции)."""
    from . import identity

    if other is None or other == uid:
        return uid
    try:
        identity.adopt(conn, agent, other)
    except identity.IdentityError as e:
        if e.code != "identity_remote":
            raise KeyfileError(e.code, str(e)) from None
        conn.execute("INSERT INTO person_was (uid, crystal) VALUES (%s, NULL) ON CONFLICT DO NOTHING", (other,))
        return uid
    return other


def _before(conn, state, uid: uuid.UUID, entered: dict, own_id: str, own: Any, yes: bool, base: dict) -> dict:
    """Свой id принят: введённый — «раньше». Нужны оба секрета; свой locked или absent открывает own. Здесь же обе
    визитки называют друг друга (people.found): остальные соединяют их сами."""
    from . import people

    doc = read(state)
    person = doc.get("person") if doc else None
    needs_own = person is None or person["state"] != "open"
    out = {**base, "case": "before", "name": entered["name"], "count": _records(conn, entered["uid"]) or None,
           "own": {"id": own_id, "shown": keys.shown(own_id), "state": person["state"] if person else "missing",
                   "needed": needs_own}}
    if not yes:
        return out
    if needs_own and own is None:
        raise KeyfileError("own_needed", "open your own key too", 400)
    mine = keys.derive(opened(state, own) if person is not None else _entered(own)["secret"], "identity")
    if mine.id() != own_id:
        raise KeyfileError("not_own", "this is not your key here", 400)
    theirs = keys.derive(entered["secret"], "identity")
    claim = {"what": "replace", "at": _iso(_now()), "uid": str(uid), "from": entered["id"], "to": own_id,
             "why": "merge"}
    envelope = keys.sign_claim(theirs, claim, pair_to=mine)
    with conn.transaction():
        _public(conn, entered["secret"])
        conn.execute(
            "INSERT INTO person_key (person, crystal, id, state, by, next_id, next_signed, next_sig, next_sig_to) "
            "VALUES (%s, NULL, %s, 'replaced', 'import', %s, %s, %s, %s) ON CONFLICT (person, crystal, id) DO UPDATE "
            "SET state = 'replaced', since = now(), next_id = EXCLUDED.next_id, next_signed = EXCLUDED.next_signed, "
            "next_sig = EXCLUDED.next_sig, next_sig_to = EXCLUDED.next_sig_to",
            (uid, entered["id"], own_id, envelope["signed"], keys.unb64url(envelope["sig"]),
             keys.unb64url(envelope["sig_to"])))
        if entered["uid"] is not None and entered["uid"] != uid:
            conn.execute("INSERT INTO person_was (uid, crystal) VALUES (%s, NULL) ON CONFLICT DO NOTHING",
                         (entered["uid"],))
        people.found(conn, uid, theirs, mine)
    return {**out, "done": True, "before": keys.shown(entered["id"]), "identity": view(conn, state, uid)}


def _without(conn, state, uid: uuid.UUID, opener: Any, own_id: str | None, yes: bool) -> dict:
    """«Без пароля»: пароль файла не подошёл, его id идёт в «Раньше» — без подписи и без секрета."""
    if not isinstance(opener, dict) or opener.get("file") is None:
        raise KeyfileError("bad_request", "a key file is required", 400)
    document = parse_file(opener["file"])
    id_ = document["id"]
    if own_id is None:
        raise KeyfileError("no_key", "there is no key here")
    if id_ == own_id:
        raise KeyfileError("same_key", "this key is already here")
    out = {"id": id_, "shown": keys.shown(id_), "case": "before"}
    if not yes:
        return out
    with conn.transaction():
        conn.execute("INSERT INTO person_key (person, crystal, id, state, by, next_id) "
                     "VALUES (%s, NULL, %s, 'replaced', 'import', %s) ON CONFLICT (person, crystal, id) DO NOTHING",
                     (uid, id_, own_id))
    return {**out, "done": True, "before": keys.shown(id_), "identity": view(conn, state, uid)}


# --- новый ключ ---

def renew(conn, state: Path | str, uid: uuid.UUID, stolen: bool = False) -> dict:
    """«Новый ключ»: новые 16 байт, `open`; ключ компьютера тот же. Прежний секрет лежал открыто — им и новым
    подписан replace (why lost), потом прежний стёрт. stolen — replace не делается («Прежний украден», net-6). Сервер
    уже называет id этого человека — новый ключ сделан вместо него и никому не уступает (loose)."""
    from . import people

    _need_work()
    with _WRITING:
        found = settle(conn, state, uid)
        doc = _for_write(conn, state)
        previous = _ours(conn, doc)
        secret = secrets.token_bytes(PERSON_SECRET)
        fresh = keys.derive(secret, "identity")
        envelope = None
        if previous is not None and previous["state"] == "open" and not stolen:
            old = keys.derive(_bytes(previous["secret"], PERSON_SECRET), "identity")
            claim = {"what": "replace", "at": _iso(_now()), "uid": str(uid), "from": old.id(), "to": fresh.id(),
                     "why": "lost"}
            envelope = keys.sign_claim(old, claim, pair_to=fresh)
        doc = _fresh(doc, _base(conn))
        doc["person"] = _person_open(secret)
        # файл — последним в транзакции: сбой строки или записи откатывает всё, прежний секрет и замена целы
        with conn.transaction():
            _public(conn, secret)
            old_id = found["id"]
            _bind(conn, uid, fresh.id(), by="replace" if people.key_elsewhere(conn, str(uid)) else "here")
            if envelope is not None and old_id is not None:
                conn.execute("UPDATE person_key SET next_signed = %s, next_sig = %s, next_sig_to = %s "
                             "WHERE person = %s AND crystal IS NULL AND id = %s",
                             (envelope["signed"], keys.unb64url(envelope["sig"]), keys.unb64url(envelope["sig_to"]),
                              uid, old_id))
            if stolen and old_id is not None:
                conn.execute("UPDATE person_key SET stolen = true WHERE person = %s AND crystal IS NULL AND id = %s",
                             (uid, old_id))
            write(state, doc)
    return view(conn, state, uid)


# --- одноразовое значение окна ---

class Windows:
    """POST /identity/window: значение на 10 минут и одно действие. Неверный пароль и «что найдено» его не
    тратят, запись — тратит. Данные окна (документ файла, слова для проверки) живут только в памяти службы."""

    def __init__(self, seconds: float = WINDOW) -> None:
        self.seconds = seconds
        self.lock = threading.Lock()
        self.open_: dict[str, dict] = {}

    def open(self, purpose: str) -> str:
        value = secrets.token_urlsafe(24)
        with self.lock:
            now = time.monotonic()
            self.open_ = {k: v for k, v in self.open_.items() if v["until"] > now}
            self.open_[value] = {"for": purpose, "until": now + self.seconds, "data": {}}
        return value

    def get(self, value: Any, purpose: str) -> dict:
        with self.lock:
            entry = self.open_.get(value) if isinstance(value, str) else None
            if entry is not None and entry["until"] <= time.monotonic():
                del self.open_[value]                  # истёкшее — вон сразу: данных окна (слов) в памяти не остаётся
                entry = None
            if entry is None or entry["for"] != purpose:
                raise KeyfileError("window", "open the window again", 403)
            return entry["data"]

    def spend(self, value: str) -> None:
        with self.lock:
            self.open_.pop(value, None)
