"""Write only validated data into an owner-specific bare Git object store (loose objects, no git program)."""

import hashlib
import time
from pathlib import Path

from ... import gitobjects
from ...dispatch import Refused
from .portable import LIMIT, SHA, documents, load_documents

AUTHOR = {"name": "amemo", "email": "team@amemo.invalid"}


def repository(root, owner):
    return Path(root) / "catalyst-team" / hashlib.sha256(owner.encode()).hexdigest() / "settings.git"


def save(repo, config, parent, summary):
    contents = documents(config)
    try:
        repo.mkdir(mode=0o700, parents=True, exist_ok=True)
        gitobjects.init(repo, "team")
        tree = {}

        def write_tree(entries):
            return gitobjects.tree(
                repo,
                [
                    (gitobjects.TREE, name, write_tree(value)) if isinstance(value, dict) else (gitobjects.FILE, name, value)
                    for name, value in entries.items()
                ],
            )

        for name, value in contents.items():
            sha = gitobjects.blob(repo, value.encode())
            directory = tree
            *parts, filename = name.split("/")
            for part in parts:
                directory = directory.setdefault(part, {})
            directory[filename] = sha
        root = write_tree(tree)
        commit = gitobjects.commit(repo, root, [parent] if parent else [], summary, when=time.time(), **AUTHOR)
        # The DB selects the active snapshot transactionally. A failed DB commit leaves
        # at most an unselected snapshot. No accepted commit can be garbage-collected.
        gitobjects.update_ref(repo, "refs/heads/snapshots/" + commit, commit)
        gitobjects.symbolic_ref(repo, "HEAD", "refs/heads/snapshots/" + commit)
    except OSError as exc:
        raise Refused("settings_history_unavailable", 409) from exc
    return commit


def dates(repo, shas):
    """Commit times (Unix seconds) of known commits; none for a commit that cannot be read."""
    out = {}
    for sha in shas:
        if isinstance(sha, str) and SHA.fullmatch(sha):
            try:
                out[sha] = gitobjects.commit_time(repo, sha)
            except OSError:
                continue
    return out


def read(repo, sha):
    if not isinstance(sha, str) or not SHA.fullmatch(sha):
        raise Refused("invalid_commit")
    try:
        tree = gitobjects.commit_fields(repo, sha).get("tree", "")
        listing = gitobjects.files(repo, tree)
        files = {}
        total = 0
        for name, (mode, oid) in sorted(listing.items()):
            if mode != gitobjects.FILE or len(files) >= 66:
                raise Refused("invalid_git_file")
            kind, data = gitobjects.read(repo, oid)
            if kind != "blob" or len(data) > LIMIT:
                raise Refused("invalid_git_file")
            total += len(data)
            if total > 3 * LIMIT:
                raise Refused("invalid_git_file")
            files[name] = data.decode("utf-8")
    except Refused:
        raise
    except (OSError, ValueError) as exc:
        raise Refused("settings_history_unavailable", 409) from exc
    return load_documents(files)
