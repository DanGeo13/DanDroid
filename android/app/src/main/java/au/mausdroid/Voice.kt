package au.mausdroid

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * The phone's own voice: speech recognition (you talk) and text-to-speech
 * (bots answer aloud) through any voice engine installed on the phone —
 * Google, Samsung, or a Kokoro engine — with its voices, speed and pitch.
 * Calls queue short pieces of the reply as they arrive (say) and can be
 * interrupted at once (stopSpeaking).
 */
class Voice(private val ctx: Context) {
    private val main = Handler(Looper.getMainLooper())
    private var tts: TextToSpeech? = null
    @Volatile private var ttsReady = false
    @Volatile private var enginePkg: String? = null
    @Volatile private var voiceName: String? = null
    @Volatile private var pitch = 1f
    @Volatile private var callMode = false
    private var recognizer: SpeechRecognizer? = null
    private val pending = AtomicInteger(0)
    private val doneCallbacks = ConcurrentHashMap<String, () -> Unit>()

    init { initTts(null, null) }

    private fun initTts(engine: String?, latch: CountDownLatch?) {
        main.post {
            ttsReady = false
            tts?.shutdown()
            pending.set(0)
            val listener = TextToSpeech.OnInitListener { status ->
                ttsReady = status == TextToSpeech.SUCCESS
                if (ttsReady) {
                    tts?.setOnUtteranceProgressListener(progress)
                    applyVoice()
                }
                latch?.countDown()
            }
            enginePkg = engine
            tts = if (engine.isNullOrBlank()) TextToSpeech(ctx, listener) else TextToSpeech(ctx, listener, engine)
        }
    }

    private val progress = object : UtteranceProgressListener() {
        override fun onStart(utteranceId: String?) {}
        override fun onDone(utteranceId: String?) = finished(utteranceId)
        @Deprecated("Deprecated in Java")
        override fun onError(utteranceId: String?) = finished(utteranceId)
        override fun onStop(utteranceId: String?, interrupted: Boolean) = finished(utteranceId)
    }

    private fun finished(id: String?) {
        if (pending.decrementAndGet() < 0) pending.set(0)
        id?.let { doneCallbacks.remove(it)?.let { cb -> main.post { cb() } } }
    }

    private fun applyVoice() {
        val t = tts ?: return
        t.setPitch(pitch)
        val wanted = voiceName
        SpeechLang.apply(t, wanted)
        t.setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(if (callMode) AudioAttributes.USAGE_VOICE_COMMUNICATION else AudioAttributes.USAGE_ASSISTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build()
        )
    }

    /** Chooses the voice engine (package, blank = phone default), voice and pitch. */
    fun configure(engine: String?, voice: String?, newPitch: Float) {
        val eng = engine?.takeIf { it.isNotBlank() }
        pitch = newPitch.coerceIn(0.5f, 2f)
        voiceName = voice
        if (eng != enginePkg || tts == null) {
            val latch = CountDownLatch(1)
            initTts(eng, latch)
            latch.await(8, TimeUnit.SECONDS)
        } else main.post { applyVoice() }
    }

    /** Voice engines installed on the phone (Kokoro shows here when its app is a voice engine). */
    fun engines(): JSONArray {
        val out = JSONArray()
        val latch = CountDownLatch(1)
        main.post {
            runCatching { tts?.engines?.forEach { out.put(JSONObject().put("name", it.name).put("label", it.label)) } }
            latch.countDown()
        }
        latch.await(3, TimeUnit.SECONDS)
        return out
    }

