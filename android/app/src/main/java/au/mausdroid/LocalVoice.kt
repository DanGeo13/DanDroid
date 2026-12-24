package au.mausdroid

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.speech.SpeechRecognizer
import android.util.Log
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineMoonshineModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineTransducerModelConfig
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsKittenModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig
import com.k2fsa.sherpa.onnx.SileroVadModelConfig
import com.k2fsa.sherpa.onnx.Vad
import com.k2fsa.sherpa.onnx.VadModelConfig
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * DanDroid's on-phone voice (sherpa-onnx, built into the app): speech recognition with Moonshine + Silero voice
 * detection, and voices with Piper, Kokoro or Kitten. Everything runs on the phone; nothing is sent anywhere.
 * Models are downloaded only when asked, from the pinned sherpa-onnx GitHub releases, and checked against a
 * fixed SHA-256 before use. If anything here fails, the caller falls back to the phone's own speech.
 */
class LocalVoice(private val ctx: Context) {
    data class Model(val id: String, val kind: String, val label: String, val url: String, val sha256: String, val bytes: Long, val folder: String?)

    /**
     * Shares of the model's own voices. Each voice is two halves: how it sounds, and how it speaks (tune and timing).
     * Mixing the second half on its own gives one voice several moods.
     */
    class Blend(val sound: Map<Int, Float>, val speaking: Map<Int, Float> = sound)

