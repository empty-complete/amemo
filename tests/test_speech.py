"""Local model downloads and transient dictation through the same HTTP interface as the browser."""
import io
import threading
import wave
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


@pytest.mark.parametrize('bad', ['https://outside.test/foo', '../folder', 'org/../folder', 'C:\\folder', 'z/a.git', None])
def test_model_ids_are_hub_ids(bad):
    with pytest.raises(speech.SpeechError, match='speech_model_id'):
        speech.repo_id(bad)


def test_download_keeps_working_selection_on_failure_and_restart(tmp_path, monkeypatch):
    service = speech.Speech(tmp_path)
    started, release = threading.Event(), threading.Event()
    threads = []
    original = threading.Thread

    def thread(**args):
        t = original(**args)
        threads.append(t)
        return t

    def download(model, directory):
        directory.mkdir(parents=True, exist_ok=True)
        started.set()
        assert release.wait(5)

    monkeypatch.setattr(speech.threading, 'Thread', thread)
    monkeypatch.setattr(speech, 'find_spec', lambda _: True)
    monkeypatch.setattr(speech, '_download', download)
    monkeypatch.setattr(speech, '_load', lambda _: object())
    a, b = 'test/voice-one', 'other/voice-two'
    assert service.install(a)['downloading'] == a
    assert started.wait(5)
    assert service.install(a)['downloading'] == a
    with pytest.raises(speech.SpeechError, match='speech_download_busy'):
        service.install(b)
    with pytest.raises(speech.SpeechError, match='speech_model_missing'):
        service.configure({'model': a})
    release.set()
    threads[0].join(5)
    assert service.status()['model'] == a
    monkeypatch.setattr(speech, '_load', lambda _: (_ for _ in ()).throw(speech.SpeechError(422, 'speech_model_incompatible')))
    service.install(b)
    threads[-1].join(5)
    assert service.status()['failure'] == {'model': b, 'code': 'speech_model_incompatible'}
    assert service.status()['model'] == a
    monkeypatch.setattr(speech, '_load', lambda _: object())
    service.install(b)
    threads[-1].join(5)
    assert service.status()['model'] == a
    assert service.status()['failure'] is None
    service.configure({'model': b, 'language': 'en'})
    restarted = speech.Speech(tmp_path).status()
    assert restarted['model'] == b and restarted['language'] == 'en'
    assert {m['id'] for m in restarted['models'] if m['installed']} == {a, b}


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
    assert c.post(route+'/transcribe', content=audio(), headers={'Content-Type': 'audio/wav'}).status_code == 403
    assert c.post(route+'/transcribe', json={}, headers=SAME).status_code == 415
    assert c.post(route+'/transcribe', content=audio(), headers=WAV).json()['code'] == 'speech_model_missing'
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
    with c.app.state.pool.connection() as conn:
        before = conn.execute('select count(*) from atom').fetchone()[0]
    result = c.post(route+'/transcribe', content=audio(), headers=WAV)
    assert result.status_code == 200 and result.json() == {'text': 'Новая мысль.', 'language': 'ru'}
    assert result.headers['cache-control'] == 'no-store'
    assert recorded[0][0] == 1600 and recorded[0][1]['task'] == 'transcribe' and recorded[0][1]['language'] == 'ru'
    with c.app.state.pool.connection() as conn:
        assert conn.execute('select count(*) from atom').fetchone()[0] == before
    assert not list(service.root.rglob('*.wav'))
