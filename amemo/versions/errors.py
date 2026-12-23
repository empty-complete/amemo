"""Errors of the versions of one record (plan part 3): a status and a code for the service (problem+json)."""
from __future__ import annotations


class VersionError(Exception):
    """An action about versions cannot be done now: status and code go to the answer as they are."""

    def __init__(self, message: str, *, code: str, status: int = 409, **extra):
        super().__init__(message)
        self.code, self.status, self.extra = code, status, extra


def not_ready(what: str) -> VersionError:
    return VersionError(f"{what} is not built yet", code="not_ready", status=501)
