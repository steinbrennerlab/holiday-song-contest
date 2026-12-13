"""Generate the 3D Three.js Santa Reveal Intro video (docs/reveal-intro.mp4) and poster.

Pipeline:
1. Synthesizes Santa narration beats via Kokoro FastAPI (`am_santa` voice), matching
   tools/make_intro_video.py, trims silence with ffmpeg, normalizes, and mixes
   custom festive drama stingers (celesta fanfare, timpani swells, detective plucks,
   a playful Carol-of-the-Bells chime, sleigh bells, and finale chords).
2. Computes exact per-beat timings and per-frame speech RMS envelope for Santa's
   3D lip-sync and voice-reactive broadcast mic glow.
3. Serves tools/reveal_scene.html + Three.js locally, launches headless Chrome/Edge
   with WebGL enabled, renders every 960x540@24fps frame deterministically, streams
   frames directly to ffmpeg to encode an ultra-lightweight faststart H.264 MP4,
   and saves docs/reveal-intro-poster.jpg.

Usage:
    micromamba run -n myenv python tools/make_reveal_video.py
    micromamba run -n myenv python tools/make_reveal_video.py --audio-only
    micromamba run -n myenv python tools/make_reveal_video.py --audio-dir <dir>
"""

import argparse
import http.server
import json
import math
import os
import shutil
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
TOOLS = ROOT / "tools"
SCENE_HTML = TOOLS / "reveal_scene.html"
OUT_MP4 = DOCS / "reveal-intro.mp4"
OUT_POSTER = DOCS / "reveal-intro-poster.jpg"

KOKORO_URLS = [
    "http://192.168.0.107:8880/v1/audio/speech",
    "http://127.0.0.1:8880/v1/audio/speech",
]

THREE_CDN_URLS = [
    "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js",
    "https://unpkg.com/three@0.170.0/build/three.module.min.js",
]

# Exact TTS beats (phonetic spelling for Kokoro: Jai -> Jay, Giang -> Zang, David J -> David)
BEATS = [
    (
        "01_intro",
        "Ho, ho, ho! Welcome to the twenty twenty-six Westwood Steinbrenner Song Contest Reveal! "
        "Eleven players, twenty-two mystery tracks, and our biggest showdown yet!",
    ),
    (
        "02_john",
        "First up, the million-dollar question: can John pull off the three-peat? "
        "After sweeping top song and top points two years running, there's another "
        "Magnetic Fields track on the list — is he doubling down, or is someone framing him?",
    ),
    (
        "03_jeannette",
        "Speaking of traps... last year, everybody spotted Jeannette's Spanish picks, "
        "and she came within two points of the crown. So wait a minute — did Jeannette "
        "NOT pick the Bad Bunny song this year? And who on earth submitted an artist "
        "literally named Jeanette?!",
    ),
    (
        "04_twists",
        "Hold my sleigh bells! After two years of almost zero holiday songs, TWO different "
        "versions of Carol of the Bells crashed the playlist! Plus classic rock icons for "
        "Jay's comeback, an Argentine tango that screams Sophia... and wild deep cuts "
        "like Don Cherry's Brown Rice!",
    ),
    (
        "05_detectives",
        "And good luck to defending Top Detectives Adam and Sharon — especially with "
        "Sharon's stealth game, Tyler's wildcards, and four brand-new players: Dave, "
        "David, Zang, and Jessie shaking up the whole board!",
    ),
    (
        "06_finale",
        "Four prizes, twenty-two secrets, and zero mercy. Grab your cocoa, brace for "
        "plot twists... it's time for the reveal! Ho, ho, ho!",
    ),
]

W, H = 960, 540
FPS = 24
SR = 24000


def find_bin(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    candidate = Path(sys.executable).parent / "Library" / "bin" / f"{name}.EXE"
    if candidate.exists():
        return str(candidate)
    raise FileNotFoundError(f"Could not find {name} on PATH or next to Python.")


def find_browser() -> str:
    cands = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        os.path.expandvars(r"%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"),
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]
    for c in cands:
        if Path(c).exists():
            return c
    for name in ("google-chrome", "chromium", "msedge", "chrome"):
        found = shutil.which(name)
        if found:
            return found
    raise FileNotFoundError("Could not find Chrome or Edge for WebGL rendering.")


