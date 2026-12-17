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
