"""Dictation models on the two sites amemo knows, Hugging Face and GitHub: what a pasted link means, the facts before
a download, and the download itself.

  parse(text) — «author/model» or an address of huggingface.co, hf.co or github.com → Link; any other text is refused.
  look(link) — the facts (size, licence, languages, files) from the open interface of the site: a few small requests,
    nothing is written. A model dictation cannot use is refused here, and the code of the refusal names the reason.
  fetch(facts, folder, job) — the files of the facts into an empty folder: only names of FILES, exactly the size the
    site announced, each one against its checksum when the site gives one; a broken connection goes on where it stopped.

Requests go out only by https and only to HOSTS and the file hosts those send to (TAILS); a redirect elsewhere is
refused. They carry the name of the model and nothing about the person: no stored login of another program is read or
sent. Nothing that comes from a model is run: FILES are data (CTranslate2 reads model.bin as names, shapes and
numbers), and an archive gives only the files of FILES, written under these names whatever path it holds.
"""
from __future__ import annotations

import hashlib
import http.client
import json
import posixpath
import re
import threading
import time
import urllib.error
import urllib.request
import zipfile
import zlib
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

from . import __version__

NEEDED = ('model.bin', 'config.json', 'tokenizer.json')
VOCABULARY = ('vocabulary.json', 'vocabulary.txt')          # CTranslate2 takes either of them
FILES = (*NEEDED, *VOCABULARY, 'preprocessor_config.json')
ARCHIVE = 'model.zip'
HUGGING, GITHUB = 'huggingface.co', 'github.com'
HOSTS = {HUGGING, 'hf.co', GITHUB, 'api.github.com', 'objects.githubusercontent.com',
         'release-assets.githubusercontent.com'}
TAILS = ('.huggingface.co', '.hf.co')
PART = r'[A-Za-z0-9][A-Za-z0-9._-]{0,95}'
ADDRESS = re.compile(r'(?:https://)?(?:www\.)?(huggingface\.co|hf\.co|github\.com)(/[^?#]*)?(?:[?#].*)?', re.I)
# pages of Hugging Face whose first word is not an author
NOT_MODELS = {'api', 'blog', 'buckets', 'collections', 'datasets', 'docs', 'learn', 'models', 'organizations', 'papers',
              'spaces', 'tasks'}
# the marks a Whisper model converted for CTranslate2 has in its config.json
MARKS = {'alignment_heads', 'lang_ids', 'suppress_ids', 'suppress_ids_begin'}
LICENSES = {'apache-2.0': 'Apache-2.0', 'openrail': 'OpenRAIL', 'bigscience-openrail-m': 'OpenRAIL-M'}
LIST = 4 << 20                  # bytes of one answer that is not a file of the model
TAIL = 1 << 16                  # the end of an archive, where the list of its files stands
BLOCK = 1 << 18
TIMEOUT = 30                    # seconds for one read
DEADLINE = 60                   # seconds for a whole small answer
TRIES = 8                       # broken connections in a row, each without a megabyte of progress
PAUSE = 1.0
ZIPS = 3                        # archives of one release that are looked into, the biggest first


class SpeechError(Exception):
    def __init__(self, status: int, code: str, **extra):
        self.status = status
        self.code = code
        self.extra = extra
        super().__init__(code)


class Cancelled(Exception):
    """«Отменить» was pressed: not a failure."""


class Job:
    """One download: what the screen shows of it, and the wish to stop."""

    def __init__(self, model: str, label: str):
        self.model, self.label = model, label
        self.phase, self.bytes, self.total = 'checking', 0, None
        self.stop = threading.Event()

    def step(self, size: int = 0) -> None:
        if self.stop.is_set():
            raise Cancelled
        self.bytes += size

    def wait(self, seconds: float) -> None:
        if self.stop.wait(seconds):
            raise Cancelled

    def to_json(self) -> dict:
        return {k: getattr(self, k) for k in ('model', 'label', 'phase', 'bytes', 'total')}


# --- the link ---