    companion object {
        const val MAX_TALK_SEC = 180L // the longest single thing you can say
        const val TAG = "MausLocalVoice"
        const val SMALL_EARS = "moonshine-tiny-en"
        const val BIG_EARS = "parakeet-en"
        private const val BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download"
        // Same hosts as the on-phone AI model (GitHub release downloads redirect to these).
        private val ALLOWED_HOSTS = Regex("""^(github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)$""")
        val CATALOG = listOf(
            Model("silero-vad", "vad", "Voice detection (Silero)", "$BASE/asr-models/silero_vad.onnx",
                "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6", 643_854, null),
            Model("moonshine-tiny-en", "stt", "Speech recognition: Moonshine Tiny (English)", "$BASE/asr-models/sherpa-onnx-moonshine-tiny-en-int8.tar.bz2",
                "d5fe6ec4334fef36255b2a4010412cad4c007e33103fec62fb5d17cad88086f2", 107_600_538, "sherpa-onnx-moonshine-tiny-en-int8"),
            // NVIDIA's Parakeet (CC BY 4.0): far more accurate than the small one, above all with noise or a quick, natural voice.
            Model(BIG_EARS, "stt", "Speech recognition: Parakeet (English, most accurate)", "$BASE/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2",
                "6fc4426b54aa549a0019b8a75b8dea59164e71790a37ac56a045ad57f915f714", 482_440_461, "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8"),
            Model("piper-amy", "tts", "Voice: Piper Amy (US English, small)", "$BASE/tts-models/vits-piper-en_US-amy-low.tar.bz2",
                "c70f5284a09a7fd4ed203b39b2ff51cac1432b422b852eb647b481dade3cf639", 67_095_344, "vits-piper-en_US-amy-low"),
            Model("kitten-nano-en", "tts", "Voices: Kitten Nano (English, 8 voices, smallest)", "$BASE/tts-models/kitten-nano-en-v0_1-fp16.tar.bz2",
                "f35dac93754fe2ac97c66e1f468311d0d2130f7f0f5a89bfa1197e09a0cbdec5", 26_855_312, "kitten-nano-en-v0_1-fp16"),
            Model("kokoro-en", "tts", "Voices: Kokoro, the older one (English, 11 voices)", "$BASE/tts-models/kokoro-int8-en-v0_19.tar.bz2",
                "c9f0dd393615805b0bab050c340834d5e684e732aec91c0e860cd30e982c08bd", 103_248_205, "kokoro-int8-en-v0_19"),
            // The full-size files: clearer than the squeezed ones, and quicker where it was measured (docs/voice/warm-voice.md).
            Model("kokoro-warm", "tts", "Voice: DanDroid Warm (English, best quality)", "$BASE/tts-models/kokoro-multi-lang-v1_0.tar.bz2",
                "60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4", 349_886_476, "kokoro-multi-lang-v1_0"),
        )
        /** The voice "engine" names the rest of DanDroid uses for these voices. */
        val ENGINES = mapOf("dandroid-piper" to "piper-amy", "dandroid-kitten" to "kitten-nano-en", "dandroid-kokoro" to "kokoro-en", "dandroid-warm" to "kokoro-warm")
        /** The best-quality voices, by their place in the voice table. The first three are DanDroid's own blends (BLENDS). */
        private val WARM = linkedMapOf("bright" to 27, "warm" to 19, "soft" to 24,
            "af_heart" to 3, "af_bella" to 2, "af_aoede" to 1, "af_nicole" to 6, "bf_emma" to 21, "am_michael" to 16, "am_fenrir" to 14, "bm_george" to 26)
        /** Ways of speaking, by mood (engine/src/delivery.ts chooses one for each sentence). */
        private val MOODS = linkedMapOf(
            "normal" to mapOf(3 to 0.5f, 1 to 0.25f, 9 to 0.25f),
            "excited" to mapOf(4 to 0.9f, 9 to 0.5f, 6 to -0.4f),
            "gentle" to mapOf(3 to 0.35f, 6 to 0.45f, 5 to 0.2f),
            "serious" to mapOf(7 to 0.5f, 5 to 0.5f),
            "curious" to mapOf(9 to 0.6f, 1 to 0.4f),
        )
        private val OWN = linkedMapOf("bright" to mapOf(3 to 0.8f, 6 to 0.2f), "warm" to mapOf(3 to 0.7f, 6 to 0.3f), "soft" to mapOf(3 to 0.5f, 6 to 0.5f))
        /** The place of a voice in a mood ("steady", or no mood, is the voice itself). Places 28 to 42 are ones DanDroid doesn't offer. */
        fun place(voice: String?, mood: String?): Int {
            val v = if (voice in WARM.keys) voice!! else "bright"
            val m = MOODS.keys.indexOf(mood)
            return if (v in OWN.keys && m >= 0) 28 + OWN.keys.indexOf(v) * MOODS.size + m else WARM.getValue(v)
        }
        private val BLENDS: Map<Int, Blend> = OWN.entries.flatMap { (v, sound) ->
            listOf(place(v, null) to Blend(sound)) + MOODS.map { (m, speaking) -> place(v, m) to Blend(sound, speaking) }
        }.toMap()
        const val VOICE_FLOATS = 510 * 256

        /** Adds the blends to a table of voices (one block of floats per voice); everything else is unchanged. */
        fun blend(table: ByteArray, blends: Map<Int, Blend> = BLENDS, floats: Int = VOICE_FLOATS, row: Int = 256): ByteArray {
            val from = java.nio.ByteBuffer.wrap(table).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            val out = table.copyOf()
            val to = java.nio.ByteBuffer.wrap(out).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            for ((place, b) in blends) for (i in 0 until floats) {
                // In every row, the first half is the sound and the second half is the way of speaking.
                val parts = if (i % row < row / 2) b.sound else b.speaking
                var v = 0f
                for ((voice, share) in parts) v += share * from.getFloat((voice * floats + i) * 4)
                to.putFloat((place * floats + i) * 4, v)
            }
            return out
        }

        private val VOICES = mapOf(
            "kokoro-en" to listOf("af", "af_bella", "af_nicole", "af_sarah", "af_sky", "am_adam", "am_michael", "bf_emma", "bf_isabella", "bm_george", "bm_lewis"),
            "kitten-nano-en" to listOf("expr-voice-2-m", "expr-voice-2-f", "expr-voice-3-m", "expr-voice-3-f", "expr-voice-4-m", "expr-voice-4-f", "expr-voice-5-m", "expr-voice-5-f"),
            "piper-amy" to listOf("amy"),
            "kokoro-warm" to WARM.keys.toList(),
        )
        fun isLocalEngine(engine: String?) = engine != null && engine in ENGINES
    }

    private val dir = File(ctx.filesDir, "voice").apply { mkdirs() }

    // One download at a time.
    @Volatile private var dlId: String? = null
    @Volatile private var dlDone = 0L
    @Volatile private var dlTotal = -1L
    @Volatile private var dlCancel = false
    private val errors = mutableMapOf<String, String>()
    @Volatile private var lastListenError: String? = null
    @Volatile private var lastSpeakError: String? = null
    /** How long the last recognition and the last phrase of voice took to make. */
    @Volatile var lastListenMs = -1L
        private set
    @Volatile private var lastSpeakMs = -1L

    private val libraryOk: Boolean by lazy {
        try { System.loadLibrary("sherpa-onnx-jni"); true } catch (t: Throwable) { Log.w(TAG, "speech library missing", t); false }
    }

