"""Portable work styles affect wording and initiative only."""

from ..dispatch import Refused

FIELDS = {
    "initiative": ("low", "medium", "high"),
    "tone": ("friendly", "curious", "reflective", "precise", "practical"),
    "detail": ("brief", "balanced", "detailed"),
    "focus": ("assistance", "questions", "alternatives", "sources", "structure"),
}
_PRESETS = {
    "companion": ("low", "friendly", "brief", "assistance"),
    "explorer": ("high", "curious", "balanced", "questions"),
    "philosopher": ("medium", "reflective", "detailed", "alternatives"),
    "scholar": ("low", "precise", "detailed", "sources"),
    "curator": ("medium", "practical", "balanced", "structure"),
}


def presets():
    return {
        key: {"id": key, "builtin": True, **dict(zip(FIELDS, values, strict=True))} for key, values in _PRESETS.items()
    }


def customize(base, patch, new_id):
    if not isinstance(patch, dict) or any(k not in FIELDS or v not in FIELDS[k] for k, v in patch.items()):
        raise Refused("unknown_style_field")
    if base["builtin"] and new_id in _PRESETS:
        raise Refused("immutable_preset")
    return {**base, **patch, "id": new_id if base["builtin"] else base["id"], "builtin": False}


def chosen(config):
    return (presets() | config.get("styles", {}))[config.get("style", "companion")]


def prompt(config):
    style = chosen(config)
    language = {"en": "English", "ru": "Russian", "system": "the language of the current interface"}[
        config.get("language", "system")
    ]
    return (
        f"Use a {style['tone']} tone and {style['detail']} detail. Focus on {style['focus']} "
        f"with {style['initiative']} initiative. Reply in {language}."
    )
