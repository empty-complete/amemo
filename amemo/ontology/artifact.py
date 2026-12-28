"""Verify original bytes before resolving any crystal's definitions."""

import base64
import functools
import http.client
import ipaddress
import os
import re
import socket
import ssl
import stat
from contextlib import ExitStack, closing
from pathlib import Path
from urllib.parse import quote

from .. import packs
from ..model_v1 import Concept, Template
from .lock import ARTIFACT_LIMIT, LOCK_LIMIT, REPOSITORY, check_path, decode, digest, encode, make_lock, parse_lock


@functools.lru_cache(maxsize=1)
def core():
    return packs.load_pack(packs.CORE_PACK)


def schema_core():
    """The core version a schema names. A core that kept its codes is named by the release it repeats
    (packs.SAME_CODES): its codes are the same, and an amemo of that release opens the schema."""
    version = core().version
    return packs.SAME_CODES.get(("core", version), (version,))[0]


BUILTIN_KINDS = {
    "research": ("hypothesis", "experiment", "tests_hypothesis"),
    "project": ("milestone", "deliverable", "contributes_to"),
}
BUILTIN_WORDS = {
    "hypothesis": {
        "label": {"ru": "Гипотеза", "en": "Hypothesis"},
        "definition": {"ru": "Предположение, которое проверяют опытом.", "en": "A claim to be tested."},
    },
    "experiment": {
        "label": {"ru": "Опыт", "en": "Experiment"},
        "definition": {"ru": "Проверка гипотезы и её итог.", "en": "A test of a hypothesis and its result."},
    },
    "tests_hypothesis": {
        "label": {"ru": "проверяет", "en": "tests"},
        "inverse_label": {"ru": "проверена в", "en": "tested by"},
        "definition": {"ru": "Опыт проверяет гипотезу.", "en": "An experiment tests a hypothesis."},
    },
    "milestone": {
        "label": {"ru": "Веха", "en": "Milestone"},
        "definition": {"ru": "Точка проекта с датой и целью.", "en": "A dated goal of a project."},
    },
    "deliverable": {
        "label": {"ru": "Результат", "en": "Deliverable"},
        "definition": {"ru": "То, что проект выдаёт.", "en": "Something a project delivers."},
    },
    "contributes_to": {
        "label": {"ru": "ведёт к", "en": "contributes to"},
        "inverse_label": {"ru": "получает от", "en": "fed by"},
        "definition": {"ru": "Результат ведёт к вехе.", "en": "A deliverable leads to a milestone."},
    },
}

# Two kinds every base has out of the box. They stand in the schema of a crystal as its own definitions, as the kinds
# above do, so a core without them (0.1.0a19) reads such a schema. A later core may not take these two codes:
# verify() would refuse every crystal that defines them.
BOX_KINDS = (
    {
        "scheme": "kind",
        "code": "object",
        "family": "object",
        "label": {"ru": "объект", "en": "object"},
        "definition": {
            "ru": "Вещь или понятие, для которых нет другого вида.",
            "en": "A thing or a notion that has no other kind.",
        },
    },
    {
        "scheme": "kind",
        "code": "formula",
        "family": "work",
        "label": {"ru": "формула", "en": "formula"},
        "definition": {"ru": "Формула и то, что значат её буквы.", "en": "A formula and what its letters mean."},
    },
)


def shipped_kind(concept):
    """The definition came with amemo beside the core: «Объект», «Формула» or a kind of a built-in schema."""
    code = concept["code"]
    ours = {"scheme": "kind", "code": code, "family": "work", **BUILTIN_WORDS.get(code, {})}
    return concept in BOX_KINDS or (code in BUILTIN_WORDS and concept == ours)


def builtin(name):
    if name not in ("core", "research", "project"):
        raise ValueError("unknown builtin ontology")
    concepts, templates = [], []
    if name != "core":
        target, source, rel = BUILTIN_KINDS[name]
        for kind in (source, target):
            concepts.append({"scheme": "kind", "code": kind, "family": "work", **BUILTIN_WORDS[kind]})
        concepts.append({"scheme": "rel", "code": rel, "pairs": ["atom>atom"], **BUILTIN_WORDS[rel]})
        # The link is recommended, not the only one: the record keeps «О чём», [[links]] and see_also
        templates.append(
            {
                "code": source,
                "target": "atom",
                "version": "1.0.0",
                "applies_to": source,
                "links": {"required": [{"rel": rel, "to_kinds": [target], "severity": "warning"}]},
            }
        )
    doc = {
        "format": "amemo.ontology/1",
        "id": name,
        "version": schema_core(),
        "core": schema_core(),
        "concepts": concepts,
        "templates": templates,
    }
    raw = encode(doc)
    return make_lock(doc, raw, {"kind": "builtin"}), raw


