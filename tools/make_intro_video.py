"""Generate the lightweight Santa explainer video (docs/intro.mp4) and poster (docs/intro-poster.jpg).

Uses Kokoro FastAPI (`am_santa` voice from the 2602-ha-assistant voice stack) for narration,
synthesizes subtle holiday celesta chimes, renders crisp 960x540@24fps motion graphics
matching the Holiday Song Contest palette, and encodes an ultra-lightweight faststart MP4.

Usage:
    micromamba run -n myenv python tools/make_intro_video.py
    micromamba run -n myenv python tools/make_intro_video.py --audio-dir <existing_wav_dir>
"""

import argparse
import json
import math
import shutil
import subprocess
import sys
import urllib.request
import wave
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
OUT_MP4 = DOCS / "intro.mp4"
OUT_POSTER = DOCS / "intro-poster.jpg"

KOKORO_URLS = [
    "http://192.168.0.107:8880/v1/audio/speech",
    "http://127.0.0.1:8880/v1/audio/speech",
]

BEATS = [
    ("01_intro", "Ho, ho, ho! Welcome to the Westwood Steinbrenner Song Contest! Any song is welcome, and here's how our five rounds work."),
    ("02_submit", "First, pick two songs and enter a nickname everyone will recognize. Your picks stay hidden until the reveal, and you'll have about two weeks to submit."),
    ("03_known", "Next, everyone checks off any songs on the shuffled list that they already know."),
    ("04_swap", "If too many people already know one of your songs, you can swap it out for a deeper cut."),
    ("05_vote", "Adam will let you know when it's time to vote. Then you'll have about two weeks to listen to the playlist, hand out twenty-five points, and guess who picked each song to compete for Top Detective."),
    ("06_reveal", "At the live reveal, our main prize goes to the winning song, plus prizes for most total points, most divisive song, and our top detective for the most right guesses. Let's play!"),
]

# Video parameters
W, H = 960, 540
FPS = 24
SR = 24000

# Site palette (from docs/style.css)
BG = (248, 245, 239)          # --bg #f8f5ef
SURFACE = (255, 255, 255)     # --surface #ffffff
SURFACE2 = (242, 238, 230)    # --surface-2 #f2eee6
INK = (28, 36, 32)            # --ink #1c2420
MUTED = (91, 102, 96)         # --muted #5b6660
LINE = (228, 221, 209)        # --line #e4ddd1
PINE = (31, 93, 69)           # --pine #1f5d45
PINE_DARK = (20, 64, 47)
PINE_SOFT = (227, 239, 232)   # --pine-soft #e3efe8
BERRY = (176, 42, 62)         # --berry #b02a3e
BERRY_SOFT = (248, 228, 230)  # --berry-soft #f8e4e6
GOLD = (184, 137, 42)         # --gold #b8892a
GOLD_BRIGHT = (232, 189, 88)
GOLD_SOFT = (246, 236, 213)   # --gold-soft #f6ecd5
CREAM = (252, 249, 242)

PHASES = ["Submit", "Songs we know", "Swap", "Listen & vote", "Reveal"]


def find_bin(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    candidate = Path(sys.executable).parent / "Library" / "bin" / f"{name}.EXE"
    if candidate.exists():
        return str(candidate)
    raise FileNotFoundError(f"Could not find {name} on PATH or next to Python.")


def load_font(candidates, size: int) -> ImageFont.FreeTypeFont:
    font_dir = Path(r"C:\Windows\Fonts")
    for name in candidates:
        p = font_dir / name
        if p.exists():
            return ImageFont.truetype(str(p), size)
    return ImageFont.load_default()


FONTS = {}


def get_font(style: str, size: int):
    key = (style, size)
    if key not in FONTS:
        if style == "display":
            FONTS[key] = load_font(["seguibl.ttf", "ARLRDBD.TTF", "segoeuib.ttf", "arialbd.ttf"], size)
        elif style == "bold":
            FONTS[key] = load_font(["segoeuib.ttf", "arialbd.ttf"], size)
        elif style == "semi":
            FONTS[key] = load_font(["seguisb.ttf", "segoeuib.ttf", "arial.ttf"], size)
        else:
            FONTS[key] = load_font(["segoeui.ttf", "arial.ttf"], size)
    return FONTS[key]


# ---- Easing helpers ---------------------------------------------------------------------

def clamp01(x: float) -> float:
    return 0.0 if x < 0.0 else 1.0 if x > 1.0 else x


def ease_out_cubic(t: float) -> float:
    t = clamp01(t)
    return 1.0 - (1.0 - t) ** 3


def ease_out_back(t: float, s: float = 1.5) -> float:
    t = clamp01(t)
    t1 = t - 1.0
    return 1.0 + (s + 1.0) * (t1 ** 3) + s * (t1 ** 2)


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * clamp01(t)


def lerp_color(c1, c2, t: float):
    t = clamp01(t)
    return tuple(int(round(c1[i] + (c2[i] - c1[i]) * t)) for i in range(3))


# ---- Audio synthesis & assembly ---------------------------------------------------------

def synth_beats_kokoro(audio_dir: Path, ffmpeg: str, speed: float = 1.03):
    audio_dir.mkdir(parents=True, exist_ok=True)
    kokoro_url = ""
    for url in KOKORO_URLS:
        base = url.rsplit("/audio/speech", 1)[0]
        try:
            with urllib.request.urlopen(base + "/audio/voices", timeout=4) as r:
                if r.status == 200:
                    kokoro_url = url
                    break
        except Exception:
            continue
    if not kokoro_url:
        raise RuntimeError("Kokoro TTS not reachable on 192.168.0.107:8880 or localhost:8880")

    for slug, text in BEATS:
        raw = audio_dir / f"{slug}.wav"
        trimmed = audio_dir / f"{slug}_trim.wav"
        payload = json.dumps({
            "model": "kokoro",
            "input": text,
            "voice": "am_santa",
            "response_format": "wav",
            "speed": speed,
        }).encode("utf-8")
        req = urllib.request.Request(
            kokoro_url, data=payload, headers={"Content-Type": "application/json"}, method="POST"
        )
        with urllib.request.urlopen(req, timeout=30) as r:
            raw.write_bytes(r.read())
        subprocess.run(
            [
                ffmpeg, "-y", "-i", str(raw),
                "-af",
                "silenceremove=start_periods=1:start_duration=0:start_threshold=-45dB:detection=peak,"
                "areverse,"
                "silenceremove=start_periods=1:start_duration=0:start_threshold=-45dB:detection=peak,"
                "areverse",
                "-ar", str(SR), "-ac", "1", str(trimmed),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )


def read_wav_f32(path: Path) -> np.ndarray:
    with wave.open(str(path), "rb") as wf:
        assert wf.getnchannels() == 1
        assert wf.getframerate() == SR
        raw = wf.readframes(wf.getnframes())
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def celesta_note(freq: float, dur: float, amp: float = 0.08) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float32) / SR
    env = np.minimum(t / 0.008, 1.0) * np.exp(-t * 4.2)
    sig = (
        np.sin(2 * np.pi * freq * t)
        + 0.35 * np.sin(2 * np.pi * freq * 2.0 * t) * np.exp(-t * 6.0)
        + 0.12 * np.sin(2 * np.pi * freq * 4.0 * t) * np.exp(-t * 10.0)
    )
    return (sig * env * amp).astype(np.float32)


def add_note(buf: np.ndarray, start_s: float, freq: float, dur: float = 0.7, amp: float = 0.065):
    i0 = int(start_s * SR)
    note = celesta_note(freq, dur, amp)
    i1 = min(len(buf), i0 + len(note))
    if i0 < len(buf) and i1 > i0:
        buf[i0:i1] += note[: i1 - i0]


def build_audio_track(audio_dir: Path, out_wav: Path):
    lead_in = 0.55
    gaps = [0.85, 0.80, 0.75, 0.75, 0.85]
    tail_out = 1.60

    clips = [read_wav_f32(audio_dir / f"{slug}_trim.wav") for slug, _ in BEATS]
    # Normalize each beat gently so loudness is even
    for i, c in enumerate(clips):
        peak = float(np.max(np.abs(c))) or 1.0
        clips[i] = c * (0.86 / peak)

    cursor = lead_in
    schedule = []
    for idx, ((slug, text), clip) in enumerate(zip(BEATS, clips)):
        dur = len(clip) / SR
        start = cursor
        end = start + dur
        schedule.append({"slug": slug, "text": text, "start": start, "end": end, "dur": dur})
        cursor = end + (gaps[idx] if idx < len(gaps) else 0.0)

    total_dur = cursor + tail_out
    total_samples = int(math.ceil(total_dur * SR))

    speech = np.zeros(total_samples, dtype=np.float32)
    for info, clip in zip(schedule, clips):
        i0 = int(round(info["start"] * SR))
        i1 = min(total_samples, i0 + len(clip))
        speech[i0:i1] += clip[: i1 - i0]

    # Compute per-frame RMS amplitude strictly from speech for lip-sync / voice glow
    n_frames = int(math.ceil(total_dur * FPS))
    spf = SR / FPS
    rms = np.zeros(n_frames, dtype=np.float32)
    for f in range(n_frames):
        s0 = int(f * spf)
        s1 = min(total_samples, int((f + 1) * spf))
        if s1 > s0:
            rms[f] = float(np.sqrt(np.mean(speech[s0:s1] ** 2)))
    # Normalize and smooth RMS slightly
    p95 = float(np.percentile(rms, 95)) or 0.1
    rms = np.clip(rms / (p95 * 1.1), 0.0, 1.0)
    for f in range(1, n_frames):
        rms[f] = 0.55 * rms[f] + 0.45 * rms[f - 1]

    # Subtle festive celesta intro, transition sparkles, and finale chord (very gentle!)
    fx = np.zeros(total_samples, dtype=np.float32)
    # Intro sparkle arpeggio (C5 - E5 - G5 - C6)
    for k, freq in enumerate([523.25, 659.25, 783.99, 1046.50]):
        add_note(fx, 0.04 + k * 0.09, freq, dur=0.85, amp=0.055)
    # Tiny soft transition chimes on scenes 2..5
    trans_freqs = [659.25, 783.99, 880.00, 987.77]
    for idx, freq in enumerate(trans_freqs):
        t_chime = schedule[idx + 1]["start"] - 0.18
        add_note(fx, t_chime, freq, dur=0.45, amp=0.032)
    # Reveal sparkle + upbeat finale triad on "Let's play!" / outro
    t_rev = schedule[5]["start"] - 0.15
    add_note(fx, t_rev, 783.99, dur=0.55, amp=0.04)
    add_note(fx, t_rev + 0.08, 1046.50, dur=0.65, amp=0.045)
    t_end = schedule[5]["end"] + 0.05
    for k, freq in enumerate([523.25, 659.25, 783.99, 1046.50, 1318.51]):
        add_note(fx, t_end + k * 0.075, freq, dur=1.05, amp=0.055)

    mix = np.clip(speech + fx, -0.98, 0.98)
    pcm = (mix * 32767.0).astype(np.int16)
    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())

    # Define scene boundaries cleanly mid-gap
    scene_starts = [0.0]
    for i in range(1, len(schedule)):
        scene_starts.append(0.5 * (schedule[i - 1]["end"] + schedule[i]["start"]))
    scene_starts.append(total_dur)

    return schedule, scene_starts, total_dur, n_frames, rms


