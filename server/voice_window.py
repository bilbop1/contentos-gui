"""Timed desktop selection, or offline transcription of an explicit browser recording."""
import io
import json
import math
import os
from pathlib import Path
import sys
import time
from contextlib import closing


def select_window(deck, start, end, clock=time):
    # The ring takes integer-second snapshots and accepts a fractional seam.
    # Keep the end fixed. Reject the leading pad unless word times verify it.
    state = deck.clips.read()
    if not state.timed or not state.can_slice or not deck.current(state.session):
        raise ValueError("Recorder unavailable")
    seconds = max(2, math.ceil((end - start) / 1000))
    if seconds > state.seconds or not 0 < end - start <= 180000:
        raise ValueError("Outside the recording")
    wall = clock.time()
    offset = wall - end / 1000
    if not 0 <= offset < 15 or offset + seconds > state.seconds:
        raise ValueError("Selection expired")
    finish = clock.monotonic() - offset
    since = finish - (end - start) / 1000
    selection = deck.clips.Slice(state.session, finish, seconds, deck.clips.secrets.token_hex(16),
                                 since, dictate=True, timed=True)
    text, spans = deck.transcribe(selection)
    if not deck.current(state.session):
        raise ValueError("Session changed")
    if not text:
        return []
    words = text.split()
    if len(spans) < len(words):
        raise ValueError("No word times")
    origin = end - seconds * 1000
    selected = [(word, (a, b)) for word, (a, b) in zip(words, spans[-len(words):])
                if start <= origin + round((a + b) * 500) < end]
    return deck.segments(" ".join(w for w, _ in selected), [s for _, s in selected],
                         origin, start, end) if selected else []


def _whisper_threads():
    raw = os.environ.get("CONTENTOS_WHISPER_THREADS", "").strip()
    if raw.isdigit():
        val = int(raw)
        if 1 <= val <= 16:
            return val
    return min(2, os.cpu_count() or 1)


def browser_window(start, end):
    allow_download = os.environ.get("CONTENTOS_ALLOW_WHISPER_DOWNLOAD") == "1"
    threads = _whisper_threads()
    os.environ.update(OMP_NUM_THREADS=str(threads), OPENBLAS_NUM_THREADS=str(threads))
    if not allow_download:
        os.environ["HF_HUB_OFFLINE"] = "1"
    from faster_whisper import WhisperModel
    from faster_whisper.audio import decode_audio
    audio = decode_audio(io.BytesIO(sys.stdin.buffer.read()), sampling_rate=16000)
    if end > start:
        audio = audio[:(end - start) * 16]
    model = WhisperModel("base.en", device="cpu", compute_type="int8", cpu_threads=threads,
                         num_workers=1, local_files_only=not allow_download)
    segments, _ = model.transcribe(audio, beam_size=1, vad_filter=True, language="en",
                                   condition_on_previous_text=False)
    return [dict(startWallMs=start + round(x.start * 1000),
                 endWallMs=min(end, start + round(x.end * 1000)), text=x.text.strip())
            for x in segments if x.text.strip() and x.no_speech_prob < .65]


def download_model():
    if os.environ.get("CONTENTOS_ALLOW_WHISPER_DOWNLOAD") != "1":
        raise RuntimeError("Set CONTENTOS_ALLOW_WHISPER_DOWNLOAD=1 to download the voice model.")
    from faster_whisper.utils import download_model as fetch_model
    fetch_model("base.en", local_files_only=False)
    print(json.dumps(dict(ok=True, model="base.en")))


def main(args):
    if args and args[0] == "--download-model":
        download_model()
        return
    start, end = map(int, args[1:3])
    if args[0] == "browser":
        lines = browser_window(start, end)
    else:
        sys.path.insert(0, str(Path(args[0]).parent))
        import yap_edit_capture as deck
        lock = deck.acquire(deck.HOME)
        if not lock:
            raise ValueError("Busy")
        with closing(lock):
            lines = select_window(deck, start, end)
    print(json.dumps(dict(segments=lines, text=" ".join(x["text"] for x in lines),
                          windowStartMs=start, windowEndMs=end)))


def classify_error(exc):
    name = type(exc).__name__
    text = f"{name}: {exc}"
    lower = text.lower()
    if isinstance(exc, (ModuleNotFoundError, ImportError)) and "faster_whisper" in lower:
        return "missing_faster_whisper"
    if (
        "localentrynotfounderror" in lower
        or "hf_hub_offline" in lower
        or "local_files_only" in lower
        or "cannot find the requested files" in lower
        or "contentos_allow_whisper_download" in lower
    ):
        return "missing_model"
    if (
        isinstance(exc, EOFError)
        or "av.error" in lower
        or "invaliddataerror" in lower
        or "invalid data found" in lower
        or "decode" in lower
    ):
        return "decode_failed"
    if isinstance(exc, TimeoutError) or "timed out" in lower:
        return "timeout"
    return "transcription_failed"


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except Exception as exc:
        print(classify_error(exc), file=sys.stderr)
        sys.exit(1)
