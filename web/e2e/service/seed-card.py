"""Four open proposals for one card (lit-18 document-card.spec.ts), as Zotero, AI, a pattern and the file would make
them; the card id is the first argument. Only the proposals are written: the card itself comes from «Добавить»."""

import os
import sys
import uuid

from amemo import card_proposals, db

OFFERS = [
    ("zotero", {"title": {"value": "Wind loads on building facades"}}),
    ("agent", {"publisher": {"value": "Стройиздат"}}),
    ("pattern", {"issued": {"value": {"date-parts": [[2019]]}}}),
    ("file", {"volume": {"value": "12"}}),
]

if __name__ == "__main__":
    card = uuid.UUID(sys.argv[1])
    with db.connect(os.environ["AMEMO_DSN"]) as conn, conn.transaction():
        for origin, fields in OFFERS:
            card_proposals.offer(conn, card, fields, origin)
    print("ok")
