"""Страница «Приложения» (a20): места, собранные в семьи.

Место — программа там, где она работает: на этом компьютере, в дистрибутиве WSL, на сайте. У каждого своя строка со
своей кнопкой; id места постоянен. Программы, которых на машине нет, строки не дают. Тексты строит страница по кодам.

Семьи (id): claude — Claude Code, приложение Claude, сайт; chatgpt — Codex, сайт; others — остальные программы; access —
ключи и входы приложений, которых amemo не знает; wsl — дистрибутивы, про которые ещё не известно, что в них.

state — вторая строка места:
  not_connected — не подключено; reason: address_closed, если доступ уже выдан, а адрес в интернете закрыт;
  connecting    — подключается сейчас; у сайта — amemo ждёт адреса (reason address_wait);
  waiting       — всё записано, программа ещё не обращалась: её перезапускают;
  step          — остался шаг человека (step: command — вставить в терминал, paste — вписать в файл, link — открыть);
  connected     — программа обращалась или само приложение Claude подтвердило свой плагин;
  failed        — не подключилось: reason и detail;
  choose        — amemo там уже описал человек: conflict — оба текста;
  unchecked     — дистрибутив WSL, в который никто не заглядывал (reason nothing_found — заглянули, программ нет);
  restored      — доступ выключило восстановление копии.
does — что сделает нажатие: plugin, settings, ask (спросит сама программа), link, command, address, look.
action — кнопка: connect, show, retry, repair, choose, look, renew; menu — пункты «…».
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Iterable, Mapping

from . import connections, platforms, seen, vscode, wsl
from .connections import BY_ID, CLOUD_HOSTS, Row

FAMILIES = (("claude", ("claude-code", "claude-desktop", "claude-web")),
            ("chatgpt", ("codex", "chatgpt")),
            ("others", ("cursor", "vscode", "opencode", "gemini", "kimi")))
STATES = ("not_connected", "connecting", "waiting", "step", "connected", "failed", "choose", "unchecked", "restored")
_WAIT = ("starting", "needs_sign_in", "needs_approval")     # состояния адреса, в которых он ещё появляется


@dataclass
class Place:
    id: str
    program: str | None
    kind: str                                    # local | wsl | site | sign_in | key
    name: str
    state: str
    where: str | None = None                     # «Windows», имя дистрибутива или имя сайта входа, как они есть
    outside: bool = False                        # обращается через адрес в интернете
    does: str | None = None
    action: str | None = None
    menu: list[str] = field(default_factory=list)      # check | look | crystals | disconnect
    reason: str | None = None
    detail: str | None = None                    # пояснение к reason, как его дала система (англ.)
    last_seen: str | None = None
    write: bool | None = None                    # доступ: и пишет или только читает
    grants: list[str] = field(default_factory=list)    # id доступов этого места (/cloud-access/grants)
    conflict: dict | None = None
    step: dict | None = None                     # {kind, text, file}
    note: str | None = None                      # account_copy | several_plugins | unverified


def build(rows: list[Row], env: Mapping[str, str], state_dir: Path | None, access: Mapping | None = None) -> dict:
    """Семьи и connect_all — места, которые подключит «Подключить всё». access — {state, detail} адреса в интернете,
    grants и restored (http_connections); None — о доступах ничего не известно, и мест с ними нет."""
    log = seen.read(state_dir) if state_dir is not None else {}
    busy, failed = connections.pressed(state_dir)
    inside, unknown = _distros(state_dir, log, busy, failed)
    by_id = {r.id: r for r in rows}
    families = []
    for family, programs in FAMILIES:
        places: list[Place] = []
        for program in programs:
            if program in CLOUD_HOSTS:
                places += [_site(program, access)] if access is not None else []
                continue
            near = [p for p in inside if p.program == program]
            if by_id[program].installed:
                places.append(_local(by_id[program], env, busy, failed, windows=bool(near)))
            places += near
        families.append((family, places))
    families += [("access", _others(access) if access is not None else []), ("wsl", unknown)]
    wanted = {r.id for r in rows if "connect" in r.actions and r.id not in busy and
              not connections.own_button_only(r, env)}
    wanted.update(p.id for p in inside if p.state in ("not_connected", "step", "failed"))
    return {"families": [{"id": family, "connected": sum(p.state == "connected" for p in places),
                          "total": len(places), "places": [asdict(p) for p in places]}
                         for family, places in families if places],
            "connect_all": [p.id for _, places in families for p in places if p.id in wanted]}


# --- этот компьютер ---

def _does(program: str, env: Mapping[str, str]) -> str:
    if program == "claude-code":
        return "plugin" if connections._which("claude", env) else "settings"
    if program == "vscode":
        return "ask" if vscode.command(env, connections._which) else "link"
    return "settings"


def _local(row: Row, env: Mapping[str, str], busy: set[str], failed: Mapping[str, connections.Result], *,
           windows: bool) -> Place:
    out = Place(row.id, row.id, "local", row.name, "not_connected", where="Windows" if windows else None,
                does=_does(row.id, env), last_seen=row.last_seen)
    if row.id in busy:
        out.state = "connecting"
        return out
    if row.conflict is not None:
        out.state, out.action, out.reason, out.conflict = "choose", "choose", "two_servers", row.conflict
        return out
    if row.state == "manual_entry":
        out.state, out.action, out.step = "step", "show", _by_hand(row, env)
        out.reason = "no_command" if row.id == "vscode" else "by_hand"
        return out
    if row.state == "broken":
        out.state, out.action, out.reason, out.detail = "failed", "retry", row.fault or "unreadable", row.detail
        return out
    failure = failed.get(row.id)
    why, detail = (failure.code, failure.error) if failure else (None, None)
    if row.state == "not_connected":
        out.action = "connect"
        out.note = "account_copy" if connections.pending_account_copies(row, env) else None
        if row.id in failed:
            out.state, out.action, out.reason, out.detail = "failed", "retry", why or "refused", detail
        return out
    out.state = "connected" if row.state == "connected" or row.last_seen else "waiting"
    # «Кристаллы» — у каждой подключённой: право у программы одно, на каком бы месте она ни стояла (amemo/rights.py)
    out.menu = [item for item in ("check", "crystals", "disconnect") if item == "crystals" or
                item in row.actions and not (item == "disconnect" and row.way == "manual")]
    if row.state == "old_version" and row.way == "upload":
        out.state, out.reason = "failed", "old_plugin"     # обновить плагин в аккаунте может только человек
    elif {"fix", "update_plugin"} & set(row.actions):
        out.action, out.detail = "repair", row.detail
        out.reason = "old_plugin" if row.state == "old_version" else \
            "twice" if "plugin_and_direct" in row.problems else "parts"
        if row.id in failed:                     # «Исправить» уже нажимали: важнее, почему не вышло
            out.reason, out.detail = why or "refused", detail
    out.note = next((note for problem, note in (("desktop_and_app", "account_copy"),
                                                ("several_plugins", "several_plugins")) if problem in row.problems),
                    None)
    return out


def _by_hand(row: Row, env: Mapping[str, str]) -> dict:
    if row.id == "vscode":
        return {"kind": "link", "text": vscode.link(env), "file": None}
    file = platforms.layout(row.id, env).servers_json
    return {"kind": "paste", "text": row.paste, "file": str(file) if file else None}


# --- WSL ---

def known_wsl(state_dir: Path | None) -> bool:
    """Есть ли места WSL, помимо самих дистрибутивов, в которые ещё не заглядывали."""
    log = seen.read(state_dir) if state_dir is not None else {}
    inside, _ = _distros(state_dir, log, *connections.pressed(state_dir))
    return bool(inside)


def _distros(state_dir: Path | None, log: dict[str, dict], busy: set[str],
             failed: Mapping[str, connections.Result]) -> tuple[list[Place], list[Place]]:
    """Места программ внутри дистрибутивов и дистрибутивы, про которые ещё не известно, что в них. Здесь ничего не
    запускается: имена — из реестра, программы — из журнала обращений и последнего «Проверить»."""
    names, known = wsl.names(), wsl.looked(state_dir)
    inside, unknown = [], []
    for name in names:
        found = False
        for program in wsl.PROGRAMS:
            last, _ = connections._last_seen(BY_ID[program], log, seen.WSL + name)
            here = wsl.place(program, name)
            failure = failed.get(here)
            waiting = program in known.get(name, {}).get("waiting", ())
            if failure and failure.conflict and (waiting or (last and last > (failure.previous_call or ""))):
                failure = None
            if last is None and program not in known.get(name, {}).get("programs", ()) and not (
                    failure and failure.conflict):
                continue
            found = True
            out = Place(here, program, "wsl", BY_ID[program].name, "not_connected", where=name,
                        does="settings", last_seen=last, menu=["look"])
            if here in busy:
                out.state, out.menu = "connecting", []
            elif failure and failure.conflict:
                out.state, out.action, out.reason, out.conflict = "choose", "choose", failure.code, failure.conflict
            elif last or waiting:
                out.state = "connected" if last else "waiting"
                out.menu += ["crystals", "disconnect"]
            elif failure and failure.command:
                out.state, out.action, out.reason, out.detail = "step", "show", failure.code, failure.error
                out.does = "command"
                out.step = {"kind": "command", "text": failure.command, "file": None}
            elif failure:
                out.state, out.action, out.reason, out.detail = "failed", "retry", failure.code, failure.error
            else:
                out.action = "connect"
            inside.append(out)
        if not found:
            looking = seen.WSL + name in busy
            unknown.append(Place(seen.WSL + name, None, "wsl", name, "unchecked", where=name, does="look",
                                 action=None if looking else "look",
                                 reason="looking" if looking else "nothing_found" if name in known else None))
    return inside, unknown


# --- сайты, входы и ключи ---

def _site(program: str, access: Mapping) -> Place:
    """Сайт показан всегда: его подключают на самом сайте, а здесь открывается адрес."""
    mine = [g for g in access["grants"] if connections.signed_in_at(g, CLOUD_HOSTS[program])]
    out = Place(program, program, "site", BY_ID[program].name, "not_connected", outside=True, does="address")
    if mine:
        return _given(out, mine, access)
    lost = [g for g in access["restored"] if connections.signed_in_at(g, CLOUD_HOSTS[program])]
    if lost:
        return _lost(out, lost)
    out.action = "connect"
    if access["state"] in _WAIT:
        out.state, out.action, out.reason = "connecting", None, "address_wait"
    elif access["state"] == "error":
        out.state, out.action, out.reason, out.detail = "failed", "retry", "address_down", access.get("detail")
    return out


def _others(access: Mapping) -> list[Place]:
    """Ключи и входы приложений, у которых нет своей строки. Вход без имени сайта — тоже такое приложение."""
    ours = [host for hosts in CLOUD_HOSTS.values() for host in hosts]

    def place(grant: dict) -> Place:
        key = grant["kind"] == "key"
        return Place(("key:" if key else "grant:") + grant["id"], None, "key" if key else "sign_in",
                     grant["client_name"], "not_connected", where=grant.get("redirect_host"),
                     outside=not key or bool(grant.get("outside")), does="address" if not key else None,
                     note="unverified" if grant.get("name_unverified") else None)

    def rest(grants: Iterable[dict]) -> list[dict]:
        return [g for g in grants if g["kind"] == "key" or not connections.signed_in_at(g, tuple(ours))]
    return [_given(place(g), [g], access) for g in rest(access["grants"])] + \
        [_lost(place(g), [g]) for g in rest(access["restored"])]


def _given(out: Place, grants: list[dict], access: Mapping) -> Place:
    """Место с выданным доступом: подключено — только после настоящего обращения и пока адрес, через который оно
    приходит, открыт."""
    out.grants, out.write = [g["id"] for g in grants], any(g["write"] for g in grants)
    out.last_seen = max((g["last_used_at"] for g in grants if g.get("last_used_at")), default=None)
    out.menu = ["crystals", "disconnect"]
    live = [g for g in grants if not g.get("outdated")]
    if not live:
        out.state, out.action, out.reason = "failed", "renew", "address_changed"
    elif out.outside and access["state"] == "off":
        out.state, out.action, out.reason, out.does = "not_connected", "connect", "address_closed", "address"
    elif out.outside and access["state"] == "error":
        out.state, out.action, out.reason, out.does = "failed", "retry", "address_down", "address"
        out.detail = access.get("detail")
    elif out.outside and access["state"] in _WAIT:
        out.state, out.reason = "connecting", "address_wait"
    else:
        out.state = "connected" if any(g.get("last_used_at") for g in live) else "waiting"
    return out


def _lost(out: Place, grants: list[dict]) -> Place:
    out.state, out.action, out.grants = "restored", "renew", [g["id"] for g in grants]
    out.write, out.menu = any(g["write"] for g in grants), ["disconnect"]
    return out
