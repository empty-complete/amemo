"""Путь из события Claude Code → путь, который читает этот процесс.

Плагин amemo обращается к службе по адресу, поэтому Claude Code и служба бывают в разных системах одной машины:
Claude Code в WSL, служба в Windows — или наоборот. Пути в событии хука (cwd, transcript_path) — системы клиента.

- служба в Windows: `/mnt/c/…` → `C:\\…`; другой путь от корня → `\\\\wsl.localhost\\<дистрибутив>\\…` у первого
  дистрибутива WSL, где такой путь есть (имена — из реестра, HKCU\\…\\Lxss);
- служба не в Windows: `C:\\…` или `C:/…` → `/mnt/c/…`, если он есть;
- свой путь возвращается как есть; не путь, пустая строка, неподставленное `${…}` — None; чужой путь, которого
  здесь нет, — None: хук тогда молчит о проекте и о работе в сессии.

Модуль ничего не пишет и не бросает."""
from __future__ import annotations

import os
import re
from typing import Callable

LXSS = r"Software\Microsoft\Windows\CurrentVersion\Lxss"
_DRIVE = re.compile(r"([A-Za-z]):[\\/](.*)", re.S)
_MNT = re.compile(r"/mnt/([a-z])(?:/(.*))?", re.S)


def wsl_distros() -> list[str]:
    """Имена дистрибутивов WSL этого пользователя Windows; не Windows или WSL нет — пусто."""
    try:
        import winreg
    except ImportError:
        return []
    names: list[str] = []
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, LXSS) as root:
            for index in range(winreg.QueryInfoKey(root)[0]):
                try:
                    with winreg.OpenKey(root, winreg.EnumKey(root, index)) as key:
                        names.append(str(winreg.QueryValueEx(key, "DistributionName")[0]))
                except OSError:
                    continue
    except OSError:
        return []
    return names


def own_path(path: str | None) -> str | None:
    """PATH без папок Windows: внутри WSL в нём есть /mnt/c/…, и программа Windows сошла бы за программу Linux."""
    from .. import places

    if not path or places.this_side() != "wsl":
        return path
    return os.pathsep.join(p for p in path.split(os.pathsep) if _MNT.fullmatch(p.rstrip("/")) is None)


SERVICE_DISTROS = ("docker-desktop", "rancher-desktop", "podman-machine")   # системы контейнеров: программ там нет


def person_distros() -> list[str]:
    """Дистрибутивы, в которых работает человек, — без служебных; имена буква в букву, как в реестре."""
    return [name for name in wsl_distros() if not name.lower().startswith(SERVICE_DISTROS)]


def distro(path, *, windows: bool | None = None, distros: Callable[[], list[str]] = person_distros,
           exists: Callable[[str], bool] = os.path.exists) -> str | None:
    """Дистрибутив WSL, в котором работает клиент с папкой path, — у службы в Windows; «*» — в WSL, но в каком,
    неизвестно; None — папка не из WSL."""
    if not (os.name == "nt" if windows is None else windows) or not isinstance(path, str) or not path.startswith("/"):
        return None
    names = distros()
    if len(names) == 1:
        return names[0]
    if _MNT.fullmatch(path) is None:
        tail = path.replace("/", "\\")
        for name in names:
            if exists(f"\\\\wsl.localhost\\{name}{tail}"):
                return name
    return "*"


def local(path, *, windows: bool | None = None, distros: Callable[[], list[str]] = wsl_distros,
          exists: Callable[[str], bool] = os.path.exists) -> str | None:
    """Путь клиента как путь этого процесса или None (см. описание модуля)."""
    if not isinstance(path, str) or not path.strip() or "\0" in path or path.startswith("${"):
        return None
    if os.name == "nt" if windows is None else windows:
        if not path.startswith("/"):
            return path
        mount = _MNT.fullmatch(path)
        if mount:
            return f"{mount.group(1).upper()}:\\" + (mount.group(2) or "").replace("/", "\\")
        tail = path.replace("/", "\\")
        for name in distros():
            candidate = f"\\\\wsl.localhost\\{name}{tail}"
            if exists(candidate):
                return candidate
        return None
    drive = _DRIVE.fullmatch(path)
    if drive:
        candidate = f"/mnt/{drive.group(1).lower()}/" + drive.group(2).replace("\\", "/")
        return candidate if exists(candidate) else None
    return path
