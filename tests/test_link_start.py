"""Which end a link starts in: the rules alone, without a
database (link_review.link_start)."""
import uuid

import pytest

from amemo.link_review import link_start

A, B = uuid.UUID(int=1), uuid.UUID(int=2)


@pytest.mark.parametrize("own, symmetric, ends", [
    ({A, B}, False, (A, B)), ({A, B}, True, (A, B)),
    ({A}, False, (A, B)), ({A}, True, (A, B)),            # it starts in the own record already
    ({B}, True, (B, A)),                                  # the same relation, turned round
    ({B}, False, None),                                   # turned round, it would say something else
    (set(), False, None), (set(), True, None)])
def test_a_link_starts_in_an_own_record(own, symmetric, ends):
    assert link_start(A, B, own, symmetric) == ends
