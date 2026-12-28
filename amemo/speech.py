"""User-selected local Whisper models and in-memory transcription of short mono PCM recordings.

Models lie in AMEMO_STATE/speech/models/<author>/<model>; the mark .ready says that a model came whole and started once.
A download is gathered in speech/part and moved there in one step, so a cancelled or failed one leaves nothing behind.
Links, facts and the download itself are in speech_models.
"""
from __future__ import annotations

import errno
import io
import json
import logging
import re
import shutil
import sys
import tempfile
import threading
import wave
from collections.abc import Callable
from importlib.util import find_spec
from pathlib import Path

from . import speech_models
from .agents.install import write_atomic
from .portable import shared
from .speech_models import Cancelled, Facts, Job, SpeechError

RATE = 16000
MAX_SECONDS = 180
MAX_BYTES = MAX_SECONDS * RATE * 2 + 4096
WAIT = 120              # seconds the last recognition waits for its turn
# what amemo offers: the model, its name on the screen, the size of its files in megabytes
CATALOG = (
    ('Systran/faster-whisper-base', 'fast', 148),
    ('Systran/faster-whisper-small', 'normal', 486),
    ('dropbox-dash/faster-whisper-large-v3-turbo', 'exact', 1620),
)
# the page moved: the old name in a link means the new one, and a model downloaded under the old name is the same model
RENAMED = {'mobiuslabsgmbh/faster-whisper-large-v3-turbo': 'dropbox-dash/faster-whisper-large-v3-turbo'}
MODEL_ID = re.compile(f'{speech_models.PART}/{speech_models.PART}(~[0-9a-f]{{8}})?')
WORK = 10 ** 9          # memory beside the model itself: Small, 486 MB, takes 1477 MB (faster-whisper README, int8)
log = logging.getLogger('amemo.speech')


def model_id(value: object) -> str:
    if not isinstance(value, str) or not MODEL_ID.fullmatch(value):
        raise SpeechError(422, 'speech_model_id')
    return value


def _link(value: object) -> speech_models.Link:
    link = speech_models.parse(value)
    new = RENAMED.get(link.id.lower())
    return speech_models.Link(speech_models.HUGGING, new) if new else link


def free_memory() -> int | None:
    """Bytes of memory a program may still take; None where this computer does not say."""
    try:
        if sys.platform != 'win32':
            free = re.search(r'^MemAvailable:\s+(\d+) kB', Path('/proc/meminfo').read_text('ascii'), re.M)
            return int(free[1]) * 1024 if free else None
        import ctypes

        class Status(ctypes.Structure):
            _fields_ = [('size', ctypes.c_ulong), ('load', ctypes.c_ulong),
                        *((name, ctypes.c_ulonglong) for name in ('total', 'free', 'page_total', 'page_free',
                                                                  'virtual_total', 'virtual_free', 'extended'))]

        status = Status(size=ctypes.sizeof(Status))
        return status.free if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)) else None
    except (OSError, ValueError, AttributeError):
        return None


def _load(folder: Path):
    from faster_whisper import WhisperModel

    # An offline tokenizer is required: without it faster-whisper could fetch a fallback tokenizer.
    if not all((folder / f).is_file() for f in speech_models.NEEDED):
        raise SpeechError(422, 'speech_model_incompatible')
    engine = WhisperModel(str(folder), device='cpu', compute_type='int8', local_files_only=True)
    if not engine.model.is_multilingual:
        raise SpeechError(422, 'speech_model_english')
    return engine


def _start(folder: Path):
    """The test start: the model hears a second of silence, so that a wrong description of the sound is met here and not
    at the first dictation."""
    import numpy as np

    engine = _load(folder)
    engine.detect_language(np.zeros(RATE, dtype='float32'))
    return engine


def _pcm(data: bytes) -> bytes:
    try:
        with wave.open(io.BytesIO(data), 'rb') as wav:
            if (wav.getnchannels(), wav.getframerate(), wav.getsampwidth(), wav.getcomptype()) != (1, RATE, 2, 'NONE'):
                raise SpeechError(422, 'speech_audio_invalid')
            frames = wav.getnframes()
            if frames > RATE * MAX_SECONDS or len(data) > MAX_BYTES:
                raise SpeechError(413, 'speech_audio_too_long')
            pcm = wav.readframes(frames)
            if not frames or len(pcm) != frames * 2:
                raise SpeechError(422, 'speech_audio_invalid')
            return pcm
    except (wave.Error, EOFError):
        raise SpeechError(422, 'speech_audio_invalid') from None


