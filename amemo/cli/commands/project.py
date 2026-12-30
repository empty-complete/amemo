"""amemo project — привязка репозитория к кристаллу (спецификация 2026-12-14-amemo-team-work-design, план того же дня,
решение a).

amemo project bind CRYSTAL — записать .amemo.toml в корень git (id кристалла этой базы и его имя); файл коммитит
человек: привязка общая для всей команды. Кристалл — действующий и такой, куда человек пишет (подключённый
командный — роль member или admin); другой файл заменяется только с --force. amemo project show — привязка этого
репозитория для этой базы: кристалл, состояние и текст правил, который получит агент. Подтверждает привязку только
человек в приложении amemo, под своей сессией (процесс с оболочкой не отличить от модели): bind и trust ставят запрос,
trust говорит, где подтвердить (--open открывает страницу), untrust отзывает доверие — отзыв только строже.
"""
from __future__ import annotations

import os
from pathlib import Path

from . import add, group


def register(sub, shared) -> None:
    project, inner = group(sub, shared, "project", "Bind this repository to a crystal and show the binding")
    p = add(inner, shared, "bind", "Write .amemo.toml at the git root: agents in this repository write to CRYSTAL",
            run_bind)
    p.add_argument("crystal", metavar="CRYSTAL", help="the id of a crystal of this base (amemo crystal list)")
    p.add_argument("--name", help="the name shown to agents (default: the name of the crystal)")
    p.add_argument("--dir", help="a folder inside the repository (default: the current folder)")
    p.add_argument("--force", action="store_true", help="replace a file that binds to another crystal")
    p = add(inner, shared, "show", "Show the binding of this repository and the rules an agent gets", run_show)
    p.add_argument("--dir", help="a folder inside the repository (default: the current folder)")
    p = add(inner, shared, "trust", "Say where to confirm the binding of this repository: in the amemo app", run_trust)
    p.add_argument("--dir", help="a folder inside the repository (default: the current folder)")
    p.add_argument("--open", action="store_true", help="open the page of the app in the browser")
    p = add(inner, shared, "untrust", "Withdraw the trust in this repository's binding on this device", run_untrust)
    p.add_argument("--dir", help="a folder inside the repository (default: the current folder)")
    p.add_argument("--all", action="store_true",
                   help="withdraw the trust of every repository bound to the same crystal on this device")


def _root(args) -> Path:
    """Корень репозитория в той форме, в какой его видит хук (binding.typed_root, как в приложении)."""
    from ... import api, binding

    try:
        return binding.typed_root(os.path.abspath(args.dir or os.getcwd()))
    except binding.BindingError as e:
        raise api.BadRequest(str(e)) from None


def run_bind(ctx, args) -> int:
    from ... import api, binding, crystals

    conn = ctx.connect()
    if not ctx.agent.startswith("person:"):
        raise api.Forbidden(f"only a person (person:) binds a repository, not {ctx.agent}")
    found = crystals.get(conn, args.crystal)
    crystals.require_active(conn, found["id"])
    if binding.service_crystal(conn, crystals.as_id(found["id"])):
        raise api.Forbidden("Catalyst's memory crystal takes no project records")
    why = binding.refusal(conn, crystals.as_id(found["id"]))
    if why is not None:
        raise why
    root = _root(args)
    try:
        path = binding.write(root, crystals.as_id(found["id"]), args.name or found["name"], force=args.force)
    except binding.BindingError as e:
        raise api.BadRequest(str(e)) from None
    # bind не выдаёт доверия: ставит запрос, подтверждает человек в приложении
    binding.request(conn, root, crystals.as_id(found["id"]), args.name or found["name"])
    ctx.emit({"path": str(path), "crystal": found["id"], "name": args.name or found["name"]},
             lambda d: f"Bound {root} to the crystal {d['name']} ({d['crystal']}): {d['path']}\n"
                       "Commit the file: the binding is shared by everyone who works in this repository.\n"
                       f"Then confirm it on this device in the amemo app: Settings, Crystals ({_app_url(ctx)}).")
    return 0


def run_show(ctx, args) -> int:
    from ... import api, binding

    conn = ctx.connect()
    root = _root(args)
    problems: list[str] = []
    found = binding.resolve(conn, root, log=problems.append)
    if found is None:
        if problems:
            raise api.BadRequest(problems[0])
        ctx.emit({"root": str(root), "bound": None}, f"{root} is not bound to a crystal: amemo project bind CRYSTAL")
        return 0
    data = {"root": str(root), "crystal": str(found.crystal), "name": found.name, "state": found.state,
            "personal": str(found.personal) if found.personal else None,
            "rules": binding.rules_text(found, remembered=False)}
    ctx.emit(data, lambda d: f"{d['root']}: {d['state']}\n\n{d['rules']}", clean=False)
    return 0


APP_PAGE = "/ui/?settings=storage"        # Настройки, раздел с кристаллами и проектами


def _app_url(ctx) -> str:
    host = ctx.settings.host
    host = f"[{host}]" if ":" in host else host
    return f"http://{host}:{ctx.settings.port}{APP_PAGE}"


def run_trust(ctx, args) -> int:
    """Доверие из CLI не выдаётся: процесс с оболочкой не отличить от модели. Команда говорит, где подтвердить, и
    по --open открывает страницу приложения; запрос подтверждения она ставит (его видно в приложении)."""
    import webbrowser

    from ... import api, binding

    conn = ctx.connect()
    root = _root(args)
    try:
        found = binding.read(root)
    except binding.BindingError as e:
        raise api.BadRequest(str(e)) from None
    if found is None:
        raise api.BadRequest(f"{root} has no {binding.FILE}: amemo project bind CRYSTAL")
    name = conn.execute("SELECT name FROM crystal WHERE id = %s", (found.crystal,)).fetchone()
    binding.request(conn, root, found.crystal, name[0] if name else found.name)
    url = _app_url(ctx)
    if args.open:
        webbrowser.open(url)
    ctx.emit({"root": str(root), "crystal": str(found.crystal), "trusted": False, "confirm_at": url},
             lambda d: f"Confirm this project in the amemo app: Settings, Crystals, Projects ({d['confirm_at']}). "
                       "Only you can confirm it there; a command cannot.", clean=False)
    return 0


def run_untrust(ctx, args) -> int:
    """Отозвать доверие можно и из CLI: отзыв только строже. Снимает доверие к этому репозиторию (в виде пути CLI;
    если хук видит его иначе — служба в Windows, CLI в WSL — нужен --all), с --all — ко всем репозиториям кристалла."""
    from ... import api, binding

    conn = ctx.connect()
    root = _root(args)
    try:
        found = binding.read(root)
    except binding.BindingError as e:
        raise api.BadRequest(str(e)) from None
    if found is None:
        raise api.BadRequest(f"{root} has no {binding.FILE}")
    removed = binding.withdraw(conn, found.crystal, None if args.all else root)
    ctx.emit({"root": str(root), "crystal": str(found.crystal), "all": args.all, "removed": removed},
             lambda d: (f"The crystal {d['crystal']} is no longer trusted for any repository on this device"
                        if d["all"] else f"{d['root']} is no longer trusted on this device")
             + f" ({d['removed']} withdrawn)", clean=False)
    return 0
