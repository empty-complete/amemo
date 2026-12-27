"""Probe only: where the time of sending 2000 records goes. Not part of the release."""
import collections
import os
import re
import signal
import subprocess
import time
from pathlib import Path

import live
from l01_exchange import _write
from live import log, step, unique

PG = os.environ["CLOUD_MEMBERS_PG"]


def out(*a, **k):
    return subprocess.run([str(x) for x in a], capture_output=True, text=True, **k)


TOP = ("SELECT round(total_exec_time)::bigint AS ms, calls, round((total_exec_time/calls)::numeric, 3) AS mean, "
       "round(max_exec_time::numeric, 1) AS max, rows, shared_blks_hit AS hit, shared_blks_read AS read, "
       "left(regexp_replace(query, '\\s+', ' ', 'g'), 420) AS q FROM pg_stat_statements s JOIN pg_database d "
       "ON d.oid = s.dbid WHERE d.datname = '{db}' ORDER BY total_exec_time DESC LIMIT 45")
SUM = ("SELECT round(sum(total_exec_time)) AS all_ms, sum(calls) AS calls FROM pg_stat_statements s JOIN pg_database d "
       "ON d.oid = s.dbid WHERE d.datname = '{db}'")


def spy(pid, name):
    f = live.WORK / f"{name}.raw"
    p = subprocess.Popen(["sudo", os.environ["PYSPY"], "record", "-p", str(pid), "-r", "40", "-d", "900", "-f", "raw",
                          "--idle", "--nonblocking", "-o", str(f)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                         text=True)
    return p, f


def unspy(p, f, want, rate=40):
    out("sudo", "pkill", "-INT", "-f", f"{f}")
    try:
        text = p.communicate(timeout=60)[0]
    except subprocess.TimeoutExpired:
        p.kill()
        text = "py-spy did not stop"
    if not f.exists():
        log(f"no profile {f}: {text[-800:]}")
        return
    out("sudo", "chmod", "a+r", f)
    inc, own, edges, total = collections.Counter(), collections.Counter(), collections.Counter(), 0
    for line in f.read_text(errors="replace").splitlines():
        stack, _, n = line.rpartition(" ")
        if not any(w in stack for w in want) or not n.isdigit():
            continue
        n = int(n)
        frames = [re.sub(r":\d+\)$", ")", x) for x in stack.split(";")]
        lines = stack.split(";")
        total += n
        for x in set(frames):
            inc[x] += n
        own[frames[-1]] += n
        ours = [x for x in lines if "amemo/" in x]
        for x in set(ours):
            edges[x] += n
    log(f"::group::{f.name}: {total / rate:.1f} s in {want}")
    log("--- inclusive, by function")
    for k, v in inc.most_common(70):
        log(f"{v / rate:8.1f}  {k[-150:]}")
    log("--- inclusive, by line of amemo")
    for k, v in edges.most_common(60):
        log(f"{v / rate:8.1f}  {k[-150:]}")
    log("--- own time")
    for k, v in own.most_common(25):
        log(f"{v / rate:8.1f}  {k[-150:]}")
    log("::endgroup::")


def plans(text, name, n=14):
    """The slow plans of auto_explain, one per query text, by the total of their durations."""
    found = collections.defaultdict(list)
    for m in re.finditer(r"duration: ([\d.]+) ms  plan:\n(.*?)(?=\n\d{4}-\d\d-\d\d |\Z)", text, re.S):
        body = m.group(2)
        q = re.sub(r"\s+", " ", body.split("(cost=")[0])[:260]
        found[q].append((float(m.group(1)), body))
    log(f"::group::{name}: slow plans ({sum(map(len, found.values()))})")
    for q, got in sorted(found.items(), key=lambda x: -sum(d for d, _ in x[1]))[:n]:
        got.sort(key=lambda g: g[0])
        log(f"=== {sum(d for d, _ in got):.0f} ms in {len(got)} calls: {q}")
        log(re.sub(r"Query Parameters: .*", "", got[-1][1])[:6000])
    log("::endgroup::")


def run(world):
    how = os.environ.get("PROFILE_HOW", "plain")
    many = int(os.environ.get("CLOUD_LOAD_MANY", "2000"))
    tag = unique("нагрузка").replace(" ", "-")
    server = world.server
    with step("one member"):
        fast = world.member("l1fast", "Фаина")
        fast.connect(server.invite(role="member"))
    with step(f"writes {many}"):
        t0 = time.monotonic()
        _write(fast, tag, "a", many)
        log(f"writes: {time.monotonic() - t0:.1f} s")
    fast.idle()
    log(out("psql", f"{PG}/postgres", "-At", "-F", " | ", "-c", TOP.format(db="l1fast").replace("45", "12")).stdout)
    if how == "analyzed":
        fast.sql("ANALYZE")
        server.sql("ANALYZE")
    tables = ("SELECT s.relname, n_live_tup, n_dead_tup, c.reltuples, last_autoanalyze, last_autovacuum FROM "
              "pg_stat_user_tables s JOIN pg_class c ON c.oid = s.relid WHERE n_live_tup > 100 ORDER BY 2 DESC")
    log("before:\n" + fast.sql(tables))
    log(out("psql", f"{PG}/postgres", "-qc", "SELECT pg_stat_statements_reset()").stderr)
    server.sql("CREATE EXTENSION IF NOT EXISTS pg_stat_statements")
    server.sql("SELECT pg_stat_statements_reset()")
    pid = server.run("ps", "-q", "amemo", quiet=True).stdout.strip()
    pid = out("docker", "inspect", "-f", "{{.State.Pid}}", pid).stdout.strip()
    spies = [(*spy(fast.process.pid, "member"), ("_exchange", "exchange")), (*spy(pid, "server"), ("push", "changes"))]
    time.sleep(3)
    since = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    with step(f"sends {many} ({how})"):
        t0 = time.monotonic()
        fast.exchange()
        log(f"::notice title=sends {many} ({how})::{time.monotonic() - t0:.1f} s")
    for p, f, want in spies:
        unspy(p, f, want)
    log("after:\n" + fast.sql(tables))
    log("after, server:\n" + server.sql(tables))
    log("::group::member: statements")
    log(out("psql", f"{PG}/postgres", "-x", "-c", SUM.format(db="l1fast")).stdout)
    log(out("psql", f"{PG}/postgres", "-At", "-F", " | ", "-c", TOP.format(db="l1fast")).stdout)
    log("::endgroup::")
    log("::group::server: statements")
    log(server.sql(SUM.format(db="amemo")))
    log(server.sql(TOP.format(db="amemo")))
    log("::endgroup::")
    got = out("docker", "logs", "--since", since, os.environ["MEMBERS_PG_ID"])
    plans(got.stdout + got.stderr, "member")
    dbid = server.run("ps", "-q", "db", quiet=True).stdout.strip()
    got = out("docker", "logs", "--since", since, dbid)
    plans(got.stdout + got.stderr, "server")
    lines = [x for x in Path(fast.log_file).read_text(errors="replace").splitlines()[-40:]]
    log("::group::log of the member\n" + "\n".join(lines) + "\n::endgroup::")
