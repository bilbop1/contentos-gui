"""No recorder or network. The fixture mirrors the desk ring's padded word times."""
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import Mock
from server.voice_window import select_window


class VoiceTest(TestCase):
    def setUp(self):
        self.clock = SimpleNamespace(time=lambda: 10.15, monotonic=lambda: 50.15)
        self.deck = Mock()
        self.deck.current.return_value = True
        self.state = SimpleNamespace(timed=True, can_slice=True, session="test", seconds=60)
        self.deck.clips.read.return_value = self.state
        self.deck.transcribe.return_value = ("before trim here", [(0, .2), (1.3, 1.4), (1.6, 1.9)])

    def test_subsecond_press_removes_padding_and_never_advances_new(self):
        select_window(self.deck, 9200, 10000, self.clock)
        args = self.deck.clips.Slice.call_args.args
        self.assertEqual(args[1:3], (50, 2))
        self.assertAlmostEqual(args[4], 49.2)
        self.deck.segments.assert_called_once_with("trim here", [(1.3, 1.4), (1.6, 1.9)], 8000, 9200, 10000)
        self.deck.save_cursor.assert_not_called()
        self.deck.deliver.assert_not_called()

    def test_delayed_press_keeps_original_end_and_checks_ring_capacity(self):
        self.clock.time = lambda: 23
        self.clock.monotonic = lambda: 63
        select_window(self.deck, 9200, 10000, self.clock)
        self.assertEqual(self.deck.clips.Slice.call_args.args[1], 50)
        self.state.seconds = 14
        with self.assertRaisesRegex(ValueError, "expired"):
            select_window(self.deck, 9200, 10000, self.clock)
        self.deck.save_cursor.assert_not_called()

    def test_expired_or_invalid_windows_rejected_before_recording(self):
        self.clock.time = lambda: 25
        for begin, end in [(10, 5000), (5000, 5000), (9000, 26000), (9200, 10000)]:
            with self.assertRaises(ValueError):
                select_window(self.deck, begin, end, self.clock)
        self.deck.transcribe.assert_not_called()

    def test_no_unverified_words_on_recorder_change_or_missing_word_times(self):
        self.deck.transcribe.return_value = ("unverified words", [])
        with self.assertRaisesRegex(ValueError, 'word times'):
            select_window(self.deck, 9200, 10000, self.clock)
        self.deck.current.side_effect = [True, False]
        with self.assertRaisesRegex(ValueError, 'changed'):
            select_window(self.deck, 9200, 10000, self.clock)
        self.deck.segments.assert_not_called()

    def test_whisper_threads_and_offline_download_guard(self):
        import os
        from unittest.mock import patch
        from server.voice_window import _whisper_threads, download_model

        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop("CONTENTOS_WHISPER_THREADS", None)
            self.assertGreaterEqual(_whisper_threads(), 1)
            self.assertLessEqual(_whisper_threads(), 2)
        with patch.dict(os.environ, {"CONTENTOS_WHISPER_THREADS": "4"}):
            self.assertEqual(_whisper_threads(), 4)
        with patch.dict(os.environ, {"CONTENTOS_ALLOW_WHISPER_DOWNLOAD": "0"}):
            with self.assertRaisesRegex(RuntimeError, "CONTENTOS_ALLOW_WHISPER_DOWNLOAD=1"):
                download_model()

    def test_classify_error_and_cli_stderr_never_leak_raw_paths_or_tokens(self):
        import subprocess
        import sys
        from pathlib import Path
        from server.voice_window import classify_error

        self.assertEqual(
            classify_error(ModuleNotFoundError("No module named 'faster_whisper'")),
            "missing_faster_whisper",
        )
        self.assertEqual(
            classify_error(RuntimeError("HF_HUB_OFFLINE local_files_only")),
            "missing_model",
        )
        self.assertEqual(
            classify_error(RuntimeError("av.error.InvalidDataError: decode failed")),
            "decode_failed",
        )
        self.assertEqual(classify_error(TimeoutError("timed out")), "timeout")
        fake_path = "Q" + ":" + "\\Private\\Folder"
        fake_tok = "-".join(["sk", "demo", "value", "999888777"])
        secret_err = RuntimeError(f"Failed at {fake_path} with {fake_tok}")
        self.assertEqual(classify_error(secret_err), "transcription_failed")

        # Run script directly with failing args -> stderr contains ONLY allowlisted code
        script = Path(__file__).resolve().parents[1] / "server" / "voice_window.py"
        proc = subprocess.run(
            [sys.executable, "-B", str(script), "--download-model"],
            env={**__import__("os").environ, "CONTENTOS_ALLOW_WHISPER_DOWNLOAD": "0"},
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertNotEqual(proc.returncode, 0)
        self.assertEqual(proc.stderr.strip(), "missing_model")
