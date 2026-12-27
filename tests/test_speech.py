"""Transient dictation through the same HTTP interface as the browser and the turns of its recognitions; the models are
in test_speech_models."""
import io
import threading
import wave
from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest

from amemo import speech
from conftest import SERVICE_URL

SAME = {'Sec-Fetch-Site': 'same-origin', 'Origin': SERVICE_URL}
WAV = {**SAME, 'Content-Type': 'audio/wav'}


def audio(frames=1600, rate=speech.RATE):
    out = io.BytesIO()
    with wave.open(out, 'wb') as f:
        f.setparams((1, 2, rate, 0, 'NONE', ''))
        f.writeframes(bytes(frames * 2))
    return out.getvalue()


def refused(code):
    return pytest.raises(speech.SpeechError, match=f'^{code}$')


class Turn:
    """The lock of the model that says when a last recognition stands in the line."""

    def __init__(self):
        self.lock, self.waits = threading.Lock(), threading.Event()
        self.release = self.lock.release

    def acquire(self, blocking=True, timeout=-1):
        if timeout == speech.WAIT:
            self.waits.set()
        return self.lock.acquire(blocking, timeout)


class Engine:
    """The second segment comes when the test lets it; an error in its place is raised."""

    def __init__(self, second='слово'):
        self.second, self.heard = second, []
        self.began, self.go = threading.Event(), threading.Event()

    def transcribe(self, samples, **options):
        self.heard.append(len(samples))
        return self.segments(), SimpleNamespace(language='ru')

    def segments(self):
        yield SimpleNamespace(text='Каждое')
        self.began.set()
        assert self.go.wait(5)
        if isinstance(self.second, Exception):
            raise self.second
        yield SimpleNamespace(text=self.second)


@pytest.fixture
def service(tmp_path):
    """Two models on the disk, the first is chosen."""
    made = speech.Speech(tmp_path)
    for model in ('test/one', 'test/two'):
        made._folder(model).mkdir(parents=True)
        (made._folder(model) / '.ready').write_text(model)
    made.configure({'model': 'test/one'})
    made.inference = Turn()
    return made


def test_the_last_recognition_is_not_refused_while_a_part_runs(service, monkeypatch):
    engine = Engine()
    monkeypatch.setattr(speech, '_load', lambda _: engine)
    with ThreadPoolExecutor() as pool:
        part = pool.submit(service.transcribe, audio(), part=True)
        assert engine.began.wait(5)
        last = pool.submit(service.transcribe, audio(frames=3200))
        assert service.inference.waits.wait(5)
        with refused('speech_busy'):
            service.transcribe(audio(), part=True)
        engine.go.set()
        with refused('speech_busy'):                # it ended at its next segment
            part.result(5)
        assert last.result(5) == {'text': 'Каждое слово', 'language': 'ru'}
    assert engine.heard == [1600, 3200]
    assert service.transcribe(audio(), part=True)['text'] == 'Каждое слово'


def test_the_wait_outlasts_a_failed_part_and_a_changed_model(service, monkeypatch):
    engines = {'one': Engine(RuntimeError('broken')), 'two': Engine('другое')}
    engines['two'].go.set()
    monkeypatch.setattr(speech, '_load', lambda folder: engines[folder.name])
    with ThreadPoolExecutor() as pool:
        part = pool.submit(service.transcribe, audio(), part=True)
        assert engines['one'].began.wait(5)
        last = pool.submit(service.transcribe, audio())
        assert service.inference.waits.wait(5)
        assert service.configure({'model': 'test/two'})['model'] == 'test/two'
        with refused('speech_busy'):
            service.remove('test/one')
        engines['one'].go.set()
        with refused('speech_transcription_failed'):
            part.result(5)
        assert last.result(5)['text'] == 'Каждое другое'
    assert service.remove('test/one')['model'] == 'test/two'


def test_the_wait_has_an_end(service, monkeypatch):
    monkeypatch.setattr(speech, 'WAIT', 0.01)
    service.inference.acquire()
    with refused('speech_busy'):
        service.transcribe(audio())
    assert service.last == 0


def test_the_microphone_loads_the_model_once(service, monkeypatch):
    loading, go, loaded = threading.Event(), threading.Event(), []

    def load(folder):
        loaded.append(folder.name)
        loading.set()
        assert go.wait(5)
        return Engine()

    monkeypatch.setattr(speech, '_load', load)
    assert service.warm() == {'model': 'test/one'}
    assert loading.wait(5)
    service.warm()
    go.set()
    for thread in threading.enumerate():
        if thread.name == 'amemo-speech-warm':
            thread.join(5)
    service.warm()
    assert loaded == ['one'] and service.engine_id == 'test/one'
    service._save({'model': None, 'language': 'auto'})
    with refused('speech_model_missing'):
        service.warm()