    /** Voices of an engine (switches to it first). */
    fun voices(engine: String?): JSONObject {
        configure(engine, voiceName, pitch)
        val out = JSONArray()
        val latch = CountDownLatch(1)
        main.post {
            runCatching {
                tts?.voices?.sortedBy { it.name }?.forEach {
                    out.put(
                        JSONObject().put("name", it.name).put("locale", it.locale?.toLanguageTag() ?: "")
                            .put("network", it.isNetworkConnectionRequired).put("quality", it.quality)
                            .put("notInstalled", it.features?.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) == true)
                    )
                }
            }
            latch.countDown()
        }
        latch.await(5, TimeUnit.SECONDS)
        return JSONObject().put("engine", enginePkg ?: "").put("ready", ttsReady).put("voices", out)
    }

    fun inCallMode() = callMode

    /** Calls: route audio like a phone call so the echo canceller hears Maus's voice and ignores it. */
    fun setCallMode(on: Boolean) {
        callMode = on
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        runCatching {
            am.mode = if (on) AudioManager.MODE_IN_COMMUNICATION else AudioManager.MODE_NORMAL
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = on
        }
        main.post { applyVoice() }
    }

    interface Listener {
        fun onPartial(text: String) {}
        fun onLevel(rms: Float) {}
        fun onFinal(text: String)
        fun onError(message: String, code: Int = -1)
    }

    fun available() = SpeechRecognizer.isRecognitionAvailable(ctx)

    private fun installedRecognizers(): List<android.content.ComponentName> = runCatching {
        ctx.packageManager.queryIntentServices(Intent(android.speech.RecognitionService.SERVICE_INTERFACE), 0)
            .map { android.content.ComponentName(it.serviceInfo.packageName, it.serviceInfo.name) }
    }.getOrDefault(emptyList())
    private val googleRank = { c: android.content.ComponentName -> when (c.packageName) { "com.google.android.googlequicksearchbox" -> 0; "com.google.android.tts" -> 1; "com.google.android.as" -> 2; else -> 3 } }

    /**
     * Speech services to try: the one you chose in Settings, Google's, then the
     * phone's default, then any others. (The phone's default can be an assistant
     * app such as Grok that doesn't take dictation from other apps.)
     */
    private fun recognizers(): List<android.content.ComponentName?> {
        val found = installedRecognizers().sortedBy(googleRank)
        val google = found.filter { googleRank(it) < 3 }
        return listOfNotNull(chosen) + google + listOf<android.content.ComponentName?>(null) + found.filter { googleRank(it) >= 3 }
    }

    /** The service chosen in Settings → Voice → Speech recognition (null = automatic). */
    @Volatile var chosen: android.content.ComponentName? = null
        set(v) { if (field != v) { preferredSet = false; preferred = null }; field = v }

    /** Speech services on the phone and the phone's default, for Settings. */
    fun recognizerList(): JSONObject {
        val pm = ctx.packageManager
        val list = JSONArray()
        for (c in installedRecognizers().sortedBy(googleRank)) {
            val label = runCatching { pm.getApplicationLabel(pm.getApplicationInfo(c.packageName, 0)).toString() }.getOrDefault(c.packageName)
            list.put(JSONObject().put("component", c.flattenToString()).put("package", c.packageName).put("label", label))
        }
        val def = runCatching { android.provider.Settings.Secure.getString(ctx.contentResolver, "voice_recognition_service") }.getOrNull()
        return JSONObject().put("services", list).put("phoneDefault", def ?: "").put("inUse", (if (preferredSet) preferred?.flattenToString() else null) ?: "")
    }

    private fun label(c: android.content.ComponentName?): String {
        if (c == null) return "phone default"
        return runCatching { ctx.packageManager.getApplicationLabel(ctx.packageManager.getApplicationInfo(c.packageName, 0)).toString() }.getOrDefault(c.packageName)
    }

    // The speech service's start / stop beeps: system and notification sounds are muted while DanDroid listens.
    private val quietStreams = intArrayOf(AudioManager.STREAM_SYSTEM, AudioManager.STREAM_NOTIFICATION)
    private val quietCount = java.util.concurrent.atomic.AtomicInteger(0)
    fun beginQuiet() {
        if (quietCount.getAndIncrement() > 0) return
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        for (st in quietStreams) runCatching { am.adjustStreamVolume(st, AudioManager.ADJUST_MUTE, 0) }
    }
    fun endQuiet() {
        if (quietCount.decrementAndGet() > 0) return
        quietCount.set(0)
        val am = ctx.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        // A moment later, so the "stopped listening" beep is still silent.
        main.postDelayed({ if (quietCount.get() == 0) for (st in quietStreams) runCatching { am.adjustStreamVolume(st, AudioManager.ADJUST_UNMUTE, 0) } }, 600)
    }

    private fun hasMic() = ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED
    @Volatile private var preferred: android.content.ComponentName? = null
    @Volatile private var preferredSet = false
    @Volatile private var dropLanguage = false

    /** Every guess behind the last words heard, for the engine to choose from. */
    @Volatile var lastGuesses: SpeechHints.Guesses = SpeechHints.none
        private set

    /** Starts listening (must be called on the main thread). */
    fun listen(l: Listener, silenceMs: Long = 0, service: android.content.ComponentName? = if (preferredSet) preferred else null, plain: Boolean = false) {
        recognizer?.destroy()
        recognizer = null
        lastGuesses = SpeechHints.none
        val serviceName = service?.flattenToShortString() ?: "default"
        val hinted = !plain && SpeechHints.allowed(serviceName)
        if (!available()) return l.onError("Speech recognition isn't available on this phone. Install or enable Google's speech services.")
        if (ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED)
            return l.onError("DanDroid needs microphone permission (Settings → Voice & assistant → Microphone).", SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS)
        val r = try {
            if (service != null) SpeechRecognizer.createSpeechRecognizer(ctx, service) else SpeechRecognizer.createSpeechRecognizer(ctx)
        } catch (e: Exception) {
            return l.onError("The speech service couldn't start: ${e.message}", SpeechRecognizer.ERROR_CLIENT)
        }
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) = l.onLevel(rmsdB)
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onPartialResults(partial: Bundle?) {
                partial?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let { l.onPartial(it) }
            }
            override fun onResults(results: Bundle?) {
                val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                lastGuesses = SpeechHints.from(results)
                if (plain) SpeechHints.refuse(serviceName) // it works, but only without the hints
                if (text.isBlank()) l.onError("I didn't catch that.", SpeechRecognizer.ERROR_NO_MATCH) else l.onFinal(text)
            }
            override fun onError(error: Int) {
                // An older speech service may reject the hints: ask the same one again, once, without them.
                if (hinted && error == SpeechRecognizer.ERROR_CLIENT && recognizer === r) {
                    main.postDelayed({ if (recognizer === r) listen(l, silenceMs, service, plain = true) }, 150)
                    return
                }
                l.onError(
                    when (error) {
                        SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "I didn't catch that."
                        // DanDroid has the microphone: it's the speech service itself refusing.
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> if (hasMic()) "This speech service refused to listen for DanDroid (it may not allow other apps or lack its own microphone access)." else "DanDroid needs microphone permission (Settings → Voice & assistant → Microphone)."
                        SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "No connection for speech recognition."
                        SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "The speech service was busy."
                        SpeechRecognizer.ERROR_AUDIO -> "The microphone couldn't be used (another app may be using it)."
                        else -> "Listening failed (code $error)."
                    },
                    error,
                )
            }
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.packageName)
        SpeechHints.add(intent, plain = !hinted)
        if (!dropLanguage) intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, SpeechHints.language())
        if (silenceMs > 0) {
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, silenceMs)
            intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, silenceMs)
        }
        r.startListening(intent)
    }

    fun stopListening() = main.post { recognizer?.stopListening() }

    /**
     * Listens like listen(), but if a speech service can't (an assistant app set
     * as the phone's default, a missing language, a refusal), tries the next one:
     * your chosen service, Google's, the phone default, then others. Partial words
     * still stream to [l]. No start/stop beeps. Call on the main thread.
     */
    fun listenWithFallback(l: Listener, silenceMs: Long = 0) {
        val serviceProblem = setOf(SpeechRecognizer.ERROR_CLIENT, SpeechRecognizer.ERROR_SERVER, SpeechRecognizer.ERROR_RECOGNIZER_BUSY, 10, 11, 12, 13) +
            (if (hasMic()) setOf(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) else emptySet())
        val seen = mutableSetOf<String>()
        val candidates = (listOfNotNull(chosen) + (if (preferredSet) listOf(preferred) else emptyList()) + recognizers()).filter { seen.add(it?.flattenToShortString() ?: "default") }
        val failures = mutableListOf<String>()
        beginQuiet()
        fun attempt(i: Int) {
            if (i >= candidates.size) {
                endQuiet()
                return l.onError("No speech service on this phone would listen (tried ${failures.joinToString(", ")}). Choose Google in DanDroid → Settings → Voice & assistant → Speech recognition.", -1)
            }
            val svc = candidates[i]
            listen(object : Listener {
                override fun onPartial(text: String) = l.onPartial(text)
                override fun onLevel(rms: Float) = l.onLevel(rms)
                override fun onFinal(text: String) { preferred = svc; preferredSet = true; endQuiet(); l.onFinal(text) }
                override fun onError(message: String, code: Int) {
                    if (code in serviceProblem) {
                        failures.add("${label(svc)} (code $code)")
                        if (code == 12 || code == 13) dropLanguage = true
                        main.postDelayed({ attempt(i + 1) }, 150)
                    } else { endQuiet(); l.onError(message, code) }
                }
            }, silenceMs, svc)
        }
        attempt(0)
    }

    /**
     * Recognises recorded speech (16 kHz mono) with the phone's on-device
     * recognizer: DanDroid's self-check of how clearly it speaks. Offline;
     * the audio never leaves the phone. Returns (words, error).
     */
    fun recognizePcm(pcm16k: ShortArray, timeoutSec: Long = 40): Pair<String?, String?> {
        if (!onDeviceAvailable()) return null to "On-device speech recognition isn't available on this phone."
        val (read, write) = android.os.ParcelFileDescriptor.createPipe()
        Thread({
            android.os.ParcelFileDescriptor.AutoCloseOutputStream(write).use { out ->
                val bb = java.nio.ByteBuffer.allocate(pcm16k.size * 2 + 16000 * 2 * 1).order(java.nio.ByteOrder.LITTLE_ENDIAN)
                for (v in pcm16k) bb.putShort(v)
                for (i in 0 until 16000) bb.putShort(0) // a second of silence so the last word is finished
                runCatching { out.write(bb.array(), 0, bb.position()) }
            }
        }, "self-check-feed").apply { isDaemon = true; start() }
        return try {
            val (text, err, code) = listenOnDevice(read, 600, timeoutSec)
            if (text != null) (text to null) else (null to (err ?: "Recognition failed (code $code)."))
        } finally { runCatching { read.close() } }
    }

    /** True when this phone can recognise speech on the device itself (nothing sent anywhere). */
    fun onDeviceAvailable(): Boolean =
        android.os.Build.VERSION.SDK_INT >= 33 && runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx) }.getOrDefault(false)

    /**
     * Listens with the phone's on-device recognizer, fed from [audio] (the
     * call microphone, starting with a short pre-roll so your first word is
     * kept). Nothing leaves the phone. Returns (words, error, code); partial
     * words go to [partial] as they come.
     */
    fun listenOnDevice(audio: android.os.ParcelFileDescriptor, silenceMs: Long, timeoutSec: Long, partial: (String) -> Unit = {}): Triple<String?, String?, Int> {
        if (!onDeviceAvailable()) return Triple(null, "On-device speech recognition isn't available on this phone.", -3)
        beginQuiet()
        try { return listenOnDeviceInner(audio, silenceMs, timeoutSec, partial) } finally { endQuiet() }
    }

    private fun listenOnDeviceInner(audio: android.os.ParcelFileDescriptor, silenceMs: Long, timeoutSec: Long, partial: (String) -> Unit): Triple<String?, String?, Int> {
        val latch = CountDownLatch(1)
        var text: String? = null
        var err: String? = null
        var code = -1
        val hinted = SpeechHints.allowed(ON_DEVICE)
        lastGuesses = SpeechHints.none
        main.post {
            recognizer?.destroy()
            val r = runCatching { SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx) }.getOrElse { e -> err = "On-device recognition couldn't start: ${e.message}"; latch.countDown(); return@post }
            recognizer = r
            r.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
                override fun onPartialResults(p: Bundle?) { p?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let(partial) }
                override fun onResults(results: Bundle?) {
                    text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                    lastGuesses = SpeechHints.from(results)
                    if (text.isNullOrBlank()) code = SpeechRecognizer.ERROR_NO_MATCH
                    latch.countDown()
                }
                override fun onError(error: Int) {
                    // The sound has been used up, so this try is lost; the next one goes without the hints.
                    if (hinted && error == SpeechRecognizer.ERROR_CLIENT) SpeechHints.refuse(ON_DEVICE)
                    code = error; err = "On-device listening failed (code $error)."; latch.countDown()
                }
            })
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.packageName)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, audio)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, android.media.AudioFormat.ENCODING_PCM_16BIT)
                .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, 16_000)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, SpeechHints.language())
            SpeechHints.add(intent, plain = !hinted)
            if (silenceMs > 0) {
                intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, silenceMs)
                intent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, silenceMs)
            }
            r.startListening(intent)
        }
        if (!latch.await(timeoutSec, TimeUnit.SECONDS)) { stopListening(); return Triple(null, "Listening timed out.", -2) }
        if (code == SpeechRecognizer.ERROR_NO_MATCH || code == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) return Triple("", null, code)
        return Triple(text, err, code)
    }

    /**
     * Listens once and returns (words, error, errorCode). "Didn't catch that" is
     * not an error for callers: words come back empty. A busy speech service is
     * retried once.
     */
    fun listenBlocking(timeoutSec: Long = 45, silenceMs: Long = 0): Triple<String?, String?, Int> {
        beginQuiet()
        try { return listenBlockingInner(timeoutSec, silenceMs) } finally { endQuiet() }
    }

    private fun listenBlockingInner(timeoutSec: Long, silenceMs: Long): Triple<String?, String?, Int> {
        // Problems with the speech service itself (not "didn't catch that") try the next service on the phone.
        // A service refusing "permission" while DanDroid has the microphone is that service's problem: try the next one.
        val serviceProblem = setOf(SpeechRecognizer.ERROR_CLIENT, SpeechRecognizer.ERROR_SERVER, SpeechRecognizer.ERROR_RECOGNIZER_BUSY, 10, 11, 12, 13) +
            (if (hasMic()) setOf(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) else emptySet())
        val candidates = listOfNotNull(chosen) + (if (preferredSet) listOf(preferred) else emptyList()) + recognizers()
        var last: Triple<String?, String?, Int> = Triple(null, "No speech service on this phone.", -1)
        val tried = mutableSetOf<String>()
        val failures = mutableListOf<String>()
        for (svc in candidates) {
            if (!tried.add(svc?.flattenToShortString() ?: "default")) continue
            val latch = CountDownLatch(1)
            var text: String? = null
            var err: String? = null
            var code = -1
            main.post {
                listen(object : Listener {
                    override fun onFinal(t: String) { text = t; latch.countDown() }
                    override fun onError(message: String, c: Int) { err = message; code = c; latch.countDown() }
                }, silenceMs, svc)
            }
            if (!latch.await(timeoutSec, TimeUnit.SECONDS)) { stopListening(); return Triple(null, "Listening timed out.", -2) }
            if (text != null || code == SpeechRecognizer.ERROR_NO_MATCH || code == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                // Remembered only when it really recognised words (an app that isn't a real recognizer can "hear nothing" instantly).
                if (text != null) { preferred = svc; preferredSet = true }
                return Triple(text, err, code)
            }
            Diag.log(ctx, "speech service ${svc?.flattenToShortString() ?: "default"} failed: code $code $err")
            failures.add("${label(svc)} (code $code)")
            last = Triple(null, "$err [${svc?.packageName ?: "phone default"}]", code)
            if (code == 12 || code == 13) dropLanguage = true // language not supported: let the service pick
            if (code !in serviceProblem) return last
            Thread.sleep(200)
        }
        if (failures.size > 1 || (last.third == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS && hasMic()))
            return Triple(null, "No speech service on this phone would listen for DanDroid (tried ${failures.joinToString(", ")}). Choose Google in Settings → Voice & assistant → Speech recognition.", last.third)
        return last
    }

    /** Speaks text aloud, replacing anything being said; onDone runs when finished. */
    fun speak(text: String, rate: Float = 1f, onDone: (() -> Unit)? = null) = enqueue(text, rate, flush = true, onDone = onDone)

    /** Adds a piece to what's being said (calls speak replies piece by piece as they arrive). */
    fun say(text: String, rate: Float = 1f) = enqueue(text, rate, flush = false, onDone = null)

    private fun enqueue(raw: String, rate: Float, flush: Boolean, onDone: (() -> Unit)?) {
        val text = TextForSpeech.plain(raw)
        if (text.isBlank()) { onDone?.let { main.post(it) }; return }
        val id = UUID.randomUUID().toString()
        val parts = text.chunked(3500)
        val ids = parts.indices.map { i -> if (i == parts.lastIndex) id else "$id-$i" }
        // Counted at once, so "is Maus speaking?" is true from the moment a piece is queued.
        if (flush) pending.set(0)
        pending.addAndGet(parts.size)
        if (onDone != null) doneCallbacks[id] = onDone
        main.post {
            val t = tts
            if (t == null || !ttsReady) { ids.forEach { finished(it) }; return@post }
            t.setSpeechRate(rate)
            parts.forEachIndexed { i, p ->
                val r = t.speak(p, if (flush && i == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD, null, ids[i])
                if (r != TextToSpeech.SUCCESS) finished(ids[i])
            }
        }
    }

    /** Speaks and waits until finished. */
    fun speakBlocking(text: String, rate: Float = 1f, timeoutSec: Long = 170) {
        val latch = CountDownLatch(1)
        speak(text, rate) { latch.countDown() }
        latch.await(timeoutSec, TimeUnit.SECONDS)
    }

    /** True while anything is being said or waiting to be said. */
    fun isSpeaking(): Boolean = pending.get() > 0 || (runCatching { tts?.isSpeaking }.getOrNull() == true)

    /** Stops at once and drops anything queued (used when you interrupt). */
    fun stopSpeaking() {
        pending.set(0)
        val cbs = doneCallbacks.values.toList()
        doneCallbacks.clear()
        main.post {
            tts?.stop()
            cbs.forEach { it() }
        }
    }

    fun shutdown() = main.post {
        recognizer?.destroy()
        tts?.shutdown()
    }
}
