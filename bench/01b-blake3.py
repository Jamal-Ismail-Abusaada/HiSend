"""BLAKE3 (official Rust crate through its Python binding) vs hashlib SHA-256.

Each sample gives a wall-clock rate and a rate per CPU second of this process; the second
is much less sensitive to other programs using the machine.

Needs: pip install blake3 (use a virtual environment).
"""
import hashlib, json, os, statistics, sys, time
from datetime import datetime, timezone
from pathlib import Path
from blake3 import blake3, __version__ as b3v

SIZES = [16 * 1024, 1024 * 1024, 4 * 1024 * 1024]
REPS = int(os.environ.get("REPS", 5))
RUN = os.environ.get("RUN", "run1")
TARGET_S = 0.25
ALGOS = {
    "sha256 (hashlib)": lambda: hashlib.sha256(),
    "blake3 1 thread": lambda: blake3(max_threads=1),
    "blake3 2 threads": lambda: blake3(max_threads=2),
    "blake3 4 threads": lambda: blake3(max_threads=4),
}

def sample(make, buf):
    h = make()
    for _ in range(5):
        h.update(buf)
    n, c0, t0 = 0, time.process_time(), time.perf_counter()
    while True:
        h.update(buf); n += len(buf)
        t = time.perf_counter() - t0
        if t >= TARGET_S:
            return n / 1e6 / t, n / 1e6 / max(time.process_time() - c0, 1e-9)

acc = {}
for _ in range(REPS):
    for size in SIZES:
        buf = os.urandom(size)
        for name, make in ALGOS.items():
            acc.setdefault(name, {}).setdefault(size, []).append(sample(make, buf))

def st(xs):
    q = statistics.quantiles(xs, n=4, method="inclusive")
    return dict(median=round(q[1], 1), min=round(min(xs), 1), max=round(max(xs), 1), iqr=round(q[2] - q[0], 1),
                n=len(xs), samples=[round(x, 1) for x in xs])

results = {n: {str(s): dict(perWallSecond=st([w for w, _ in x]), perCpuSecond=st([c for _, c in x]))
               for s, x in by.items()} for n, by in acc.items()}
for n, by in results.items():
    print(f"{n:20}", {f"{int(s) // 1024}K": (v["perWallSecond"]["median"], v["perCpuSecond"]["median"]) for s, v in by.items()}, "(wall, cpu)")
out = Path(__file__).parent / "results" / f"blake3.{RUN}.json"
out.parent.mkdir(exist_ok=True)
out.write_text(json.dumps(dict(benchmark="blake3", run=RUN, date=datetime.now(timezone.utc).isoformat(),
    backgroundCpuPctBefore=os.environ.get("BG_CPU"),
    unit="MB/s", python=sys.version.split()[0], blake3_binding=b3v,
    caveat="Python binding on a shared, loaded laptop. Relative indicators only.", results=results), indent=2), encoding="utf-8")
print("saved", out)