def ensure_three_js(cache_dir: Path) -> Path:
    cache_dir.mkdir(parents=True, exist_ok=True)
    target = cache_dir / "three.module.min.js"
    if target.exists() and target.stat().st_size > 100_000:
        return target
    last_err = None
    for url in THREE_CDN_URLS:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "song-contest-reveal-builder"})
            with urllib.request.urlopen(req, timeout=30) as r:
                data = r.read()
            if len(data) > 100_000:
                target.write_bytes(data)
                print(f"Cached Three.js ({len(data) / 1024:.0f} KB) from {url}")
                return target
        except Exception as e:
            last_err = e
    raise RuntimeError(f"Could not download Three.js: {last_err}")


# ---- Audio synthesis & dramatic festive sound design -----------------------------------

def synth_beats_kokoro(audio_dir: Path, ffmpeg: str, speed: float = 0.96):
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

    print(f"Synthesizing {len(BEATS)} beats via Kokoro ({kokoro_url}, voice=am_santa, speed={speed})...")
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
        with urllib.request.urlopen(req, timeout=45) as r:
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


def add_sig(buf: np.ndarray, start_s: float, sig: np.ndarray):
    i0 = int(round(start_s * SR))
    if i0 < 0:
        sig = sig[-i0:]
        i0 = 0
    i1 = min(len(buf), i0 + len(sig))
    if i0 < len(buf) and i1 > i0:
        buf[i0:i1] += sig[: i1 - i0]


def celesta_note(freq: float, dur: float, amp: float = 0.065) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float32) / SR
    env = np.minimum(t / 0.007, 1.0) * np.exp(-t * 4.0)
    sig = (
        np.sin(2 * np.pi * freq * t)
        + 0.36 * np.sin(2 * np.pi * freq * 2.0 * t) * np.exp(-t * 6.0)
        + 0.14 * np.sin(2 * np.pi * freq * 4.0 * t) * np.exp(-t * 10.0)
    )
    return (sig * env * amp).astype(np.float32)


def pizzicato_note(freq: float, dur: float = 0.35, amp: float = 0.06) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float32) / SR
    env = np.minimum(t / 0.004, 1.0) * np.exp(-t * 11.5)
    sig = (
        np.sin(2 * np.pi * freq * t)
        + 0.45 * np.sin(2 * np.pi * freq * 2.0 * t) * np.exp(-t * 15.0)
        + 0.20 * np.sin(2 * np.pi * freq * 3.0 * t) * np.exp(-t * 22.0)
    )
    return (sig * env * amp).astype(np.float32)


def timpani_hit(freq: float = 82.4, dur: float = 0.75, amp: float = 0.14) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float32) / SR
    # Subtle pitch drop on attack like a real kettle drum
    f_inst = freq * (1.0 + 0.18 * np.exp(-t * 24.0))
    phase = 2 * np.pi * np.cumsum(f_inst) / SR
    env = np.minimum(t / 0.010, 1.0) * np.exp(-t * 4.5)
    sig = np.sin(phase) + 0.32 * np.sin(phase * 1.5) * np.exp(-t * 8.0)
    return (sig * env * amp).astype(np.float32)


def sleigh_bell_shake(dur: float = 0.42, amp: float = 0.042, seed: int = 12) -> np.ndarray:
    rng = np.random.default_rng(seed)
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float32) / SR
    # Cluster of bright metallic inharmonic partials + micro-rattles
    sig = np.zeros(n, dtype=np.float32)
    freqs = [3120.0, 3890.0, 4560.0, 5240.0, 6180.0, 7420.0]
    for k, f in enumerate(freqs):
        ph = float(rng.uniform(0, 2 * np.pi))
        sig += np.sin(2 * np.pi * f * t + ph) * (0.28 / (1.0 + 0.25 * k))
    # Add subtle high-passed sparkle noise
    noise = rng.standard_normal(n).astype(np.float32)
    noise = np.diff(noise, prepend=0.0) * 0.15
    # Two-pulse shake envelope
    env = (
        np.exp(-((t - 0.06) / 0.055) ** 2)
        + 0.75 * np.exp(-((t - 0.19) / 0.085) ** 2)
    ) * np.minimum(t / 0.008, 1.0)
    return ((sig + noise) * env * amp).astype(np.float32)