def _taken(segments, stop: Callable[[], bool]) -> list:
    """The model works while its segments are taken, so a recognition gives way between two of them."""
    taken, rest = [], iter(segments)
    while not stop():
        segment = next(rest, None)
        if segment is None:
            return taken
        taken.append(segment)
    raise SpeechError(409, 'speech_busy')


def _transcript(engine, samples, language: str, stop: Callable[[], bool] = lambda: False) -> dict:
    options = {'task': 'transcribe', 'beam_size': 3, 'vad_filter': True}
    segments, info = engine.transcribe(samples, language=None if language == 'auto' else language, **options)
    if language == 'auto' and info.language not in ('ru', 'en'):
        # A short or accented utterance can be assigned a third language. Let the two
        # supported decoders compete on the speech itself before returning any words.
        best_score = float('-inf')
        for candidate in ('ru', 'en'):
            decoded, detected = engine.transcribe(samples, language=candidate, **options)
            parts = _taken(decoded, stop)
            duration = sum(s.end - s.start for s in parts)
            if not duration:
                continue
            score = sum(s.avg_logprob * (s.end - s.start) for s in parts) / duration
            if score > best_score:
                segments, info, best_score = parts, detected, score
        if best_score == float('-inf'):
            return {'text': '', 'language': 'und'}
    words = ' '.join(s.text.strip() for s in _taken(segments, stop) if s.text.strip())
    return {'text': words, 'language': info.language}


def _mark(folder: Path) -> dict:
    """What .ready says of a model; 0.1.0a19 wrote only its name there."""
    try:
        got = json.loads((folder / '.ready').read_text('utf-8'))
    except (OSError, ValueError):
        return {}
    return got if isinstance(got, dict) else {}


