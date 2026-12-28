"""A window of the person after a restart of the service (session.Guard): its cookie is of an earlier start. A write of
the window never goes in as one of the model, a read is answered and marked, one GET /session makes the window the
person's again. Without a database: the guard decides before any handler."""
import pytest
from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.responses import JSONResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from amemo import settings
from amemo.service import problems, session
from conftest import SERVICE_URL

PAGE = {"Sec-Fetch-Site": "same-origin", "Origin": SERVICE_URL}     # as a browser marks a request of the own page
SUBMIT, SESSION = "/api/v1/submit", "/api/v1/session"
WRITES = [("POST", SUBMIT, {"json": {}}), ("DELETE", "/api/v1/folders/x", {}),
          ("PATCH", "/api/v1/records/x/folder", {"json": {}}), ("PUT", "/api/v1/settings", {"json": {}}),
          ("POST", "/api/v1/objects", {"files": {"file": ("a.txt", b"text")}})]


@pytest.fixture()
def restarted(tmp_path):
    """A client with the cookie of the first start of the service that talks to the second, and who wrote there."""
    own = settings.load({"AMEMO_DSN": "postgresql:///none", "HOME": str(tmp_path), "USER": "ann"})
    written: list[str] = []

    def write(request):
        written.append(request.state.agent)
        return JSONResponse({"agent": request.state.agent})

    def who(request):
        session.grant(request)
        return JSONResponse({"agent": request.state.agent})

    def start(secret):
        routes = [Route(SESSION, who), Route("/api/v1/records", lambda r: JSONResponse({"agent": r.state.agent})),
                  Route("/api/v1/own", lambda r: JSONResponse({"done": session.person_only(r, "this")}))]
        routes += [Route(path, write, methods=[method]) for method, path, _ in WRITES]
        app = Starlette(routes=routes, middleware=[Middleware(session.Guard, settings=own, secret=secret)],
                        exception_handlers={problems.Problem: problems.handle})
        app.state.team = False
        return TestClient(app, base_url=SERVICE_URL)

    first, second = start("first"), start("second")
    assert first.get(SESSION, headers=PAGE).json() == {"agent": "person:ann"}
    second.cookies = first.cookies
    return second, written


def test_a_write_of_a_window_opened_before_the_restart_is_refused_and_not_signed_by_the_model(restarted):
    client, written = restarted
    for method, path, body in WRITES:
        refused = client.request(method, path, headers=PAGE, **body)
        assert (refused.status_code, refused.json()["code"]) == (403, "session_old"), (method, path)
    assert written == []
    # one GET /session is enough: the same request is the person's
    assert client.get(SESSION, headers=PAGE).json() == {"agent": "person:ann"}
    assert client.post(SUBMIT, json={}, headers=PAGE).json() == {"agent": "person:ann"} and written == ["person:ann"]


def test_a_read_of_such_a_window_is_answered_as_before_and_says_that_the_cookie_is_old(restarted):
    client, _ = restarted
    read = client.get("/api/v1/records", headers=PAGE)
    assert read.json() == {"agent": "model:local"} and read.headers["x-amemo-session"] == "old"
    refused = client.get("/api/v1/own", headers=PAGE)                    # only the person reads this one
    assert refused.json()["code"] == "person_required" and refused.headers["x-amemo-session"] == "old"
    fresh = client.get(SESSION, headers=PAGE)
    assert "set-cookie" in fresh.headers and "x-amemo-session" not in fresh.headers
    read = client.get("/api/v1/records", headers=PAGE)
    assert read.json() == {"agent": "person:ann"} and "x-amemo-session" not in read.headers


def test_programs_and_a_page_without_a_cookie_write_as_before(restarted):
    client, written = restarted
    # the cookie alone is no page, and a request that names its agent is the one of that agent
    assert client.post(SUBMIT, json={}).status_code == 200
    assert client.post(SUBMIT, json={}, headers={**PAGE, "X-Amemo-Agent": "model:helper"}).status_code == 200
    client.cookies.clear()
    for headers in ({}, {"X-Amemo-Agent": "model:helper"}, PAGE):
        answer = client.post(SUBMIT, json={}, headers=headers)
        assert answer.status_code == 200 and "x-amemo-session" not in answer.headers
    assert set(written) == {"model:local"} and len(written) == 5