def local_blob(root, path):
    parts = check_path(path)
    if os.open not in os.supports_dir_fd or not hasattr(os, "O_NOFOLLOW"):
        raise ValueError("upload the selected artifact on this platform")
    directory = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    with ExitStack() as stack:
        fd = os.open(root, directory)
        stack.callback(os.close, fd)
        for part in parts[:-1]:
            fd = os.open(part, directory, dir_fd=fd)
            stack.callback(os.close, fd)
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_size > ARTIFACT_LIMIT:
                raise ValueError("invalid artifact file")
            return stream.read(ARTIFACT_LIMIT + 1)


def _github(path, accept="application/vnd.github+json"):
    try:
        return _github_call(path, accept)
    except OSError as exc:
        # DNS, connect, timeout or TLS: the network, not the path to the schema
        raise ValueError("GitHub could not be reached, check the network") from exc


def _github_call(path, accept):
    host = "api.github.com"
    addresses = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    if not addresses or any(not ipaddress.ip_address(row[4][0]).is_global for row in addresses):
        raise ValueError("Git host resolved to a restricted address")
    family, kind, proto, _, addr = addresses[0]
    with closing(socket.socket(family, kind, proto)) as sock:
        sock.settimeout(10)
        sock.connect(addr)
        with ssl.create_default_context().wrap_socket(sock, server_hostname=host) as tls:
            with closing(http.client.HTTPSConnection(host, timeout=10)) as client:
                client.sock = tls
                client.request("GET", path, headers={"User-Agent": "amemo", "Accept": accept})
                response = client.getresponse()
                if response.status != 200:
                    raise ValueError("Git object unavailable")
                if accept == SHA_ONLY:
                    return response.read(41).decode("ascii", "replace").strip()
                return decode(response.read(2 * ARTIFACT_LIMIT + 1), 2 * ARTIFACT_LIMIT)


SHA_ONLY = "application/vnd.github.sha"
FORBIDDEN = re.compile(r"[\x00-\x20\x7f~^:?*\[\\]|\.\.|@\{|//")


def valid_ref(ref):
    """What `git check-ref-format --branch` accepts; the name is only used quoted in an HTTPS path."""
    return (
        isinstance(ref, str)
        and 0 < len(ref) <= 200
        and ref != "@"
        and not FORBIDDEN.search(ref)
        and not ref.startswith(("-", "/"))
        and not ref.endswith(("/", "."))
        and not any(part.startswith(".") or part.endswith(".lock") for part in ref.split("/"))
    )


def resolve_ref(url, ref):
    """A branch, tag or commit to the exact commit it names now; only the commit is stored."""
    repo = isinstance(url, str) and REPOSITORY.fullmatch(url)
    if not repo or repo[2] in {".", ".."}:
        raise ValueError("unsupported Git repository")
    if not valid_ref(ref):
        raise ValueError("invalid Git branch or tag")
    owner, name = repo.groups()
    commit = _github(f"/repos/{owner}/{name.removesuffix('.git')}/commits/{quote(ref, safe='')}", SHA_ONLY)
    if not re.fullmatch("[0-9a-f]{40}", commit):
        raise ValueError("Git ref did not resolve to a commit")
    return commit


def git_blob(source):
    owner, repo = REPOSITORY.fullmatch(source["url"]).groups()
    base = f"/repos/{owner}/{repo.removesuffix('.git')}/git"
    commit = _github(f"{base}/commits/{source['commit']}")
    if commit.get("sha") != source["commit"]:
        raise ValueError("wrong commit")
    tree = commit["tree"]["sha"]
    parts = check_path(source["path"])
    for i, part in enumerate(parts):
        if not isinstance(tree, str) or not re.fullmatch("[0-9a-f]{40}", tree):
            raise ValueError("invalid tree")
        listing = _github(f"{base}/trees/{tree}")
        if listing.get("truncated") or listing.get("sha") != tree:
            raise ValueError("incomplete Git tree")
        entry = next((e for e in listing["tree"] if e["path"] == part), {})
        if i < len(parts) - 1 and entry.get("mode") == "040000":
            tree = entry["sha"]
            continue
        if i != len(parts) - 1 or entry.get("mode") not in ("100644", "100755") or entry["size"] > ARTIFACT_LIMIT:
            raise ValueError("a regular Git blob is required")
        blob_id = entry["sha"]
        if not re.fullmatch("[0-9a-f]{40}", blob_id):
            raise ValueError("invalid blob")
        blob = _github(f"{base}/blobs/{blob_id}")
        if blob.get("sha") != blob_id or blob.get("encoding") != "base64":
            raise ValueError("invalid Git blob")
        return base64.b64decode(blob["content"].replace("\n", ""), validate=True)
    raise ValueError("missing Git blob")