@dataclass(frozen=True)
class Link:
    site: str
    repo: str                       # author/model, owner/project
    revision: str | None = None     # a branch, tag or commit; None: main of Hugging Face, the newest release of GitHub
    inner: str = ''                 # Hugging Face: the folder of the model; GitHub: the archive of the release

    @property
    def id(self) -> str:
        """The name of the model in amemo and of its folder: author/model, with a mark for another branch or folder and
        for GitHub, so that two models of one page do not meet in one folder."""
        if self.site == HUGGING and not self.revision and not self.inner:
            return self.repo
        key = '\n'.join((self.site, self.repo, self.revision or '', self.inner))
        return f'{self.repo}~{hashlib.sha256(key.encode()).hexdigest()[:8]}'

    @property
    def url(self) -> str:
        """The address that parse() reads back into the same link."""
        page = f'https://{self.site}/{self.repo}'
        if self.site == GITHUB:
            if not self.revision:
                return f'{page}/releases/latest' + (f'/download/{quote(self.inner)}' if self.inner else '')
            tag = quote(self.revision)
            return f'{page}/releases/' + (f'download/{tag}/{quote(self.inner)}' if self.inner else f'tag/{tag}')
        if not self.revision and not self.inner:
            return page
        branch = quote(self.revision or 'main', safe='')
        return f'{page}/tree/{branch}' + (f'/{quote(self.inner)}' if self.inner else '')

    @property
    def label(self) -> str:
        """«Whisper Medium» from Systran/faster-whisper-medium."""
        repo, inner = self.repo.split('/')[1], posixpath.basename(self.inner)
        inner = inner[:-4] if inner.lower().endswith('.zip') else inner
        name = inner if 'whisper' in inner.lower() else f'{repo} {inner}'
        words = [w for w in re.split(r'[-_\s]+', name) if w and w.lower() not in ('faster', 'ct2', 'ctranslate2')]
        return ' '.join(w.capitalize() if w.isascii() and w.islower() and not re.search(r'\d', w) else w
                        for w in words) or name


def _repo(author: str, name: str) -> str:
    repo = f'{author}/{name}'
    if (not re.fullmatch(f'{PART}/{PART}', repo) or '..' in repo or author.endswith(('.', '-'))
            or name.endswith(('.', '-', '.git'))):
        raise SpeechError(422, 'speech_model_id')
    return repo


def parse(value: object) -> Link:
    text = value.strip() if isinstance(value, str) and len(value) <= 1000 else ''
    address = ADDRESS.fullmatch(text)
    if not address:
        if '--' in text or text.count('/') != 1:
            raise SpeechError(422, 'speech_model_id')
        return Link(HUGGING, _repo(*text.split('/')))
    parts = [unquote(p) for p in (address[2] or '').split('/') if p]
    if any(piece in ('', '.', '..') or not piece.isprintable() for p in parts for piece in p.split('/')):
        raise SpeechError(422, 'speech_model_id')
    github = address[1].lower() == GITHUB
    if len(parts) < 2 or (not github and parts[0].lower() in NOT_MODELS):
        raise SpeechError(422, 'speech_model_none')
    rest = parts[2:]
    if github:
        repo = _repo(parts[0], parts[1].removesuffix('.git'))
        if rest[:2] == ['releases', 'tag'] and len(rest) > 2:
            return Link(GITHUB, repo, '/'.join(rest[2:]))
        if rest[:2] == ['releases', 'download'] and len(rest) > 3:
            return Link(GITHUB, repo, '/'.join(rest[2:-1]), rest[-1])
        if rest[:3] == ['releases', 'latest', 'download'] and len(rest) == 4:
            return Link(GITHUB, repo, None, rest[3])
        return Link(GITHUB, repo)                      # any other page of a project: its newest release
    repo = _repo(parts[0], parts[1])
    if len(rest) < 2 or rest[0] not in ('tree', 'blob', 'resolve', 'raw'):
        return Link(HUGGING, repo)
    inner = rest[2:] if rest[0] == 'tree' else rest[2:-1]      # the link of a file means its folder
    return Link(HUGGING, repo, None if rest[1] == 'main' else rest[1], '/'.join(inner))


