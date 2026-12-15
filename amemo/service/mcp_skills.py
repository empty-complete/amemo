"""Тонкий плагин (спецификация 2026-12-15, изменение вечера, п. 3): навыки и команды amemo отдаёт сервер MCP, а не
плагин. Тогда плагин — адрес службы и неизменяемая обвязка, и устаревший плагин работает с новым amemo.

- Навыки ядра (amemo/packs/core/skills/ИМЯ/SKILL.md) — по расширению MCP Skills (io.modelcontextprotocol/skills,
  SEP-2640, https://modelcontextprotocol.io/extensions/skills/overview): ресурсы skill://ИМЯ/SKILL.md (text/markdown)
  и методы skills/list, skills/get. Claude Code загружает такие навыки с v2.1.331; на входе Team и Enterprise они
  выключены, пока их не включит организация (disableDirectMcpSkills), — инструменты и указания сервера работают и без
  них. Клиент без расширения видит skill:// как обычные ресурсы.
- Команды (amemo/agents/plugin/commands/ИМЯ.md) — подсказки MCP (prompts): в Claude Code это
  `/plugin_amemo_amemo:ИМЯ (MCP)`. $ARGUMENTS в тексте заменяется аргументом arguments.

Помощников (agents/*.md) сервер MCP отдать не может: они остаются в плагине.
"""
from __future__ import annotations

import functools
import hashlib
from importlib import resources
from typing import Any

import yaml
from mcp.server.extension import Extension, MethodBinding, ResourceBinding
from mcp.server.mcpserver.resources import TextResource
from mcp.shared.exceptions import MCPError
from mcp_types import RequestParams

from ..agents.platforms import SKILLS

IDENTIFIER = "io.modelcontextprotocol/skills"
SCHEME = "skill://"
MIME = "text/markdown"
TTL_MS = 300_000
INVALID_PARAMS = -32602


def skill_uri(name: str) -> str:
    return f"{SCHEME}{name}/SKILL.md"


def _front(text: str) -> dict:
    """Шапка YAML между первыми строками «---»; без шапки — пустой словарь."""
    if not text.startswith("---\n"):
        return {}
    head, sep, _ = text[4:].partition("\n---")
    if not sep:
        return {}
    data = yaml.safe_load(head)
    return data if isinstance(data, dict) else {}


@functools.cache
def skill_texts() -> dict[str, str]:
    """Имя навыка → текст SKILL.md из пакета."""
    root = resources.files("amemo") / "packs" / "core" / "skills"
    return {name: (root / name / "SKILL.md").read_text(encoding="utf-8") for name in SKILLS}


def entry(name: str) -> dict:
    """Запись навыка для skills/list и skills/get."""
    text = skill_texts()[name]
    data = text.encode("utf-8")
    uri = skill_uri(name)
    return {"uri": uri, "frontmatter": _front(text),
            "resources": [{"uri": uri, "digest": "sha256:" + hashlib.sha256(data).hexdigest(), "size": len(data)}]}


class GetParams(RequestParams):
    uri: str


class ListParams(RequestParams):
    cursor: str | None = None


class Skills(Extension):
    identifier = IDENTIFIER

    def resources(self):
        return [ResourceBinding(resource=TextResource(uri=skill_uri(name), name=name, mime_type=MIME,
                                                      description=entry(name)["frontmatter"].get("description"),
                                                      text=text))
                for name, text in skill_texts().items()]

    def methods(self):
        return [MethodBinding("skills/list", ListParams, _list), MethodBinding("skills/get", GetParams, _get)]


async def _list(ctx: Any, params: ListParams) -> dict:
    return {"resultType": "complete", "skills": [entry(name) for name in skill_texts()], "ttlMs": TTL_MS,
            "cacheScope": "public"}


async def _get(ctx: Any, params: GetParams) -> dict:
    for name in skill_texts():
        if params.uri == skill_uri(name):
            return {"resultType": "complete", "skill": entry(name), "ttlMs": TTL_MS, "cacheScope": "public"}
    raise MCPError(code=INVALID_PARAMS, message=f"no skill at {params.uri}")


# --- команды как подсказки MCP ---

@functools.cache
def command_texts() -> dict[str, str]:
    """Имя команды → текст commands/ИМЯ.md (amemo/agents/plugin/commands)."""
    root = resources.files("amemo") / "agents" / "plugin" / "commands"
    return {item.name[:-3]: item.read_text(encoding="utf-8")
            for item in sorted(root.iterdir(), key=lambda entry: entry.name) if item.name.endswith(".md")}


def command_body(name: str, arguments: str = "") -> str:
    """Текст команды без шапки; $ARGUMENTS — аргумент (пусто — «(none)»)."""
    text = command_texts()[name]
    if text.startswith("---\n"):
        _, sep, rest = text[4:].partition("\n---\n")
        if sep:
            text = rest.lstrip("\n")
    return text.replace("$ARGUMENTS", arguments.strip() or "(none)")


def command_description(name: str) -> str:
    return str(_front(command_texts()[name]).get("description") or name)


def add_prompts(server) -> None:
    """Команды плагина — подсказки сервера: имя команды, описание из шапки, один необязательный аргумент."""
    for name in command_texts():
        server.prompt(name=name, description=command_description(name))(_prompt(name))


def _prompt(name: str):
    def prompt(arguments: str = "") -> str:
        """arguments — то, что человек написал после команды."""
        return command_body(name, arguments)

    return prompt