def warm_pad_chord(freqs, dur: float, amp: float = 0.022) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n, dtype=np.float32) / SR
    attack = np.minimum(t / 0.25, 1.0)
    release = np.minimum((dur - t) / 0.45, 1.0)
    env = np.clip(attack * release, 0.0, 1.0)
    sig = np.zeros(n, dtype=np.float32)
    for f in freqs:
        sig += np.sin(2 * np.pi * f * t) + 0.15 * np.sin(2 * np.pi * f * 2.0 * t)
    sig /= max(1, len(freqs))
    return (sig * env * amp).astype(np.float32)


def build_audio_track(audio_dir: Path, out_wav: Path):
    lead_in = 0.55
    gaps = [0.52, 0.52, 0.55, 0.55, 0.62]
    tail_out = 1.65

    clips = [read_wav_f32(audio_dir / f"{slug}_trim.wav") for slug, _ in BEATS]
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
        add_sig(speech, info["start"], clip)

    # Per-frame RMS strictly from speech for Santa lip-sync & voice glow
    n_frames = int(math.ceil(total_dur * FPS))
    spf = SR / FPS
    rms = np.zeros(n_frames, dtype=np.float32)
    for f in range(n_frames):
        s0 = int(f * spf)
        s1 = min(total_samples, int((f + 1) * spf))
        if s1 > s0:
            rms[f] = float(np.sqrt(np.mean(speech[s0:s1] ** 2)))
    p95 = float(np.percentile(rms, 95)) or 0.1
    rms = np.clip(rms / (p95 * 1.05), 0.0, 1.0)
    for f in range(1, n_frames):
        rms[f] = 0.58 * rms[f] + 0.42 * rms[f - 1]

    # Upgraded Festive Drama Stingers (tastefully tucked under narration)
    fx = np.zeros(total_samples, dtype=np.float32)

    # 1. Cold Open Fanfare: warm spotlight swell + celesta arpeggio + crisp sleigh bells
    add_sig(fx, 0.02, timpani_hit(98.0, 0.8, 0.12))
    add_sig(fx, 0.05, warm_pad_chord([261.63, 329.63, 392.00, 493.88], 1.6, 0.022))
    for k, freq in enumerate([523.25, 659.25, 783.99, 1046.50, 1318.51]):
        add_sig(fx, 0.06 + k * 0.085, celesta_note(freq, 0.90, 0.052))
    add_sig(fx, 0.16, sleigh_bell_shake(0.45, 0.036, seed=1))

    # 2. John Three-Peat: dramatic low timpani + 3-note rising gold motif (1-2-3!)
    t2 = schedule[1]["start"] - 0.30
    add_sig(fx, t2, timpani_hit(82.41, 0.85, 0.13))
    for k, freq in enumerate([587.33, 739.99, 880.00]):  # D5 - F#5 - A5
        add_sig(fx, t2 + 0.06 + k * 0.11, celesta_note(freq, 0.65, 0.044))
    # Subtle chime mid-beat for Magnetic Fields vinyl reveal
    add_sig(fx, schedule[1]["start"] + schedule[1]["dur"] * 0.55, celesta_note(1174.66, 0.55, 0.030))

    # 3. Jeannette / Bad Bunny Detective Trap: sneaky pizzicato detective motif
    t3 = schedule[2]["start"] - 0.34
    for k, freq in enumerate([220.0, 233.08, 261.63, 246.94]):  # A3 - Bb3 - C4 - B3 mystery walk
        add_sig(fx, t3 + k * 0.13, pizzicato_note(freq, 0.32, 0.055))
    add_sig(fx, t3 + 0.02, celesta_note(659.25, 0.55, 0.032))
    # Playful question-mark chime on "literally named Jeanette?!"
    add_sig(fx, schedule[2]["end"] - 0.9, celesta_note(987.77, 0.45, 0.030))
    add_sig(fx, schedule[2]["end"] - 0.78, celesta_note(1046.50, 0.55, 0.034))

    # 4. Twin Carol of the Bells! Crisp sleigh bells + iconic 4-note Shchedryk motif
    t4 = schedule[3]["start"] - 0.30
    add_sig(fx, t4, sleigh_bell_shake(0.48, 0.048, seed=4))
    # Carol of the Bells 4-note ostinato: B5 - A#5 - B5 - G#5 (twice!)
    carol = [987.77, 932.33, 987.77, 830.61]
    for rep in range(2):
        for k, freq in enumerate(carol):
            add_sig(fx, t4 + 0.08 + (rep * 4 + k) * 0.145, celesta_note(freq, 0.42, 0.042 if rep == 0 else 0.026))
    # Repeat a crisp bell spark right around "TWO different versions"
    t4_bells = schedule[3]["start"] + schedule[3]["dur"] * 0.28
    add_sig(fx, t4_bells, sleigh_bell_shake(0.36, 0.038, seed=44))
    add_sig(fx, t4_bells + 0.02, celesta_note(1318.51, 0.65, 0.040))
    add_sig(fx, t4_bells + 0.10, celesta_note(1567.98, 0.65, 0.040))

    # 5. Top Detectives & 4 Newcomers: detective pluck + 4 ascending newcomer sparkles
    t5 = schedule[4]["start"] - 0.28
    add_sig(fx, t5, timpani_hit(110.0, 0.60, 0.095))
    add_sig(fx, t5 + 0.04, celesta_note(783.99, 0.50, 0.036))
    # 4 sparkles timed around "Dave, David, Zang, and Jessie"
    t5_new = schedule[4]["start"] + schedule[4]["dur"] * 0.64
    for k, freq in enumerate([659.25, 783.99, 987.77, 1174.66]):
        add_sig(fx, t5_new + k * 0.26, celesta_note(freq, 0.52, 0.034))

    # 6. Grand Finale: subtle timpani drumroll -> big celebratory major-9th fanfare + sleigh bells!
    t6 = schedule[5]["start"] - 0.38
    for k in range(5):
        add_sig(fx, t6 + k * 0.07, timpani_hit(98.0, 0.25, 0.04 + k * 0.016))
    add_sig(fx, t6 + 0.35, timpani_hit(130.81, 0.90, 0.14))
    add_sig(fx, schedule[5]["start"], warm_pad_chord([261.63, 329.63, 392.00, 523.25], schedule[5]["dur"] + 1.4, 0.020))

    # Big celebratory burst on "it's time for the reveal! Ho, ho, ho!"
    t_burst = schedule[5]["end"] - 1.15
    add_sig(fx, t_burst, sleigh_bell_shake(0.55, 0.048, seed=6))
    t_end = schedule[5]["end"] - 0.05
    add_sig(fx, t_end, timpani_hit(130.81, 1.10, 0.14))
    for k, freq in enumerate([523.25, 659.25, 783.99, 1046.50, 1174.66, 1567.98]):
        add_sig(fx, t_end + k * 0.075, celesta_note(freq, 1.35, 0.056))
    add_sig(fx, t_end + 0.18, sleigh_bell_shake(0.55, 0.044, seed=66))

    mix = np.clip(speech + fx, -0.98, 0.98)
    pcm = (mix * 32767.0).astype(np.int16)
    with wave.open(str(out_wav), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())

    scene_starts = [0.0]
    for i in range(1, len(schedule)):
        scene_starts.append(0.5 * (schedule[i - 1]["end"] + schedule[i]["start"]))
    scene_starts.append(total_dur)

    return schedule, scene_starts, total_dur, n_frames, rms


