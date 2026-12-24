package au.mausdroid

import java.util.concurrent.LinkedBlockingDeque
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * One cancellable playback queue for live replies and podcasts: phrases
 * (made by the phone's voice engine, e.g. Phonon), timed silences and short
 * cached reactions ("mm-hmm"), played in order. Each phrase can have its
 * own speed and pitch (Sonic); the next phrase is back to normal unless it
 * has its own. The next phrase is prepared while the current one plays.
 * stop() clears everything at once: what's playing, what's prepared and
 * what's waiting.
 */
class SpeechPlayer(private val synth: PhraseSynth, private val sink: AudioSink) {

    data class Pcm(val rate: Int, val samples: ShortArray)
    data class Tag(val turn: String, val seq: Int)
    data class Voice(val engine: String?, val name: String?, val pitch: Float = 1f, val rate: Float = 1f, val mood: String? = null)

    sealed class Item {
        abstract val tag: Tag?
        data class Speech(val text: String, val rate: Float = 1f, val pitch: Float = 1f, override val tag: Tag? = null, val mood: String? = null, val pace: List<Pair<Float, Float>> = emptyList()) : Item()
        data class Pause(val ms: Int, override val tag: Tag? = null) : Item()
        /** [ms], [level] and [seed] shape a breath, so no two sound the same (0 = the usual one). */
        data class Clip(val name: String, override val tag: Tag? = null, val ms: Int = 0, val level: Float = 1f, val seed: Int = 7) : Item()
        /** A recorded file (e.g. a podcast episode) from [startMs]; its position is reported while it plays. */
        data class Audio(val path: String, val startMs: Long = 0, override val tag: Tag? = null) : Item()
    }

    interface PhraseSynth {
        fun speech(text: String, voice: Voice): Pcm
        /** A short reaction, or null when it wouldn't sound natural with this voice. */
        fun clip(name: String, voice: Voice): Pcm?
    }

    interface AudioSink {
        /** Writes samples (blocking while the device buffer is full); returns how many were taken. */
        fun write(rate: Int, buf: ShortArray, off: Int, len: Int): Int
        /** Stops sound at once and drops what the device had buffered. */
        fun stopNow()
        /** Silence for now, keeping what's buffered; [resume] carries on from the same place. */
        fun pause() {}
        fun resume() {}
    }

    private class Job(val gen: Int, val item: Item, val voice: Voice)
    private class Ready(val gen: Int, val item: Item, val pcm: Pcm?)

    private val waiting = LinkedBlockingDeque<Job>()
    private val ready = LinkedBlockingDeque<Ready>(2) // the phrase playing next is prepared ahead
    private val gen = AtomicInteger(0)
    private val busy = AtomicInteger(0)
    @Volatile private var playing: Tag? = null
    @Volatile var lastFirstAudioMs: Long = -1
        private set
    @Volatile private var enqueuedAt = 0L
    @Volatile private var firstPending = false
    @Volatile private var lastRate = 24_000
    @Volatile private var posItem: Item.Audio? = null
    @Volatile private var posRate = 24_000
    @Volatile private var posSamples = 0L
    @Volatile private var posTotal = 0L
    /** How much of the item that was playing had been heard when it was stopped (0–1). */
    @Volatile var stoppedFraction: Double = 0.0
        private set

    /** While a recorded file plays: where it is, in ms from the file's start (else -1). */
    fun positionMs(): Long = posItem?.let { it.startMs + posSamples * 1000 / posRate } ?: -1
    /** Items in the order they were actually played (for tests and diagnostics). */
    val played = java.util.Collections.synchronizedList(mutableListOf<Item>())

    @Volatile private var heldUntil = 0L
    private fun held() = System.currentTimeMillis() < heldUntil

    /**
     * Goes quiet without losing anything: phrases are still made, and [release] carries on where it was. Used while
     * finding out if a sound was really you talking. Returns the item that was playing.
     */
    fun hold(): Tag? {
        val was = playing
        heldUntil = System.currentTimeMillis() + 200_000 // (never for good, whatever happens to the call)
        if (was != null) stoppedFraction = if (posTotal > 0) (posSamples.toDouble() / posTotal).coerceIn(0.0, 1.0) else 0.0
        sink.pause()
        return was
    }

    fun release() {
        if (heldUntil == 0L) return
        heldUntil = 0
        sink.resume()
    }

    private val preparer = Thread({
        while (true) {
            val job = try { waiting.take() } catch (_: InterruptedException) { return@Thread }
            if (job.gen != gen.get()) continue // stop() already cleared the count
            val pcm = try { render(job.item, job.voice) } catch (_: Exception) { null }
            if (job.gen != gen.get()) continue
            try {
                while (!ready.offer(Ready(job.gen, job.item, pcm), 50, TimeUnit.MILLISECONDS)) if (job.gen != gen.get()) break
            } catch (_: InterruptedException) { return@Thread }
        }
    }, "speech-prepare").apply { isDaemon = true; start() }

    private val player = Thread({
        while (true) {
            val r = try { ready.take() } catch (_: InterruptedException) { return@Thread }
            try {
                while (held() && r.gen == gen.get()) Thread.sleep(10)
                if (r.gen != gen.get() || r.pcm == null) continue
                playing = r.item.tag
                if (firstPending) { lastFirstAudioMs = System.currentTimeMillis() - enqueuedAt; firstPending = false }
                val s = r.pcm.samples
                val slice = r.pcm.rate / 50 // 20 ms: stop() takes effect within one slice
                var off = 0
                posItem = r.item as? Item.Audio
                posRate = r.pcm.rate
                posSamples = 0
                posTotal = if (r.item is Item.Speech) s.size.toLong() else 0L
                while (off < s.size && r.gen == gen.get()) {
                    if (held()) { Thread.sleep(10); continue }
                    val n = sink.write(r.pcm.rate, s, off, minOf(slice, s.size - off))
                    if (n <= 0) break
                    if (r.item !is Item.Pause) lastSoundAt = System.currentTimeMillis()
                    off += n
                    posSamples = off.toLong()
                }
                if (r.gen == gen.get()) { played.add(r.item); if (r.item is Item.Audio) posItem = null }
            } finally {
                if (r.gen == gen.get()) { busy.decrementAndGet(); if (busy.get() <= 0) playing = null }
            }
        }
    }, "speech-play").apply { isDaemon = true; start() }

    /** Adds items to play (flush = replace whatever is playing or waiting). */
    @Synchronized
    fun enqueue(items: List<Item>, voice: Voice, flush: Boolean = false) {
        if (flush) stop()
        val g = gen.get()
        if (busy.get() <= 0) { enqueuedAt = System.currentTimeMillis(); firstPending = true }
        for (it in items) { busy.incrementAndGet(); waiting.add(Job(g, it, voice)) }
    }

    /** Stops at once and clears every pending item. Returns the item that was playing. */
    /** Where a recorded file was when it was last stopped (ms), or -1. */
    @Volatile var stoppedAtMs: Long = -1
        private set

    fun stop(): Tag? {
        val was = playing
        val pos = positionMs()
        if (pos >= 0) stoppedAtMs = pos
        if (was != null) stoppedFraction = if (posTotal > 0) (posSamples.toDouble() / posTotal).coerceIn(0.0, 1.0) else 0.0
        posItem = null
        gen.incrementAndGet()
        heldUntil = 0
        waiting.clear()
        ready.clear()
        busy.set(0)
        playing = null
        firstPending = false
        sink.stopNow()
        return was
    }

    fun isSpeaking() = busy.get() > 0
    @Volatile private var lastSoundAt = 0L
    /** Sound is coming out now, or its echo may still be in the room. Not while a phrase is only being made. */
    fun isAudible() = System.currentTimeMillis() - lastSoundAt < 400
    fun current(): Tag? = playing

    private fun render(item: Item, voice: Voice): Pcm? = when (item) {
        is Item.Speech -> {
            // A mood is a way of speaking the voice itself has, so its speed is the voice's own too (clearer than stretching the sound).
            val v = if (item.mood != null) voice.copy(rate = voice.rate * item.rate, mood = item.mood) else voice
            val p = trimSilence(synth.speech(item.text, v))
            lastRate = p.rate
            // The speed then moves about inside the phrase (engine/src/pace.ts); the words and the tune are the voice's own.
            if (item.mood != null) applySonic(p, 1f, 1f, item.pace) else applySonic(p, item.rate, item.pitch, item.pace)
        }
        is Item.Pause -> Pcm(lastRate, ShortArray((lastRate.toLong() * item.ms.coerceIn(0, 5000) / 1000).toInt()))
        // A reaction that can't be made naturally becomes a short beat instead.
        is Item.Clip -> if (item.name == "breath" && item.ms > 0) breath("breath", lastRate, item.seed, item.ms.coerceIn(120, 700), item.level.coerceIn(0.2f, 1.2f)) else synth.clip(item.name, voice)?.let { trimSilence(it) } ?: Pcm(lastRate, ShortArray(lastRate / 4))
        is Item.Audio -> {
            val p = readWav(java.io.File(item.path).readBytes())
            val from = (item.startMs.coerceAtLeast(0) * p.rate / 1000).toInt().coerceAtMost(p.samples.size)
            Pcm(p.rate, p.samples.copyOfRange(from, p.samples.size))
        }
    }

    companion object {
        /** The speed at one place (0 to 1) in a phrase: a straight line between the points either side. */
        fun paceAt(pace: List<Pair<Float, Float>>, at: Float): Float {
            if (pace.isEmpty()) return 1f
            val i = pace.indexOfFirst { it.first >= at }
            if (i < 0) return pace.last().second
            if (i == 0) return pace[0].second
            val (x0, y0) = pace[i - 1]
            val (x1, y1) = pace[i]
            return if (x1 <= x0) y1 else y0 + (y1 - y0) * (at - x0) / (x1 - x0)
        }

        /** Speed and pitch for one phrase, independently (1 = unchanged). Subtle limits. [pace] moves the speed along the phrase. */
        fun applySonic(p: Pcm, speed: Float, pitch: Float, pace: List<Pair<Float, Float>> = emptyList()): Pcm {
            val sp = speed.takeIf { it.isFinite() && it > 0 }?.coerceIn(0.5f, 2f) ?: 1f
            val pi = pitch.takeIf { it.isFinite() && it > 0 }?.coerceIn(0.5f, 2f) ?: 1f
            val plan = pace.filter { it.first.isFinite() && it.second.isFinite() && it.second > 0 }.sortedBy { it.first }
            if (sp == 1f && pi == 1f && plan.isEmpty() || p.samples.isEmpty()) return p
            val s2 = sonic.Sonic(p.rate, 1)
            s2.speed = sp
            s2.pitch = pi
            if (plan.isEmpty()) s2.writeShortToStream(p.samples, p.samples.size)
            else {
                // 10 ms at a time, so the speed glides instead of stepping.
                val step = maxOf(1, p.rate / 100)
                var i = 0
                while (i < p.samples.size) {
                    val n = minOf(step, p.samples.size - i)
                    s2.speed = (sp * paceAt(plan, (i + n / 2f) / p.samples.size)).coerceIn(0.5f, 2f)
                    s2.writeShortToStream(p.samples.copyOfRange(i, i + n), n)
                    i += n
                }
            }
            s2.flushStream()
            val all = ShortArray(s2.samplesAvailable())
            val n = s2.readShortFromStream(all, all.size)
            return Pcm(p.rate, if (n == all.size) all else all.copyOf(maxOf(0, n)))
        }

        /** Changes the sample rate (linear interpolation; fine for speech checks). */
        fun resample(p: Pcm, rate: Int): Pcm {
            if (p.rate == rate || p.samples.isEmpty()) return Pcm(rate, p.samples)
            val ratio = p.rate.toDouble() / rate
            val n = (p.samples.size / ratio).toInt()
            val out = ShortArray(n)
            for (i in 0 until n) {
                val x = i * ratio
                val a = x.toInt()
                val b = minOf(a + 1, p.samples.size - 1)
                out[i] = (p.samples[a] + (p.samples[b] - p.samples[a]) * (x - a)).toInt().toShort()
            }
            return Pcm(rate, out)
        }

        /** Splits long audio into pieces of at most [maxSec], cutting at the quietest 50 ms near each limit. */
        fun chunks(p: Pcm, maxSec: Int = 22): List<Pcm> {
            val max = p.rate * maxSec
            if (p.samples.size <= max) return listOf(p)
            val out = mutableListOf<Pcm>()
            var start = 0
            val win = p.rate / 20
            while (start < p.samples.size) {
                if (p.samples.size - start <= max) { out.add(Pcm(p.rate, p.samples.copyOfRange(start, p.samples.size))); break }
                var bestAt = start + max
                var best = Double.MAX_VALUE
                var w = start + max - p.rate * 4
                while (w + win <= start + max) {
                    var e = 0.0
                    for (i in w until w + win) e += kotlin.math.abs(p.samples[i].toInt())
                    if (e < best) { best = e; bestAt = w + win / 2 }
                    w += win / 2
                }
                out.add(Pcm(p.rate, p.samples.copyOfRange(start, bestAt)))
                start = bestAt
            }
            return out
        }

        /** A soft breath ("breath" = in-breath, "sigh" = out-breath): band-limited noise, breath-shaped, quiet. */
        fun breath(kind: String, rate: Int, seed: Int = 7, ms: Int = 0, level: Float = 1f): Pcm {
            val sec = if (ms > 0) ms / 1000.0 else if (kind == "sigh") 0.75 else 0.38
            val n = (sec * rate).toInt()
            val out = ShortArray(n)
            var x = seed.toLong() and 0xffffffffL
            var lp = 0.0
            var lp2 = 0.0
            val a = Math.exp(-2 * Math.PI * (if (kind == "sigh") 1800 else 2600 + (if (ms > 0) seed % 7 * 120 - 360 else 0)) / rate)
            val b = Math.exp(-2 * Math.PI * 250 / rate)
            for (i in 0 until n) {
                x = (x * 1664525 + 1013904223) and 0xffffffffL
                val white = x / 2147483648.0 - 1
                lp = a * lp + (1 - a) * white
                lp2 = b * lp2 + (1 - b) * lp
                val band = lp - lp2
                val t = i.toDouble() / n
                val env = if (kind == "sigh") minOf(1.0, t / 0.12) * Math.pow(1 - t, 1.6) else Math.pow(Math.sin(Math.PI * minOf(1.0, t * 1.1)), 1.5)
                out[i] = (maxOf(-1.0, minOf(1.0, band * 9 * env)) * 2600 * level).toInt().toShort()
            }
            return Pcm(rate, out)
        }

        /** Drops near-silence at the start and end, so phrases join without gaps. */
        fun trimSilence(p: Pcm, threshold: Int = 160): Pcm {
            val s = p.samples
            var a = 0
            while (a < s.size && kotlin.math.abs(s[a].toInt()) < threshold) a++
            var b = s.size
            while (b > a && kotlin.math.abs(s[b - 1].toInt()) < threshold) b--
            if (a == 0 && b == s.size) return p
            // Keep 20 ms before and 60 ms after: soft endings ("six", "yes", a breathy voice) fade out instead of being cut.
            return Pcm(p.rate, s.copyOfRange(maxOf(0, a - p.rate / 50), minOf(s.size, b + p.rate * 60 / 1000)))
        }

        fun writeWav(p: Pcm): ByteArray {
            val bb = java.nio.ByteBuffer.allocate(44 + p.samples.size * 2).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            bb.put("RIFF".toByteArray()).putInt(36 + p.samples.size * 2).put("WAVEfmt ".toByteArray()).putInt(16).putShort(1).putShort(1)
                .putInt(p.rate).putInt(p.rate * 2).putShort(2).putShort(16).put("data".toByteArray()).putInt(p.samples.size * 2)
            for (v in p.samples) bb.putShort(v)
            return bb.array()
        }

        /** Reads a 16-bit PCM WAV (mono or stereo, mixed to mono). */
        fun readWav(bytes: ByteArray): Pcm {
            val bb = java.nio.ByteBuffer.wrap(bytes).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            require(bytes.size >= 44 && String(bytes, 0, 4) == "RIFF" && String(bytes, 8, 4) == "WAVE") { "Not a WAV recording" }
            var pos = 12
            var rate = 24_000
            var channels = 1
            var bits = 16
            while (pos + 8 <= bytes.size) {
                val id = String(bytes, pos, 4)
                var size = bb.getInt(pos + 4)
                val start = pos + 8
                if (id == "data" && (size <= 0 || start + size > bytes.size)) size = bytes.size - start
                if (id == "fmt ") { channels = bb.getShort(start + 2).toInt(); rate = bb.getInt(start + 4); bits = bb.getShort(start + 14).toInt() }
                else if (id == "data") {
                    require(bits == 16) { "Unsupported recording format" }
                    val frames = size / (2 * channels)
                    val out = ShortArray(frames)
                    for (i in 0 until frames) {
                        var sum = 0
                        for (c in 0 until channels) sum += bb.getShort(start + (i * channels + c) * 2)
                        out[i] = (sum / channels).toShort()
                    }
                    return Pcm(rate, out)
                }
                pos = start + size + (size and 1)
            }
            throw IllegalArgumentException("The recording is incomplete")
        }
    }
}
