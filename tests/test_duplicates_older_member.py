"""Рецензия PR #197, L1: участник со старой версией получает объединение (связь merged_into неизвестного ему вида,
причину очереди duplicate). Старый выпуск в CI не запустить вместе с новым сервером (см. план, «Что CI не
проверяет»); здесь — что эта и следующие версии показывают: документы отложены, копия просит обновиться."""
from amemo import sync


def test_reasons_of_an_unknown_code_ask_to_update():
    fk = 'insert or update on table "link" violates foreign key constraint "link_rel_scheme_rel_fkey"'
    check = 'new row for relation "review_item" violates check constraint "review_item_reason_check"'
    assert sync.needs_update([fk]) and sync.needs_update([check])
    assert not sync.needs_update(["the record of this revision is not on this device"])
