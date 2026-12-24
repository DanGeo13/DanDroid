package au.mausdroid

import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.sqrt

/**
 * Calls: listens in 20 ms slices while Maus talks or thinks, so you can
 * interrupt. When your voice starts (about 0.15 s of sound clearly above the
 * room's noise level), Maus stops speaking at once. Uses the phone-call
 * microphone path with the echo canceller, so Maus's own voice is mostly
 * ignored; while Maus speaks it needs a louder, longer sound to count.
 */
class VoiceWatch(private val ctx: Context, private val voice: Voice) {
    private val lock = Object()
    @Volatile private var running = false
    @Volatile private var speech = false
    @Volatile private var level = -90.0
    /** Time from the start of your voice to DanDroid going quiet, for the last interruption (ms). */
    @Volatile var lastInterruptMs: Long = -1
        private set
    private var thread: Thread? = null
    /** The listening that's going on now. A new one each time, so an old one that's slow to stop can never carry on beside it. */
    @Volatile private var current: Any? = null
    /** When something last wanted the sound. Looking at the level (the moving orb) doesn't count. */
    @Volatile private var usedAt = 0L
    /** Goes up each time it's told to stop, so a long wait elsewhere knows not to open the microphone again. */
    @Volatile var stops = 0
        private set
    /** What the last listening was like, for "Check my hearing". */
    @Volatile var loudest = -90.0
        private set
    @Volatile var heardVoice = false
        private set
    @Volatile var lastSource = -1
        private set
    /** Its audio session, to tell its own recording from other apps'. */
    @Volatile var session: Int? = null
        private set
    @Volatile var bargeIn = true
    /** Other speech that counts as DanDroid talking (the phrase player), and how to stop it. */
    @Volatile var otherSpeaking: () -> Boolean = { false }
    @Volatile var stopOther: () -> Unit = {}
    /** Quietens it without losing its place, for calls that first find out whether the sound was really you. */
    @Volatile var holdOther: () -> Unit = {}
    @Volatile private var gentle = false
    /** Tells a voice from other sounds (DanDroid's own voice detector, once it's on the phone). */
    interface VoiceTest { fun isVoice(buf: ShortArray, n: Int): Boolean; fun release() }
    @Volatile var voiceTest: () -> VoiceTest? = { null }
    /** Extra loudness needed to interrupt, after sounds that turned out to be nothing. Fades once it's quiet. */
    @Volatile private var extra = 0.0
    fun falseAlarm() { extra = (extra + 5).coerceAtMost(15.0) }
    /** Its sound is in the room now (not just being made): only then does your voice need to be louder to count. */
    @Volatile var otherAudible: () -> Boolean = { false }
    private fun anyAudible() = voice.isSpeaking() || otherAudible()
    /** Until when the microphone is lent to another listener: it isn't opened here meanwhile. */
    @Volatile private var lentUntil = 0L

    /**
     * Lets go of the microphone and leaves it alone for [ms] (0: take it back). While it's held here in phone-call
     * mode, Android gives any other listener, such as Google's speech pop-up, pure silence.
     */
    fun lend(ms: Long) {
        lentUntil = if (ms > 0) System.currentTimeMillis() + ms else 0L
        if (ms > 0) stop()
    }

    /** Set when the microphone gave nothing at all; it's tried again after a few seconds. */
    @Volatile private var problem: String? = null
    @Volatile private var retryAt = 0L
    private fun anySpeaking() = voice.isSpeaking() || otherSpeaking()

    // The last half second of microphone audio, so the start of what you say isn't lost.
    private val ring = ShortArray(RATE * 2) // 2 s: enough to keep a question started while the recognizer spins up
    private var ringPos = 0
    private var ringFull = false
    /** A pipe to a recognizer, written by its own thread so the microphone never waits on it. */
    private class Feed(val read: android.os.ParcelFileDescriptor, val out: java.io.OutputStream) {
        val q = java.util.concurrent.LinkedBlockingQueue<ByteArray>(500)
        @Volatile var open = true
        val t = Thread({
            try { while (open) { val b = q.poll(200, java.util.concurrent.TimeUnit.MILLISECONDS) ?: continue; out.write(b) } } catch (_: Exception) {}
            runCatching { out.close() }
        }, "mic-feed").apply { isDaemon = true; start() }
        fun close() { open = false }
    }
    private val feeds = java.util.concurrent.CopyOnWriteArrayList<Feed>()

