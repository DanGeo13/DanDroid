#!/usr/bin/env python3
"""
Turns one aligned recording into training tokens that carry pauses, breaths and stress (docs/voice/training-pipeline.md).

  python prosody_tokens.py clip.json clip.wav      # clip.json = MFA output made with --output_format json
  python prosody_tokens.py --self-test             # checks itself on a made-up recording

Needs numpy and soundfile only. Runs on a computer, never in the app.
"""
import json
import sys

import numpy as np

# Silence is a token with a length, so the model learns when to pause as well as how long. (from, to, token), in seconds.
PAUSES = [(0.05, 0.15, "<p1>"), (0.15, 0.35, "<p2>"), (0.35, 0.70, "<p3>"), (0.70, 9.0, "<p4>")]
BREATH, STRESS = "<br>", "<em>"
FILLERS = {"um", "uh", "mm", "hmm", "mhm", "er"}
SPECIAL = {"[breath]": BREATH, "[laughter]": "<laugh>", "[sigh]": "<sigh>"}
VOWELS = set("aeiouæɑɐɒəɚɛɜɝɪɔʊʌɨʉ")
HOP = 0.010


def pause_token(sec):
    return next((t for a, b, t in PAUSES if a <= sec < b), None)


def track(x, sr):
    """Loudness (dB) and pitch (log2 Hz, nan when unvoiced) every 10 ms. Swap in RMVPE or CREPE for real data."""
    n, h = int(0.04 * sr), int(HOP * sr)
    db, f0 = [], []
    for i in range(0, max(1, len(x) - n), h):
        w = x[i : i + n] - np.mean(x[i : i + n])
        e = float(np.sqrt(np.mean(w**2)) + 1e-9)
        db.append(20 * np.log10(e))
        a = np.correlate(w, w, "full")[len(w) - 1 :]
        lo, hi = int(sr / 450), int(sr / 70)
        k = lo + int(np.argmax(a[lo:hi]))
        f0.append(np.log2(sr / k) if e > 0.005 and a[k] > 0.5 * a[0] else np.nan)
    return np.array(db), np.array(f0)


def is_breath(db, f0, a, b, floor):
    """A gap that is louder than the room but has no pitch: air, not silence."""
    s = slice(int(a / HOP), max(int(a / HOP) + 1, int(b / HOP)))
    return b - a >= 0.12 and np.median(db[s]) > floor + 8 and np.mean(np.isfinite(f0[s])) < 0.2


def z(v):
    v = np.asarray(v, float)
    s = np.nanstd(v)
    return np.nan_to_num((v - np.nanmean(v)) / s) if s > 0 else np.zeros_like(v)


def stressed(words, phones, db, f0, limit=1.0, every=5):
    """Words that stand out in pitch, vowel length and loudness together, at most one in `every`."""
    pitch, length, loud = [], [], []
    for a, b, _ in words:
        s = slice(int(a / HOP), max(int(a / HOP) + 1, int(b / HOP)))
        v = f0[s][np.isfinite(f0[s])]
        pitch.append(np.percentile(v, 90) if len(v) else np.nan)
        vowels = [e - c for c, e, p in phones if a <= c < b and p[0] in VOWELS]
        length.append(max(vowels) if vowels else np.nan)
        loud.append(np.max(db[s]))
    # The voice falls through a sentence, and the last word stretches: take both out before comparing words.
    pitch = np.array(pitch)
    ok = np.isfinite(pitch)
    if ok.sum() > 3:
        t = np.arange(len(pitch))
        pitch = pitch - np.polyval(np.polyfit(t[ok], pitch[ok], 1), t)
    length = np.array(length)
    if len(length) > 3:
        length[-1] = min(length[-1], np.nanmedian(length))
    score = (z(pitch) + z(length) + z(loud)) / 3
    best = [i for i in np.argsort(-score) if score[i] > limit and words[i][2].lower() not in FILLERS]
    return set(best[: max(1, len(words) // every)])


def tokens(tiers, x, sr):
    db, f0 = track(x, sr)
    floor = np.percentile(db, 5)
    entries = [(float(a), float(b), w) for a, b, w in tiers["words"]["entries"]]
    phones = [(float(a), float(b), p) for a, b, p in tiers["phones"]["entries"]]
    spoken = [e for e in entries if e[2] and not e[2].startswith(("[", "<"))]
    strong = {spoken[i][0] for i in stressed(spoken, phones, db, f0)}
    out, last = [], spoken[0][0]
    for a, b, w in entries:
        if not w or w == "<eps>" or b <= spoken[0][0]:
            continue
        gap = a - last
        if gap > 0:
            if is_breath(db, f0, last, a, floor):
                out.append(BREATH)
            tok = pause_token(gap)
            if tok:
                out.append(tok)
        last = b
        if w.lower() in SPECIAL:
            out.append(SPECIAL[w.lower()])
            continue
        if a in strong:
            out.append(STRESS)
        out.append("".join(p for c, _, p in phones if a <= c < b and p not in ("sil", "sp", "spn", "")))
    return out


def self_test():
    sr, rng = 16000, np.random.default_rng(1)
    x = rng.normal(0, 0.0005, int(3.2 * sr))
    words, phones = [], []

    def say(a, b, w, hz, amp):
        i = np.arange(int(a * sr), int(b * sr))
        x[i] += amp * np.sin(2 * np.pi * hz * i / sr)
        words.append([a, b, w])
        phones.append([a, b, "a"])

    say(0.10, 0.30, "it's", 200, 0.10)
    say(0.31, 0.75, "ten", 270, 0.25)  # higher, longer and louder
    say(0.76, 0.96, "dollars", 195, 0.10)
    say(1.16, 1.36, "less", 190, 0.10)  # after a quiet 0.2 s
    say(1.86, 2.06, "than", 185, 0.10)  # after 0.5 s with a breath in it
    say(2.07, 2.27, "last", 180, 0.10)
    say(2.28, 2.48, "week", 178, 0.10)
    x[int(1.36 * sr) : int(1.86 * sr)] += rng.normal(0, 0.012, int(0.5 * sr))
    got = tokens({"words": {"entries": words}, "phones": {"entries": phones}}, x, sr)
    assert got == ["a", STRESS, "a", "a", "<p2>", "a", BREATH, "<p3>", "a", "a", "a"], got
    assert [pause_token(s) for s in (0.02, 0.1, 0.2, 0.5, 1.0)] == [None, "<p1>", "<p2>", "<p3>", "<p4>"]
    print("ok:", " ".join(got))


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        self_test()
    elif len(sys.argv) == 3:
        import soundfile as sf

        audio, rate = sf.read(sys.argv[2])
        audio = audio if audio.ndim == 1 else audio.mean(axis=1)
        print(" ".join(tokens(json.load(open(sys.argv[1], encoding="utf8"))["tiers"], audio, rate)))
    else:
        sys.exit(__doc__)
