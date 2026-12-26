"""amemo identity — человек этой базы (amemo.identity, спецификация 2026-12-13-amemo-person-identity-design).

amemo identity — uid, имя для показа и агент человека базы (Settings.agent); строки ещё нет — она создаётся. Ещё
строка `key`: id и состояние личного ключа (net-5); секрета, слов и файла команда не даёт. Человеку — строка `code`:
код двери папки ключей, его спрашивает окно ключа в обычном браузере (keys-4).
amemo identity --name NAME — имя для показа. amemo identity adopt UID — uid, который у этого человека уже есть в
другой базе: ссылки пакетов обновляются сами; uid другого человека этой базы — отказ (код выхода 6).
Имя и uid меняет только человек (как токены): модель, сменившая uid, переписала бы авторство владельца.
"""
from __future__ import annotations

from ..errors import CONFLICT, USAGE, CliError
from . import add


def register(sub, shared) -> None:
    p = add(sub, shared, "identity", "Show or change the person of this crystal: permanent id and display name.",
            run_identity)
    p.add_argument("what", nargs="?", choices=("adopt",), metavar="adopt",
                   help="adopt UID — take the id this person already has in another crystal")
    p.add_argument("uid", nargs="?", metavar="UID", help="the person id to adopt")
    p.add_argument("--name", help="set the display name")


def run_identity(ctx, args) -> int:
    from ... import identity

    if args.what == "adopt" and args.uid is None:
        raise CliError("amemo identity adopt: the UID is required", exit=USAGE, code="usage")
    if (args.what is not None or args.name is not None) and not ctx.is_person:
        raise CliError(f"only a person (person:) changes the identity of the crystal, not {ctx.agent}", exit=USAGE,
                       code="forbidden")
    owner = ctx.settings.agent
    conn = ctx.connect()
    try:
        info = identity.adopt(conn, owner, args.uid) if args.what == "adopt" else None
        if args.name is not None:
            info = identity.rename(conn, owner, args.name)
        if info is None:
            info = identity.show(conn, owner)
    except identity.IdentityError as e:
        raise CliError(str(e), exit=CONFLICT if e.code in ("identity_taken", "identity_remote") else USAGE, code=e.code) from None
    if args.what is None and args.name is None:
        from ... import keyfile

        info = {**info, "key": keyfile.peek(ctx.settings.state)}   # id и состояние личного ключа, без секрета
        if ctx.is_person:                                           # код двери: окно ключа в браузере (keys-4)
            try:
                info["code"] = keyfile.door(ctx.settings.state)
            except keyfile.KeyfileError:
                pass
    ctx.emit(info, _text)
    return 0


def _text(info: dict) -> str:
    lines = [f"{info['name']} ({info['agent']})", f"id {info['uid']}"]
    key = info.get("key")
    if key:
        lines.append(f"key {key['shown']} ({key['state']})" if key.get("shown") else f"key {key['state']}")
    if info.get("code"):
        lines.append(f"code {info['code']}")
    return "\n".join(lines)
