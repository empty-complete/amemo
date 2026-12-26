"""read-7 witness-programs-2: a new revision takes its witnesses only after its source rows are written (the witness
is placed by them); test_witness.test_p10_2 runs the whole road in CI. No database."""
import inspect

from amemo import sync


def test_a_new_revision_takes_witnesses_after_its_sources():
    code = inspect.getsource(sync._Apply.revision)
    assert code.index("INSERT INTO source") < code.rindex("self._witnesses(d, local)")
    assert "witness" not in inspect.getsource(sync._Apply._signatures)