# --- the network ---


def _allowed(url: str) -> bool:
    try:
        parts = urlsplit(url)
        host, port = (parts.hostname or '').lower(), parts.port
    except ValueError:
        return False
    return (parts.scheme == 'https' and port in (None, 443) and parts.username is None
            and (host in HOSTS or host.endswith(TAILS)))


class _Redirect(urllib.request.HTTPRedirectHandler):
    """Follows only to the hosts of the two sites; the body of a redirect is not read: it may be endless."""

    max_redirections = 5

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not _allowed(newurl):
            raise SpeechError(502, 'speech_download_failed')
        return super().redirect_request(req, fp, code, msg, headers, newurl)

    def http_error_302(self, req, fp, code, msg, headers):
        fp.read = lambda *args: b''
        return super().http_error_302(req, fp, code, msg, headers)

    http_error_301 = http_error_303 = http_error_307 = http_error_308 = http_error_302


OPENER = urllib.request.build_opener(_Redirect)


def _refusal(answer: urllib.error.HTTPError) -> SpeechError:
    said = answer.headers or {}
    waiting = said.get('Retry-After') or said.get('X-RateLimit-Remaining') == '0'
    if said.get('X-Error-Code') == 'GatedRepo' or answer.code == 451 or (answer.code == 403 and not waiting):
        return SpeechError(422, 'speech_model_closed')
    if answer.code in (401, 404, 410):          # Hugging Face answers 401 for a model that does not exist
        return SpeechError(404, 'speech_page_missing')
    return SpeechError(503, 'speech_site_failed')


def _open(url: str, start: int = 0, end: int | None = None):
    """The one door to the network. A refusal and a lost connection come out as SpeechError; 503 may pass by itself."""
    if not _allowed(url):
        raise SpeechError(502, 'speech_download_failed')
    headers = {'User-Agent': f'amemo/{__version__}'}
    if start or end is not None:
        headers['Range'] = f'bytes={start}-{"" if end is None else end - 1}'
    try:
        return OPENER.open(urllib.request.Request(url, headers=headers), timeout=TIMEOUT)
    except urllib.error.HTTPError as answer:
        with answer:
            raise _refusal(answer) from None
    except (OSError, http.client.HTTPException):
        raise SpeechError(503, 'speech_offline') from None


def _read(url: str, start: int = 0, end: int | None = None) -> bytes:
    """A small answer whole, never more than LIST; with end, exactly these bytes of a file."""
    deadline = time.monotonic() + DEADLINE
    chunks, size = [], 0
    with _open(url, start, end) as answer:
        if start and answer.status != 206:
            raise SpeechError(503, 'speech_site_failed')
        while True:
            try:
                part = answer.read1(BLOCK)
            except (OSError, http.client.HTTPException):
                raise SpeechError(503, 'speech_offline') from None
            if not part:
                break
            chunks.append(part)
            size += len(part)
            if size > LIST or time.monotonic() > deadline:
                raise SpeechError(503, 'speech_site_failed')
    if end is not None and size != end - start:
        raise SpeechError(503, 'speech_site_failed')
    return b''.join(chunks)


def _json(url: str) -> dict:
    try:
        got = json.loads(_read(url))
    except (ValueError, RecursionError):
        got = None
    if not isinstance(got, dict):
        raise SpeechError(503, 'speech_site_failed')
    return got


# --- the facts ---


@dataclass(frozen=True)
class File:
    name: str                       # a name of FILES, or ARCHIVE
    url: str
    size: int
    digest: str | None = None       # «sha256:…», or «git:…», the name git gives to a small file


