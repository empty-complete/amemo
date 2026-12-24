"""Probe only: sum the --durations=0 lines of a pytest log by phase and by file."""
import re
import sys
from collections import defaultdict

phase = defaultdict(float)
by_file = defaultdict(lambda: defaultdict(float))
for line in open(sys.argv[1], encoding="utf-8", errors="replace"):
    m = re.match(r"\s*([\d.]+)s (setup|call|teardown)\s+(\S+?)::", line)
    if m:
        t, ph, f = float(m[1]), m[2], m[3]
        phase[ph] += t
        by_file[f][ph] += t
print({k: round(v) for k, v in phase.items()}, "total", round(sum(phase.values())))
for f, d in sorted(by_file.items(), key=lambda kv: -sum(kv[1].values()))[:40]:
    print(f"{sum(d.values()):8.1f}  setup {d['setup']:7.1f}  call {d['call']:7.1f}  teardown {d['teardown']:6.1f}  {f}")
