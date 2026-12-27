"""Dictation settings and transient, bounded audio for local inference."""
from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route

from .. import api, speech
from . import problems
from .http_v1 import _body, _stream, BODY_TOTAL


def _owner(request: Request) -> speech.Speech:
    if not api.is_owner(request.state.agent, request.state.can_write, request.app.state.settings.agent):
        raise problems.Problem(403, 'forbidden', 'Dictation requires a writable owner session.')
    return request.app.state.speech


async def _call(fn, *args, status=200):
    try:
        return JSONResponse(await run_in_threadpool(fn, *args), status_code=status, headers={'Cache-Control': 'no-store'})
    except speech.SpeechError as exc:
        raise problems.Problem(exc.status, exc.code, str(exc), **exc.extra) from None


async def settings(request: Request):
    service = _owner(request)
    if request.method == 'PUT':
        return await _call(service.configure, await _body(request))
    return await _call(service.status)


async def download(request: Request):
    service = _owner(request)
    body = await _body(request)
    return await _call(service.install, body.get('model'), status=202)


async def check(request: Request):
    service = _owner(request)
    body = await _body(request)
    return await _call(service.check, body.get('link'))


async def cancel(request: Request):
    return await _call(_owner(request).cancel)


async def remove(request: Request):
    service = _owner(request)
    body = await _body(request)
    return await _call(service.remove, body.get('model'))


async def transcribe(request: Request):
    service = _owner(request)
    body = bytearray()
    async for chunk in _stream(request, total=BODY_TOTAL):
        if len(body) + len(chunk) > speech.MAX_BYTES:
            raise problems.Problem(413, 'speech_audio_too_long', 'The recording exceeds three minutes.')
        body.extend(chunk)
    # part=1: the words while the person speaks; it gives way to the last recognition
    return await _call(service.transcribe, bytes(body), request.query_params.get('part') == '1')


async def warm(request: Request):
    return await _call(_owner(request).warm, status=202)


ROUTES = [Route('/api/v1/speech', settings, methods=['GET', 'PUT']),
          Route('/api/v1/speech/models', download, methods=['POST']),
          Route('/api/v1/speech/models/check', check, methods=['POST']),
          Route('/api/v1/speech/models/cancel', cancel, methods=['POST']),
          Route('/api/v1/speech/models/remove', remove, methods=['POST']),
          Route('/api/v1/speech/warm', warm, methods=['POST']),
          Route('/api/v1/speech/transcribe', transcribe, methods=['POST'])]
