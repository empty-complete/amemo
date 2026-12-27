"""Transient dictation through the same HTTP interface as the browser; the models are in test_speech_models."""
import io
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
    with c.app.state.pool.connection() as conn:
        before = conn.execute('select count(*) from atom').fetchone()[0]
    result = c.post(route+'/transcribe', content=audio(), headers=WAV)
    assert result.status_code == 200 and result.json() == {'text': 'Новая мысль.', 'language': 'ru'}
    assert result.headers['cache-control'] == 'no-store'
    assert recorded[0][0] == 1600 and recorded[0][1]['task'] == 'transcribe' and recorded[0][1]['language'] == 'ru'
    with c.app.state.pool.connection() as conn:
        assert conn.execute('select count(*) from atom').fetchone()[0] == before
    assert not list(service.root.rglob('*.wav'))