# ---- Crisp supersampled vector sprites --------------------------------------------------

def make_santa_sprite(size: int, mouth_open: float = 0.0) -> Image.Image:
    """Render a charming, jolly illustrated Santa badge at 4x supersampling."""
    ss = 4
    S = size * ss
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx, cy = S // 2, int(S * 0.54)
    r = int(S * 0.36)

    # Background circular badge (soft gold/cream ring)
    pad = int(S * 0.06)
    circle_box = [pad, pad, S - pad, S - pad]
    inner = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    di = ImageDraw.Draw(inner)
    di.ellipse(circle_box, fill=(246, 236, 213, 255))

    # Red Santa coat shoulders at bottom, cleanly clipped to the circular badge
    di.chord([pad + int(S * 0.02), int(S * 0.68), S - pad - int(S * 0.02), int(S * 1.16)], 180, 360, fill=(176, 42, 62, 255))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).ellipse(circle_box, fill=255)
    img.paste(inner, (0, 0), mask)
    d = ImageDraw.Draw(img)
    d.ellipse(circle_box, outline=(232, 189, 88, 255), width=int(S * 0.028))

    # Fluffy scalloped white beard
    beard_pts = [
        (cx - int(r * 0.72), cy + int(r * 0.10)),
        (cx - int(r * 0.78), cy + int(r * 0.55)),
        (cx - int(r * 0.35), cy + int(r * 0.96)),
        (cx, cy + int(r * 1.06)),
        (cx + int(r * 0.35), cy + int(r * 0.96)),
        (cx + int(r * 0.78), cy + int(r * 0.55)),
        (cx + int(r * 0.72), cy + int(r * 0.10)),
    ]
    d.polygon(beard_pts, fill=(255, 255, 255, 255))
    # Fluffy beard puffs
    for dx, dy, pr in [
        (-0.56, 0.42, 0.32), (0.56, 0.42, 0.32),
        (-0.32, 0.72, 0.33), (0.32, 0.72, 0.33),
        (0.0, 0.80, 0.35),
    ]:
        bx, by, br = int(cx + dx * r), int(cy + dy * r), int(pr * r)
        d.ellipse([bx - br, by - br, bx + br, by + br], fill=(255, 255, 255, 255))

    # Warm face
    fx0, fy0, fx1, fy1 = cx - int(r * 0.64), cy - int(r * 0.50), cx + int(r * 0.64), cy + int(r * 0.48)
    d.ellipse([fx0, fy0, fx1, fy1], fill=(252, 217, 189, 255))

    # Ears
    for side in (-1, 1):
        ex = cx + side * int(r * 0.62)
        ey = cy + int(r * 0.02)
        er = int(r * 0.15)
        d.ellipse([ex - er, ey - er, ex + er, ey + er], fill=(246, 200, 170, 255))

    # Rosy cheeks
    for side in (-1, 1):
        chx = cx + side * int(r * 0.36)
        chy = cy + int(r * 0.14)
        chrx, chry = int(r * 0.16), int(r * 0.11)
        d.ellipse([chx - chrx, chy - chry, chx + chrx, chy + chry], fill=(240, 138, 148, 195))

    # Santa hat (red conical droop to right)
    hat_poly = [
        (cx - int(r * 0.70), cy - int(r * 0.28)),
        (cx - int(r * 0.12), cy - int(r * 1.15)),
        (cx + int(r * 0.45), cy - int(r * 1.02)),
        (cx + int(r * 0.90), cy - int(r * 0.54)),
        (cx + int(r * 0.70), cy - int(r * 0.28)),
    ]
    d.polygon(hat_poly, fill=(176, 42, 62, 255))
    # Darker red fold shading on hat
    d.polygon([
        (cx + int(r * 0.25), cy - int(r * 0.95)),
        (cx + int(r * 0.85), cy - int(r * 0.54)),
        (cx + int(r * 0.52), cy - int(r * 0.32)),
    ], fill=(146, 30, 48, 255))

    # White hat pom-pom
    px, py, pr = cx + int(r * 0.88), cy - int(r * 0.50), int(r * 0.20)
    d.ellipse([px - pr, py - pr, px + pr, py + pr], fill=(255, 255, 255, 255), outline=(232, 226, 215, 255), width=int(S * 0.008))

    # White fluffy hat trim
    trim_h = int(r * 0.26)
    d.rounded_rectangle(
        [cx - int(r * 0.74), cy - int(r * 0.42), cx + int(r * 0.74), cy - int(r * 0.42) + trim_h],
        radius=trim_h // 2,
        fill=(255, 255, 255, 255),
        outline=(232, 226, 215, 255),
        width=int(S * 0.006),
    )

    # Twinkling eyes + white eyebrows
    for side in (-1, 1):
        ex = cx + side * int(r * 0.24)
        ey = cy - int(r * 0.04)
        er = int(r * 0.085)
        d.ellipse([ex - er, ey - er, ex + er, ey + er], fill=(32, 38, 35, 255))
        # Eye sparkle
        gl = int(r * 0.032)
        d.ellipse([ex - er // 2, ey - er // 2, ex - er // 2 + gl * 2, ey - er // 2 + gl * 2], fill=(255, 255, 255, 255))
        # Fluffy white eyebrow
        d.rounded_rectangle(
            [ex - int(r * 0.14), ey - int(r * 0.21), ex + int(r * 0.14), ey - int(r * 0.11)],
            radius=int(r * 0.05),
            fill=(255, 255, 255, 255),
        )

    # Open jolly mouth (behind mustache, driven by speech RMS)
    m_h = int(lerp(r * 0.07, r * 0.26, mouth_open))
    m_w = int(lerp(r * 0.14, r * 0.22, mouth_open))
    my = cy + int(r * 0.34)
    d.ellipse([cx - m_w, my - m_h // 2, cx + m_w, my + m_h], fill=(138, 28, 44, 255))
    if mouth_open > 0.35:
        # Little cheerful tongue hint
        d.chord([cx - m_w + int(r * 0.04), my, cx + m_w - int(r * 0.04), my + m_h + int(r * 0.04)], 0, 180, fill=(214, 92, 108, 255))

    # Big curling white mustache
    for side in (-1, 1):
        mx = cx + side * int(r * 0.22)
        my_m = cy + int(r * 0.24)
        d.ellipse(
            [mx - int(r * 0.26), my_m - int(r * 0.13), mx + int(r * 0.26), my_m + int(r * 0.13)],
            fill=(255, 255, 255, 255),
        )
    # Cute rosy nose right above mustache
    nx, ny, nr = cx, cy + int(r * 0.12), int(r * 0.12)
    d.ellipse([nx - nr, ny - int(nr * 0.85), nx + nr, ny + int(nr * 0.85)], fill=(224, 114, 114, 255))
    d.ellipse([nx - nr // 2, ny - nr // 2, nx - nr // 6, ny - nr // 6], fill=(255, 210, 210, 200))

    return img.resize((size, size), Image.LANCZOS)


def make_trophy_sprite(size: int) -> Image.Image:
    ss = 4
    S = size * ss
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx = S // 2
    # Handles
    hw = int(S * 0.07)
    d.arc([int(S * 0.14), int(S * 0.18), int(S * 0.40), int(S * 0.48)], 90, 270, fill=GOLD + (255,), width=hw)
    d.arc([int(S * 0.60), int(S * 0.18), int(S * 0.86), int(S * 0.48)], 270, 90, fill=GOLD + (255,), width=hw)
    # Cup body
    d.rounded_rectangle([int(S * 0.24), int(S * 0.12), int(S * 0.76), int(S * 0.56)], radius=int(S * 0.18), fill=GOLD_BRIGHT + (255,))
    d.rectangle([int(S * 0.24), int(S * 0.12), int(S * 0.76), int(S * 0.26)], fill=GOLD_BRIGHT + (255,))
    # Highlight stripe
    d.rounded_rectangle([int(S * 0.32), int(S * 0.18), int(S * 0.39), int(S * 0.46)], radius=int(S * 0.03), fill=(255, 240, 190, 200))
    # Stem
    d.rectangle([cx - int(S * 0.06), int(S * 0.54), cx + int(S * 0.06), int(S * 0.74)], fill=GOLD + (255,))
    # Base
    d.rounded_rectangle([int(S * 0.26), int(S * 0.72), int(S * 0.74), int(S * 0.86)], radius=int(S * 0.05), fill=GOLD + (255,))
    d.rounded_rectangle([int(S * 0.20), int(S * 0.82), int(S * 0.80), int(S * 0.90)], radius=int(S * 0.04), fill=(142, 102, 26, 255))
    return img.resize((size, size), Image.LANCZOS)


def make_magnifier_sprite(size: int) -> Image.Image:
    ss = 4
    S = size * ss
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # Handle
    d.line([(int(S * 0.58), int(S * 0.58)), (int(S * 0.84), int(S * 0.84))], fill=INK + (255,), width=int(S * 0.12))
    d.ellipse([int(S * 0.78), int(S * 0.78), int(S * 0.90), int(S * 0.90)], fill=INK + (255,))
    # Rim & glass
    d.ellipse([int(S * 0.12), int(S * 0.12), int(S * 0.68), int(S * 0.68)], fill=(255, 244, 246, 255), outline=BERRY + (255,), width=int(S * 0.09))
    # Glint
    d.arc([int(S * 0.22), int(S * 0.22), int(S * 0.58), int(S * 0.58)], 200, 260, fill=(255, 255, 255, 230), width=int(S * 0.045))
    return img.resize((size, size), Image.LANCZOS)


def make_music_note_sprite(size: int, color) -> Image.Image:
    ss = 4
    S = size * ss
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    c = color + (255,)
    lw = max(4, int(S * 0.09))
    # Beam + stems
    d.line([(int(S * 0.34), int(S * 0.72)), (int(S * 0.34), int(S * 0.24))], fill=c, width=lw)
    d.line([(int(S * 0.74), int(S * 0.64)), (int(S * 0.74), int(S * 0.16))], fill=c, width=lw)
    d.polygon([
        (int(S * 0.30), int(S * 0.24)),
        (int(S * 0.78), int(S * 0.14)),
        (int(S * 0.78), int(S * 0.28)),
        (int(S * 0.30), int(S * 0.38)),
    ], fill=c)
    # Note heads
    d.ellipse([int(S * 0.14), int(S * 0.62), int(S * 0.40), int(S * 0.84)], fill=c)
    d.ellipse([int(S * 0.54), int(S * 0.54), int(S * 0.80), int(S * 0.76)], fill=c)
    return img.resize((size, size), Image.LANCZOS)


def make_lock_sprite(size: int, color) -> Image.Image:
    ss = 4
    S = size * ss
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    c = color + (255,)
    d.arc([int(S * 0.26), int(S * 0.12), int(S * 0.74), int(S * 0.60)], 180, 360, fill=c, width=int(S * 0.10))
    d.rounded_rectangle([int(S * 0.18), int(S * 0.42), int(S * 0.82), int(S * 0.88)], radius=int(S * 0.12), fill=c)
    d.ellipse([int(S * 0.43), int(S * 0.55), int(S * 0.57), int(S * 0.69)], fill=(255, 255, 255, 255))
    d.rectangle([int(S * 0.47), int(S * 0.64), int(S * 0.53), int(S * 0.77)], fill=(255, 255, 255, 255))
    return img.resize((size, size), Image.LANCZOS)


# ---- Drawing utilities ------------------------------------------------------------------

def draw_centered(d: ImageDraw.ImageDraw, x: float, y: float, text: str, font, fill):
    bbox = d.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    d.text((x - tw / 2 - bbox[0], y - th / 2 - bbox[1]), text, font=font, fill=fill)


def draw_shadow_card(img: Image.Image, box, radius=18, fill=SURFACE, outline=LINE, outline_w=2):
    x0, y0, x1, y1 = [int(v) for v in box]
    d = ImageDraw.Draw(img, "RGBA")
    d.rounded_rectangle([x0 + 2, y0 + 6, x1 + 2, y1 + 8], radius=radius, fill=(28, 36, 32, 18))
    d.rounded_rectangle([x0, y0, x1, y1], radius=radius, fill=fill + (255,), outline=outline + (255,), width=outline_w)


def draw_snow(img: Image.Image, t: float, dark_bg: bool = False):
    d = ImageDraw.Draw(img, "RGBA")
    rng = np.random.default_rng(2026)
    xs = rng.uniform(0, W, 28)
    ys = rng.uniform(0, H, 28)
    rs = rng.uniform(2.0, 4.6, 28)
    sp = rng.uniform(16.0, 34.0, 28)
    ph = rng.uniform(0, 6.28, 28)
    for x0, y0, r, s, p in zip(xs, ys, rs, sp, ph):
        y = (y0 + t * s) % (H + 20) - 10
        x = (x0 + math.sin(t * 1.1 + p) * 14) % W
        alpha = 95 if dark_bg else 110
        col = (255, 255, 255, alpha) if dark_bg else (218, 206, 185, alpha)
        d.ellipse([x - r, y - r, x + r, y + r], fill=col)


def draw_star(d: ImageDraw.ImageDraw, cx: float, cy: float, r: float, fill):
    pts = []
    for k in range(8):
        ang = k * math.pi / 4
        rad = r if k % 2 == 0 else r * 0.34
        pts.append((cx + math.cos(ang) * rad, cy + math.sin(ang) * rad))
    d.polygon(pts, fill=fill)


def draw_header_steps(img: Image.Image, active_step: int):
    """Mirror the 5-step header bar from docs/index.html."""
    d = ImageDraw.Draw(img, "RGBA")
    d.rectangle([0, 0, W, 74], fill=SURFACE + (248,))
    d.line([(0, 74), (W, 74)], fill=LINE + (255,), width=2)

    margin = 48
    gap = 12
    total_w = W - 2 * margin
    step_w = (total_w - 4 * gap) / 5
    for idx, label in enumerate(PHASES, start=1):
        x0 = margin + (idx - 1) * (step_w + gap)
        x1 = x0 + step_w
        if idx < active_step:
            bar_col = PINE
            txt_col = MUTED
            f = get_font("semi", 15)
        elif idx == active_step:
            bar_col = BERRY
            txt_col = INK
            f = get_font("bold", 16)
        else:
            bar_col = LINE
            txt_col = MUTED
            f = get_font("regular", 15)
        d.rounded_rectangle([int(x0), 16, int(x1), 22], radius=3, fill=bar_col + (255,))
        d.text((int(x0), 28), f"{idx}  {label}", font=f, fill=txt_col + (255,))


def paste_santa(img: Image.Image, sprites, cx: int, cy: int, amp: float, t: float, dark_bg: bool = False):
    """Paste animated Santa with voice-reactive golden glow ring."""
    d = ImageDraw.Draw(img, "RGBA")
    sz = sprites[0].size[0]
    # Pulsing voice glow rings
    pulse = amp * 0.9 + 0.1 * (0.5 + 0.5 * math.sin(t * 5.0))
    for k in range(2):
        rr = sz * 0.52 + (8 + k * 11) * pulse
        alpha = int((85 - k * 35) * (0.3 + 0.7 * amp))
        col = GOLD_BRIGHT + (alpha,) if dark_bg else GOLD + (alpha,)
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], outline=col, width=3)
    # Pick mouth state from amp
    idx = min(len(sprites) - 1, int(round(amp * (len(sprites) - 1))))
    bob = int(round(-amp * 4.5 + math.sin(t * 3.0) * 1.5))
    sp = sprites[idx]
    img.paste(sp, (cx - sz // 2, cy - sz // 2 + bob), sp)


def draw_play_icon(d: ImageDraw.ImageDraw, cx: float, cy: float, r: float, fill=(255, 255, 255, 255)):
    pts = [
        (cx - r * 0.42, cy - r * 0.56),
        (cx + r * 0.62, cy),
        (cx - r * 0.42, cy + r * 0.56),
    ]
    d.polygon(pts, fill=fill)


def draw_chevron_down(d: ImageDraw.ImageDraw, cx: float, cy: float, r: float, fill):
    pts = [
        (cx - r, cy - r * 0.45),
        (cx + r, cy - r * 0.45),
        (cx, cy + r * 0.55),
    ]
    d.polygon(pts, fill=fill)


def draw_eyebrow_with_stars(d: ImageDraw.ImageDraw, cx: float, cy: float, text: str, font, fill):
    bbox = d.textbbox((0, 0), text, font=font)
    tw = bbox[2] - bbox[0]
    draw_centered(d, cx, cy, text, font, fill)
    draw_star(d, cx - tw / 2 - 20, cy, 8, fill)
    draw_star(d, cx + tw / 2 + 20, cy, 8, fill)


def draw_checkmark(d: ImageDraw.ImageDraw, cx: float, cy: float, r: float, color=(255, 255, 255), width=4):
    pts = [
        (cx - r * 0.45, cy + r * 0.02),
        (cx - r * 0.10, cy + r * 0.36),
        (cx + r * 0.48, cy - r * 0.34),
    ]
    d.line(pts, fill=color, width=width, joint="curve")


# ---- Scene renderers --------------------------------------------------------------------

def render_scene_intro(img: Image.Image, lt: float, dur: float, amp: float, t: float, assets):
    # Festive deep pine background with warm vignette
    img.paste(assets["pine_bg"], (0, 0))
    draw_snow(img, t, dark_bg=True)
    d = ImageDraw.Draw(img, "RGBA")

    # Twinkling gold stars
    for sx, sy, sr, ph in [(82, 76, 11, 0.2), (885, 88, 13, 1.4), (840, 445, 9, 2.5), (145, 455, 10, 3.8), (480, 62, 8, 0.9)]:
        tw = 0.65 + 0.35 * math.sin(t * 4.0 + ph)
        draw_star(d, sx, sy, sr * tw, GOLD_BRIGHT + (int(215 * tw),))

    # Santa enters with a cheerful pop on the left
    pop = ease_out_back(lt / 0.55, s=1.4)
    santa_x = int(lerp(-120, 215, pop))
    paste_santa(img, assets["santa_big"], santa_x, 278, amp, t, dark_bg=True)

    # Floating musical notes around Santa
    for k, (nx, ny, sp) in enumerate([(105, 170, "note_gold"), (310, 155, "note_cream"), (98, 375, "note_cream")]):
        nt = ease_out_cubic((lt - 0.35 - k * 0.15) / 0.45)
        if nt > 0:
            dy = math.sin(t * 3.0 + k * 2.1) * 7
            note = assets[sp]
            img.paste(note, (int(nx), int(ny + dy + (1 - nt) * 20)), note)

    # Title block slides in on the right
    rx = 615
    t_eyebrow = ease_out_cubic((lt - 0.25) / 0.45)
    if t_eyebrow > 0:
        ey_y = int(146 + (1 - t_eyebrow) * 18)
        draw_eyebrow_with_stars(d, rx, ey_y, "WESTWOOD · STEINBRENNER", get_font("bold", 19), GOLD_BRIGHT + (int(255 * t_eyebrow),))

    t_title = ease_out_cubic((lt - 0.55) / 0.55)
    if t_title > 0:
        ty = int(238 + (1 - t_title) * 24)
        draw_centered(d, rx, ty, "2026 Song", get_font("display", 60), CREAM + (int(255 * t_title),))
        draw_centered(d, rx, ty + 68, "Contest", get_font("display", 60), CREAM + (int(255 * t_title),))

    # Pill subtitle
    t_pill = ease_out_back((lt - 1.35) / 0.55, s=1.2)
    if t_pill > 0.01:
        py = int(395 + (1 - min(t_pill, 1.0)) * 22)
        pw = int(340 * min(t_pill, 1.05))
        d.rounded_rectangle([rx - pw // 2, py - 24, rx + pw // 2, py + 24], radius=24, fill=BERRY + (255,))
        draw_centered(d, rx, py, "Any song welcome · 5 fun rounds", get_font("bold", 18), (255, 255, 255, 255))


def render_scene_submit(img: Image.Image, lt: float, dur: float, amp: float, t: float, assets):
    img.paste(BG, (0, 0, W, H))
    draw_snow(img, t, dark_bg=False)
    draw_header_steps(img, 1)

    # Main content card
    e_card = ease_out_cubic(lt / 0.45)
    cy_off = int((1 - e_card) * 24)
    draw_shadow_card(img, (48, 96 + cy_off, 735, 496 + cy_off), radius=20)
    d = ImageDraw.Draw(img, "RGBA")

    d.text((80, 120 + cy_off), "1. Pick 2 songs", font=get_font("display", 34), fill=INK + (255,))
    # Timing badge (~2 weeks)
    t_time = ease_out_back((lt - 2.30) / 0.45, s=1.25)
    if t_time > 0.01:
        d.rounded_rectangle([490, 122 + cy_off, 703, 156 + cy_off], radius=17, fill=PINE_SOFT + (255,), outline=PINE + (210,), width=2)
        draw_centered(d, 596, 139 + cy_off, "~2 weeks to submit", get_font("bold", 16), PINE_DARK + (255,))
    d.text((80, 164 + cy_off), "Type title & artist — the site finds the YouTube video for you.", font=get_font("regular", 18), fill=MUTED + (255,))

    # 2 animated song slot pills
    slots = [
        ("Song 1", "Your hidden gem", PINE, PINE_SOFT),
        ("Song 2", "Your wildcard pick", BERRY, BERRY_SOFT),
    ]
    for i, (num, sub, accent, soft) in enumerate(slots):
        st = ease_out_back((lt - 0.45 - i * 0.45) / 0.50, s=1.25)
        if st <= 0.01:
            continue
        x0 = 80 + i * 327
        y0 = int(214 + cy_off + (1 - min(st, 1.0)) * 28)
        d.rounded_rectangle([x0, y0, x0 + 296, y0 + 152], radius=16, fill=soft + (255,), outline=accent + (180,), width=2)
        # Mini play tile
        d.rounded_rectangle([x0 + 18, y0 + 18, x0 + 82, y0 + 58], radius=10, fill=accent + (255,))
        draw_play_icon(d, x0 + 50, y0 + 38, 14, (255, 255, 255, 255))
        d.text((x0 + 96, y0 + 24), num, font=get_font("bold", 22), fill=INK + (255,))
        d.text((x0 + 18, y0 + 76), sub, font=get_font("semi", 16), fill=INK + (255,))
        # Decorative skeleton bars
        d.rounded_rectangle([x0 + 18, y0 + 108, x0 + 244, y0 + 118], radius=5, fill=accent + (90,))
        d.rounded_rectangle([x0 + 18, y0 + 126, x0 + 178, y0 + 134], radius=4, fill=accent + (55,))

    # Nickname badge pops in
    t_nick = ease_out_back((lt - 1.55) / 0.50, s=1.2)
    if t_nick > 0.01:
        ny = int(400 + cy_off + (1 - min(t_nick, 1.0)) * 18)
        d.rounded_rectangle([80, ny, 703, ny + 68], radius=14, fill=GOLD_SOFT + (255,), outline=GOLD + (200,), width=2)
        lock = assets["lock_gold"]
        img.paste(lock, (98, ny + 14), lock)
        d.text((152, ny + 12), "Use a nickname everyone recognizes", font=get_font("bold", 20), fill=INK + (255,))
        d.text((152, ny + 38), "Like Poppy or Grandpa — your picks stay hidden until the reveal!", font=get_font("regular", 16), fill=MUTED + (255,))

    paste_santa(img, assets["santa_sm"], 848, 300, amp, t, dark_bg=False)


def render_scene_known(img: Image.Image, lt: float, dur: float, amp: float, t: float, assets):
    img.paste(BG, (0, 0, W, H))
    draw_snow(img, t, dark_bg=False)
    draw_header_steps(img, 2)

    e_card = ease_out_cubic(lt / 0.40)
    cy_off = int((1 - e_card) * 20)
    draw_shadow_card(img, (48, 96 + cy_off, 735, 496 + cy_off), radius=20)
    d = ImageDraw.Draw(img, "RGBA")

    d.text((80, 118 + cy_off), "2. Songs we know", font=get_font("display", 34), fill=INK + (255,))
    d.text((80, 162 + cy_off), "Check off every song on the shuffled list you already recognize.", font=get_font("regular", 18), fill=MUTED + (255,))

    rows = [
        ("1", "Mystery Track A", "Indie Band", True, 0.85),
        ("2", "Big Radio Classic", "Famous Artist", True, 1.65),
        ("3", "Deep Cut Gem", "Unknown Singer", False, 99.0),
        ("4", "Family Throwback", "90s Favorites", True, 2.45),
    ]
    for i, (num, title, artist, will_tick, tick_t) in enumerate(rows):
        y0 = 208 + cy_off + i * 68
        checked = will_tick and lt >= tick_t
        pop = ease_out_back((lt - tick_t) / 0.30, s=1.6) if checked else 0.0
        row_bg = PINE_SOFT if checked else SURFACE2
        d.rounded_rectangle([80, y0, 703, y0 + 56], radius=12, fill=row_bg + (255,), outline=(PINE if checked else LINE) + (255,), width=2)
        # Checkbox
        bx0, by0 = 98, y0 + 13
        bs = 30
        if checked:
            d.rounded_rectangle([bx0, by0, bx0 + bs, by0 + bs], radius=8, fill=PINE + (255,))
            draw_checkmark(d, bx0 + bs / 2, by0 + bs / 2, bs * 0.42 * min(pop, 1.1), color=(255, 255, 255), width=4)
        else:
            d.rounded_rectangle([bx0, by0, bx0 + bs, by0 + bs], radius=8, fill=SURFACE + (255,), outline=MUTED + (180,), width=2)
        d.text((146, y0 + 15), num, font=get_font("bold", 20), fill=MUTED + (255,))
        d.text((184, y0 + 8), title, font=get_font("bold", 18), fill=INK + (255,))
        d.text((184, y0 + 31), artist, font=get_font("regular", 14), fill=MUTED + (255,))
        if checked:
            pill_txt = "Already know it!"
            d.rounded_rectangle([545, y0 + 14, 687, y0 + 42], radius=14, fill=PINE + (255,))
            draw_centered(d, 616, y0 + 28, pill_txt, get_font("bold", 14), (255, 255, 255, 255))

    paste_santa(img, assets["santa_sm"], 848, 300, amp, t, dark_bg=False)


def render_scene_swap(img: Image.Image, lt: float, dur: float, amp: float, t: float, assets):
    img.paste(BG, (0, 0, W, H))
    draw_snow(img, t, dark_bg=False)
    draw_header_steps(img, 3)

    e_card = ease_out_cubic(lt / 0.35)
    cy_off = int((1 - e_card) * 20)
    draw_shadow_card(img, (48, 96 + cy_off, 735, 496 + cy_off), radius=20)
    d = ImageDraw.Draw(img, "RGBA")

    d.text((80, 118 + cy_off), "3. Swap a song", font=get_font("display", 34), fill=INK + (255,))
    d.rounded_rectangle([356, 128 + cy_off, 458, 156 + cy_off], radius=14, fill=SURFACE2 + (255,), outline=LINE + (255,), width=1)
    draw_centered(d, 407, 142 + cy_off, "optional", get_font("semi", 15), MUTED + (255,))
    d.text((80, 162 + cy_off), "See how many players knew your song — swap if it's too famous!", font=get_font("regular", 18), fill=MUTED + (255,))

    # Top card: Famous song with hot red bar
    swap_t = max(1.8, dur * 0.45)
    swapped = lt >= swap_t
    y1 = 202 + cy_off
    top_bg = SURFACE2 if swapped else BERRY_SOFT
    d.rounded_rectangle([80, y1, 703, y1 + 106], radius=14, fill=top_bg + (255,), outline=(LINE if swapped else BERRY) + (255,), width=2)
    d.rounded_rectangle([98, y1 + 18, 174, y1 + 64], radius=10, fill=(MUTED if swapped else BERRY) + (255,))
    draw_play_icon(d, 136, y1 + 41, 14, (255, 255, 255, 255))
    d.text((192, y1 + 14), "Big Radio Classic", font=get_font("bold", 22), fill=(MUTED if swapped else INK) + (255,))
    if swapped:
        # Strike-through line
        st_p = ease_out_cubic((lt - swap_t) / 0.30)
        d.line([(190, y1 + 27), (190 + int(192 * st_p), y1 + 27)], fill=BERRY + (255,), width=4)
    d.text((192, y1 + 44), "Known by 7 of 8 players!", font=get_font("bold", 16), fill=BERRY + (255,))

    # Animated familiarity progress bar
    bar_fill = ease_out_cubic(lt / 1.15) * 0.875
    d.rounded_rectangle([192, y1 + 72, 675, y1 + 90], radius=9, fill=SURFACE + (255,))
    bw = max(18, int((675 - 192) * bar_fill))
    d.rounded_rectangle([192, y1 + 72, 192 + bw, y1 + 90], radius=9, fill=BERRY + (255,))

    # Swap arrow + new deeper cut card slides in
    if swapped:
        sp = ease_out_back((lt - swap_t) / 0.50, s=1.3)
        # Swap pill between cards
        d.rounded_rectangle([264, y1 + 118, 518, y1 + 144], radius=13, fill=PINE + (255,))
        draw_centered(d, 391, y1 + 131, "SWAPPED FOR A DEEPER CUT", get_font("bold", 13), (255, 255, 255, 255))
        y2 = int(y1 + 156 + (1 - min(sp, 1.0)) * 22)
        d.rounded_rectangle([80, y2, 703, y2 + 104], radius=14, fill=PINE_SOFT + (255,), outline=PINE + (255,), width=3)
        d.rounded_rectangle([98, y2 + 23, 174, y2 + 77], radius=10, fill=PINE + (255,))
        note_w = assets["note_white"]
        img.paste(note_w, (136 - note_w.size[0] // 2, y2 + 50 - note_w.size[1] // 2), note_w)
        d.rounded_rectangle([192, y2 + 16, 294, y2 + 40], radius=12, fill=PINE + (255,))
        draw_centered(d, 243, y2 + 28, "NEW PICK", get_font("bold", 13), (255, 255, 255, 255))
        d.text((192, y2 + 45), "Hidden Holiday B-Side", font=get_font("bold", 23), fill=INK + (255,))
        d.text((192, y2 + 75), "Fresh surprise for the playlist!", font=get_font("regular", 15), fill=PINE_DARK + (255,))

    paste_santa(img, assets["santa_sm"], 848, 300, amp, t, dark_bg=False)


def render_scene_vote(img: Image.Image, lt: float, dur: float, amp: float, t: float, assets):
    img.paste(BG, (0, 0, W, H))
    draw_snow(img, t, dark_bg=False)
    draw_header_steps(img, 4)

    e_card = ease_out_cubic(lt / 0.35)
    cy_off = int((1 - e_card) * 20)
    draw_shadow_card(img, (48, 96 + cy_off, 735, 496 + cy_off), radius=20)
    d = ImageDraw.Draw(img, "RGBA")

    d.text((80, 118 + cy_off), "4. Listen & vote", font=get_font("display", 34), fill=INK + (255,))
    # Timing badge (~2 weeks to vote)
    t_vtime = ease_out_back((lt - 2.35) / 0.45, s=1.25)
    if t_vtime > 0.01:
        d.rounded_rectangle([514, 120 + cy_off, 703, 154 + cy_off], radius=17, fill=PINE_SOFT + (255,), outline=PINE + (210,), width=2)
        draw_centered(d, 608, 137 + cy_off, "~2 weeks to vote", get_font("bold", 16), PINE_DARK + (255,))
    d.text((80, 164 + cy_off), "Adam will let you know when voting opens — score & guess!", font=get_font("semi", 17), fill=MUTED + (255,))

    # Left panel: 25 points budget + pips + stepper
    lx0, ly0, lx1, ly1 = 80, 206 + cy_off, 382, 468 + cy_off
    d.rounded_rectangle([lx0, ly0, lx1, ly1], radius=16, fill=PINE_SOFT + (255,), outline=PINE + (180,), width=2)
    d.text((lx0 + 20, ly0 + 18), "Hand out points", font=get_font("bold", 20), fill=INK + (255,))

    # Animated 25 points counter (timed to "hand out twenty-five points")
    p_start = max(2.8, dur * 0.40)
    p_prog = ease_out_cubic((lt - p_start) / 2.0)
    pts_shown = int(round(25 * p_prog))
    d.text((lx0 + 20, ly0 + 48), f"{pts_shown}", font=get_font("display", 52), fill=PINE + (255,))
    d.text((lx0 + 100, ly0 + 74), "points total", font=get_font("bold", 20), fill=PINE_DARK + (255,))
    d.text((lx0 + 20, ly0 + 114), "Up to 5 points for any one song", font=get_font("semi", 15), fill=MUTED + (255,))

    for i in range(25):
        row = 0 if i < 13 else 1
        col = i if i < 13 else i - 13
        px = lx0 + 28 + col * 20
        py = ly0 + 154 + row * 22
        lit = i < pts_shown
        d.ellipse([px - 7, py - 7, px + 7, py + 7], fill=(PINE if lit else LINE) + (255,))

    # Mini stepper widget
    sx0, sy0 = lx0 + 20, ly0 + 204
    d.rounded_rectangle([sx0, sy0, sx0 + 150, sy0 + 40], radius=20, fill=SURFACE + (255,), outline=PINE + (255,), width=2)
    step_val = min(5, max(1, int(round(5 * clamp01((lt - p_start) / 1.5)))))
    draw_centered(d, sx0 + 28, sy0 + 20, "−", get_font("bold", 22), INK + (255,))
    draw_centered(d, sx0 + 75, sy0 + 20, str(step_val), get_font("bold", 22), PINE + (255,))
    draw_centered(d, sx0 + 122, sy0 + 20, "+", get_font("bold", 22), INK + (255,))
    d.text((sx0 + 162, sy0 + 10), "max 5 / song", font=get_font("semi", 15), fill=PINE_DARK + (255,))

    # Right panel: Detective guesses (timed to "and guess who picked each song")
    rx0, ry0, rx1, ry1 = 402, 206 + cy_off, 703, 468 + cy_off
    g_start = max(5.2, dur * 0.64)
    g_pop = ease_out_cubic((lt - g_start) / 0.55)
    r_outline = BERRY if g_pop > 0.2 else LINE
    r_bg = BERRY_SOFT if g_pop > 0.2 else SURFACE2
    d.rounded_rectangle([rx0, ry0, rx1, ry1], radius=16, fill=r_bg + (255,), outline=r_outline + (200,), width=2)
    d.text((rx0 + 20, ry0 + 18), "Guess who picked it!", font=get_font("bold", 20), fill=INK + (255,))

    mag = assets["magnifier"]
    img.paste(mag, (rx0 + 110, ry0 + 54), mag)

    # Cycling dropdown pills
    guesses = ["Not sure yet...", "Poppy?", "Grandpa!"]
    g_idx = 0 if lt < g_start + 0.25 else min(2, 1 + int((lt - g_start - 0.25) / 1.10))
    dy0 = ry0 + 146
    d.text((rx0 + 22, dy0), "Who picked Song #4?", font=get_font("semi", 15), fill=MUTED + (255,))
    d.rounded_rectangle([rx0 + 20, dy0 + 26, rx1 - 20, dy0 + 70], radius=22, fill=SURFACE + (255,), outline=(BERRY if g_idx > 0 else LINE) + (255,), width=2)
    d.text((rx0 + 40, dy0 + 36), guesses[g_idx], font=get_font("bold", 19), fill=(BERRY if g_idx > 0 else MUTED) + (255,))
    draw_chevron_down(d, rx1 - 44, dy0 + 48, 7, MUTED + (255,))
    d.text((rx0 + 22, dy0 + 82), "Most right guesses = Top Detective!", font=get_font("regular", 14), fill=MUTED + (255,))

    paste_santa(img, assets["santa_sm"], 848, 300, amp, t, dark_bg=False)


def render_scene_reveal(img: Image.Image, lt: float, dur: float, amp: float, t: float, assets):
    img.paste(assets["pine_bg"], (0, 0))
    d = ImageDraw.Draw(img, "RGBA")

    # Subtle celebratory confetti gently falling
    rng = np.random.default_rng(77)
    colors = [GOLD_BRIGHT, BERRY, CREAM, (118, 212, 168)]
    for i in range(42):
        cx0 = rng.uniform(20, W - 20)
        cy0 = rng.uniform(-120, H)
        speed = rng.uniform(35, 75)
        w0 = rng.uniform(6, 12)
        h0 = rng.uniform(4, 7)
        col = colors[i % len(colors)]
        cy = (cy0 + lt * speed) % (H + 40) - 20
        cx = cx0 + math.sin(lt * 2.5 + i) * 16
        d.rounded_rectangle([cx, cy, cx + w0, cy + h0], radius=2, fill=col + (185,))

    # Header badge
    e_h = ease_out_cubic(lt / 0.40)
    draw_eyebrow_with_stars(d, W / 2, int(48 + (1 - e_h) * 14), "PHASE 5 · THE LIVE REVEAL", get_font("bold", 19), GOLD_BRIGHT + (int(255 * e_h),))
    draw_centered(d, W / 2, int(94 + (1 - e_h) * 18), "Who picked what?", get_font("display", 42), CREAM + (int(255 * e_h),))

    # Left trophy card: Winning Song (main prize)
    t_champ = ease_out_back((lt - 0.55) / 0.55, s=1.35)
    if t_champ > 0.01:
        y_off = int((1 - min(t_champ, 1.0)) * 30)
        draw_shadow_card(img, (68, 144 + y_off, 378, 370 + y_off), radius=20, fill=CREAM, outline=GOLD_BRIGHT, outline_w=3)
        tr = assets["trophy"]
        img.paste(tr, (223 - tr.size[0] // 2, 156 + y_off), tr)
        draw_centered(d, 223, 268 + y_off, "Winning Song", get_font("display", 27), INK + (255,))
        d.rounded_rectangle([161, 294 + y_off, 285, 320 + y_off], radius=13, fill=GOLD_SOFT + (255,), outline=GOLD + (200,), width=1)
        draw_centered(d, 223, 307 + y_off, "MAIN PRIZE", get_font("bold", 12), GOLD + (255,))
        draw_centered(d, 223, 342 + y_off, "Most points on one song", get_font("semi", 15), MUTED + (255,))

    # Right 3 stacked prize cards (total points, most divisive, top detective)
    t_tot = ease_out_back((lt - 2.65) / 0.45, s=1.25)
    if t_tot > 0.01:
        y_off = int((1 - min(t_tot, 1.0)) * 20)
        draw_shadow_card(img, (398, 144 + y_off, 738, 212 + y_off), radius=16, fill=CREAM, outline=PINE, outline_w=3)
        draw_star(d, 430, 178 + y_off, 17, GOLD + (255,))
        d.text((462, 155 + y_off), "Most Total Points", font=get_font("bold", 19), fill=INK + (255,))
        d.text((462, 181 + y_off), "Combined across 2 songs", font=get_font("regular", 14), fill=MUTED + (255,))

    t_div = ease_out_back((lt - 4.10) / 0.45, s=1.25)
    if t_div > 0.01:
        y_off = int((1 - min(t_div, 1.0)) * 20)
        draw_shadow_card(img, (398, 223 + y_off, 738, 291 + y_off), radius=16, fill=CREAM, outline=GOLD, outline_w=3)
        # Split-room badge: opposing pine & berry halves with a crisp divider
        bx0, by0, bx1, by1 = 412, 239 + y_off, 448, 275 + y_off
        d.pieslice([bx0, by0, bx1, by1], 90, 270, fill=PINE + (255,))
        d.pieslice([bx0, by0, bx1, by1], 270, 90, fill=BERRY + (255,))
        d.line([(430, by0 + 2), (430, by1 - 2)], fill=CREAM + (255,), width=3)
        d.ellipse([bx0, by0, bx1, by1], outline=GOLD + (255,), width=2)
        d.text((462, 234 + y_off), "Most Divisive Song", font=get_font("bold", 19), fill=INK + (255,))
        d.text((462, 260 + y_off), "Biggest split in voter scores", font=get_font("regular", 14), fill=MUTED + (255,))

    t_det = ease_out_back((lt - 5.45) / 0.45, s=1.25)
    if t_det > 0.01:
        y_off = int((1 - min(t_det, 1.0)) * 20)
        draw_shadow_card(img, (398, 302 + y_off, 738, 370 + y_off), radius=16, fill=CREAM, outline=BERRY, outline_w=3)
        mg = assets["magnifier_xs"]
        img.paste(mg, (408, 314 + y_off), mg)
        d.text((462, 313 + y_off), "Top Detective", font=get_font("bold", 19), fill=INK + (255,))
        d.text((462, 339 + y_off), "Most players guessed right", font=get_font("regular", 14), fill=MUTED + (255,))

    # Jolly Santa on the right
    paste_santa(img, assets["santa_sm"], 848, 258, amp, t, dark_bg=True)

    # Big CTA pill on "Let's play!"
    t_cta = ease_out_back((lt - max(6.2, dur - 2.3)) / 0.50, s=1.4)
    if t_cta > 0.01:
        cy = int(442 + (1 - min(t_cta, 1.0)) * 28)
        pw = int(470 * min(t_cta, 1.03))
        d.rounded_rectangle([W // 2 - pw // 2, cy - 34, W // 2 + pw // 2, cy + 34], radius=34, fill=BERRY + (255,), outline=GOLD_BRIGHT + (255,), width=3)
        draw_centered(d, W // 2, cy, "Let's play!  Pick your 2 songs below", get_font("display", 25), (255, 255, 255, 255))


def make_pine_background() -> Image.Image:
    y, x = np.mgrid[0:H, 0:W]
    dx = (x - W * 0.45) / (W * 0.75)
    dy = (y - H * 0.45) / (H * 0.75)
    dist = np.clip(np.sqrt(dx * dx + dy * dy), 0.0, 1.0)
    c_in = np.array([34, 102, 75], dtype=np.float32)
    c_out = np.array([15, 50, 37], dtype=np.float32)
    arr = (c_in * (1.0 - dist[..., None]) + c_out * dist[..., None]).astype(np.uint8)
    return Image.fromarray(arr, mode="RGB")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio-dir", type=Path, default=None, help="Reuse existing *_trim.wav clips")
    parser.add_argument("--speed", type=float, default=0.95, help="Kokoro voice speed")
    args = parser.parse_args()

    ffmpeg = find_bin("ffmpeg")
    audio_dir = args.audio_dir or (ROOT / ".tmp_intro_audio")
    if not args.audio_dir:
        synth_beats_kokoro(audio_dir, ffmpeg, speed=args.speed)

    mix_wav = audio_dir / "full_mix.wav"
    schedule, scene_starts, total_dur, n_frames, rms = build_audio_track(audio_dir, mix_wav)
    print(f"Assembled audio: {total_dur:.2f}s ({n_frames} frames @ {FPS} fps)")
    for s in schedule:
        print(f"  {s['slug']}: {s['start']:.2f}s -> {s['end']:.2f}s")

    # Pre-render crisp supersampled sprites once
    assets = {
        "pine_bg": make_pine_background(),
        "santa_big": [make_santa_sprite(210, m) for m in (0.0, 0.35, 0.7, 1.0)],
        "santa_sm": [make_santa_sprite(128, m) for m in (0.0, 0.35, 0.7, 1.0)],
        "trophy": make_trophy_sprite(92),
        "magnifier": make_magnifier_sprite(76),
        "magnifier_xs": make_magnifier_sprite(44),
        "magnifier_sm": make_magnifier_sprite(56),
        "magnifier_lg": make_magnifier_sprite(92),
        "note_gold": make_music_note_sprite(34, GOLD_BRIGHT),
        "note_cream": make_music_note_sprite(28, CREAM),
        "note_white": make_music_note_sprite(34, (255, 255, 255)),
        "lock_gold": make_lock_sprite(38, GOLD),
    }

    renderers = [
        render_scene_intro,
        render_scene_submit,
        render_scene_known,
        render_scene_swap,
        render_scene_vote,
        render_scene_reveal,
    ]

    cmd = [
        ffmpeg, "-y",
        "-f", "rawvideo", "-vcodec", "rawvideo",
        "-s", f"{W}x{H}", "-pix_fmt", "rgb24", "-r", str(FPS),
        "-i", "-",
        "-i", str(mix_wav),
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-profile:v", "main", "-level", "3.1",
        "-crf", "26", "-preset", "slow",
        "-c:a", "aac", "-b:a", "64k", "-ac", "1", "-ar", str(SR),
        "-movflags", "+faststart",
        "-shortest",
        str(OUT_MP4),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    poster_frame_idx = int(2.2 * FPS)

    frame_img = Image.new("RGB", (W, H), BG)
    prev_img = None
    crossfade = 0.22

    for f in range(n_frames):
        t = f / FPS
        # Find active scene index
        sc = 0
        for i in range(len(renderers)):
            if t >= scene_starts[i]:
                sc = i
        lt = t - scene_starts[sc]
        sc_dur = scene_starts[sc + 1] - scene_starts[sc]
        amp = float(rms[f])

        renderers[sc](frame_img, lt, sc_dur, amp, t, assets)

        # Quick smooth crossfade right at scene boundaries
        if sc > 0 and lt < crossfade:
            if prev_img is None:
                prev_img = Image.new("RGB", (W, H), BG)
            renderers[sc - 1](prev_img, (scene_starts[sc] - scene_starts[sc - 1]), (scene_starts[sc] - scene_starts[sc - 1]), 0.0, t, assets)
            out = Image.blend(prev_img, frame_img, ease_out_cubic(lt / crossfade))
        else:
            out = frame_img

        if f == poster_frame_idx:
            out.save(OUT_POSTER, "JPEG", quality=84, optimize=True)

        proc.stdin.write(out.tobytes())

    proc.stdin.close()
    err = proc.stderr.read().decode("utf-8", errors="replace")
    rc = proc.wait()
    if rc != 0:
        print(err, file=sys.stderr)
        sys.exit(rc)

    mp4_kb = OUT_MP4.stat().st_size / 1024
    jpg_kb = OUT_POSTER.stat().st_size / 1024
    print(f"Wrote {OUT_MP4} ({mp4_kb:.1f} KB)")
    print(f"Wrote {OUT_POSTER} ({jpg_kb:.1f} KB)")


if __name__ == "__main__":
    main()
