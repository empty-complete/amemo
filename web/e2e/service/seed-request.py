"""Two open requests of a program for a file (lit-16 document-request.spec.ts), as a citation by an absolute path
leaves them (file_requests.ask): the paths are the arguments. Nothing is read here."""

import os
import sys

from amemo import db, file_requests

if __name__ == "__main__":
    with db.connect(os.environ["AMEMO_DSN"]) as conn, conn.transaction():
        for path in sys.argv[1:]:
            file_requests.ask(conn, path, "model:e2e")
    print("ok")