    /**
     * Audio for on-device speech recognition: the last [prerollMs] of the
     * microphone, then live audio, as 16 kHz mono 16-bit PCM through a pipe.
     * Close the returned read side's counterpart with [closeFeeds].
     */
    fun openFeed(prerollMs: Int = 500): android.os.ParcelFileDescriptor? {
        if (start() != null) return null
        val (read, write) = android.os.ParcelFileDescriptor.createPipe()
        val out = android.os.ParcelFileDescriptor.AutoCloseOutputStream(write)
        synchronized(ring) {
            val want = (RATE * prerollMs.coerceIn(0, 2000) / 1000)
            val have = if (ringFull) ring.size else ringPos
            val n = minOf(want, have)
            val bytes = java.nio.ByteBuffer.allocate(n * 2).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            for (i in 0 until n) bytes.putShort(ring[(ringPos - n + i + ring.size) % ring.size])
            val f = Feed(read, out)
            f.q.offer(bytes.array())
            feeds.add(f)
        }
        return read
    }

    fun closeFeed(read: android.os.ParcelFileDescriptor) {
        for (f in feeds) if (f.read === read) { f.close(); feeds.remove(f) }
    }

    fun closeFeeds() {
        for (f in feeds) f.close()
        feeds.clear()
    }

    private fun feed(buf: ShortArray, n: Int) {
        synchronized(ring) {
            for (i in 0 until n) { ring[ringPos] = buf[i]; ringPos = (ringPos + 1) % ring.size; if (ringPos == 0) ringFull = true }
            if (feeds.isEmpty()) return
            val bytes = java.nio.ByteBuffer.allocate(n * 2).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            for (i in 0 until n) bytes.putShort(buf[i])
            for (f in feeds) if (!f.open || !f.q.offer(bytes.array())) { f.close(); feeds.remove(f) }
        }
    }

    private companion object {
        const val RATE = 16_000
        /** Nobody has listened for this long: the microphone is closed, whatever went wrong. */
        const val UNUSED_MS = 15_000L
        const val RETRY_MS = 1_500L
        const val CALL = MediaRecorder.AudioSource.VOICE_COMMUNICATION
        const val PLAIN = MediaRecorder.AudioSource.VOICE_RECOGNITION
        const val FRAME = 320 // 20 ms
    }

    /** Waits up to maxMs for you to start talking. Returns (speech heard, Maus still speaking, error). */
    fun awaitSpeech(maxMs: Long, interrupt: Boolean, hold: Boolean = false): Triple<Boolean, Boolean, String?> {
        gentle = hold
        bargeIn = interrupt
        val err = start()
        if (err != null) return Triple(false, anySpeaking(), err)
        synchronized(lock) {
            if (!speech) lock.wait(maxMs.coerceIn(20, 5000))
            val heard = speech
            speech = false
            return Triple(heard, anySpeaking(), if (running) null else problem)
        }
    }

    fun level() = if (running) level else -90.0
    /** Someone is talking right now; null when there's no voice detector to tell. */
    fun voiceNow(): Boolean? = if (running) human else null
    @Volatile private var human: Boolean? = null
    /** Why there's no sound, when the microphone has just failed. */
    fun problem() = problem

    /** True for dictation: the plain microphone first. Calls start with the phone-call one, which takes DanDroid's own voice out. */
    @Volatile var plain = false
    /** The phone-call microphone gave nothing on this phone, so calls use the plain one from now on. */
    @Volatile private var callMicDead = false
    private fun sources() = if (plain || callMicDead) listOf(PLAIN, MediaRecorder.AudioSource.MIC) else listOf(CALL, PLAIN, MediaRecorder.AudioSource.MIC)

    private fun open(source: Int): AudioRecord? {
        val rec = Mic.open(source, RATE, FRAME * 8) ?: return null
        runCatching { rec.startRecording() }
        if (rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) return rec
        rec.release()
        return null
    }