@dataclass(frozen=True)
class Facts:
    link: Link
    files: tuple[File, ...]
    license: str | None = None
    languages: tuple[str, ...] = ()
    members: tuple[tuple[str, str, int], ...] = ()      # of an archive: a name of FILES, its path inside, its size

    @property
    def size(self) -> int:
        """Bytes to download."""
        return sum(f.size for f in self.files)

    @property
    def weight(self) -> int:
        """Bytes of the model on the disk."""
        return sum(size for _, _, size in self.members) or self.size

    @property
    def room(self) -> int:
        """Free bytes the download asks for: an archive and its files lie side by side for a while."""
        return (self.size + (self.weight if self.members else 0)) * 11 // 10

    @property
    def russian(self) -> bool:
        return any(re.split('[-_]', code)[0] in ('ru', 'rus', 'russian') for code in self.languages)


def _reason(names, whisper: bool) -> str:
    """Why a page without model.bin does not fit."""
    names = [n.lower() for n in names]
    if whisper and any('ggml' in n or n.endswith('.gguf') for n in names):
        return 'speech_model_ggml'
    if whisper and any(n.endswith(('.safetensors', '.pt', '.pth')) or 'pytorch_model' in n for n in names):
        return 'speech_model_original'
    return 'speech_model_none'


def _choose(paths, inner: str, whisper: bool) -> dict[str, str]:
    """The files of the model among all the paths of a page: name → path. The folder is the one of the link, else the
    root, else the only one with a model."""
    folder = inner
    if not inner:
        folders = {posixpath.dirname(p) for p in paths if posixpath.basename(p) == 'model.bin'}
        if len(folders) > 1 and '' not in folders:
            raise SpeechError(422, 'speech_model_many')
        folder = '' if '' in folders or not folders else folders.pop()
    here = {posixpath.basename(p): p for p in paths if posixpath.dirname(p) == folder}
    if 'model.bin' not in here:
        raise SpeechError(422, _reason(here if inner else [posixpath.basename(p) for p in paths], whisper))
    missing = [name for name in NEEDED if name not in here]
    if not missing and not any(name in here for name in VOCABULARY):
        missing = [VOCABULARY[1]]
    if missing:
        raise SpeechError(422, 'speech_model_file', file=missing[0])
    return {name: here[name] for name in FILES if name in here}


def _judge(config: bytes, languages: tuple[str, ...], *names: str) -> None:
    """The right files do not yet make a speech model: CTranslate2 also translates texts, and some know only English."""
    try:
        got = json.loads(config)
    except (ValueError, RecursionError):
        got = None
    if not isinstance(got, dict) or not (got.get('model_type') == 'whisper' or got.keys() & MARKS):
        raise SpeechError(422, 'speech_model_none')
    if (languages and all(code in ('en', 'eng', 'english') for code in languages)) \
            or any(re.search(r'\.en(?![a-z])', name.lower()) for name in names):
        raise SpeechError(422, 'speech_model_english')


def _words(value: object) -> tuple[str, ...]:
    values = value if isinstance(value, list) else [value]
    return tuple(v.strip().lower()[:40] for v in values if isinstance(v, str) and v.strip())[:200]


def _hugging_license(card: dict) -> str | None:
    """As people write it: «MIT»; None — the author named none that has a name."""
    code = next(iter(_words(card.get('license'))), None)
    if code in ('other', 'unknown'):
        named = card.get('license_name')
        return named.strip()[:60] or None if isinstance(named, str) else None
    return LICENSES.get(code, code.upper()) if code else None