    private fun model(id: String) = CATALOG.firstOrNull { it.id == id } ?: throw IllegalArgumentException("Unknown voice model $id.")
    private fun target(m: Model) = if (m.folder != null) File(dir, m.id) else File(dir, "${m.id}.onnx")
    /** For "Check my hearing": which recognizer, and whether the accurate one was set aside after crashes. */
    fun hearing(): JSONObject = JSONObject().put("listener", ears() ?: JSONObject.NULL).put("setAside", enoughMemory && strikes() >= 2).put("tookMs", lastListenMs)

    fun installed(id: String) = target(model(id)).exists()

    fun status(): JSONObject {
        val models = JSONArray()
        for (m in CATALOG) {
            models.put(JSONObject().put("id", m.id).put("kind", m.kind).put("label", m.label).put("bytes", m.bytes)
                .put("installed", target(m).exists()).put("downloading", dlId == m.id)
                .apply { synchronized(errors) { errors[m.id] }?.let { put("error", it) } })
        }
        return JSONObject()
            .put("library", libraryOk)
            .put("models", models)
            .put("listenReady", listenReady())
            .put("listenModel", ears() ?: JSONObject.NULL)
            .put("bigEarsFit", bigEarsFit)
            .put("lastListenMs", lastListenMs)
            .put("lastSpeakMs", lastSpeakMs)
            .put("engines", engines())
            .put("download", dlId?.let { JSONObject().put("id", it).put("done", dlDone).put("total", dlTotal) } ?: JSONObject.NULL)
            .put("freeBytes", dir.usableSpace)
            .apply { lastListenError?.let { put("lastListenError", it) }; lastSpeakError?.let { put("lastSpeakError", it) } }
    }

    /** Downloads a model; speech recognition also brings the voice detector it needs. */
    fun download(id: String): JSONObject {
        val wanted = listOf(model(id)) + (if (model(id).kind == "stt") listOf(model("silero-vad")) else emptyList())
        val todo = wanted.filter { !target(it).exists() }
        if (todo.isEmpty()) return JSONObject().put("ok", true).put("already", true)
        synchronized(this) {
            if (dlId != null) throw IllegalStateException("Already downloading $dlId.")
            dlId = todo.first().id; dlCancel = false
        }
        Thread {
            try {
                for (m in todo) {
                    dlId = m.id
                    synchronized(errors) { errors.remove(m.id) }
                    try {
                        install(m)
                        if (m.kind == "stt" && recognizer != null) warmEars() // better ears are ready: use them from the next thing you say
                    } catch (e: Exception) {
                        Log.w(TAG, "download ${m.id} failed", e)
                        synchronized(errors) { errors[m.id] = e.message ?: e.toString() }
                        break
                    }
                }
            } finally { dlId = null }
        }.apply { isDaemon = true }.start()
        return JSONObject().put("ok", true)
    }

    fun cancelDownload() { dlCancel = true }

    fun delete(id: String): JSONObject {
        val m = model(id)
        if (m.kind == "stt" || m.kind == "vad") synchronized(sttLock) { recognizer?.release(); recognizer = null }
        synchronized(ttsLock) { ENGINES.filterValues { it == id }.keys.forEach { ttsCache.remove(it)?.release() } }
        target(m).deleteRecursively()
        File(dir, "${m.id}.part").delete()
        return JSONObject().put("ok", true)
    }

