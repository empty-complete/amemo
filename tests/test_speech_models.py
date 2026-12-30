"""Models of dictation against a site made of a dictionary: the links, the facts before a download, the download with
its progress, cancel and checks, the list, the choice and the removal. No network and no database: every request goes
through speech_models.OPENER, which is replaced here."""
import hashlib
import io
import json
import random
import re
import threading
import urllib.error
import urllib.request
import zipfile
from email.message import Message
from pathlib import Path

import pytest

from amemo import speech, speech_models
from amemo.speech_models import GITHUB, HUGGING, Job, Link, SpeechError

ROOT = Path(__file__).resolve().parents[1]
SHA = 'a' * 40
NAME = 'Systran/faster-whisper-medium'
PAGE = f'https://huggingface.co/{NAME}'
CONFIG = json.dumps({'lang_ids': [50259], 'suppress_ids': [1]}).encode()
START = speech._start
MODEL = {'model.bin': b'weights ' * 500, 'config.json': CONFIG, 'tokenizer.json': b'{}', 'vocabulary.txt': b'a\nb'}


class Answer(io.BytesIO):
    status = 200


class Broken(Answer):
    """The connection is lost in the middle of the file."""

    def read1(self, size=-1):
        part = super().read1(1000)
        if self.tell() > 1000:
            raise ConnectionResetError
        return part


