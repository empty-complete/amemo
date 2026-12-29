"""The complete allowlist for a portable team snapshot."""

import json
import re

from ...ontology.lock import check_path, decode, digest, encode
from ..builtins import ROLES
from ..dispatch import Refused
from .registry import TASK, identifier, validate_role, words
from .styles import FIELDS, customize, presets

FORMAT = "amemo.team/1"
LIMIT = 256 * 1024
SHA = re.compile(r"[0-9a-f]{40}")
REPO = re.compile(r"https://github\.com/([a-zA-Z0-9][a-zA-Z0-9-]{0,38})/([a-zA-Z0-9][a-zA-Z0-9_.-]{0,99})")


def validate_pin(pin):
    if (
        not isinstance(pin, dict)
        or pin.keys() != {"url", "commit", "path", "sha256"}
        or not isinstance(pin["url"], str)
        or not REPO.fullmatch(pin["url"])
        or not isinstance(pin["commit"], str)
        or not SHA.fullmatch(pin["commit"])
        or not isinstance(pin["sha256"], str)
        or not re.fullmatch(r"[a-f0-9]{64}", pin["sha256"])
    ):
        raise Refused("invalid_package_pin")
    check_path(pin["path"])


def export_settings(config):
    if (
        not isinstance(config, dict)
        or config.get("format") != FORMAT
        or set(config)
        - {"format", "style", "language", "model_policy", "roles", "tasks", "styles", "lock", "package_files"}
        or len(encode(config)) > LIMIT
    ):
        raise Refused("invalid_portable_settings")
    for field in ("styles", "roles", "tasks", "lock", "package_files"):
        entries = config.get(field, {})
        if not isinstance(entries, dict) or len(entries) > 64:
            raise Refused("invalid_collection")
        for key in entries:
            identifier(key)
    for key, style in config.get("styles", {}).items():
        if (
            not isinstance(style, dict)
            or style.keys() != {*FIELDS, "id", "builtin"}
            or style["builtin"] is not False
            or style["id"] != key
            or key in presets()
        ):
            raise Refused("invalid_style")
        customize(style, {k: style[k] for k in FIELDS}, key)
    if (
        config.get("style", "companion") not in (*presets(), *config.get("styles", {}))
        or config.get("language", "system") not in ("system", "en", "ru")
        or config.get("model_policy", "inherit") not in ("inherit", "economy", "quality")
    ):
        raise Refused("invalid_preferences")
    for key, value in config.get("roles", {}).items():
        if validate_role(value)["id"] != key:
            raise Refused("invalid_role_id")
    for key, value in config.get("tasks", {}).items():
        if key not in ROLES or key == "catalyst":
            raise Refused("invalid_role_id")
        words(value, TASK)
    if config.get("package_files", {}).keys() != config.get("lock", {}).keys():
        raise Refused("missing_package_contents")
    for key, pin in config.get("lock", {}).items():
        validate_pin(pin)
        raw = config["package_files"][key]
        if (
            not isinstance(raw, str)
            or digest(raw.encode()) != pin["sha256"]
            or key not in config.get("roles", {})
            or decode(raw, LIMIT) != config["roles"][key]
        ):
            raise Refused("package_digest_mismatch")
    return dict(config)


def defaults():
    return dict(
        format=FORMAT,
        style="companion",
        roles={},
        tasks={},
        styles={},
        lock={},
        package_files={},
        language="system",
        model_policy="inherit",
    )


def documents(config):
    config = export_settings(config)
    result = {
        name: json.dumps(value, ensure_ascii=True, indent=2, sort_keys=True) + "\n"
        for name, value in (
            # an older amemo reads the settings of one that rewrote no task
            ("catalyst.json", {k: v for k, v in config.items()
                               if k not in ("lock", "package_files") and (k != "tasks" or v)}),
            ("catalyst.lock", config.get("lock", {})),
        )
    }
    result.update({f"agents/{key}/role.json": value for key, value in config.get("package_files", {}).items()})
    return result


def helpers_file(config) -> str:
    """«Сохранить в файл»: the person's own helpers and the tasks they rewrote. No model, no switch, no style."""
    value = {"format": FORMAT, "roles": config["roles"], "tasks": config["tasks"]}
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def from_file(text) -> dict:
    """{roles, tasks} of helpers_file()."""
    try:
        value = decode(text, LIMIT)
    except ValueError as exc:
        raise Refused("helpers_file_refused") from exc
    if not isinstance(value, dict) or value.keys() != {"format", "roles", "tasks"}:
        raise Refused("helpers_file_refused")
    checked = export_settings(value)
    return {"roles": checked["roles"], "tasks": checked["tasks"]}


def load_documents(contents):
    if "catalyst.json" not in contents or sum(len(s) for s in contents.values()) > LIMIT * 3:
        raise Refused("unexpected_settings_files")
    config = decode(contents["catalyst.json"], LIMIT)
    if not isinstance(config, dict) or config.keys() & {"lock", "package_files"}:
        raise Refused("invalid_portable_settings")
    pins = decode(contents.get("catalyst.lock", "{}"), LIMIT)
    if not isinstance(pins, dict):
        raise Refused("invalid_package_pin")
    files = {k: contents.get(f"agents/{identifier(k)}/role.json") for k in pins}
    if set(contents) - {"catalyst.json", "catalyst.lock", *(f"agents/{k}/role.json" for k in pins)}:
        raise Refused("unexpected_settings_files")
    return defaults() | export_settings({**config, "lock": pins, "package_files": files})