def test_audio_size_and_format_checked_before_inference(tmp_path):
    service = speech.Speech(tmp_path)
    for blob in (b'junk', audio(rate=8000), audio(frames=0), audio()[:-100]):
        with pytest.raises(speech.SpeechError, match='speech_audio_invalid'):
            service.transcribe(blob)
    with pytest.raises(speech.SpeechError, match='speech_audio_too_long'):
        service.transcribe(audio(frames=speech.MAX_SECONDS * speech.RATE + 1))


@pytest.mark.parametrize(('words', 'expected'), [(True, {'text': 'Доброе утро', 'language': 'ru'}),
                                                 (False, {'text': '', 'language': 'und'})])
def test_auto_compares_russian_and_english_when_tiny_identifies_a_third_language(words, expected):
    class Model:
        def transcribe(self, samples, language, **options):
            if language is None:
                return iter(()), SimpleNamespace(language='sv')
            parts = [SimpleNamespace(text='Доброе утро' if language == 'ru' else 'The first',
                                     avg_logprob=-0.9 if language == 'ru' else -1.2,
                                     start=0, end=2)] if words else []
            return iter(parts), SimpleNamespace(language=language)

    assert speech._transcript(Model(), None, 'auto') == expected


def test_owner_http_transcribes_without_creating_a_record(serve, monkeypatch):
    c = serve()
    route = '/api/v1/speech'
    assert c.get(route).status_code == 403
    c.get('/api/v1/session', headers=SAME).raise_for_status()
    assert c.get(route, headers=SAME).json()['model'] is None
    assert c.post(route+'/models', json={'model': '../invalid'}, headers=SAME).json()['code'] == 'speech_model_id'
    assert c.post(route+'/models/cancel', headers=SAME).json()['download'] is None

    def no_tokenizer(link):
        raise speech.SpeechError(422, 'speech_model_file', file='tokenizer.json')

    monkeypatch.setattr(speech.speech_models, 'look', no_tokenizer)
    refused = c.post(route+'/models/check', json={'link': 'huggingface.co/other/voice'}, headers=SAME)
    assert refused.status_code == 422
    assert (refused.json()['code'], refused.json()['file']) == ('speech_model_file', 'tokenizer.json')
    assert c.post(route+'/transcribe', content=audio(), headers={'Content-Type': 'audio/wav'}).status_code == 403
    assert c.post(route+'/transcribe', json={}, headers=SAME).status_code == 415
    assert c.post(route+'/transcribe', content=audio(), headers=WAV).json()['code'] == 'speech_model_missing'
    assert c.post(route+'/warm', headers=SAME).json()['code'] == 'speech_model_missing'
    model = 'test/multilingual'
    service = c.app.state.speech
    path = service._folder(model)
    path.mkdir(parents=True)
    (path/'.ready').write_text(model)
    recorded = []

    class Model:
        def transcribe(self, samples, **options):
            recorded.append((len(samples), options))
            return [SimpleNamespace(text=' Новая мысль. ')], SimpleNamespace(language='ru')

    monkeypatch.setattr(speech, '_load', lambda _: Model())
    assert c.put(route, json={'model': model, 'language': 'ru'}, headers=SAME).json()['model'] == model
    assert c.post(route+'/models/remove', json={'model': model}, headers=SAME).json()['code'] == 'speech_model_chosen'
    warm = c.post(route+'/warm', headers=SAME)
    assert warm.status_code == 202 and warm.json() == {'model': model}
    with service.inference:                         # a part is refused at once, the last one would wait
        assert c.post(route+'/transcribe?part=1', content=audio(), headers=WAV).json()['code'] == 'speech_busy'
    with c.app.state.pool.connection() as conn:
        before = conn.execute('select count(*) from atom').fetchone()[0]
    result = c.post(route+'/transcribe', content=audio(), headers=WAV)
    assert result.status_code == 200 and result.json() == {'text': 'Новая мысль.', 'language': 'ru'}
    assert result.headers['cache-control'] == 'no-store'
    assert recorded[0][0] == 1600 and recorded[0][1]['task'] == 'transcribe' and recorded[0][1]['language'] == 'ru'
    with c.app.state.pool.connection() as conn:
        assert conn.execute('select count(*) from atom').fetchone()[0] == before
    assert not list(service.root.rglob('*.wav'))