class Slow(Answer):
    """Half of the file comes, the rest waits."""

    def __init__(self, body):
        super().__init__(body)
        self.came, self.go = threading.Event(), threading.Event()

    def read1(self, size=-1):
        if self.tell():
            self.came.set()
            assert self.go.wait(5)
        return super().read1(len(self.getvalue()) // 2)


class Site:
    """An opener: the page of an address, or in turn the pages of a list; every request is kept."""

    def __init__(self):
        self.pages, self.asked = {}, []

    def open(self, request, timeout):
        url = request.full_url
        assert speech_models._allowed(url), url
        self.asked.append((url, dict(request.header_items())))
        page = self.pages.get(url, 404)
        if isinstance(page, list):
            page = page.pop(0)
        if isinstance(page, int):
            raise urllib.error.HTTPError(url, page, 'no', Message(), io.BytesIO(b'no'))
        if isinstance(page, Exception):
            raise page
        if isinstance(page, Answer):
            return page
        span = request.get_header('Range')
        if not span:
            return Answer(page)
        start, end = span.removeprefix('bytes=').split('-')
        answer = Answer(page[int(start):int(end) + 1 if end else None])
        answer.status = 206
        return answer


@pytest.fixture
def site(monkeypatch):
    fake = Site()
    monkeypatch.setattr(speech_models, 'OPENER', fake)
    monkeypatch.setattr(speech_models, 'PAUSE', 0)
    return fake


@pytest.fixture
def service(tmp_path, monkeypatch, site):
    monkeypatch.setattr(speech, 'find_spec', lambda _: True)
    monkeypatch.setattr(speech, '_start', lambda folder: object())
    return speech.Speech(tmp_path)


def hugging(site, name=NAME, files=MODEL, at='', **info):
    rows = []
    for path, body in files.items():
        rows.append({'rfilename': path, 'size': len(body),
                     'blobId': hashlib.sha1(b'blob %d\0' % len(body) + body).hexdigest()})
        if path.endswith('.bin'):
            rows[-1]['lfs'] = {'sha256': hashlib.sha256(body).hexdigest(), 'size': len(body), 'pointerSize': 134}
        site.pages[f'https://huggingface.co/{name}/resolve/{SHA}/{path}'] = body
    answer = {'id': name, 'sha': SHA, 'gated': False, 'private': False, 'tags': ['whisper', 'license:mit'],
              'cardData': {'license': 'mit', 'language': ['en', 'ru']}, 'siblings': rows, **info}
    site.pages[f'https://huggingface.co/api/models/{name}{at}?blobs=true'] = json.dumps(answer).encode()


def release(site, assets, repo='ann/voices', at='latest', **about):
    base = f'https://api.github.com/repos/{repo}'
    rows = [{'name': name, 'size': len(body), 'state': 'uploaded',
             'digest': f'sha256:{hashlib.sha256(body).hexdigest()}',
             'browser_download_url': f'https://github.com/{repo}/releases/download/v1/{name}'}
            for name, body in assets.items()]
    site.pages |= {row['browser_download_url']: body for row, body in zip(rows, assets.values())}
    site.pages[base] = json.dumps({'full_name': repo, 'description': 'Whisper for dictation',
                                   'license': {'spdx_id': 'MIT'}, **about}).encode()
    site.pages[f'{base}/releases/{at}'] = json.dumps({'tag_name': 'v1', 'assets': rows}).encode()


def packed(files):
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, body in files.items():
            archive.writestr(name, body)
    return out.getvalue()


def settle():
    for thread in threading.enumerate():
        if thread.name == 'amemo-speech-download':
            thread.join(10)


def left(service):
    """What lies in the folder of unfinished downloads."""
    part = service.root / 'part'
    return list(part.iterdir()) if part.exists() else []


def refused(call, *args):
    with pytest.raises(SpeechError) as caught:
        call(*args)
    return caught.value


# --- the link ---

@pytest.mark.parametrize('text, link', [
    (NAME, Link(HUGGING, NAME)),
    (f' {PAGE}/ ', Link(HUGGING, NAME)),
    (f'hf.co/{NAME}?library=ctranslate2#use', Link(HUGGING, NAME)),
    (f'{PAGE}/tree/main', Link(HUGGING, NAME)),
    (f'{PAGE}/discussions/3', Link(HUGGING, NAME)),
    (f'{PAGE}/blob/v2/model.bin', Link(HUGGING, NAME, 'v2')),
    (f'{PAGE}/tree/refs%2Fpr%2F1/small/int8', Link(HUGGING, NAME, 'refs/pr/1', 'small/int8')),
    (f'{PAGE}/resolve/main/small/config.json', Link(HUGGING, NAME, None, 'small')),
    ('https://github.com/ann/voices.git', Link(GITHUB, 'ann/voices')),
    ('https://www.github.com/ann/voices/blob/main/README.md', Link(GITHUB, 'ann/voices')),
    ('github.com/ann/voices/releases/latest', Link(GITHUB, 'ann/voices')),
    ('https://github.com/ann/voices/releases/latest/download/small.zip', Link(GITHUB, 'ann/voices', None, 'small.zip')),
    ('https://github.com/ann/voices/releases/tag/ru/v1', Link(GITHUB, 'ann/voices', 'ru/v1')),
    ('github.com/ann/voices/releases/download/v1/small%20ru.zip', Link(GITHUB, 'ann/voices', 'v1', 'small ru.zip')),
])
def test_a_pasted_link_is_understood_and_its_address_leads_back(text, link):
    assert speech_models.parse(text) == link
    assert speech_models.parse(link.url) == link
    assert speech.model_id(link.id) == link.id and link.id.startswith(link.repo)


@pytest.mark.parametrize('text, code', [
    *((bad, 'speech_model_id') for bad in (
        None, '', 'medium', 'https://outside.test/a/b', f'http://huggingface.co/{NAME}', '../folder', 'org/../folder',
        'C:\\folder', 'z/a.git', f'https://huggingface.co@outside.test/{NAME}', f'https://huggingface.co:8443/{NAME}',
        f'{PAGE}/tree/main/%2E%2E/other', f'{PAGE}/tree/a%00b', 'x' * 2000)),
    *((page, 'speech_model_none') for page in (
        'https://huggingface.co', 'huggingface.co/Systran', 'https://huggingface.co/datasets/a/b',
        'https://huggingface.co/spaces/a/b', 'https://github.com/ann')),
])
def test_other_addresses_are_refused_without_a_request(site, text, code):
    assert refused(speech_models.parse, text).code == code
    assert site.asked == []


@pytest.mark.parametrize('link, label', [
    (Link(HUGGING, NAME), 'Whisper Medium'),
    (Link(HUGGING, 'Systran/faster-whisper-large-v3'), 'Whisper Large v3'),
    (Link(HUGGING, 'ann/voices', None, 'faster-whisper-small-ru'), 'Whisper Small Ru'),
    (Link(GITHUB, 'ann/whisper-models', 'v1', 'small.zip'), 'Whisper Models Small'),
])
def test_a_model_has_a_name_people_read(link, label):
    assert link.label == label


# --- the facts ---

def test_the_facts_come_from_two_small_requests_that_say_nothing_about_the_person(site):
    hugging(site)
    facts = speech_models.look(speech_models.parse(PAGE))
    assert (facts.size, facts.license, facts.russian) == (sum(map(len, MODEL.values())), 'MIT', True)
    assert [f.name for f in facts.files] == ['model.bin', 'config.json', 'tokenizer.json', 'vocabulary.txt']
    assert [url for url, _ in site.asked] == [f'https://huggingface.co/api/models/{NAME}?blobs=true',
                                             f'{PAGE}/resolve/{SHA}/config.json']
    assert all(set(headers) == {'User-agent'} for _, headers in site.asked)


def test_a_page_that_names_no_licence_and_no_languages_says_so(site):
    hugging(site, cardData=None)
    facts = speech_models.look(Link(HUGGING, NAME))
    assert (facts.license, facts.languages, facts.russian) == (None, (), False)
    hugging(site, cardData={'license': 'other', 'license_name': 'My terms', 'language': 'ru'})
    facts = speech_models.look(Link(HUGGING, NAME))
    assert (facts.license, facts.russian) == ('My terms', True)


def without(*names):
    return {name: body for name, body in MODEL.items() if name not in names}


@pytest.mark.parametrize('files, info, code, extra', [
    ({'ggml-base.bin': b'x', 'README.md': b'x'}, {}, 'speech_model_ggml', {}),
    ({'whisper-small.Q5.gguf': b'x'}, {}, 'speech_model_ggml', {}),
    ({'config.json': b'{}', 'model.safetensors': b'x'}, {}, 'speech_model_original', {}),
    ({'config.json': b'{}', 'pytorch_model.bin': b'x', 'tokenizer.json': b'{}'}, {}, 'speech_model_original', {}),
    (without('tokenizer.json'), {}, 'speech_model_file', {'file': 'tokenizer.json'}),
    (without('vocabulary.txt'), {}, 'speech_model_file', {'file': 'vocabulary.txt'}),
    ({'README.md': b'x'}, {}, 'speech_model_none', {}),
    ({**MODEL, 'config.json': b'{"decoder_start_token": "</s>"}'}, {}, 'speech_model_none', {}),
    (MODEL, {'cardData': {'language': 'en'}}, 'speech_model_english', {}),
    (MODEL, {'gated': 'manual'}, 'speech_model_closed', {}),
    ({f'{folder}/{name}': body for folder in ('base', 'small') for name, body in MODEL.items()}, {},
     'speech_model_many', {}),
])
def test_a_model_that_does_not_fit_is_refused_with_its_reason_before_any_download(site, files, info, code, extra):
    hugging(site, files=files, **info)
    exc = refused(speech_models.look, Link(HUGGING, NAME))
    assert (exc.status, exc.code, exc.extra) == (422, code, extra)
    assert not any('/resolve/' in url and not url.endswith('config.json') for url, _ in site.asked)


def test_an_english_model_is_known_by_its_name_and_a_foreign_one_is_not_a_speech_model(site):
    hugging(site, name='Systran/faster-whisper-tiny.en')
    assert refused(speech_models.look, Link(HUGGING, 'Systran/faster-whisper-tiny.en')).code == 'speech_model_english'
    hugging(site, name='ann/llama', files={'model.safetensors': b'x'}, tags=['llama'])
    assert refused(speech_models.look, Link(HUGGING, 'ann/llama')).code == 'speech_model_none'


def test_the_folder_of_the_link_or_the_only_one_with_a_model_is_taken(site):
    hugging(site, files={f'{folder}/{name}': body for folder in ('base', 'small') for name, body in MODEL.items()})
    facts = speech_models.look(Link(HUGGING, NAME, None, 'small'))
    assert facts.files[0].url == f'{PAGE}/resolve/{SHA}/small/model.bin'
    hugging(site, files={f'int8/{name}': body for name, body in MODEL.items()}, at='/revision/v2')
    facts = speech_models.look(Link(HUGGING, NAME, 'v2'))
    assert facts.link == Link(HUGGING, NAME, 'v2', 'int8')


def test_a_renamed_page_is_asked_again_under_its_new_name(site):
    hugging(site, name='new-owner/faster-whisper-medium')
    old = json.dumps({'id': 'new-owner/faster-whisper-medium', 'siblings': [{'rfilename': 'model.bin'}]}).encode()
    site.pages[f'https://huggingface.co/api/models/{NAME}?blobs=true'] = old
    facts = speech_models.look(Link(HUGGING, NAME))
    assert facts.link.repo == NAME and facts.files[0].url.startswith('https://huggingface.co/new-owner/')


@pytest.mark.parametrize('page, status, code', [
    (401, 404, 'speech_page_missing'), (404, 404, 'speech_page_missing'), (451, 422, 'speech_model_closed'),
    (429, 503, 'speech_site_failed'), (500, 503, 'speech_site_failed'), (b'<html>', 503, 'speech_site_failed'),
    (b' ' * (speech_models.LIST + 1), 503, 'speech_site_failed'),
    (urllib.error.URLError('no route'), 503, 'speech_offline'),
])
def test_what_is_not_a_matter_of_the_model_has_its_own_code(site, page, status, code):
    site.pages[f'https://huggingface.co/api/models/{NAME}?blobs=true'] = page
    exc = refused(speech_models.look, Link(HUGGING, NAME))
    assert (exc.status, exc.code) == (status, code)


def test_a_redirect_leads_only_to_the_hosts_of_the_two_sites():
    request = urllib.request.Request(PAGE, headers={'Range': 'bytes=5-'})
    follow = speech_models._Redirect().redirect_request
    for url in ('https://cas-bridge.xethub.hf.co/x?sig=1', 'https://cdn-lfs-us-1.hf.co/x',
                'https://release-assets.githubusercontent.com/x'):
        assert follow(request, None, 302, 'Found', {}, url).get_header('Range') == 'bytes=5-'
    for url in ('https://outside.test/x', 'http://huggingface.co/x', 'https://evil-hf.co/x', 'https://hf.co:8443/x',
                'https://hf.co@outside.test/x', 'https://raw.githubusercontent.com/a/b/x', 'file:///etc/passwd'):
        assert refused(follow, request, None, 302, 'Found', {}, url).status == 502, url


# --- a release of GitHub ---

def test_an_archive_is_judged_by_its_list_and_gives_only_known_files_into_the_folder(site, tmp_path):
    weights = random.Random(1).randbytes(300_000)
    body = packed({'../../evil.sh': b'rm', '/tmp/evil.py': b'import os', 'small/config.json': CONFIG,
                   'small/model.bin': weights, 'small/run.py': b'import os', 'small/tokenizer.json': b'{}',
                   'small/vocabulary.json': b'[]'})
    release(site, {'program.zip': packed({'whisper.exe': b'x'}), 'small.zip': body})
    facts = speech_models.look(speech_models.parse('https://github.com/ann/voices'))
    assert facts.link == Link(GITHUB, 'ann/voices', 'v1', 'small.zip')
    assert (facts.size, facts.license, facts.russian) == (len(body), 'MIT', False)
    assert facts.weight == len(weights) + len(CONFIG) + 4 and facts.room > len(body) + len(weights)
    spans = [headers.get('Range') for url, headers in site.asked if url.endswith('/small.zip')]
    assert spans and None not in spans                      # the archive itself was not downloaded
    folder = tmp_path / 'inside' / 'deep'
    folder.mkdir(parents=True)
    job = Job('x', 'x')
    speech_models.fetch(facts, folder, job)
    files = {p.relative_to(tmp_path).as_posix() for p in tmp_path.rglob('*') if p.is_file()}
    assert files == {f'inside/deep/{n}' for n in ('model.bin', 'config.json', 'tokenizer.json', 'vocabulary.json')}
    assert (folder / 'model.bin').read_bytes() == weights and job.bytes == job.total == len(body)


def test_a_github_page_without_a_model_says_why(site):
    page = Link(GITHUB, 'ann/voices')
    assert refused(speech_models.look, page).code == 'speech_page_missing'
    release(site, {'program.zip': packed({'whisper.exe': b'x'}), 'notes.zip': b'not an archive at all'})
    assert refused(speech_models.look, page).code == 'speech_model_none'
    del site.pages['https://api.github.com/repos/ann/voices/releases/latest']
    assert refused(speech_models.look, page).code == 'speech_model_none'        # nothing is published
    release(site, {'ggml-small.bin': b'x'})
    assert refused(speech_models.look, page).code == 'speech_model_ggml'
    release(site, {'small.zip': packed(without('tokenizer.json'))}, at='tags/v1')
    exc = refused(speech_models.look, Link(GITHUB, 'ann/voices', 'v1', 'small.zip'))
    assert (exc.code, exc.extra) == ('speech_model_file', {'file': 'tokenizer.json'})
    assert refused(speech_models.look, Link(GITHUB, 'ann/voices', 'v1', 'other.zip')).code == 'speech_page_missing'


# --- the download ---

WEIGHTS = f'{PAGE}/resolve/{SHA}/model.bin'


def test_a_broken_download_goes_on_where_it_stopped(site, tmp_path):
    hugging(site)
    facts = speech_models.look(Link(HUGGING, NAME))
    site.pages[WEIGHTS] = [Broken(MODEL['model.bin']), 500, MODEL['model.bin']]
    job = Job('x', 'x')
    speech_models.fetch(facts, tmp_path, job)
    assert {p.name: p.read_bytes() for p in tmp_path.iterdir()} == MODEL and job.bytes == facts.size
    spans = [headers.get('Range') for url, headers in site.asked if url == WEIGHTS]
    assert spans == [None, 'bytes=1000-', 'bytes=1000-']


@pytest.mark.parametrize('sent, code', [
    (b'weightz ' * 500, 'speech_download_damaged'),             # the checksum of the site
    (MODEL['model.bin'] + b'more', 'speech_download_damaged'),  # never more than announced
    (urllib.error.URLError('no route'), 'speech_offline'),
    (404, 'speech_page_missing'),
])
def test_a_download_that_does_not_match_the_facts_fails(site, tmp_path, sent, code):
    hugging(site)
    facts = speech_models.look(Link(HUGGING, NAME))
    site.pages[WEIGHTS] = sent
    assert refused(speech_models.fetch, facts, tmp_path, Job('x', 'x')).code == code


# --- the service ---

def test_a_checked_link_is_downloaded_as_it_was_shown_and_the_first_model_is_chosen(service, site):
    hugging(site)
    facts = service.check(PAGE)
    assert (facts['id'], facts['label'], facts['license'], facts['installed']) == (NAME, 'Whisper Medium', 'MIT', False)
    site.asked.clear()
    assert service.install(facts['link'])['downloading'] == NAME
    settle()
    assert f'https://huggingface.co/api/models/{NAME}?blobs=true' not in [url for url, _ in site.asked]
    state = speech.Speech(service.root.parent).status()          # and after a restart
    assert state['model'] == NAME and state['download'] is None and state['failure'] is None
    assert [m for m in state['models'] if m['installed']] == [
        {'id': NAME, 'label': 'Whisper Medium', 'name': None, 'size_mb': 0, 'installed': True}]
    assert service.check(PAGE)['installed'] is True
    assert not left(service)


def test_progress_is_seen_and_cancel_leaves_nothing(service, site):
    hugging(site)
    slow = site.pages[WEIGHTS] = Slow(MODEL['model.bin'])
    service.install(NAME)
    assert slow.came.wait(5)
    total = sum(map(len, MODEL.values()))
    assert service.status()['download'] == {'model': NAME, 'label': 'Whisper Medium', 'phase': 'downloading',
                                            'bytes': len(MODEL['model.bin']) // 2, 'total': total}
    assert service.install(PAGE)['downloading'] == NAME          # a second press changes nothing
    assert refused(service.install, 'other/voice').code == 'speech_download_busy'
    state = service.cancel()
    assert state['download'] is None and state['failure'] is None
    slow.go.set()
    settle()
    assert not left(service) and not (service.root / 'models').exists()
    site.pages[WEIGHTS] = MODEL['model.bin']
    service.install(NAME)
    settle()
    assert service.status()['model'] == NAME


def test_a_failed_download_is_removed_and_the_chosen_model_stays(service, site, monkeypatch):
    hugging(site)
    service.install(NAME)
    settle()
    hugging(site, name='ann/faster-whisper-small', files=without('tokenizer.json'))
    service.install('ann/faster-whisper-small')
    settle()
    assert service.status()['failure'] == {'model': 'ann/faster-whisper-small', 'label': 'Whisper Small',
                                           'code': 'speech_model_file', 'file': 'tokenizer.json'}

    class Deaf:
        def detect_language(self, samples):
            raise ValueError('expected an input with shape (1, 128, 3000)')

    monkeypatch.setattr(speech, '_start', START)                # the real test start of a model that does not hear
    monkeypatch.setattr(speech, '_load', lambda _: Deaf())
    hugging(site, name='ann/faster-whisper-small')
    service.install('ann/faster-whisper-small')
    settle()
    state = service.status()
    assert state['failure']['code'] == 'speech_model_incompatible' and state['model'] == NAME
    assert [m['id'] for m in state['models'] if m['installed']] == [NAME]
    assert not left(service)


def test_there_must_be_room_before_a_download(service, site, monkeypatch):
    hugging(site)
    monkeypatch.setattr(service, '_free', lambda: 100)
    needed = sum(map(len, MODEL.values())) * 11 // 10
    exc = refused(service.check, NAME)
    assert (exc.code, exc.extra) == ('speech_no_space', {'needed': needed, 'free': 100})
    service.install(NAME)
    settle()
    assert service.status()['failure']['needed'] == needed
    assert WEIGHTS not in [url for url, _ in site.asked]


def test_a_model_near_the_free_memory_is_marked(service, site, monkeypatch):
    hugging(site)
    for free, heavy in ((None, False), (speech.WORK, True), (speech.WORK * 2, False)):
        monkeypatch.setattr(speech, 'free_memory', lambda free=free: free)
        assert service.check(NAME)['heavy'] is heavy


def _put(service, model, mark=None, size=0):
    folder = service._folder(model)
    folder.mkdir(parents=True)
    (folder / 'model.bin').write_bytes(bytes(size))
    if mark is not None:
        (folder / '.ready').write_text(mark)
    return folder


def test_the_list_offers_three_models_and_keeps_what_is_on_the_disk(service):
    state = service.status()
    assert [(m['name'], m['label'], m['size_mb'], m['installed']) for m in state['models']] == [
        ('fast', 'Whisper Base', 148, False), ('normal', 'Whisper Small', 486, False),
        ('exact', 'Whisper Large v3 Turbo', 1620, False)]
    tiny, turbo = 'Systran/faster-whisper-tiny', 'mobiuslabsgmbh/faster-whisper-large-v3-turbo'
    _put(service, tiny, tiny, 2_000_000)                        # .ready as 0.1.0a19 wrote it
    _put(service, turbo, turbo, 3_000_000)                      # the page of Turbo had another name then
    service.configure({'model': tiny, 'language': 'ru'})
    state = service.status()
    assert (state['model'], state['language']) == (tiny, 'ru')
    assert {m['id']: (m['name'], m['label'], m['size_mb']) for m in state['models'] if m['installed']} == {
        turbo: ('exact', 'Whisper Large v3 Turbo', 3), tiny: (None, 'Whisper Tiny', 2)}
    assert len(state['models']) == 4
    assert refused(service.configure, {'model': 'Systran/faster-whisper-base'}).code == 'speech_model_missing'


OLD, NEW = next(iter(speech.RENAMED.items()))


@pytest.mark.parametrize('here, pasted', [(OLD, NEW), (NEW, OLD), (None, OLD)])
def test_a_model_whose_page_moved_is_one_model_under_both_names(service, site, here, pasted):
    hugging(site, name=NEW)
    page = 'https://huggingface.co/api/models/{}?blobs=true'
    site.pages[page.format(OLD)] = site.pages[page.format(NEW)]     # the site answers to the old name with the new page
    if here:
        _put(service, here, here)
    facts = service.check(f'https://huggingface.co/{pasted}')
    assert (facts['id'], facts['installed']) == (here or NEW, here is not None)
    assert service.install(pasted)['downloading'] == (None if here else NEW)
    settle()
    assert service.install(facts['link'])['downloading'] is None
    assert [m['id'] for m in service.status()['models'] if m['installed']] == [here or NEW]


def test_a_model_is_removed_but_never_the_chosen_or_a_working_one(service):
    one, two = 'ann/voice-one', 'ann/voice-two'
    folder = _put(service, one, one)
    _put(service, two, two)
    service.configure({'model': one})
    assert refused(service.remove, one).code == 'speech_model_chosen'
    assert refused(service.remove, '../models').code == 'speech_model_id'
    service.configure({'model': two})
    with service.inference:
        assert refused(service.remove, one).code == 'speech_busy'
    assert one not in [m['id'] for m in service.remove(one)['models']]
    assert not folder.exists() and service._ready(two) and not left(service)
    assert service.configure({'model': None})['model'] is None
    assert service._ready(two)                       # «Без диктовки» alone deletes nothing
    assert two not in [m['id'] for m in service.remove(two)['models']]


def test_what_a_stopped_service_left_is_cleared_at_the_first_request(service):
    stopped = service.root / 'part' / 'tmp1'
    stopped.mkdir(parents=True)
    broken = _put(service, 'ann/broken')                        # 0.1.0a19 downloaded right here and kept a failure
    (broken / '.cache').mkdir()
    own, whole = _put(service, 'ann/own'), _put(service, 'ann/whole', 'ann/whole')
    (whole / '.cache').mkdir()
    service.status()
    assert not stopped.exists() and not broken.exists() and own.exists() and whole.exists()


def test_every_code_of_dictation_has_words_in_both_languages():
    code = ''.join((ROOT / 'amemo' / path).read_text('utf-8')
                   for path in ('speech.py', 'speech_models.py', 'service/http_speech.py'))
    codes = set(re.findall(r"'(speech_[a-z_]+)'", code))
    assert {'speech_model_ggml', 'speech_model_original', 'speech_download_damaged', 'speech_no_space'} <= codes
    for lang in ('ru', 'en'):
        texts = json.loads((ROOT / 'web/src/i18n' / f'{lang}.json').read_text('utf-8'))['speech']['errors']
        assert not codes - set(texts), lang