class Speech:
    def __init__(self, state: Path):
        self.root = state / 'speech'
        self.lock = threading.RLock()
        self.inference = threading.Lock()
        self.last = 0                               # last recognitions that wait or run: a part gives way to them
        self.job: Job | None = None
        self.checked: dict[str, Facts] = {}         # what the person was shown is what is downloaded
        self.failure: dict | None = None
        self.engine = None
        self.engine_id: str | None = None
        self.tidy = False

    def _prefs(self) -> dict:
        try:
            return json.loads((self.root / 'settings.json').read_text('utf-8'))
        except FileNotFoundError:
            return {'model': None, 'language': 'auto'}

    def _save(self, prefs: dict):
        write_atomic(self.root / 'settings.json', json.dumps(prefs), 0o600)

    def _folder(self, model: str) -> Path:
        return self.root / 'models' / model

    def _ready(self, model: str | None) -> bool:
        return bool(model) and (self._folder(model) / '.ready').is_file()

    def _here(self, model: str) -> str | None:
        """The name under which the model lies on the disk: its own, or the old one of its page."""
        names = (model, *(old for old, new in RENAMED.items() if new == model))
        return next((m for m in names if self._ready(m)), None)

    def _part(self) -> Path:
        """A new empty folder for a download or for what is being removed."""
        (self.root / 'part').mkdir(parents=True, exist_ok=True)
        return Path(tempfile.mkdtemp(dir=self.root / 'part'))

    def _free(self) -> int:
        place = self.root
        while not place.exists():
            place = place.parent
        return shutil.disk_usage(place).free

    def _sweep(self) -> None:
        """Once, at the first request: what a stopped service left of a download. 0.1.0a19 downloaded right into the
        folder of the model and kept what failed; .cache is the trace of its downloader."""
        if self.tidy:
            return
        self.tidy = True
        shutil.rmtree(self.root / 'part', ignore_errors=True)
        for cache in list((self.root / 'models').glob('*/*/.cache')):
            if not (cache.parent / '.ready').is_file():
                shutil.rmtree(cache.parent, ignore_errors=True)

    def _installed(self) -> dict[str, dict]:
        """The models on the disk with their true sizes."""
        found = {}
        root = self.root / 'models'
        for mark in sorted(root.glob('*/*/.ready')):
            folder = mark.parent
            model = folder.relative_to(root).as_posix()
            size = sum(f.stat().st_size for f in (folder / name for name in speech_models.FILES) if f.is_file())
            label = _mark(folder).get('label') or speech_models.Link(speech_models.HUGGING, model).label
            found[model] = {'label': label, 'size_mb': round(size / 1e6), 'installed': True}
        return found

    def status(self) -> dict:
        with self.lock:
            self._sweep()
            here, prefs, rows = self._installed(), self._prefs(), []
            chosen = prefs['model'] if prefs['model'] in here else None
            for model, name, size in CATALOG:
                model = self._here(model) or model
                label = speech_models.Link(speech_models.HUGGING, model).label
                rows.append({'id': model, 'label': label, 'name': name, 'size_mb': size, 'installed': False,
                             **here.pop(model, {})})
            rows += [{'id': model, 'name': None, **entry} for model, entry in here.items()]
            return {'model': chosen, 'language': prefs['language'], 'models': rows,
                    'downloading': self.job and self.job.model, 'download': self.job and self.job.to_json(),
                    'failure': self.failure, 'runtime': find_spec('faster_whisper') is not None}

    def configure(self, body: dict) -> dict:
        if not body or set(body) - {'model', 'language'}:
            raise SpeechError(422, 'speech_settings_invalid')
        with self.lock:
            if body.get('model') is not None and not self._ready(model_id(body['model'])):
                raise SpeechError(409, 'speech_model_missing')
            if 'language' in body and body['language'] not in ('auto', 'ru', 'en'):
                raise SpeechError(422, 'speech_settings_invalid')
            self._save({**self._prefs(), **body})
            return self.status()

    def check(self, value: object) -> dict:
        """The facts of a pasted link for the person to decide; nothing is downloaded."""
        facts = speech_models.look(_link(value))
        free, memory, model = self._free(), free_memory(), facts.link.id
        here = self._here(model)
        if not here:
            self._room(facts, free)
        with self.lock:
            self.checked[model] = facts
            while len(self.checked) > 8:
                self.checked.pop(next(iter(self.checked)))
        return {'id': here or model, 'link': facts.link.url, 'label': facts.link.label, 'bytes': facts.size,
                'license': facts.license, 'languages': list(facts.languages), 'russian': facts.russian, 'free': free,
                'heavy': memory is not None and facts.weight + WORK > memory, 'installed': here is not None}

    def _room(self, facts: Facts, free: int) -> None:
        if free < facts.room:
            raise SpeechError(409, 'speech_no_space', needed=facts.room, free=free)

    def install(self, value: object) -> dict:
        """Start a download: a model of the list, or the link that check() gave back."""
        link = _link(value)
        with self.lock:
            self._sweep()
            if self._here(link.id) or (self.job and self.job.model == link.id):
                return self.status()
            if self.job:
                raise SpeechError(409, 'speech_download_busy')
            if find_spec('faster_whisper') is None:
                raise SpeechError(503, 'speech_runtime_missing')
            self.job, self.failure = Job(link.id, link.label), None
            threading.Thread(target=self._install, args=(self.job, link, self.checked.pop(link.id, None)),
                             name='amemo-speech-download', daemon=True).start()
            return self.status()

    def _install(self, job: Job, link: speech_models.Link, facts: Facts | None) -> None:
        part, failure = None, None
        try:
            facts = facts or speech_models.look(link)
            job.model, job.label = facts.link.id, facts.link.label
            if self._here(job.model):
                return
            self._room(facts, self._free())
            part = self._part()
            speech_models.fetch(facts, part, job)
            job.phase = 'testing'
            with self.inference:
                job.step()
                try:
                    engine = _start(part)
                except (SpeechError, ImportError):
                    raise
                except Exception as exc:
                    log.warning('the dictation model %s did not start', job.model, exc_info=exc)
                    raise SpeechError(422, 'speech_model_incompatible') from None
                with self.lock:
                    job.step()                      # «Отменить» pressed during the start still wins
                    self._keep(part, facts)
                    prefs = self._prefs()
                    if not self._ready(prefs['model']):
                        self._save({**prefs, 'model': job.model})
                        self.engine, self.engine_id = engine, job.model
        except Cancelled:
            pass
        except SpeechError as exc:
            failure = exc
        except ImportError:
            failure = SpeechError(503, 'speech_runtime_missing')
        except Exception as exc:
            log.warning('the dictation model %s was not downloaded', job.model, exc_info=exc)
            full = facts and isinstance(exc, OSError) and exc.errno == errno.ENOSPC
            failure = (SpeechError(409, 'speech_no_space', needed=facts.room, free=self._free()) if full
                       else SpeechError(503, 'speech_download_failed'))
        finally:
            if part:
                shutil.rmtree(part, ignore_errors=True)
            with self.lock:
                if self.job is job:                 # a cancelled download has already given its place away
                    self.job = None
                    if failure:
                        self.failure = {'model': job.model, 'label': job.label, 'code': failure.code, **failure.extra}

    def _keep(self, part: Path, facts: Facts) -> None:
        """The finished folder takes its place in one move."""
        write_atomic(part / '.ready', json.dumps({'label': facts.link.label, 'link': facts.link.url,
                                                  'from': facts.files[0].url}), 0o600)
        folder = self._folder(facts.link.id)
        shutil.rmtree(folder, ignore_errors=True)   # without its mark it never worked
        folder.parent.mkdir(parents=True, exist_ok=True)
        shared(part.replace, folder)

    def cancel(self) -> dict:
        """Stop the download. Its thread removes the folder by itself as soon as it notices."""
        with self.lock:
            if self.job:
                self.job.stop.set()
                self.job = None
            return self.status()

    def remove(self, value: object) -> dict:
        """Remove a model from the computer; never the chosen one: another is chosen first."""
        model = model_id(value)
        with self.lock:
            self._sweep()
            if self._prefs()['model'] == model:
                raise SpeechError(409, 'speech_model_chosen')
            if not self._ready(model):
                return self.status()
            if not self.inference.acquire(blocking=False):
                raise SpeechError(409, 'speech_busy')
            try:
                if self.engine_id == model:
                    self.engine = self.engine_id = None
                part = self._part()
                shared(self._folder(model).replace, part / 'model')
            except OSError:
                raise SpeechError(503, 'speech_remove_failed') from None
            finally:
                self.inference.release()
            shutil.rmtree(part, ignore_errors=True)
            try:
                self._folder(model).parent.rmdir()
            except OSError:
                pass                                # another model of this author is there
            return self.status()

    def _chosen(self) -> dict:
        with self.lock:
            prefs = self._prefs()
        if not self._ready(prefs['model']):
            raise SpeechError(409, 'speech_model_missing')
        return prefs

    def _model(self, model: str):
        """The model in memory; the caller holds inference."""
        if self.engine_id != model:
            self.engine = self.engine_id = None
            self.engine = _load(self._folder(model))
            self.engine_id = model
        return self.engine

    def warm(self) -> dict:
        """The microphone was pressed: the model goes into memory while the person speaks."""
        model = self._chosen()['model']
        if self.engine_id != model:
            threading.Thread(target=self._warm, name='amemo-speech-warm', daemon=True).start()
        return {'model': model}

    def _warm(self) -> None:
        if not self.inference.acquire(blocking=False):
            return                                  # the model already loads or works
        try:
            self._model(self._chosen()['model'])
        except Exception as exc:                    # the recognition will say it to the person
            log.warning('the dictation model was not loaded ahead', exc_info=exc)
        finally:
            self.inference.release()

    def transcribe(self, audio: bytes, part: bool = False) -> dict:
        """The words of a recording. A part (the words shown while the person speaks) may be refused: the next one
        brings them. The last recognition is never refused for a part: the part ends at its next segment, and the last
        one waits for its turn."""
        pcm = _pcm(audio)
        self._chosen()
        with self.lock:
            if part and self.last:
                raise SpeechError(409, 'speech_busy')
            self.last += not part
        try:                                        # never wait here with self.lock: whoever works may need it
            if not self.inference.acquire(timeout=0 if part else WAIT):
                raise SpeechError(409, 'speech_busy')
            try:
                return self._words(pcm, stop=lambda: part and self.last > 0)
            finally:
                self.inference.release()
        finally:
            with self.lock:
                self.last -= not part

    def _words(self, pcm: bytes, stop: Callable[[], bool]) -> dict:
        prefs = self._chosen()                      # again: the model may have been changed during the wait
        try:
            import numpy as np

            engine = self._model(prefs['model'])
            samples = np.frombuffer(pcm, dtype='<i2').astype('float32') / 32768.0
            return _transcript(engine, samples, prefs['language'], stop)
        except ImportError:
            raise SpeechError(503, 'speech_runtime_missing') from None
        except (RuntimeError, ValueError, OSError):
            raise SpeechError(503, 'speech_transcription_failed') from None
