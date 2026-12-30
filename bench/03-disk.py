"""Sequential disk throughput on Windows, bypassing the file cache (FILE_FLAG_NO_BUFFERING).

Also measures ordinary buffered writes followed by a flush, which is what an app really does.
"""
import ctypes, json, mmap, os, statistics, tempfile, time
from ctypes import wintypes as w
from datetime import datetime, timezone
from pathlib import Path

REPS, RUN = int(os.environ.get("REPS", 5)), os.environ.get("RUN", "run1")
SIZE = int(os.environ.get("DISK_MIB", 900)) * 1024 * 1024
TMP = Path(os.environ.get("HISEND_BENCH_TMP", Path(tempfile.gettempdir()) / "hisend-bench"))
TMP.mkdir(parents=True, exist_ok=True)
F = str(TMP / "disk.bin")
k = ctypes.WinDLL("kernel32", use_last_error=True)
k.CreateFileW.restype = w.HANDLE
k.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, ctypes.c_void_p, w.DWORD, w.DWORD, w.HANDLE]
for f in (k.ReadFile, k.WriteFile):
    f.argtypes = [w.HANDLE, ctypes.c_void_p, w.DWORD, ctypes.POINTER(w.DWORD), ctypes.c_void_p]
k.CloseHandle.argtypes = k.FlushFileBuffers.argtypes = [w.HANDLE]
READ, WRITE, NO_BUF, SEQ = 0x80000000, 0x40000000, 0x20000000, 0x08000000

def run(write, block, unbuffered):
    # Anonymous mmap memory is page aligned, as unbuffered I/O requires.
    m = mmap.mmap(-1, block)
    if write:
        m[:] = os.urandom(block)
    addr = ctypes.addressof(ctypes.c_char.from_buffer(m))
    h = k.CreateFileW(F, WRITE if write else READ, 0, None, 2 if write else 3, NO_BUF if unbuffered else SEQ, None)
    if h == w.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    n, fn, t0 = w.DWORD(), (k.WriteFile if write else k.ReadFile), time.perf_counter()
    for _ in range(SIZE // block):
        if not fn(h, addr, block, ctypes.byref(n), None) or n.value != block:
            raise ctypes.WinError(ctypes.get_last_error())
    if write:
        k.FlushFileBuffers(h)
    dt = time.perf_counter() - t0
    k.CloseHandle(h)
    return SIZE / 1e6 / dt

CASES = {}
for kib in (64, 1024, 4096):
    CASES[f"write unbuffered+flush {kib}KiB"] = (True, kib * 1024, True)
    CASES[f"read unbuffered {kib}KiB"] = (False, kib * 1024, True)
CASES["write buffered+flush 1024KiB"] = (True, 1024 * 1024, False)
acc = {n: [] for n in CASES}
try:
    for _ in range(REPS):
        for n, c in CASES.items():
            acc[n].append(run(*c))
finally:
    if os.path.exists(F):
        os.remove(F)

def st(xs):
    q = statistics.quantiles(xs, n=4, method="inclusive")
    return dict(median=round(q[1], 1), min=round(min(xs), 1), max=round(max(xs), 1), iqr=round(q[2] - q[0], 1), n=len(xs), samples=[round(x, 1) for x in xs])

res = {n: st(x) for n, x in acc.items()}
for n, v in res.items():
    print(f"{n:34} {v['median']:7} [{v['min']}..{v['max']}] MB/s")
out = Path(__file__).parent / "results" / f"disk.{RUN}.json"
out.write_text(json.dumps(dict(benchmark="disk", run=RUN, date=datetime.now(timezone.utc).isoformat(),
    backgroundCpuPctBefore=os.environ.get("BG_CPU"), unit="MB/s",
    fileBytes=SIZE, caveat="92% full consumer SSD, antivirus on, other processes active.", results=res), indent=2), encoding="utf-8")
print("saved", out)