    /**
     * Copies voice files picked on the phone (content:// links from the phone's file picker), e.g. ones
     * downloaded on a computer and moved across. Each file is recognised by its exact size and SHA-256
     * fingerprint, so its name doesn't matter and only the exact pinned files are accepted.
     */
    fun importFrom(uris: List<String>): JSONObject {
        require(uris.isNotEmpty()) { "No files were picked." }
        val cr = ctx.contentResolver
        data class Pick(val uri: android.net.Uri, val name: String, val model: Model)
        val picks = mutableListOf<Pick>()
        val skipped = JSONArray()
        for (u in uris) {
            val uri = android.net.Uri.parse(u)
            require(uri.scheme == "content") { "Pick the files with the phone's file picker." }
            var name = "file"; var size = -1L
            cr.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME, android.provider.OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) { name = c.getString(0) ?: name; if (!c.isNull(1)) size = c.getLong(1) }
            }
            // Match by size first, so a wrong file isn't copied for nothing.
            val m = CATALOG.firstOrNull { it.bytes == size }
            if (m == null) { skipped.put("$name isn't one of DanDroid's voice files (keep the downloads exactly as they are; don't unzip them)."); continue }
            picks.add(Pick(uri, name, m))
        }
        if (picks.isEmpty()) throw IllegalArgumentException(if (skipped.length() > 0) skipped.getString(0) else "Nothing to load.")
        val need = picks.sumOf { it.model.bytes * 3 }
        if (need > dir.usableSpace) throw IllegalStateException("Not enough free space (needs about ${need / 1_000_000} MB, ${dir.usableSpace / 1_000_000} MB free).")
        synchronized(this) {
            if (dlId != null) throw IllegalStateException("Already busy with $dlId.")
            dlId = picks.first().model.id; dlCancel = false
        }
        Thread {
            try {
                for (p in picks) {
                    val m = p.model
                    dlId = m.id; dlDone = 0; dlTotal = m.bytes
                    synchronized(errors) { errors.remove(m.id) }
                    val part = File(dir, "${m.id}.part")
                    try {
                        (cr.openInputStream(p.uri) ?: throw IllegalStateException("Couldn't open ${p.name}.")).use { inp ->
                            part.outputStream().use { out ->
                                val buf = ByteArray(1 shl 16)
                                while (true) {
                                    if (dlCancel) throw IllegalStateException("Cancelled")
                                    val n = inp.read(buf)
                                    if (n < 0) break
                                    out.write(buf, 0, n); dlDone += n
                                }
                            }
                        }
                        if (m.kind == "stt" || m.kind == "vad") synchronized(sttLock) { recognizer?.release(); recognizer = null }
                        synchronized(ttsLock) { ENGINES.filterValues { it == m.id }.keys.forEach { ttsCache.remove(it)?.release() } }
                        unpack(m, part)
                    } catch (e: Exception) {
                        Log.w(TAG, "import ${m.id} failed", e)
                        part.delete()
                        synchronized(errors) { errors[m.id] = e.message ?: e.toString() }
                    }
                }
            } finally { dlId = null }
        }.apply { isDaemon = true }.start()
        return JSONObject().put("ok", true)
            .put("loading", JSONArray(picks.map { it.model.label }))
            .put("skipped", skipped)
            .put("needsVoiceDetection", picks.any { it.model.kind == "stt" } && !installed("silero-vad") && picks.none { it.model.id == "silero-vad" })
    }

    private fun install(m: Model) {
        val part = File(dir, "${m.id}.part")
        fetch(m.url, part, m.bytes)
        unpack(m, part)
    }

    /** Checks a downloaded or copied file against its fingerprint, then puts it in place (unpacking if needed). */
    private fun unpack(m: Model, part: File) {
        val sum = MessageDigest.getInstance("SHA-256").let { md ->
            part.inputStream().use { inp -> val buf = ByteArray(1 shl 16); while (true) { val n = inp.read(buf); if (n < 0) break; md.update(buf, 0, n) } }
            md.digest().joinToString("") { "%02x".format(it) }
        }
        if (sum != m.sha256) { part.delete(); throw IllegalStateException("That file didn't match its fingerprint (it may be damaged or a different version), so it was thrown away.") }
        if (m.folder == null) { if (!part.renameTo(target(m))) throw IllegalStateException("Couldn't save ${m.id}."); return }
        val tmp = File(dir, "${m.id}.unpack").apply { deleteRecursively(); mkdirs() }
        val root = tmp.canonicalPath + File.separator
        TarArchiveInputStream(BZip2CompressorInputStream(part.inputStream().buffered())).use { tar ->
            while (true) {
                if (dlCancel) throw IllegalStateException("Cancelled")
                val e = tar.nextEntry ?: break
                if (e.name.contains("/test_wavs/") || e.isSymbolicLink || e.isLink) continue
                val out = File(tmp, e.name)
                // Never outside the folder.
                if (!out.canonicalPath.startsWith(root)) throw IllegalStateException("Bad file name in the download.")
                if (e.isDirectory) { out.mkdirs(); continue }
                out.parentFile?.mkdirs()
                out.outputStream().use { tar.copyTo(it) }
            }
        }
        val inner = File(tmp, m.folder)
        if (!inner.isDirectory) throw IllegalStateException("The download wasn't laid out as expected.")
        target(m).deleteRecursively()
        if (!inner.renameTo(target(m))) throw IllegalStateException("Couldn't save ${m.id}.")
        tmp.deleteRecursively()
        part.delete()
    }

    private fun fetch(url: String, part: File, expected: Long) {
        var current = url
        var hops = 0
        while (true) {
            val have = if (part.exists()) part.length() else 0L
            if (have == expected) return
            val c = (URL(current).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 20_000
                readTimeout = 60_000
                setRequestProperty("User-Agent", "DanDroid")
                if (have > 0) setRequestProperty("Range", "bytes=$have-")
            }
            val code = c.responseCode
            if (code in 300..399) {
                val next = URL(URL(current), c.getHeaderField("Location") ?: throw IllegalStateException("Redirect without a location"))
                c.disconnect()
                require(next.protocol == "https" && ALLOWED_HOSTS.matches(next.host)) { "The download redirected to ${next.host}, which isn't allowed." }
                current = next.toString()
                if (++hops > 8) throw IllegalStateException("Too many redirects")
                continue
            }
            if (code != 200 && code != 206) throw IllegalStateException("HTTP $code")
            val append = code == 206
            dlTotal = expected
            dlDone = if (append) have else 0
            // Room for the download, the unpacked copy beside it, and a little to spare.
            val need = expected - dlDone + maxOf(300L * 1024 * 1024, expected * 3 / 2)
            if (need > dir.usableSpace) throw IllegalStateException("Not enough free space (needs about ${need / 1_000_000} MB, ${dir.usableSpace / 1_000_000} MB free).")
            RandomAccessFile(part, "rw").use { out ->
                if (append) out.seek(have) else out.setLength(0)
                c.inputStream.use { inp ->
                    val buf = ByteArray(1 shl 16)
                    while (true) {
                        if (dlCancel) throw IllegalStateException("Cancelled")
                        val n = inp.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        dlDone += n
                    }
                }
            }
            return
        }
    }

    // ---- Listening ----

    private val sttLock = Any()
    private val ttsLock = Any()
    private var recognizer: OfflineRecognizer? = null
    private var recognizerId = ""

    /** The accurate recognizer needs most of a GB while it's in use, on top of the voice. */
    private val bigEarsFit: Boolean get() = enoughMemory && strikes() < 2
    /**
     * Times the whole app went down while this recognizer was at work (too little memory, or a fault inside it). The
     * note is written before and removed after, so it's only left behind by a crash. After two, the small one is used.
     */
    private val trying = File(dir, "big-ears-trying")
    private val strikesFile = File(dir, "big-ears-strikes")
    /** Counted afresh for each app version, so a fixed app gives it another chance. */
    private fun strikes() = runCatching { strikesFile.readText().trim().split(" ").let { (v, n) -> if (v.toInt() == BuildConfig.VERSION_CODE) n.toInt() else 0 } }.getOrDefault(0)
    init {
        if (trying.exists()) {
            trying.delete()
            runCatching { strikesFile.writeText("${BuildConfig.VERSION_CODE} ${strikes() + 1}") }
            Diag.log(ctx, "the accurate listener was at work when the engine stopped (${strikes()} times)")
        }
    }
    private val enoughMemory: Boolean by lazy {
        val m = android.app.ActivityManager.MemoryInfo()
        ctx.getSystemService(android.app.ActivityManager::class.java).getMemoryInfo(m)
        m.totalMem >= 7_000_000_000L
    }
    /** The best recognizer on the phone now, or null. */
    private fun ears(): String? = when {
        bigEarsFit && installed(BIG_EARS) -> BIG_EARS
        installed(SMALL_EARS) -> SMALL_EARS
        else -> null
    }
    @Volatile private var stopRequested = false

    private fun threads() = (Runtime.getRuntime().availableProcessors() / 2).coerceIn(1, 4)

    private fun recognizerFor(): OfflineRecognizer {
        val id = ears() ?: throw IllegalStateException("Download the on-phone speech recognition first.")
        recognizer?.let { if (recognizerId == id) return it; it.release(); recognizer = null }
        val d = target(model(id))
        val cfg = if (id == BIG_EARS) OfflineRecognizerConfig(
            modelConfig = OfflineModelConfig(
                transducer = OfflineTransducerModelConfig(
                    encoder = File(d, "encoder.int8.onnx").path,
                    decoder = File(d, "decoder.int8.onnx").path,
                    joiner = File(d, "joiner.int8.onnx").path,
                ),
                modelType = "nemo_transducer",
                tokens = File(d, "tokens.txt").path,
                numThreads = threads(),
            ),
        ) else OfflineRecognizerConfig(
            modelConfig = OfflineModelConfig(
                moonshine = OfflineMoonshineModelConfig(
                    preprocessor = File(d, "preprocess.onnx").path,
                    encoder = File(d, "encode.int8.onnx").path,
                    uncachedDecoder = File(d, "uncached_decode.int8.onnx").path,
                    cachedDecoder = File(d, "cached_decode.int8.onnx").path,
                ),
                tokens = File(d, "tokens.txt").path,
                numThreads = threads(),
            ),
        )
        return OfflineRecognizer(null, cfg).also { recognizer = it; recognizerId = id }
    }

    private fun newVad() = Vad(null, VadModelConfig(
        sileroVadModelConfig = SileroVadModelConfig(model = target(model("silero-vad")).path, minSilenceDuration = 0.3f, minSpeechDuration = 0.2f, maxSpeechDuration = 30f),
        sampleRate = 16000, numThreads = 1,
    ))

    /** For calls: is this sound a voice? Null until the voice detector is on the phone. */
    fun voiceTest(): VoiceWatch.VoiceTest? {
        if (!listenReady()) return null
        val vad = newVad()
        val gain = AutoGain()
        return object : VoiceWatch.VoiceTest {
            override fun isVoice(buf: ShortArray, n: Int): Boolean {
                vad.acceptWaveform(gain.boost(FloatArray(n) { buf[it] / 32768f }))
                while (!vad.empty()) vad.pop() // (the finished stretches aren't needed here)
                return vad.isSpeechDetected()
            }
            override fun release() = vad.release()
        }
    }

    fun stopListening() { stopRequested = true }

    /**
     * Listens on the microphone until you stop talking (silenceMs of quiet after speech, at least 700 ms) or
     * timeoutSec passes with no speech. Same result shape as the phone's recognizer: text, error, error code.
     */
    @SuppressLint("MissingPermission")
    fun listen(timeoutSec: Long, silenceMs: Long): Triple<String?, String?, Int> {
        if (!libraryOk) return Triple(null, "This app version has no on-phone speech library.", -100)
        if (!listenReady()) return Triple(null, "Download the on-phone speech recognition first.", -101)
        if (ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED)
            return Triple(null, "DanDroid needs microphone permission.", SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS)
        val rate = 16000
        val chunk = 512
        val rec = Mic.open(MediaRecorder.AudioSource.VOICE_RECOGNITION, rate, chunk * 8) ?: return fail("The microphone is busy.", SpeechRecognizer.ERROR_AUDIO)
        return try {
            rec.startRecording()
            transcribe(timeoutSec, silenceMs) { buf -> rec.read(buf, 0, buf.size) }
        } finally {
            runCatching { rec.stop() }
            rec.release()
        }
    }

    /**
     * The same, fed from a pipe of 16 kHz mono 16-bit PCM (the call microphone, which already holds the start of
     * what you said). Calls use this so the first words aren't lost while a second microphone starts up.
     */
    fun listenFeed(audio: android.os.ParcelFileDescriptor, timeoutSec: Long, silenceMs: Long): Triple<String?, String?, Int> {
        if (!libraryOk) return Triple(null, "This app version has no on-phone speech library.", -100)
        if (!listenReady()) return Triple(null, "Download the on-phone speech recognition first.", -101)
        val input = java.io.DataInputStream(java.io.BufferedInputStream(android.os.ParcelFileDescriptor.AutoCloseInputStream(audio)))
        val bytes = ByteArray(1024)
        return try {
            transcribe(timeoutSec, silenceMs) { buf ->
                val want = minOf(bytes.size, buf.size * 2)
                var got = 0
                while (got < want) { val n = input.read(bytes, got, want - got); if (n < 0) break; got += n }
                val samples = got / 2
                for (i in 0 until samples) buf[i] = ((bytes[2 * i].toInt() and 0xff) or (bytes[2 * i + 1].toInt() shl 8)).toShort()
                if (samples == 0) -1 else samples
            }
        } finally { runCatching { input.close() } }
    }

    /** Loads the recognizer before it's needed, so your first words don't wait for it. */
    fun warmEars() {
        if (!listenReady()) return
        synchronized(sttLock) {
            val big = ears() == BIG_EARS
            if (big && recognizer == null) runCatching { trying.writeText("1") }
            try { recognizerFor() } catch (t: Throwable) { Diag.log(ctx, "the listener didn't load: ${t.message}") } finally { if (big) trying.delete() }
        }
    }
    fun listenReady() = libraryOk && installed("silero-vad") && ears() != null

    /** The words in one stretch of sound (up to 30 s, which is all the model takes at once). */
    private fun words(pieces: List<FloatArray>): String {
        val audio = FloatArray(pieces.sumOf { it.size }).also { out -> var i = 0; for (a in pieces) { a.copyInto(out, i); i += a.size } }
        val from = System.currentTimeMillis()
        return synchronized(sttLock) {
            val big = ears() == BIG_EARS
            if (big) runCatching { trying.writeText("1") }
            var s: com.k2fsa.sherpa.onnx.OfflineStream? = null
            try {
                val r = recognizerFor()
                s = r.createStream()
                s.acceptWaveform(AutoGain.level(audio), 16000); r.decode(s); r.getResult(s).text.trim().also { if (big) strikesFile.delete() }
            } finally { s?.release(); if (big) trying.delete(); lastListenMs = System.currentTimeMillis() - from }
        }
    }

    /** Voice detection, then Moonshine on what was said. `read` fills a buffer with samples and returns how many (<= 0: the audio ended). */
    private fun transcribe(timeoutSec: Long, silenceMs: Long, read: (ShortArray) -> Int): Triple<String?, String?, Int> {
        stopRequested = false
        val rate = 16000
        val chunk = 512
        val vad = try { newVad() } catch (t: Throwable) { return fail("Voice detection didn't start: ${t.message}", -102) }
        val quietNeeded = maxOf(700L, silenceMs) * rate / 1000
        val preRoll = rate / 2 // keep half a second before speech starts, so the first word isn't cut
        val history = ArrayDeque<FloatArray>()
        val heard = ArrayList<FloatArray>()
        val said = ArrayList<String>()
        val gain = AutoGain()
        var started = false
        var quiet = 0L
        var held = 0L
        var total = 0L
        val deadline = System.currentTimeMillis() + timeoutSec * 1000
        try {
            val shorts = ShortArray(chunk)
            while (!stopRequested) {
                val n = read(shorts)
                if (n <= 0) { if (started) break; return fail("The microphone stopped.", SpeechRecognizer.ERROR_AUDIO) }
                val f = FloatArray(n) { shorts[it] / 32768f }
                vad.acceptWaveform(gain.boost(f))
                val speaking = vad.isSpeechDetected()
                if (!started) {
                    history.addLast(f)
                    while (history.sumOf { it.size } > preRoll) history.removeFirst()
                    if (speaking) { started = true; heard.addAll(history); history.clear() }
                    else if (System.currentTimeMillis() > deadline) break
                } else {
                    heard.add(f)
                    held += n
                    total += n
                    quiet = if (speaking) 0 else quiet + n
                    if (quiet >= quietNeeded || total >= MAX_TALK_SEC * rate) break
                    // Talking for longer than the model takes at once: do this part (at a small gap if there is one) and carry on.
                    if (held >= 28L * rate || (held >= 20L * rate && quiet > 0)) {
                        words(heard).takeIf { it.isNotBlank() }?.let { said.add(it) }
                        heard.clear()
                        held = 0
                    }
                }
            }
            if (!started) return Triple(null, "No speech", SpeechRecognizer.ERROR_SPEECH_TIMEOUT)
            if (heard.isNotEmpty() && held > quiet) words(heard).takeIf { it.isNotBlank() }?.let { said.add(it) }
        } catch (t: Throwable) {
            return fail("Listening failed: ${t.message}", -103)
        } finally {
            vad.release()
        }
        lastListenError = null
        val text = said.joinToString(" ")
        return if (text.isBlank()) Triple(null, "Didn't catch that", SpeechRecognizer.ERROR_NO_MATCH) else Triple(text, null, 0)
    }

    private fun fail(msg: String, code: Int): Triple<String?, String?, Int> { lastListenError = msg; return Triple(null, msg, code) }

    // ---- Speaking ----

    private val ttsCache = mutableMapOf<String, OfflineTts>()

    fun engines(): JSONArray = JSONArray().apply {
        for ((name, id) in ENGINES) if (target(model(id)).exists()) put(JSONObject().put("name", name).put("label", "On this phone: " + model(id).label.substringAfter(": ")).put("local", true))
    }

    fun voices(engine: String): JSONObject {
        val id = ENGINES[engine] ?: throw IllegalArgumentException("Not an on-phone voice: $engine")
        val list = JSONArray()
        for (v in VOICES[id] ?: emptyList()) list.put(JSONObject().put("name", v).put("locale", if (v.startsWith("bf_") || v.startsWith("bm_")) "en-GB" else "en-US").put("network", false).put("quality", 400).put("notInstalled", !installed(id)))
        return JSONObject().put("engine", engine).put("ready", libraryOk && installed(id)).put("voices", list)
    }

    private fun ttsFor(engine: String): OfflineTts {
        ttsCache[engine]?.let { return it }
        val id = ENGINES[engine] ?: throw IllegalArgumentException("Not an on-phone voice: $engine")
        val d = target(model(id))
        if (!d.isDirectory) throw IllegalStateException("Download ${model(id).label} first.")
        val espeak = File(d, "espeak-ng-data").path
        val tokens = File(d, "tokens.txt").path
        val mc = when (id) {
            "piper-amy" -> OfflineTtsModelConfig(vits = OfflineTtsVitsModelConfig(model = File(d, "en_US-amy-low.onnx").path, tokens = tokens, dataDir = espeak), numThreads = threads())
            "kitten-nano-en" -> OfflineTtsModelConfig(kitten = OfflineTtsKittenModelConfig(model = File(d, "model.fp16.onnx").path, voices = File(d, "voices.bin").path, tokens = tokens, dataDir = espeak), numThreads = threads())
            "kokoro-warm" -> {
                // It's big (about half a GB in memory): let go of any other voice first.
                ttsCache.values.forEach { it.release() }; ttsCache.clear()
                val blended = File(d, "voices-moods.bin")
                if (!blended.exists()) {
                    val part = File(d, "voices-moods.part")
                    part.writeBytes(blend(File(d, "voices.bin").readBytes()))
                    if (!part.renameTo(blended)) throw IllegalStateException("Couldn't prepare the voice.")
                }
                OfflineTtsModelConfig(kokoro = OfflineTtsKokoroModelConfig(model = File(d, "model.onnx").path, voices = blended.path, tokens = tokens, dataDir = espeak,
                    lexicon = File(d, "lexicon-us-en.txt").path, lang = "en-us"), numThreads = threads())
            }
            else -> OfflineTtsModelConfig(kokoro = OfflineTtsKokoroModelConfig(model = File(d, "model.int8.onnx").path, voices = File(d, "voices.bin").path, tokens = tokens, dataDir = espeak), numThreads = threads())
        }
        return OfflineTts(null, OfflineTtsConfig(model = mc, silenceScale = 1f)).also { ttsCache[engine] = it }
    }

    /** Loads the voice before it's needed, so the first words don't wait for it. */
    fun warm(engine: String?) { if (libraryOk && isLocalEngine(engine) && installed(ENGINES.getValue(engine!!))) synchronized(ttsLock) { ttsFor(engine) } }

    /** Speaks text with an on-phone voice into 16-bit samples (throws on any problem, so callers can fall back). */
    fun synth(text: String, voice: SpeechPlayer.Voice): SpeechPlayer.Pcm {
        val engine = voice.engine ?: throw IllegalArgumentException("No on-phone voice chosen")
        if (!libraryOk) throw IllegalStateException("This app version has no on-phone speech library.")
        val from = System.currentTimeMillis()
        try {
            val audio = synchronized(ttsLock) {
                val tts = ttsFor(engine)
                val id = ENGINES[engine]
                val names = VOICES[id] ?: emptyList()
                val sid = (if (id == "kokoro-warm") place(voice.name, voice.mood) else names.indexOf(voice.name).coerceAtLeast(0)).coerceAtMost(maxOf(0, tts.numSpeakers() - 1))
                tts.generate(text, sid, voice.rate.coerceIn(0.5f, 2f))
            }
            val pcm = SpeechPlayer.Pcm(audio.sampleRate, ShortArray(audio.samples.size) { (audio.samples[it].coerceIn(-1f, 1f) * 32767f).toInt().toShort() })
            lastSpeakError = null
            lastSpeakMs = System.currentTimeMillis() - from
            return if (voice.pitch != 1f) SpeechPlayer.applySonic(pcm, 1f, voice.pitch) else pcm
        } catch (t: Throwable) {
            lastSpeakError = t.message ?: t.toString()
            throw IllegalStateException(lastSpeakError, t)
        }
    }
}
