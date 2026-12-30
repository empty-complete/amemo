"""How slow this machine is. The runners of GitHub differ about twice from one run to the next, so a bound on time is
stretched by the time one and the same query takes on the machine: a slower query of ours is still seen."""
import time

USUAL = 0.30                                    # seconds of the query on the usual runner
MOST = 2.5
WORK = ("SELECT count(*) FROM (SELECT md5(i::text) AS word FROM generate_series(1, 200000) i ORDER BY word OFFSET 0) "
        "AS sorted")


def pace(conn) -> float:
    took = []
    for _ in range(5):
        start = time.perf_counter()
        conn.execute(WORK).fetchone()
        took.append(time.perf_counter() - start)
    slow = min(MOST, max(1.0, min(took) / USUAL))
    print(f"pace of this machine: {min(took):.3f} s, the bounds are stretched {slow:.2f} times")
    return slow
