"""Plays 0.5 s of silence on the ALSA device "default" (smoke-snap.sh, inside the snap's confinement).

The audiobook player opens the same device; inside the snap it leads to the sound server through the
PulseAudio plugin of ALSA (snap/local/asound.conf).
"""
import ctypes
import sys

RATE, CHANNELS = 48000, 2
lib = ctypes.CDLL("libasound.so.2")
lib.snd_strerror.restype = ctypes.c_char_p
lib.snd_pcm_writei.restype = ctypes.c_long
lib.snd_pcm_writei.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong]
pcm = ctypes.c_void_p()


def check(code, what):
    if code < 0:
        sys.exit(f"audio: {what}: {lib.snd_strerror(int(code)).decode()}")


check(lib.snd_pcm_open(ctypes.byref(pcm), b"default", 0, 0), "open")
# S16_LE = 2, interleaved read/write = 3, resampling allowed, 200 ms latency
check(lib.snd_pcm_set_params(pcm, 2, 3, CHANNELS, RATE, 1, 200000), "set_params")
frames = RATE // 2
written = lib.snd_pcm_writei(pcm, bytes(frames * CHANNELS * 2), frames)
check(written, "write")
check(lib.snd_pcm_drain(pcm), "drain")
print(f"audio: OK, {written} frames on the default device")