def _look_hugging(link: Link) -> Facts:
    def ask(repo: str) -> dict:
        tail = f'/revision/{quote(link.revision, safe="")}' if link.revision else ''
        return _json(f'https://{HUGGING}/api/models/{repo}{tail}?blobs=true')

    info = ask(link.repo)
    repo = info.get('id')
    if not isinstance(repo, str) or not re.fullmatch(f'{PART}/{PART}', repo):
        raise SpeechError(503, 'speech_site_failed')
    if repo != link.repo:                       # renamed, or typed in other letters: asked again under the true name
        info = ask(repo)
        if repo.lower() == link.repo.lower():
            link = Link(link.site, repo, link.revision, link.inner)
    if info.get('gated') or info.get('private') or info.get('disabled'):
        raise SpeechError(422, 'speech_model_closed')
    sha, rows = info.get('sha'), info.get('siblings')
    if not isinstance(sha, str) or not re.fullmatch('[0-9a-f]{40}', sha) or not isinstance(rows, list):
        raise SpeechError(503, 'speech_site_failed')
    found = {row['rfilename']: row for row in rows if isinstance(row, dict) and isinstance(row.get('rfilename'), str)}
    card = info.get('cardData') if isinstance(info.get('cardData'), dict) else {}
    chosen = _choose(found, link.inner, 'whisper' in f'{repo} {info.get("tags")}'.lower())

    def file(name: str, path: str) -> File:
        row = found[path]
        lfs, blob = row.get('lfs'), row.get('blobId')
        size = row.get('size')
        if not isinstance(size, int) or size < 0:
            raise SpeechError(503, 'speech_site_failed')
        digest = f'sha256:{lfs.get("sha256")}' if isinstance(lfs, dict) else f'git:{blob}'
        return File(name, f'https://{HUGGING}/{repo}/resolve/{sha}/{quote(path)}', size, _digest(digest))

    files = tuple(file(name, path) for name, path in chosen.items())
    inner = posixpath.dirname(chosen['model.bin'])
    languages = _words(card.get('language'))
    config = next(f for f in files if f.name == 'config.json')
    _judge(_read(config.url) if config.size <= LIST else b'', languages, repo.split('/')[1], posixpath.basename(inner))
    return Facts(Link(link.site, link.repo, link.revision, inner), files, _hugging_license(card), languages)


def _digest(value: object) -> str | None:
    fits = isinstance(value, str) and re.fullmatch('sha256:[0-9a-f]{64}|git:[0-9a-f]{40}', value)
    return value if fits else None


class _Far:
    """An archive on the site, read by pieces: the list of its files stands at the end, so they are known before the
    download. Only what zipfile asks of a file."""

    def __init__(self, url: str, size: int):
        self.url, self.size, self.at = url, size, 0
        self.start = max(0, size - TAIL)
        self.piece = _read(url, self.start, size)

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.at

    def seek(self, offset: int, whence: int = 0) -> int:
        self.at = max(0, offset + (0, self.at, self.size)[whence])
        return self.at

    def read(self, size: int = -1) -> bytes:
        end = self.size if size is None or size < 0 else min(self.size, self.at + size)
        if end <= self.at:
            return b''
        if self.at < self.start or end > self.start + len(self.piece):
            if end - self.at > LIST:
                raise zipfile.BadZipFile('the list of files is too long')
            self.piece = _read(self.url, self.at, min(self.size, max(end, self.at + TAIL)))
            self.start = self.at
        part = self.piece[self.at - self.start:end - self.start]
        self.at = end
        return part


def _look_inside(link: Link, asset: dict, whisper: bool, license: str | None) -> Facts:
    url, size = asset['browser_download_url'], asset['size']
    try:
        with zipfile.ZipFile(_Far(url, size)) as archive:
            members = {m.filename.replace('\\', '/'): m for m in archive.infolist()
                       if m.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED) and not m.flag_bits & 1}
            chosen = _choose(members, '', whisper)
            config = members[chosen['config.json']]
            _judge(archive.read(config) if config.file_size <= LIST else b'', (), asset['name'],
                   posixpath.basename(posixpath.dirname(chosen['model.bin'])))
    except (zipfile.BadZipFile, zlib.error, EOFError, ValueError, RuntimeError):
        raise SpeechError(422, 'speech_model_none') from None
    return Facts(link, (File(ARCHIVE, url, size, _digest(asset.get('digest'))),), license, (),
                 tuple((name, members[path].filename, members[path].file_size) for name, path in chosen.items()))


