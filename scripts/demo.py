"""Make a silent, captioned walkthrough from source-matched native CI screenshots.

This is a sequence of screenshots, not a recording of physical devices.
"""
import shutil
import subprocess
import sys
import textwrap
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont


def make(root):
    root = Path(root)
    frames = root / "demo-frames"
    frames.mkdir(exist_ok=False)
    fonts = [Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"), Path("C:/Windows/Fonts/segoeui.ttf")]
    font_path = next(path for path in fonts if path.exists())
    font = lambda size: ImageFont.truetype(str(font_path), size)
    steps = [
        ("windows/1-home.png", "Choose what to share", "The actual Windows app, with an Arabic interface and explicit receiving controls."),
        ("windows/2-request.png", "Approve an incoming transfer", "This request comes from a Rust test peer running on the CI host, not a physical phone."),
        ("windows/3-received.png", "Check the received files", "The automated test verifies a 60 MB sample, an Arabic folder name, and preserved file dates."),
        ("windows/5-compare.png", "Compare pairing numbers", "The test drives the Windows interface through device pairing before sending to the test peer."),
        ("windows/6-sent.png", "Verify the outgoing transfer", "The peer checks the received bytes. CI results do not establish real Wi-Fi speed or discovery."),
        ("android/9-arabic-home.png", "Android, in Arabic too", "This is the actual Kotlin app on an Android emulator. Physical phone-to-PC testing is still needed."),
    ]
    transcript = ["HiSend — automated app walkthrough", "Silent sequence of actual CI screenshots. Windows runner and Rust test peer; Android emulator. Not physical-device footage.", ""]
    captions = ["WEBVTT", ""]
    playlist = []
    for i, (source, title, description) in enumerate(steps):
        image = Image.new("RGB", (1280, 720), "#142329")
        draw = ImageDraw.Draw(image)
        draw.text((44, 32), "HiSend", font=font(38), fill="#91DBBF")
        draw.text((44, 90), "AUTOMATED APP WALKTHROUGH", font=font(16), fill="#AEC3C8")
        draw.text((44, 160), f"{i + 1:02} / {len(steps):02}", font=font(24), fill="#91DBBF")
        y = 214
        for line in textwrap.wrap(title, width=23):
            draw.text((44, y), line, font=font(31), fill="#EDF5F5")
            y += 44
        y += 16
        for line in textwrap.wrap(description, width=40):
            draw.text((44, y), line, font=font(21), fill="#AEC3C8")
            y += 32
        screenshot = Image.open(root / "screens" / source).convert("RGB")
        screenshot.thumbnail((650, 570), Image.Resampling.LANCZOS)
        image.paste(screenshot, (594 + (650 - screenshot.width) // 2, 80 + (570 - screenshot.height) // 2))
        draw.line((44, 660, 1236, 660), fill="#39535C", width=2)
        draw.text((44, 682), "Actual CI screenshots · Test peer / emulator · Physical-device validation pending", font=font(17), fill="#AEC3C8")
        name = f"frame-{i}.png"
        image.save(frames / name)
        playlist.extend([f"file '{name}'", "duration 8"])
        transcript.append(f"{i * 8:02}s–{(i + 1) * 8:02}s: {title}. {description}")
        timestamp = lambda seconds: f"00:{seconds // 60:02}:{seconds % 60:02}.000"
        captions.extend([f"{timestamp(i * 8)} --> {timestamp((i + 1) * 8)}", title + ". " + description, ""])
    playlist.append(f"file 'frame-{len(steps) - 1}.png'")
    (frames / "frames.txt").write_text("\n".join(playlist) + "\n")
    (root / "demo-transcript.txt").write_text("\n".join(transcript) + "\n", encoding="utf-8")
    (root / "demo.vtt").write_text("\n".join(captions) + "\n", encoding="utf-8")
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        import imageio_ffmpeg
        ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    subprocess.run([ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "1", "-i", str(frames / "frames.txt"), "-t", str(len(steps) * 8), "-vf", "fps=24,format=yuv420p", "-c:v", "libx264", "-crf", "23", "-movflags", "+faststart", "-an", str(root / "HiSend-demo.mp4")], check=True)
    print("Created a 48-second silent screenshot walkthrough with transcript and captions")


if __name__ == "__main__":
    make(sys.argv[1])
