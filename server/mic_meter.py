"""Read the existing default input meter and ExternalDeck status. Never open a recording."""
import json
import sys
import threading
import time
from pathlib import Path


def ring(clips, actions):
    # clips.read validates the worker session and the five-second heartbeat.
    status = clips.read()
    if (status.state not in ('Filling', 'Ready', 'Working') or not status.timed
            or not status.can_slice or status.seconds < 2 or not actions.unlocked()
            or not (actions._DESK / 'enabled').is_file()
            or (actions._DESK / 'stop.json').exists()):
        return 'paused'
    if status.result == 'Failed':
        return 'failed'
    if status.state == 'Working':
        return 'transcribing'
    if status.result == 'Captured' and status.digest:
        return 'captured'
    return 'ready'


def main(deck):
    sys.path.insert(0, str(deck))
    import actions
    import clips
    import health
    from pycaw.pycaw import AudioUtilities, IAudioEndpointVolume, IAudioMeterInformation

    stopped = threading.Event()
    def watch_parent():
        # The pipe closes on disconnect, supervisor restart or an unexpected exit.
        try:
            sys.stdin.buffer.read(1)
        finally:
            stopped.set()

    check = [None, 0]
    def check_mac():
        while not stopped.is_set():
            try:
                ok = health.parakeet()[0] is True
            except Exception:
                ok = False
            check[:] = [ok, time.monotonic()]
            stopped.wait(5)

    for task in (watch_parent, check_mac):
        threading.Thread(target=task, daemon=True).start()

    device = meter = volume = None
    next_device = next_ring = 0
    state = 'paused'
    while not stopped.is_set():
        now = time.monotonic()
        peak = None
        muted = False
        try:
            if now >= next_ring:
                state = ring(clips, actions)
                next_ring = now + .3
            if state not in ('paused', 'failed'):
                if now >= next_device:
                    # Same WASAPI default microphone as the existing ring. Only
                    # query the scalar peak and mute controls, never PCM samples.
                    selected = AudioUtilities.GetMicrophone()
                    if device is None or selected.GetId() != device.GetId():
                        meter = selected.Activate(IAudioMeterInformation._iid_, 1, None).QueryInterface(IAudioMeterInformation)
                        volume = selected.Activate(IAudioEndpointVolume._iid_, 1, None).QueryInterface(IAudioEndpointVolume)
                        device = selected
                    next_device = now + 2
                if device is not None:
                    muted = bool(volume.GetMute())
                    if not muted and device.GetState() == 1:
                        peak = round(float(meter.GetPeakValue()), 4)
        except Exception:
            state = 'paused'
            device = meter = volume = None
            next_device = now + 2
        ok, checked = check
        if ok is not None:
            print(json.dumps(dict(ring=state, parakeet=ok and now-checked < 10,
                                  peak=peak, muted=muted, at=time.time())), flush=True)
        stopped.wait(max(.001, .025 - (time.monotonic() - now)) if peak is not None else .3)


if __name__ == '__main__':
    main(Path(sys.argv[1]))
