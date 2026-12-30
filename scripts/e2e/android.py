"""Drives the real Android app on an emulator against a real second device (the `peer` example)."""
import hashlib, os, re, subprocess, sys, time
import xml.etree.ElementTree as ET

PEER, APK, SHOTS = sys.argv[1:4]
APP = "app.hisend.trial"
os.makedirs(SHOTS, exist_ok=True)
os.makedirs("e2e/out", exist_ok=True)

def adb(*args, check=True):
    r = subprocess.run(["adb", *args], capture_output=True)
    if check and r.returncode: raise SystemExit(f"adb {args}: {r.stderr.decode()}{r.stdout.decode()}")
    return r.stdout

def nodes():
    adb("shell", "uiautomator", "dump", "/sdcard/ui.xml", check=False)
    try: root = ET.fromstring(adb("exec-out", "cat", "/sdcard/ui.xml", check=False))
    except ET.ParseError: return []
    return [(n.get("text") or n.get("content-desc") or "", n.get("class"), [int(v) for v in re.findall(r"-?\d+", n.get("bounds"))]) for n in root.iter("node")]

def find(pattern, wait=40):
    end = time.time() + wait
    while time.time() < end:
        seen = nodes()
        for text, kind, box in seen:
            if re.search(pattern, text) or kind == pattern: return text, box
        time.sleep(0.5)
    shot("missing")
    raise SystemExit(f"never saw {pattern!r}; screen has {[t for t, _, _ in seen if t]}")

def tap(pattern, wait=40):
    text, (x1, y1, x2, y2) = find(pattern, wait)
    adb("shell", "input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))
    time.sleep(0.8)
    return text

def shot(name):
    open(f"{SHOTS}/{name}.png", "wb").write(adb("exec-out", "screencap", "-p"))

sha = lambda b: hashlib.sha256(b).hexdigest()
passed = []
def ok(what, good):
    print(("PASS " if good else "FAIL ") + what, flush=True)
    if not good: shot("failed"); raise SystemExit(1)
    passed.append(what)

# A slow test machine can make Android's own screens hang. Their error windows would cover the app.
adb("shell", "settings", "put", "global", "hide_error_dialogs", "1")
for _ in range(30):
    if float(adb("shell", "cat", "/proc/loadavg").split()[0]) < 4: break
    time.sleep(3)
adb("install", "-r", APK)
adb("logcat", "-c")
adb("shell", "pm", "grant", APP, "android.permission.POST_NOTIFICATIONS", check=False)
adb("shell", "am", "start", "-W", "-n", f"{APP}/app.hisend.MainActivity")
find("^Nearby devices can send"); shot("1-home")
ok("the app starts and receiving is on", True)

# 1. The phone receives.
big, note = os.urandom(20_000_000), "ملاحظة\n".encode()
open("e2e/out/big.bin", "wb").write(big); open("e2e/out/صورة العيد.txt", "wb").write(note)
os.utime("e2e/out/big.bin", (1_600_000_000, 1_600_000_000))
adb("forward", "tcp:6000", "tcp:47655")
out = subprocess.Popen([PEER, "send", "127.0.0.1:6000", "e2e/out/big.bin", "e2e/out/صورة العيد.txt"], stdout=subprocess.PIPE, text=True)
find("wants to send you 2 files", 60); shot("2-request")
ok("nothing is visible before consent", b"big" not in adb("shell", "ls", "/sdcard/Download/HiSend", check=False))
tap("^Accept$")
find("received everything intact", 90); shot("3-received")
print(out.communicate(timeout=60)[0]); ok("the sender saw success", out.returncode == 0)
adb("pull", "/sdcard/Download/HiSend", "e2e/phone")
got = {n: open(f"e2e/phone/{n}", "rb").read() for n in os.listdir("e2e/phone")}
print("INFO on the phone:", {n: len(b) for n, b in got.items()})
ok("20 MB arrived byte for byte", got.get("big.bin") == big)
ok("an Arabic name arrived byte for byte", got.get("صورة العيد.txt") == note)
print("INFO modified time kept:", adb("shell", "stat", "-c", "%Y", "/sdcard/Download/HiSend/big.bin").strip() == b"1600000000")
tap("^Yes, it.s mine$"); tap("^Done$")

# 2. A device marked as mine is not asked about again.
out = subprocess.Popen([PEER, "send", "127.0.0.1:6000", "e2e/out/big.bin"], stdout=subprocess.PIPE, text=True)
print(out.communicate(timeout=90)[0]); ok("my own device sends without a question", out.returncode == 0)
ok("a repeated name does not replace the first file", len(adb("shell", "ls", "/sdcard/Download/HiSend").split(b"big")) == 3)

# 3. The phone sends a photo that has its place stored inside.
from PIL import Image
import piexif
gps = {piexif.GPSIFD.GPSLatitudeRef: "N", piexif.GPSIFD.GPSLatitude: ((31, 1), (46, 1), (0, 1)), piexif.GPSIFD.GPSLongitudeRef: "E", piexif.GPSIFD.GPSLongitude: ((35, 1), (12, 1), (0, 1))}
Image.effect_noise((1200, 900), 60).convert("RGB").save("e2e/photo.jpg", quality=95, exif=piexif.dump({"GPS": gps}))
photo = open("e2e/photo.jpg", "rb").read()
adb("shell", "mkdir", "-p", "/sdcard/DCIM/Camera"); adb("push", "e2e/photo.jpg", "/sdcard/DCIM/Camera/photo.jpg")
adb("shell", "content", "call", "--uri", "content://media", "--method", "scan_volume", "--arg", "external_primary", check=False)
for p in ("READ_MEDIA_IMAGES", "READ_MEDIA_VIDEO", "ACCESS_MEDIA_LOCATION", "READ_MEDIA_VISUAL_USER_SELECTED"): adb("shell", "pm", "grant", APP, f"android.permission.{p}", check=False)
os.makedirs("e2e/in", exist_ok=True)
out = subprocess.Popen([PEER, "receive", "e2e/in", "7000"], stdout=subprocess.PIPE, text=True)
adb("shell", "am", "start", "-W", "-n", f"{APP}/app.hisend.MainActivity")
tap("^Send$"); shot("4-what"); tap("^Photos and videos$"); tap("^photo.jpg$"); shot("5-gallery"); tap(r"^Next \(1\)$")
shot("6-devices"); tap("see the device"); tap("android.widget.EditText")
adb("shell", "input", "text", "10.0.2.2:7000"); adb("shell", "input", "keyevent", "BACK"); tap("^Connect$")
find("show the same number"); shot("7-compare"); tap("^Yes, same number$")
find("Everything arrived intact", 60); shot("8-sent")
print(out.communicate(timeout=60)[0]); ok("the receiver saw success", out.returncode == 0)
got = open("e2e/in/photo.jpg", "rb").read()
ok("the photo left the phone byte for byte, place included", got == photo)
adb("shell", "cmd", "locale", "set-app-locales", APP, "--locales", "ar", check=False)
time.sleep(3); tap("^تم$", 15); find("يمكن للأجهزة القريبة"); time.sleep(1); shot("9-arabic-home")
tap("^إرسال$"); time.sleep(1); shot("10-arabic-what"); adb("shell", "input", "keyevent", "BACK")
adb("shell", "cmd", "uimode", "night", "yes"); find("يمكن للأجهزة القريبة"); tap("^الإعدادات$"); time.sleep(1); shot("11-arabic-dark-settings")
ok("no crash was logged", b"FATAL EXCEPTION" not in adb("logcat", "-d", "-s", "AndroidRuntime:E", "DEBUG:F"))
print(f"{len(passed)} checks passed")
