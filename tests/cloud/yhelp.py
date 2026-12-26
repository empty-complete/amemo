"""One Yjs edit for the cloud scenarios (s23): run with the python of a member's venv, where pycrdt is installed.
stdin: {"state": base64 of the whole document or "", "client": n, "at": index, "remove": n, "insert": text}
stdout: {"update": base64 of the edit, "state": base64 of the whole document after it, "text": the text}."""
import base64
import json
import sys

import pycrdt

job = json.load(sys.stdin)
doc = pycrdt.Doc(client_id=job["client"])
doc["body"] = text = pycrdt.Text()
if job.get("state"):
    doc.apply_update(base64.b64decode(job["state"]))
for extra in job.get("take") or []:
    doc.apply_update(base64.b64decode(extra))
old, before = str(text), doc.get_state()
start = len(old[:job.get("at", 0)].encode())
stop = len(old[:job.get("at", 0) + job.get("remove", 0)].encode())
with doc.transaction():
    if stop > start:
        del text[start:stop]
    if job.get("insert"):
        text.insert(start, job["insert"])
print(json.dumps({"update": base64.b64encode(doc.get_update(before)).decode(),
                  "state": base64.b64encode(doc.get_update()).decode(), "text": str(text)}, ensure_ascii=False))