def older_core(version):
    """The schema was written for an earlier core: a later core keeps all of it (as bundle._older_core), so a crystal
    of an earlier release opens, goes back and moves between devices. A schema of a later core stops here."""
    from packaging.version import InvalidVersion, Version

    try:
        return isinstance(version, str) and Version(version) < Version(core().version)
    except InvalidVersion:
        return False


def later_core(version):
    """The schema was written for a later core: this amemo cannot read it before an update."""
    from packaging.version import InvalidVersion, Version

    try:
        return isinstance(version, str) and Version(version) > Version(core().version)
    except InvalidVersion:
        return False


def ours(lock, raw):
    """The bytes are the built-in schema of this release that the lock names."""
    pin = parse_lock(encode(lock) if isinstance(lock, dict) else lock)
    if pin["source"]["kind"] != "builtin":
        return False
    try:
        return builtin(pin["id"])[1] == raw
    except ValueError:
        return False


def foreign(lock, raw):
    """A schema that calls itself built-in with other bytes than ours (another release, a hand edit) is an ordinary
    foreign schema with the usual preview: its lock names a local file and never our built-in source."""
    pin = parse_lock(encode(lock) if isinstance(lock, dict) else lock)
    if pin["source"]["kind"] != "builtin" or ours(lock, raw):
        return decode(encode(lock), LOCK_LIMIT) if isinstance(lock, dict) else decode(lock, LOCK_LIMIT)
    return make_lock(decode(raw, ARTIFACT_LIMIT), raw, {"kind": "local", "path": "ontology.json"})


def verify(lock, raw):
    pin = parse_lock(lock)
    if not isinstance(raw, bytes) or len(raw) > ARTIFACT_LIMIT or digest(raw) != pin["sha256"]:
        raise ValueError("ontology digest mismatch")
    doc = decode(raw, ARTIFACT_LIMIT)
    if (
        not isinstance(doc, dict)
        or set(doc) != {"format", "id", "version", "core", "concepts", "templates"}
        or doc["format"] != "amemo.ontology/1"
        or any(doc[k] != pin[k] for k in ("id", "version", "core"))
        or (doc["core"] != core().version and not older_core(doc["core"]))
    ):
        raise ValueError("incompatible ontology")
    # built-in bytes of another release are checked below like any foreign schema (foreign() renames their source)
    if not all(isinstance(doc[k], list) and len(doc[k]) <= 4096 for k in ("concepts", "templates")):
        raise ValueError("invalid definitions")
    concepts = [Concept.model_validate_json(encode(c), strict=True) for c in doc["concepts"]]
    templates = [Template.model_validate_json(encode(t), strict=True) for t in doc["templates"]]
    known = {(c.scheme, c.code) for c in core().concepts}
    broader = {}
    for c in concepts:
        key = (c.scheme, c.code)
        if c.family is not None and c.scheme != "kind":
            raise ValueError("only a kind can define a family")
        if c.scheme == "rel" and any(pair != "atom>atom" for pair in c.pairs or []):
            raise ValueError("invalid relation endpoints")
        if c.code.startswith("@snapshot/") or key in known or c.scheme in packs.SERVICE.values():
            raise ValueError("duplicate or reserved definition")
        known.add(key)
        if c.broader:
            broader[key] = (c.scheme, c.broader)
    for key in broader:
        seen = set()
        while key in broader:
            if key in seen:
                raise ValueError("cycle in broader")
            seen.add(key)
            key = broader[key]
    file = Path("ontology.json")
    pack = packs.Pack(
        doc["id"],
        doc["version"],
        file.parent,
        concepts,
        templates,
        pin["sha256"],
        {t.code: file for t in templates},
        {},
    )
    packs._check_broader([core(), pack])
    packs._check_templates([core(), pack])
    return doc


def load(lock, *, cached=None, upload=None, directory=None, fetch_git=False):
    pin = parse_lock(lock)
    raw = upload if upload is not None else (cached(pin["sha256"]) if cached else None)
    if raw is None:
        source = pin["source"]
        if source["kind"] == "builtin":
            raw = builtin(pin["id"])[1]
        elif source["kind"] == "local" and directory is not None:
            raw = local_blob(directory, source["path"])
        elif source["kind"] == "git" and fetch_git:
            raw = git_blob(source)
        else:
            raise ValueError("the verified artifact is required")
    return verify(lock, raw), raw