# ---- Headless Three.js frame streamer -> ffmpeg -----------------------------------------

def render_threejs_to_mp4(
    mix_wav: Path,
    three_js_path: Path,
    timeline: dict,
    ffmpeg: str,
    browser: str,
    preview_dir: Path | None = None,
):
    n_frames = timeline["n_frames"]
    poster_frame_idx = int(round(2.4 * FPS))
    preview_indices = set()
    if preview_dir:
        preview_dir.mkdir(parents=True, exist_ok=True)
        for i in range(len(timeline["scene_starts"]) - 1):
            s0 = timeline["scene_starts"][i]
            s1 = timeline["scene_starts"][i + 1]
            preview_indices.add(min(n_frames - 1, int(round((s0 + (s1 - s0) * 0.42) * FPS))))
            preview_indices.add(min(n_frames - 1, int(round((s0 + (s1 - s0) * 0.78) * FPS))))

    cmd = [
        ffmpeg, "-y",
        "-f", "rawvideo", "-vcodec", "rawvideo",
        "-s", f"{W}x{H}", "-pix_fmt", "rgba", "-r", str(FPS),
        "-i", "-",
        "-i", str(mix_wav),
        "-vf", "vflip",
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-profile:v", "main", "-level", "3.1",
        "-crf", "29", "-maxrate", "250k", "-bufsize", "500k", "-preset", "slow",
        "-c:a", "aac", "-b:a", "64k", "-ac", "1", "-ar", str(SR),
        "-movflags", "+faststart",
        "-shortest",
        str(OUT_MP4),
    ]
    ff_err_file = tempfile.TemporaryFile(mode="w+b")
    ff_proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=ff_err_file)

    done_event = threading.Event()
    state = {"frames": 0, "error": None, "t0": time.time()}
    html_bytes = SCENE_HTML.read_bytes()
    three_bytes = three_js_path.read_bytes()
    timeline_bytes = json.dumps(timeline).encode("utf-8")
    expected_frame_bytes = W * H * 4

    from PIL import Image

    class RenderHandler(http.server.BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def handle(self):
            try:
                super().handle()
            except (ConnectionResetError, BrokenPipeError):
                pass

        def log_message(self, fmt, *args):
            pass

        def do_GET(self):
            path = urllib.parse.urlparse(self.path).path
            if path == "/" or path == "/reveal_scene.html":
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(html_bytes)))
                self.end_headers()
                self.wfile.write(html_bytes)
            elif path == "/three.module.min.js":
                self.send_response(200)
                self.send_header("Content-Type", "application/javascript; charset=utf-8")
                self.send_header("Content-Length", str(len(three_bytes)))
                self.end_headers()
                self.wfile.write(three_bytes)
            elif path == "/timeline.json":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(timeline_bytes)))
                self.end_headers()
                self.wfile.write(timeline_bytes)
            else:
                self.send_response(404)
                self.end_headers()

        def do_POST(self):
            parsed = urllib.parse.urlparse(self.path)
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length)
            if parsed.path == "/frame":
                qs = urllib.parse.parse_qs(parsed.query)
                f_idx = int(qs.get("i", ["0"])[0])
                if len(body) != expected_frame_bytes:
                    state["error"] = f"Frame {f_idx} had {len(body)} bytes, expected {expected_frame_bytes}"
                    done_event.set()
                    self.send_response(400)
                    self.end_headers()
                    return
                ff_proc.stdin.write(body)
                state["frames"] += 1
                if f_idx == poster_frame_idx or f_idx in preview_indices:
                    im = Image.frombytes("RGBA", (W, H), body).transpose(Image.FLIP_TOP_BOTTOM).convert("RGB")
                    if f_idx == poster_frame_idx:
                        im.save(OUT_POSTER, "JPEG", quality=86, optimize=True)
                    if preview_dir and f_idx in preview_indices:
                        im.save(preview_dir / f"frame_{f_idx:04d}.png")
                if state["frames"] == 1 or state["frames"] % 120 == 0 or state["frames"] == n_frames:
                    dt = time.time() - state["t0"]
                    fps_eff = state["frames"] / max(dt, 0.01)
                    print(f"  Rendered {state['frames']}/{n_frames} frames ({fps_eff:.1f} fps)...", flush=True)
                self.send_response(200)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"ok")
            elif parsed.path == "/done":
                done_event.set()
                self.send_response(200)
                self.send_header("Content-Length", "0")
                self.end_headers()
            elif parsed.path == "/error":
                state["error"] = body.decode("utf-8", errors="replace")
                done_event.set()
                self.send_response(200)
                self.send_header("Content-Length", "0")
                self.end_headers()
            else:
                self.send_response(404)
                self.send_header("Content-Length", "0")
                self.end_headers()

    class ReusableServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
        allow_reuse_address = True
        daemon_threads = True

    server = ReusableServer(("127.0.0.1", 0), RenderHandler)
    port = server.server_address[1]
    srv_thread = threading.Thread(target=server.serve_forever, daemon=True)
    srv_thread.start()

    url = f"http://127.0.0.1:{port}/?render=1"
    user_data_dir = tempfile.mkdtemp(prefix="threejs_render_profile_")
    chrome_cmd = [
        browser,
        "--headless=new",
        "--disable-gpu-sandbox",
        "--enable-webgl",
        "--ignore-gpu-blocklist",
        "--use-gl=angle",
        "--enable-unsafe-swiftshader",
        "--no-first-run",
        "--no-default-browser-check",
        "--mute-audio",
        f"--window-size={W},{H}",
        f"--user-data-dir={user_data_dir}",
        url,
    ]
    print(f"Launching headless browser to render {n_frames} frames @ {W}x{H}...", flush=True)
    br_err_file = tempfile.TemporaryFile(mode="w+b")
    br_proc = subprocess.Popen(chrome_cmd, stdout=subprocess.DEVNULL, stderr=br_err_file)

    try:
        finished = done_event.wait(timeout=360)
        if not finished:
            state["error"] = "Timed out waiting for Three.js render to finish."
    finally:
        br_proc.terminate()
        try:
            br_proc.wait(timeout=5)
        except Exception:
            br_proc.kill()
        br_err_file.seek(0)
        br_stderr = br_err_file.read().decode("utf-8", errors="replace")
        br_err_file.close()
        server.shutdown()
        shutil.rmtree(user_data_dir, ignore_errors=True)

    ff_proc.stdin.close()
    ff_rc = ff_proc.wait()
    ff_err_file.seek(0)
    ff_err = ff_err_file.read().decode("utf-8", errors="replace")
    ff_err_file.close()

    if state["error"]:
        if br_stderr:
            print("Browser stderr:\n" + br_stderr[-1500:], file=sys.stderr)
        raise RuntimeError(f"Three.js render failed: {state['error']}")
    if state["frames"] != n_frames:
        raise RuntimeError(f"Expected {n_frames} frames, got {state['frames']}.")
    if ff_rc != 0:
        print(ff_err, file=sys.stderr)
        sys.exit(ff_rc)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio-dir", type=Path, default=None, help="Directory for Kokoro wavs (reuse if --reuse-audio)")
    parser.add_argument("--reuse-audio", action="store_true", help="Reuse existing *_trim.wav clips in --audio-dir")
    parser.add_argument("--audio-only", action="store_true", help="Only synthesize & mix audio, print schedule, and exit")
    parser.add_argument("--preview-dir", type=Path, default=None, help="Save keyframe PNG previews for inspection")
    parser.add_argument("--max-frames", type=int, default=0, help="Limit frame count for quick smoke test")
    parser.add_argument("--speed", type=float, default=1.08, help="Kokoro voice speed")
    args = parser.parse_args()

    ffmpeg = find_bin("ffmpeg")
    audio_dir = args.audio_dir or (Path(tempfile.gettempdir()) / "song_contest_reveal_audio")
    audio_dir.mkdir(parents=True, exist_ok=True)

    if not args.reuse_audio:
        synth_beats_kokoro(audio_dir, ffmpeg, speed=args.speed)

    mix_wav = audio_dir / "full_mix.wav"
    schedule, scene_starts, total_dur, n_frames, rms = build_audio_track(audio_dir, mix_wav)
    print(f"Assembled audio: {total_dur:.2f}s ({n_frames} frames @ {FPS} fps)")
    for i, s in enumerate(schedule):
        print(f"  [{i}] {s['slug']}: speech {s['start']:.2f}s -> {s['end']:.2f}s (dur {s['dur']:.2f}s) | scene {scene_starts[i]:.2f}s -> {scene_starts[i+1]:.2f}s")

    if args.audio_only:
        return

    if not SCENE_HTML.exists():
        raise FileNotFoundError(f"Missing {SCENE_HTML}")

    browser = find_browser()
    three_js_path = ensure_three_js(audio_dir)

    if args.max_frames and args.max_frames < n_frames:
        n_frames = args.max_frames
    timeline = {
        "w": W,
        "h": H,
        "fps": FPS,
        "total_dur": total_dur,
        "n_frames": n_frames,
        "scene_starts": scene_starts,
        "schedule": schedule,
        "rms": [round(float(v), 4) for v in rms],
    }

    render_threejs_to_mp4(mix_wav, three_js_path, timeline, ffmpeg, browser, preview_dir=args.preview_dir)

    mp4_kb = OUT_MP4.stat().st_size / 1024
    jpg_kb = OUT_POSTER.stat().st_size / 1024
    print(f"Wrote {OUT_MP4} ({mp4_kb:.1f} KB)")
    print(f"Wrote {OUT_POSTER} ({jpg_kb:.1f} KB)")


if __name__ == "__main__":
    main()