    @SuppressLint("MissingPermission")
    @Synchronized
    private fun start(): String? {
        if (System.currentTimeMillis() < lentUntil) return "The microphone is being used for dictation."
        usedAt = System.currentTimeMillis()
        if (running) return null
        problem?.let { if (System.currentTimeMillis() < retryAt) return it }
        problem = null
        if (ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
            return "DanDroid needs microphone permission (Settings → Voice & assistant → Microphone)."
        val todo = ArrayDeque(sources())
        var first: AudioRecord? = null
        var source = CALL
        while (first == null && todo.isNotEmpty()) { source = todo.removeFirst(); first = open(source) }
        if (first == null) return "The microphone couldn't be opened (another app may be using it)."
        running = true
        speech = false
        loudest = -90.0
        heardVoice = false
        val me = Any()
        current = me
        thread = Thread({
            var rec: AudioRecord = first
            lastSource = source
            session = rec.audioSessionId
            var aec = echoCanceller(rec)
            val buf = ShortArray(FRAME)
            var floor = -60.0
            var loud = 0
            var onset = 0L
            // A microphone can open and still give nothing: Android blocks it, another app takes it, or this phone's
            // phone-call microphone doesn't work outside real calls. The next kind of microphone is tried before giving up.
            var bad = 0
            var zeros = 0
            var frames = 0
            var silent = 0
            var reopened = false
            var anySound = false
            var fault: String? = null
            val test = runCatching { voiceTest() }.getOrNull()
            fun next(why: String, dead: Boolean = true) {
                Diag.log(ctx, "microphone $source: $why")
                if (source == CALL && dead) callMicDead = true
                runCatching { rec.stop() }
                rec.release()
                aec?.release(); aec = null
                bad = 0; zeros = 0; silent = 0
                while (todo.isNotEmpty()) {
                    source = todo.removeFirst()
                    val r = open(source) ?: continue
                    rec = r
                    aec = echoCanceller(r)
                    lastSource = source
                    session = r.audioSessionId
                    return
                }
                callMicDead = false // none worked, so it wasn't that one's fault
                fault = why
            }
            try {
                while (running && current === me && fault == null) {
                    // Nobody is listening any more (a call that ended badly, say): never keep the microphone.
                    if (feeds.isNotEmpty()) usedAt = System.currentTimeMillis()
                    else if (System.currentTimeMillis() - usedAt > UNUSED_MS) synchronized(this@VoiceWatch) {
                        if (current === me && feeds.isEmpty() && System.currentTimeMillis() - usedAt > UNUSED_MS) { running = false; current = null }
                    }
                    // Checked before the "no sound at all" test below can give up on it: is Android giving us silence because another app has the microphone?
                    if (++frames % 15 == 0) { // 0.3 s
                        silent = if (Mic.silenced(rec)) silent + 1 else 0
                        if (silent >= 2) {
                            val why = Mic.why(ctx, rec.audioSessionId)
                            // The newest private recording wins, so opening it again usually takes it back.
                            if (!reopened) { reopened = true; todo.addFirst(source) }
                            next(why, dead = false)
                            continue
                        }
                    }
                    val n = rec.read(buf, 0, FRAME)
                    if (n <= 0) {
                        if (n == AudioRecord.ERROR_DEAD_OBJECT || ++bad >= 50) next("The microphone stopped working.")
                        else Thread.sleep(10)
                        continue
                    }
                    bad = 0
                    if (!anySound) {
                        for (i in 0 until n) if (buf[i].toInt() != 0) { anySound = true; break }
                        if (!anySound && ++zeros >= 40) { next(Mic.why(ctx, rec.audioSessionId)); continue } // 0.8 s
                    }
                    feed(buf, n)
                    var sum = 0.0
                    for (i in 0 until n) { val s = buf[i] / 32768.0; sum += s * s }
                    val db = 20 * log10(sqrt(sum / n) + 1e-9)
                    level = db
                    if (db > loudest) loudest = db
                    val speaking = anySpeaking()
                    // Louder and longer while Maus is talking, so its own voice doesn't count.
                    val audible = speaking && anyAudible()
                    if (!speaking) extra = max(0.0, extra - 0.01)
                    val margin = if (audible) 18.0 + extra else 11.0
                    val louder = db > floor + margin && db > -62
                    // With the voice detector, a knock or a hum isn't you, and a soft voice is.
                    val said = test?.isVoice(buf, n)
                    human = said
                    if (said == true) heardVoice = true
                    val hit = if (said == null) louder else said && (louder || !audible)
                    val need = if (said != null && !audible) 3 else if (audible) 9 else 7 // frames of 20 ms
                    if (hit) { if (loud == 0) onset = System.currentTimeMillis(); loud++ } else {
                        loud = max(0, loud - 1)
                        floor = if (db < floor) db else floor * 0.98 + db * 0.02 // follow the room's noise
                    }
                    if (loud >= need) {
                        loud = 0
                        if (speaking && bargeIn) { voice.stopSpeaking(); if (gentle) holdOther() else stopOther(); lastInterruptMs = System.currentTimeMillis() - onset }
                        synchronized(lock) { speech = true; lock.notifyAll() }
                    }
                }
            } catch (e: Exception) {
                fault = "The microphone stopped working: ${e.message}"
            } finally {
                runCatching { rec.stop() }
                rec.release()
                aec?.release()
                runCatching { test?.release() }
                // Say so (the call then uses the phone's own speech service), and open it afresh soon.
                val f = fault
                if (f != null && current === me) {
                    Diag.log(ctx, "call microphone: $f")
                    problem = f
                    retryAt = System.currentTimeMillis() + RETRY_MS
                    running = false
                    current = null
                    closeFeeds()
                    synchronized(lock) { lock.notifyAll() }
                }
            }
        }, "voice-watch").apply { isDaemon = true; start() }
        return null
    }

    private fun echoCanceller(rec: AudioRecord) =
        if (AcousticEchoCanceler.isAvailable()) runCatching { AcousticEchoCanceler.create(rec.audioSessionId)?.apply { enabled = true } }.getOrNull() else null

    /** Frees the microphone (speech recognition needs it). */
    fun stop() {
        stops++
        closeFeeds()
        running = false
        current = null
        thread?.join(500)
        thread = null
        synchronized(lock) { lock.notifyAll() }
    }
}
