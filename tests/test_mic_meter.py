from types import SimpleNamespace

from server.mic_meter import ring


def test_meter_honors_worker_heartbeat_stop_and_transcription_receipt(tmp_path):
    (tmp_path / "enabled").touch()
    actions = SimpleNamespace(_DESK=tmp_path, unlocked=lambda: True)
    status = SimpleNamespace(state="Ready", timed=True, can_slice=True,
                             seconds=60, result="", digest="")
    clips = SimpleNamespace(read=lambda: status)
    assert ring(clips, actions) == "ready"
    for name, value in [("state", "Offline"), ("state", "Paused"), ("timed", False),
                        ("can_slice", False), ("seconds", 0)]:
        old = getattr(status, name)
        setattr(status, name, value)
        assert ring(clips, actions) == "paused"
        setattr(status, name, old)
    status.state = "Working"
    assert ring(clips, actions) == "transcribing"
    status.state = "Ready"
    status.result = "Captured"
    assert ring(clips, actions) == "ready"
    status.digest = "confirmed"
    assert ring(clips, actions) == "captured"
    status.result = "Failed"
    assert ring(clips, actions) == "failed"
    (tmp_path / "stop.json").touch()
    assert ring(clips, actions) == "paused"
    (tmp_path / "stop.json").unlink()
    actions.unlocked = lambda: False
    assert ring(clips, actions) == "paused"