def _look_github(link: Link) -> Facts:
    base = f'https://api.github.com/repos/{link.repo}'
    about = _json(base)
    try:
        release = _json(f'{base}/releases/' + (f'tags/{quote(link.revision, safe="")}' if link.revision else 'latest'))
    except SpeechError as exc:
        if exc.status == 404 and not link.revision:             # the project is there, it has published nothing
            raise SpeechError(422, 'speech_model_none') from None
        raise
    name, tag, rows = about.get('full_name'), release.get('tag_name'), release.get('assets')
    if not isinstance(tag, str) or not tag or not isinstance(rows, list):
        raise SpeechError(503, 'speech_site_failed')
    repo = name if isinstance(name, str) and name.lower() == link.repo.lower() else link.repo
    assets = [a for a in rows if isinstance(a, dict) and a.get('state') == 'uploaded' and isinstance(a.get('name'), str)
              and isinstance(a.get('size'), int) and a['size'] > 0 and isinstance(a.get('browser_download_url'), str)
              and (not link.inner or a['name'] == link.inner)]
    if link.inner and not assets:
        raise SpeechError(404, 'speech_page_missing')
    whisper = 'whisper' in f'{repo} {about.get("description")} {about.get("topics")} {link.inner}'.lower()
    given = about.get('license')
    code = given.get('spdx_id') if isinstance(given, dict) else None
    license = code if isinstance(code, str) and code != 'NOASSERTION' else None
    reason = SpeechError(422, _reason([a['name'] for a in assets], whisper))
    zips = sorted((a for a in assets if a['name'].lower().endswith('.zip')), key=lambda a: -a['size'])
    for asset in zips[:ZIPS]:
        try:
            return _look_inside(Link(GITHUB, repo, tag, asset['name']), asset, whisper, license)
        except SpeechError as exc:
            if exc.status != 422:
                raise
            if reason.code == 'speech_model_none':
                reason = exc
    raise reason


def look(link: Link) -> Facts:
    return _look_github(link) if link.site == GITHUB else _look_hugging(link)


# --- the download ---


def _sum(file: File):
    if (file.digest or '').startswith('git:'):
        return hashlib.sha1(b'blob %d\0' % file.size, usedforsecurity=False)
    return hashlib.sha256()


def _save(file: File, target: Path, job: Job) -> None:
    damaged = SpeechError(502, 'speech_download_damaged')
    have, misses, total = 0, 0, _sum(file)
    with open(target, 'wb') as out:
        while have < file.size:
            before, lost = have, SpeechError(503, 'speech_offline')
            try:
                answer = _open(file.url, have)
            except SpeechError as exc:
                if exc.status != 503:
                    raise
                lost = exc
            else:
                with answer:
                    if have and answer.status != 206:           # the site sends the whole file again
                        job.step(-have)
                        have, before, total = 0, 0, _sum(file)
                        out.seek(0)
                        out.truncate()
                    while True:
                        try:
                            part = answer.read1(BLOCK)
                        except (OSError, http.client.HTTPException):
                            part = b''
                        if not part:
                            break
                        have += len(part)
                        if have > file.size:
                            raise damaged
                        total.update(part)
                        out.write(part)
                        job.step(len(part))
            if have < file.size:
                misses = 0 if have - before > 1 << 20 else misses + 1
                if misses > TRIES:
                    raise lost
                job.wait(PAUSE * min(30, 2 ** misses))
    if file.digest and total.hexdigest() != file.digest.partition(':')[2]:
        raise damaged


def _unpack(archive: Path, members: tuple[tuple[str, str, int], ...], folder: Path, job: Job) -> None:
    damaged = SpeechError(502, 'speech_download_damaged')
    try:
        with zipfile.ZipFile(archive) as packed:
            for name, path, size in members:
                left = size
                with packed.open(path) as source, open(folder / name, 'wb') as out:
                    while part := source.read(BLOCK):
                        job.step()
                        left -= len(part)
                        if left < 0:
                            raise damaged
                        out.write(part)
                if left:
                    raise damaged
    except (zipfile.BadZipFile, zlib.error, EOFError, LookupError, ValueError, RuntimeError):
        raise damaged from None


def fetch(facts: Facts, folder: Path, job: Job) -> None:
    job.phase, job.total = 'downloading', facts.size
    for file in facts.files:
        _save(file, folder / file.name, job)
    if facts.members:
        job.phase = 'unpacking'
        _unpack(folder / ARCHIVE, facts.members, folder, job)
        (folder / ARCHIVE).unlink()
