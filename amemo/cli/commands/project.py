"""amemo project — привязка репозитория к кристаллу (спецификация 2026-12-14-amemo-team-work-design, план того же дня,
решение a).

amemo project bind CRYSTAL — записать .amemo.toml в корень git (id кристалла этой базы и его имя); файл коммитит
человек: привязка общая для всей команды. Кристалл — действующий и такой, куда человек пишет (подключённый
командный — роль member или admin); другой файл заменяется только с --force. amemo project show — привязка этого
репозитория для этой базы: кристалл, состояние и текст правил, который получит агент. amemo project trust —
подтвердить привязку на этом устройстве (как доверие к папке в редакторе; bind человеком подтверждает сам), untrust —
отозвать. Агент (модель) не подтверждает: команда отказывает, если её запускает агент.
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
    p = add(inner, shared, "trust", "Confirm the binding in .amemo.toml on this device (a person, not an agent)",
            run_trust)
    p.add_argument("--dir", help="a folder inside the repository (default: the current folder)")
    p = add(inner, shared, "untrust", "Withdraw the confirmation of this repository's binding on this device",
            run_untrust)
    p.add_argument("--dir", help="a folder inside the repository (default: the current folder)")


def _root(args) -> Path:
    from ... import api
    from ...agents import hooks

    root = hooks.project_root(os.path.abspath(args.dir or os.getcwd()))
    if root is None:
        raise api.BadRequest("not inside a git repository: the binding lives at the git root (a folder with .git)")
    return root


def run_bind(ctx, args) -> int:
    from ... import api, binding, crystals

    conn = ctx.connect()
    if not ctx.agent.startswith("person:"):
        raise api.Forbidden(f"only a person (person:) binds a repository, not {ctx.agent}")
    found = crystals.get(conn, args.crystal)
    crystals.require_active(conn, found["id"])
    why = binding.refusal(conn, crystals.as_id(found["id"]))
    if why is not None:
        raise api.Forbidden(why)
    root = _root(args)
    try:
        path = binding.write(root, crystals.as_id(found["id"]), args.name or found["name"], force=args.force)
    except binding.BindingError as e:
        raise api.BadRequest(str(e)) from None
    binding.trust(conn, root, crystals.as_id(found["id"]), agent=ctx.agent)   # bind человеком — и подтверждение
    ctx.emit({"path": str(path), "crystal": found["id"], "name": args.name or found["name"]},
             lambda d: f"Bound {root} to the crystal {d['name']} ({d['crystal']}): {d['path']}\n"
                       "Commit the file: the binding is shared by everyone who works in this repository.")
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
    ctx.emit(data, lambda d: f"{d['root']}: {d['state']}\n\n{d['rules']}")
    return 0


def run_trust(ctx, args) -> int:
    from ... import api, binding

    conn = ctx.connect()
    root = _root(args)
    try:
        found = binding.read(root)
    except binding.BindingError as e:
        raise api.BadRequest(str(e)) from None
    if found is None:
        raise api.BadRequest(f"{root} has no {binding.FILE}: amemo project bind CRYSTAL")
    binding.trust(conn, root, found.crystal, agent=ctx.agent)
    ctx.emit({"root": str(root), "crystal": str(found.crystal), "trusted": True},
             lambda d: f"Agents in {d['root']} now write project records to the crystal {d['crystal']} by default")
    return 0


def run_untrust(ctx, args) -> int:
    from ... import binding

    conn = ctx.connect()
    root = _root(args)
    removed = binding.untrust(conn, root, agent=ctx.agent)
    ctx.emit({"root": str(root), "removed": removed},
             lambda d: f"{d['root']}: the binding is no longer confirmed on this device")
    return 0
