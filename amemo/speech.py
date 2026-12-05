"""User-selected local Whisper models and in-memory transcription of short mono PCM recordings."""
from __future__ import annotations

import io
import json
import re
import threading
import wave
from importlib.util import find_spec
from pathlib import Path

from .agents.install import write_atomic

RATE = 16000
MAX_SECONDS = 180
MAX_BYTES = MAX_SECONDS * RATE * 2 + 4096
CATALOG = (
    ('Systran/faster-whisper-tiny', 'Whisper Tiny', 78),
    ('Systran/faster-whisper-base', 'Whisper Base', 148),
    ('Systran/faster-whisper-small', 'Whisper Small', 486),
    ('mobiuslabsgmbh/faster-whisper-large-v3-turbo', 'Whisper Large v3 Turbo', 1620),
)
FILES = ['config.json', 'model.bin', 'tokenizer.json', 'vocabulary.json', 'vocabulary.txt',
         'preprocessor_config.json']
PART = r'[A-Za-z0-9][A-Za-z0-9._-]{0,95}'


class SpeechError(Exception):
    def __init__(self, status: int, code: str):
        self.status = status
        self.code = code
        super().__init__(code)


def repo_id(value: object) -> str:
    if (not isinstance(value, str) or not re.fullmatch(f'{PART}/{PART}', value)
            or '..' in value or '--' in value or any(p.endswith(('.', '-', '.git')) for p in value.split('/'))):
        raise SpeechError(422, 'speech_model_id')
    return value


def _download(model: str, folder: Path) -> None:
    from huggingface_hub import snapshot_download

    snapshot_download(repo_id=model, local_dir=folder, allow_patterns=FILES, token=False)


def _load(folder: Path):
    from faster_whisper import WhisperModel

    # An offline tokenizer is required: without it faster-whisper could fetch a fallback tokenizer.
    if not all((folder / f).is_file() for f in ('model.bin', 'config.json', 'tokenizer.json')):
        raise SpeechError(422, 'speech_model_incompatible')
    engine = WhisperModel(str(folder), device='cpu', compute_type='int8', local_files_only=True)
    if not engine.model.is_multilingual:
        raise SpeechError(422, 'speech_model_incompatible')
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


def _transcript(engine, samples, language: str) -> dict:
    options = {'task': 'transcribe', 'beam_size': 3, 'vad_filter': True}
    segments, info = engine.transcribe(samples, language=None if language == 'auto' else language, **options)
    if language == 'auto' and info.language not in ('ru', 'en'):
        # A short or accented utterance can be assigned a third language. Let the two
        # supported decoders compete on the speech itself before returning any words.
        best_score = float('-inf')
        for candidate in ('ru', 'en'):
            decoded, detected = engine.transcribe(samples, language=candidate, **options)
            parts = list(decoded)
            duration = sum(s.end - s.start for s in parts)
            if not duration:
                continue
            score = sum(s.avg_logprob * (s.end - s.start) for s in parts) / duration
            if score > best_score:
                segments, info, best_score = parts, detected, score
        if best_score == float('-inf'):
            return {'text': '', 'language': 'und'}
    return {'text': ' '.join(s.text.strip() for s in segments if s.text.strip()), 'language': info.language}


class Speech:
    def __init__(self, state: Path):
        self.root = state / 'speech'
        self.lock = threading.RLock()
        self.inference = threading.Lock()
        self.busy: str | None = None
        self.failure: dict | None = None
        self.engine = None
        self.engine_id: str | None = None

    def _prefs(self) -> dict:
        try:
            return json.loads((self.root / 'settings.json').read_text('utf-8'))
        except FileNotFoundError:
            return {'model': None, 'language': 'auto'}

    def _save(self, prefs: dict):
        write_atomic(self.root / 'settings.json', json.dumps(prefs), 0o600)

    def _folder(self, model: str) -> Path:
        return self.root / 'models' / model

    def status(self) -> dict:
        with self.lock:
            catalog = {model: {'id': model, 'label': label, 'size_mb': size, 'installed': False}
                       for model, label, size in CATALOG}
            root = self.root / 'models'
            for marker in sorted(root.glob('*/*/.ready')):
                model = marker.parent.relative_to(root).as_posix()
                entry = catalog.setdefault(model, {'id': model, 'label': model, 'size_mb': None})
                entry['installed'] = True
            return {**self._prefs(), 'models': list(catalog.values()), 'downloading': self.busy,
                    'failure': self.failure, 'runtime': find_spec('faster_whisper') is not None}

    def configure(self, body: dict) -> dict:
        if not body or set(body) - {'model', 'language'}:
            raise SpeechError(422, 'speech_settings_invalid')
        with self.lock:
            if 'model' in body and not (self._folder(repo_id(body['model'])) / '.ready').is_file():
                raise SpeechError(409, 'speech_model_missing')
            if 'language' in body and body['language'] not in ('auto', 'ru', 'en'):
                raise SpeechError(422, 'speech_settings_invalid')
            self._save({**self._prefs(), **body})
            return self.status()

    def install(self, value: object) -> dict:
        model = repo_id(value)
        with self.lock:
            if (self._folder(model) / '.ready').is_file() or self.busy == model:
                return self.status()
            if self.busy:
                raise SpeechError(409, 'speech_download_busy')
            if find_spec('faster_whisper') is None:
                raise SpeechError(503, 'speech_runtime_missing')
            self.busy, self.failure = model, None
            threading.Thread(target=self._install, args=(model,), name='amemo-speech-download', daemon=True).start()
            return self.status()

    def _install(self, model: str) -> None:
        folder = self._folder(model)
        code = 'speech_download_failed'
        try:
            _download(model, folder)
            code = 'speech_model_incompatible'
            with self.inference:
                engine = _load(folder)
                with self.lock:
                    write_atomic(folder / '.ready', model, 0o600)
                    prefs = self._prefs()
                    if not prefs['model']:
                        self._save({**prefs, 'model': model})
                        self.engine, self.engine_id = engine, model
        except Exception as exc:
            with self.lock:
                self.failure = {'model': model, 'code': exc.code if isinstance(exc, SpeechError) else code}
        finally:
            with self.lock:
                self.busy = None

    def transcribe(self, audio: bytes) -> dict:
        pcm = _pcm(audio)
        with self.lock:
            prefs = self._prefs()
        model = prefs['model']
        if not model or not (self._folder(model) / '.ready').is_file():
            raise SpeechError(409, 'speech_model_missing')
        if not self.inference.acquire(blocking=False):
            raise SpeechError(409, 'speech_busy')
        try:
            import numpy as np

            if self.engine_id != model:
                self.engine = self.engine_id = None
                self.engine = _load(self._folder(model))
                self.engine_id = model
            samples = np.frombuffer(pcm, dtype='<i2').astype('float32') / 32768.0
            return _transcript(self.engine, samples, prefs['language'])
        except ImportError:
            raise SpeechError(503, 'speech_runtime_missing') from None
        except (RuntimeError, ValueError, OSError):
            raise SpeechError(503, 'speech_transcription_failed') from None
        finally:
            self.inference.release()
