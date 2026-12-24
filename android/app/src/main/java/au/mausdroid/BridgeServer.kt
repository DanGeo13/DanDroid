package au.mausdroid

import android.content.Context
import android.content.Intent
import android.net.Uri
import fi.iki.elonen.NanoHTTPD
import org.json.JSONObject

/**
 * The engine's way to use phone features. Listens on 127.0.0.1 only and
 * requires a secret token, so other apps on the phone can't use it.
 */
class BridgeServer(
    private val ctx: Context,
    private val token: String,
    private val browserProvider: () -> BackgroundBrowser,
    private val tailscale: TailscaleManager,
    private val updater: Updater,
    private val hooks: Hooks,
) : NanoHTTPD("127.0.0.1", MausApp.BRIDGE_PORT) {

    interface Hooks {
        fun engineReady(version: String)
        fun setBusy(busy: Boolean)
        fun applyUpdate(): Boolean
    }

    private val browser: BackgroundBrowser get() = browserProvider()
    private val voice by lazy { Voice(ctx) }
    private val localVoice by lazy { LocalVoice(ctx) }
    private val watch by lazy { VoiceWatch(ctx, voice) }
    private val recorder by lazy { VoiceRecorder(ctx) }
    private val phraseSynth by lazy { TtsPhraseSynth(ctx, VoiceRecorder(ctx), localVoice) }
    @Volatile private var lastStopped: SpeechPlayer.Tag? = null
    /** Live replies and podcasts: phrases, pauses and reactions in one cancellable queue. */
    private val player by lazy {
        SpeechPlayer(phraseSynth, AudioTrackSink(ctx) { voice.inCallMode() }).also { p ->
            watch.otherSpeaking = { p.isSpeaking() }
            watch.otherAudible = { p.isAudible() }
            watch.stopOther = { p.stop()?.let { lastStopped = it } }
            watch.holdOther = { p.hold() }
            watch.voiceTest = { localVoice.voiceTest() }
        }
    }
    private fun speechVoice(b: JSONObject) = SpeechPlayer.Voice(b.optString("engine").ifBlank { null }, b.optString("voice").ifBlank { null }, b.optDouble("pitch", 1.0).toFloat(), b.optDouble("rate", 1.0).toFloat())
    private fun tagJson(t: SpeechPlayer.Tag?) = t?.let { JSONObject().put("turn", it.turn).put("seq", it.seq) } ?: JSONObject.NULL
    /** The pace plan for a phrase: [[place, speed], ...]. Anything odd is left out. */
    private fun pace(a: org.json.JSONArray?): List<Pair<Float, Float>> = if (a == null) emptyList() else (0 until minOf(a.length(), 400)).mapNotNull { i ->
        val p = a.optJSONArray(i) ?: return@mapNotNull null
        val at = p.optDouble(0).toFloat()
        val v = p.optDouble(1).toFloat()
        if (at.isFinite() && v.isFinite() && v > 0) at.coerceIn(0f, 1f) to v.coerceIn(0.6f, 1.6f) else null
    }
    private fun items(arr: org.json.JSONArray, turn: String?): List<SpeechPlayer.Item> = (0 until arr.length()).mapNotNull { i ->
        val o = arr.optJSONObject(i) ?: return@mapNotNull null
        val tag = if (turn != null) SpeechPlayer.Tag(turn, o.optInt("seq", i)) else null
        when (o.optString("kind")) {
            "speech" -> o.optString("text").takeIf { it.isNotBlank() }?.let { SpeechPlayer.Item.Speech(it, o.optDouble("rate", 1.0).toFloat(), o.optDouble("pitch", 1.0).toFloat(), tag, o.optString("mood").ifBlank { null }, pace(o.optJSONArray("pace"))) }
            "pause" -> SpeechPlayer.Item.Pause(o.optInt("ms", 300), tag)
            "clip" -> SpeechPlayer.Item.Clip(o.optString("name"), tag, o.optInt("ms", 0), o.optDouble("level", 1.0).toFloat(), o.optInt("seed", 7))
            "audio" -> java.io.File(o.optString("path")).takeIf { it.isFile && it.canonicalPath.startsWith(ctx.filesDir.parentFile!!.canonicalPath) }?.let { SpeechPlayer.Item.Audio(it.path, o.optLong("startMs", 0), tag) }
            else -> null
        }
    }

    private fun ok(o: Any = JSONObject().put("ok", true)) = newFixedLengthResponse(Response.Status.OK, "application/json", o.toString())
    private fun err(status: Response.Status, msg: String) = newFixedLengthResponse(status, "application/json", JSONObject().put("error", msg).toString())

    override fun serve(session: IHTTPSession): Response {
        if (session.headers["x-bridge-token"] != token) return err(Response.Status.UNAUTHORIZED, "bad token")
        val body: JSONObject = try {
            val files = HashMap<String, String>()
            if (session.method == Method.POST) session.parseBody(files)
            files["postData"]?.let { JSONObject(it) } ?: JSONObject()
        } catch (e: Exception) {
            JSONObject()
        }
        return try {
            when (session.uri) {
                "/notify" -> { Notifier.show(ctx, body); ok() }
                "/secret/encrypt" -> ok(JSONObject().put("cipher", Keystore.encrypt(body.getString("plain"))))
                "/secret/decrypt" -> ok(JSONObject().put("plain", Keystore.decrypt(body.getString("cipher"))))
                "/browser/open" -> ok(browser.open(body.getString("url"), body.optString("tab").ifBlank { null }))
                "/browser/read" -> ok(browser.read(body.getString("tab"), body.optString("mode", "text")))
                "/browser/click" -> ok(browser.click(body.getString("tab"), body.optString("selector").ifBlank { null }, body.optString("text").ifBlank { null }))
                "/browser/type" -> ok(browser.type(body.getString("tab"), body.getString("selector"), body.getString("text"), body.optBoolean("submit")))
                "/browser/scroll" -> ok(browser.scroll(body.getString("tab"), body.optString("direction", "down") != "up"))
                "/browser/screenshot" -> ok(browser.screenshot(body.getString("tab")))
                "/browser/close" -> { browser.close(body.getString("tab")); ok() }
                "/browser/tabs" -> ok(JSONObject().put("tabs", browser.list()).put("canTake", true))
                "/browser/script" -> ok(browser.script(body.getString("tab"), body.getString("js")))
                "/browser/take" -> {
                    val tab = body.getString("tab")
                    browser.take(tab)
                    try {
                        ctx.startActivity(
                            Intent(ctx, BrowserActivity::class.java).putExtra("tab", tab).putExtra("reason", body.optString("reason"))
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        )
                    } catch (e: Exception) {
                        browser.handBack(tab)
                        throw e
                    }
                    ok()
                }
                "/browser/back" -> { browser.handBack(body.getString("tab")); ok() }
                "/login/show" -> {
                    ctx.startActivity(
                        Intent(ctx, LoginActivity::class.java).putExtra("url", body.getString("url"))
                            .putExtra("reason", body.optString("reason")).putExtra("bot", body.optString("bot"))
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    )
                    ok()
                }
                "/open-url" -> {
                    ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(body.getString("url"))).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    ok()
                }
                "/tailscale/start" -> { tailscale.start(body.optString("hostname"), body.optString("authKey")); ok() }
                "/tailscale/stop" -> { tailscale.stop(); ok() }
                "/tailscale/status" -> ok(tailscale.status())
                "/update/status" -> ok(updater.status())
                "/update/check" -> ok(updater.check())
                "/update/apply" -> ok(JSONObject().put("restarting", hooks.applyUpdate()))
                "/local-voice/status" -> ok(localVoice.status())
                "/local-voice/download" -> ok(localVoice.download(body.getString("id")))
                "/local-voice/cancel" -> { localVoice.cancelDownload(); ok() }
                "/local-voice/delete" -> ok(localVoice.delete(body.getString("id")))
                "/local-voice/import" -> ok(localVoice.importFrom(body.getJSONArray("uris").let { a -> List(a.length()) { a.getString(it) } }))
                "/engine/ready" -> { hooks.engineReady(body.optString("version")); ok() }
                "/busy" -> { hooks.setBusy(body.optBoolean("busy")); ok() }
                "/voice/listen" -> {
                    // The microphone can only be used by one listener: stop the interruption watcher first.
                    watch.stop()
                    SpeechHints.setWords(body.optJSONArray("words"))
                    if (body.has("service")) voice.chosen = body.optString("service").takeIf { it.isNotBlank() }?.let { android.content.ComponentName.unflattenFromString(it) }
                    // DanDroid's own on-phone recognizer when chosen; any problem (not "didn't hear anything") falls back to the phone's.
                    var fellBack: String? = null
                    var heard: Triple<String?, String?, Int>? = null
                    if (body.optString("listenEngine") == "local") {
                        voice.beginQuiet()
                        val r = try { localVoice.listen(body.optLong("timeoutSec", 45), body.optLong("silenceMs", 0)) } finally { voice.endQuiet() }
                        if (r.first != null || r.third == android.speech.SpeechRecognizer.ERROR_NO_MATCH || r.third == android.speech.SpeechRecognizer.ERROR_SPEECH_TIMEOUT) heard = r
                        else fellBack = r.second
                    }
                    val (text, error, code) = heard ?: voice.listenBlocking(body.optLong("timeoutSec", 45), body.optLong("silenceMs", 0))
                    val missed = code == android.speech.SpeechRecognizer.ERROR_NO_MATCH || code == android.speech.SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                    when {
                        text != null -> ok(JSONObject().put("text", text).put("by", if (heard != null) "local" else "phone").apply { if (heard == null) voice.lastGuesses.addTo(this); fellBack?.let { put("fallback", it) } })
                        missed -> ok(JSONObject().put("text", "").put("missed", true).apply { fellBack?.let { put("fallback", it) } })
                        body.optBoolean("soft") -> ok(JSONObject().put("text", "").put("error", error ?: "No speech").put("code", code))
                        else -> err(Response.Status.BAD_REQUEST, error ?: "No speech")
                    }
                }
                "/voice/speak" -> {
                    if (localSpeak(body, flush = true, wait = body.optBoolean("wait"))) return ok()
                    configureVoice(body)
                    if (body.optBoolean("wait")) voice.speakBlocking(body.optString("text"), body.optDouble("rate", 1.0).toFloat())
                    else voice.speak(body.optString("text"), body.optDouble("rate", 1.0).toFloat())
                    ok()
                }
                "/voice/say" -> {
                    if (localSpeak(body, flush = body.optBoolean("flush"), wait = false)) return ok()
                    configureVoice(body)
                    if (body.optBoolean("flush")) voice.stopSpeaking()
                    voice.say(body.optString("text"), body.optDouble("rate", 1.0).toFloat())
                    ok()
                }
                "/audio/state" -> ok(PhoneAudio.state(ctx, voice.isSpeaking() || player.isSpeaking()))
                "/audio/focus" -> ok(JSONObject().put("granted", if (body.optBoolean("on")) PhoneAudio.take(ctx) else { PhoneAudio.release(ctx); true }))
                "/voice/state" -> ok(JSONObject().put("speaking", voice.isSpeaking() || player.isSpeaking()))
                "/voice/await-speech" -> {
                    val (heard, speaking, problem) = watch.awaitSpeech(body.optLong("maxMs", 300), body.optBoolean("bargeIn", true), body.optBoolean("hold"))
                    ok(JSONObject().put("speech", heard).put("speaking", speaking).put("level", watch.level()).apply { if (problem != null) put("error", problem) })
                }
                "/voice/lend-mic" -> { watch.lend(body.optLong("ms", 0).coerceIn(0, 3_600_000)); ok() }
                // For the moving orb: how loud you are, and whether DanDroid is talking.
                "/voice/level" -> ok(JSONObject().apply { watch.voiceNow()?.let { put("voice", it) } }.put("level", watch.level()).put("speaking", voice.isSpeaking() || player.isAudible()))
                // "Check my hearing" (Settings): what the last listening was really like. No sound and no words, only how it went.
                "/voice/mic-report" -> ok(localVoice.hearing()
                    .put("permission", ctx.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED)
                    .put("muted", ctx.getSystemService(android.media.AudioManager::class.java).isMicrophoneMute)
                    .put("others", Mic.others(ctx, watch.session))
                    .put("loudest", watch.loudest).put("voice", watch.heardVoice).put("source", watch.lastSource)
                    .put("problem", watch.problem() ?: JSONObject.NULL)
                    .put("stopped", Diag.lastStop(ctx) ?: JSONObject.NULL))
                "/voice/listen-done" -> { localVoice.stopListening(); ok() }
                "/voice/warm-ears" -> { Thread { localVoice.warmEars() }.start(); ok() }
                "/voice/watch-stop" -> { watch.stop(); ok() }
                "/voice/call-mode" -> { voice.setCallMode(body.optBoolean("on")); if (!body.optBoolean("on")) { watch.stop(); player.release() }; ok() }
                "/voice/synthesize" -> {
                    val out = java.io.File(body.getString("out"))
                    // Only into DanDroid's own storage.
                    if (!out.canonicalPath.startsWith(ctx.filesDir.parentFile!!.canonicalPath)) return err(Response.Status.FORBIDDEN, "Not allowed there")
                    val localWav = if (LocalVoice.isLocalEngine(body.optString("engine"))) runCatching { localVoice.synth(body.getString("text"), speechVoice(body)) }.getOrNull() else null
                    var size = if (localWav != null) { out.parentFile?.mkdirs(); out.writeBytes(SpeechPlayer.writeWav(localWav)); out.length() }
                        // Not an on-phone voice, or it failed: the phone's own engine (its default voice if the on-phone one failed).
                        else if (LocalVoice.isLocalEngine(body.optString("engine"))) recorder.record(body.getString("text"), "", "", body.optDouble("pitch", 1.0).toFloat(), body.optDouble("rate", 1.0).toFloat(), out)
                        else recorder.record(body.getString("text"), body.optString("engine"), body.optString("voice"), body.optDouble("pitch", 1.0).toFloat(), body.optDouble("rate", 1.0).toFloat(), out)
                    // A delivery cue for this phrase: speed and pitch changed independently (Sonic).
                    val sr = body.optDouble("sonicRate", 1.0).toFloat()
                    val sp = body.optDouble("sonicPitch", 1.0).toFloat()
                    if (sr != 1f || sp != 1f) {
                        val changed = SpeechPlayer.applySonic(SpeechPlayer.readWav(out.readBytes()), sr, sp)
                        out.writeBytes(SpeechPlayer.writeWav(changed))
                        size = out.length()
                    }
                    ok(JSONObject().put("ok", true).put("bytes", size))
                }
                "/files/save-download" -> {
                    val src = java.io.File(body.getString("path"))
                    if (!src.canonicalPath.startsWith(ctx.filesDir.parentFile!!.canonicalPath)) return err(Response.Status.FORBIDDEN, "Only DanDroid's own files")
                    ok(Downloads.save(ctx, src.path, body.optString("name", src.name), body.optString("mime"), body.optString("folder", "DanDroid")))
                }
                "/speech/enqueue" -> {
                    val list = items(body.optJSONArray("items") ?: org.json.JSONArray(), body.optString("turn").ifBlank { null })
                    player.enqueue(list, speechVoice(body), body.optBoolean("flush"))
                    ok(JSONObject().put("queued", list.size))
                }
                "/speech/stop" -> { player.stop()?.let { lastStopped = it }; ok(JSONObject().put("stopped", tagJson(lastStopped)).put("fraction", player.stoppedFraction)) }
                // Quiet while a call finds out if a sound was you: nothing is lost, and release carries on.
                "/speech/hold" -> { val t = player.hold(); if (t != null) lastStopped = t; ok(JSONObject().put("stopped", tagJson(t)).put("fraction", player.stoppedFraction)) }
                "/speech/release" -> { if (body.optBoolean("falseAlarm")) watch.falseAlarm(); player.release(); ok() }
                "/speech/state" -> ok(JSONObject().put("canHold", true).put("out", CallAudio.state(ctx)).put("speaking", player.isSpeaking()).put("current", tagJson(player.current())).put("lastStopped", tagJson(lastStopped)).put("firstAudioMs", player.lastFirstAudioMs).put("positionMs", player.positionMs()).put("stoppedAtMs", player.stoppedAtMs).put("stoppedFraction", player.stoppedFraction).put("interruptMs", watch.lastInterruptMs))
                "/speech/clear-stopped" -> { lastStopped = null; ok() }
                "/speech/warm" -> { val v = speechVoice(body); Thread { runCatching { phraseSynth.warmClips(v) { player.isSpeaking() } } }.start(); ok() }
                "/voice/local-available" -> ok(JSONObject().put("onDevice", voice.onDeviceAvailable()))
                "/voice/listen-local" -> {
                    // On-device only, fed from the call microphone with a short pre-roll (your first word is kept).
                    SpeechHints.setWords(body.optJSONArray("words"))
                    // Dictation has no call going on: the plain microphone, and nothing from before you tapped.
                    if (body.optBoolean("dictate")) { watch.stop(); watch.plain = true; Thread { localVoice.warmEars() }.start() }
                    val pfd = watch.openFeed(body.optInt("prerollMs", 500)) ?: return ok(JSONObject().put("text", "").put("error", watch.problem() ?: "The microphone couldn't be opened.").put("blocked", true))
                    try {
                        // While you talk at length: a soft "mm-hmm" about 8 s in, then at most every 15 s.
                        val nod = body.optBoolean("backchannel")
                        var speechStart = 0L
                        var lastNod = 0L
                        var nods = 0
                        val nodVoice = speechVoice(body)
                        // engine "moonshine": DanDroid's own recognizer, fed the same way (asked for when it's the chosen listener).
                        if (body.optString("engine") == "moonshine") {
                            val (t, e, c) = localVoice.listenFeed(pfd, body.optLong("timeoutSec", 30), body.optLong("silenceMs", 700))
                            return if (t != null) ok(JSONObject().put("text", t).put("by", "local").put("code", c).put("tookMs", localVoice.lastListenMs))
                            else if (c == android.speech.SpeechRecognizer.ERROR_NO_MATCH || c == android.speech.SpeechRecognizer.ERROR_SPEECH_TIMEOUT) ok(JSONObject().put("text", "").put("missed", c == android.speech.SpeechRecognizer.ERROR_NO_MATCH).put("code", c))
                            // The microphone itself gave out: say why, and that no other recognizer would do better.
                            else if (c == android.speech.SpeechRecognizer.ERROR_AUDIO && watch.problem() != null) ok(JSONObject().put("text", "").put("error", watch.problem()).put("blocked", true))
                            else ok(JSONObject().put("text", "").put("error", e ?: "No speech").put("code", c))
                        }
                        val (text, error, code) = voice.listenOnDevice(pfd, body.optLong("silenceMs", 700), body.optLong("timeoutSec", 30)) { _ ->
                            if (!nod) return@listenOnDevice
                            val now = System.currentTimeMillis()
                            if (speechStart == 0L) speechStart = now
                            if (now - speechStart >= 8000 && now - lastNod >= 15000 && !player.isSpeaking()) {
                                lastNod = now
                                nods++
                                player.enqueue(listOf(SpeechPlayer.Item.Clip("mm-hmm")), nodVoice)
                            }
                        }
                        // "missed" = it heard sound but no words (not just silence), so the call can ask you to say it again.
                        if (text != null) ok(JSONObject().put("text", text).put("missed", text.isBlank() && code != android.speech.SpeechRecognizer.ERROR_SPEECH_TIMEOUT).put("code", code).put("nods", nods).also { voice.lastGuesses.addTo(it) })
                        else ok(JSONObject().put("text", "").put("error", error ?: "No speech").put("code", code).put("nods", nods))
                    } finally {
                        watch.closeFeed(pfd)
                        runCatching { pfd.close() }
                        if (body.optBoolean("dictate")) { watch.stop(); watch.plain = false }
                    }
                }
                "/voice/hold-listen" -> {
                    // On hold: only the held bot's name is let through. Everything else said here stays on the phone
                    // and is dropped (on-device recognition only; never a transcript, never sent anywhere).
                    val own = localVoice.listenReady()
                    if (!own && !voice.onDeviceAvailable()) return err(Response.Status.CONFLICT, "On-device speech recognition isn't available, so I can't listen for my name privately.")
                    val name = body.optString("name").trim().lowercase()
                    val until = System.currentTimeMillis() + body.optLong("timeoutSec", 25) * 1000
                    var heard = ""
                    val stops = watch.stops // hanging up while on hold: don't open the microphone again
                    while (heard.isEmpty() && watch.stops == stops && System.currentTimeMillis() < until && name.isNotEmpty()) {
                        val pfd = watch.openFeed(300) ?: break
                        val left = maxOf(1, (until - System.currentTimeMillis()) / 1000)
                        val (text, _, _) = try { if (own) localVoice.listenFeed(pfd, left, 700) else voice.listenOnDevice(pfd, 600, left) } finally { watch.closeFeed(pfd); runCatching { pfd.close() } }
                        val t = text.orEmpty()
                        if (Regex("(^|\\W)${Regex.escape(name)}(\\W|$)", RegexOption.IGNORE_CASE).containsMatchIn(t)) heard = t
                    }
                    ok(JSONObject().put("text", heard))
                }
                "/files/delete-download" -> ok(JSONObject().put("deleted", Downloads.delete(ctx, body.getString("uri"))))
                "/pdf/find" -> {
                    val src = java.io.File(body.getString("path"))
                    if (!src.canonicalPath.startsWith(ctx.filesDir.parentFile!!.canonicalPath)) return err(Response.Status.FORBIDDEN, "Only DanDroid's own files")
                    val qs = body.optJSONArray("quotes") ?: org.json.JSONArray()
                    val pages = PdfTools.findPages(src.path, (0 until qs.length()).map { qs.optString(it) })
                    ok(JSONObject().put("pages", org.json.JSONArray(pages)).put("canSearch", PdfTools.canSearch).put("pageCount", PdfTools.pageCount(src.path)))
                }
                "/pdf/open" -> {
                    val src = java.io.File(body.getString("path"))
                    if (!src.canonicalPath.startsWith(ctx.filesDir.parentFile!!.canonicalPath)) return err(Response.Status.FORBIDDEN, "Only DanDroid's own files")
                    ctx.startActivity(Intent(ctx, PdfViewActivity::class.java).putExtra("path", src.path).putExtra("page", body.optInt("page", 0)).putExtra("quote", body.optString("quote")).putExtra("title", body.optString("title")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    ok()
                }
                "/voice/recognizers" -> ok(voice.recognizerList())
                // Reply Desk and the Share menu: the person stays in control (DanDroid never presses Send in another app).
                "/conversation/open" -> ok(JSONObject().put("opened", Conversations.open(ctx, body.optString("key").ifBlank { null }, body.optString("pkg").ifBlank { null })))
                "/clipboard" -> { Conversations.copy(ctx, body.getString("text")); ok() }
                "/share/send" -> ok(JSONObject().put("done", Conversations.send(ctx, body.optString("kind"), body.optString("text"), body.optString("pkg").ifBlank { null }, body.optString("subject").ifBlank { null }, body.optString("to").ifBlank { null })))
                "/apps/installed" -> {
                    val arr = body.optJSONArray("packages") ?: org.json.JSONArray()
                    ok(JSONObject().put("installed", org.json.JSONArray((0 until arr.length()).map { arr.optString(it) }.filter { Conversations.installed(ctx, it) })))
                }
                "/voice/self-check" -> {
                    // How clearly DanDroid speaks: make (or take) the audio, then recognise it offline.
                    val audio: SpeechPlayer.Pcm = if (body.has("text")) {
                        val f = java.io.File(ctx.cacheDir, "self-check.wav")
                        recorder.record(body.getString("text"), body.optString("engine"), body.optString("voice"), body.optDouble("pitch", 1.0).toFloat(), body.optDouble("rate", 1.0).toFloat(), f)
                        SpeechPlayer.readWav(f.readBytes())
                    } else {
                        val src = java.io.File(body.getString("path"))
                        if (!src.canonicalPath.startsWith(ctx.filesDir.parentFile!!.canonicalPath)) return err(Response.Status.FORBIDDEN, "Only DanDroid's own files")
                        val all = SpeechPlayer.readWav(src.readBytes())
                        val a = (body.optLong("startMs", 0) * all.rate / 1000).toInt().coerceIn(0, all.samples.size)
                        val b = if (body.has("endMs")) (body.getLong("endMs") * all.rate / 1000).toInt().coerceIn(a, all.samples.size) else all.samples.size
                        SpeechPlayer.Pcm(all.rate, all.samples.copyOfRange(a, b))
                    }
                    val speech = SpeechPlayer.trimSilence(audio)
                    val pieces = SpeechPlayer.chunks(SpeechPlayer.resample(speech, 16_000))
                    val heard = StringBuilder()
                    var problem: String? = null
                    for (p in pieces) {
                        val (t, e) = voice.recognizePcm(p.samples)
                        if (t != null) { if (heard.isNotEmpty()) heard.append(' '); heard.append(t) } else { problem = e; break }
                    }
                    ok(JSONObject().put("heard", heard.toString()).put("speechMs", speech.samples.size * 1000L / speech.rate).put("audioMs", audio.samples.size * 1000L / audio.rate).apply { if (problem != null) put("error", problem) })
                }
                "/voice/engines" -> ok(JSONObject().put("engines", voice.engines().also { a -> val l = localVoice.engines(); for (i in 0 until l.length()) a.put(l.get(i)) }))
                "/voice/voices" -> if (LocalVoice.isLocalEngine(body.optString("engine"))) ok(localVoice.voices(body.optString("engine"))) else ok(voice.voices(body.optString("engine").takeIf { it.isNotBlank() }))
                "/call/ring" -> { CallRinger.ring(ctx, body.getString("callId"), body.optString("name", "Maus"), body.optString("emoji", "🐭"), body.optString("reason")); ok() }
                "/call/stop-ring" -> { CallRinger.stop(ctx); ok() }
                "/voice/stop" -> { voice.stopSpeaking(); player.stop()?.let { lastStopped = it }; voice.stopListening(); localVoice.stopListening(); watch.stop(); ok() }
                "/location/get" -> ok(DeviceLocation.get(ctx, body.optLong("maxAgeMs", 120_000), body.optLong("timeoutMs", 20_000)))
                "/location/permission" -> ok(JSONObject().put("permission", DeviceLocation.permissionState(ctx)))
                "/device/info" -> ok(DeviceSettings.info(ctx))
                "/notifications/status" -> {
                    val w = NotificationWatcher.readWatch(ctx)
                    ok(JSONObject().put("access", NotificationWatcher.hasAccess(ctx)).put("packages", w.optJSONArray("packages") ?: org.json.JSONArray()).put("seen", w.optJSONObject("seen") ?: JSONObject()))
                }
                "/notifications/open-settings" -> {
                    ctx.startActivity(Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    ok()
                }
                "/notifications/watch" -> {
                    synchronized(NotificationWatcher::class.java) {
                        val w = NotificationWatcher.readWatch(ctx)
                        w.put("packages", body.optJSONArray("packages") ?: org.json.JSONArray())
                        NotificationWatcher.writeWatch(ctx, w)
                    }
                    ok()
                }
                "/notifications/rescan" -> ok(JSONObject().put("asked", NotificationWatcher.rescan(ctx)))
                else -> if (session.uri.startsWith("/device/")) ok(JSONObject().put("opened", DeviceSettings.open(ctx, session.uri.removePrefix("/device/"))))
                else err(Response.Status.NOT_FOUND, "unknown ${session.uri}")
            }
        } catch (e: Exception) {
            err(Response.Status.INTERNAL_ERROR, e.message ?: e.toString())
        }
    }

    /** Voice engine, voice and pitch chosen in Settings (sent with each request). */
    /** /voice/speak and /voice/say with an on-phone voice: through the speech player. False = not an on-phone voice. */
    private fun localSpeak(body: JSONObject, flush: Boolean, wait: Boolean): Boolean {
        if (!LocalVoice.isLocalEngine(body.optString("engine"))) return false
        val text = body.optString("text").takeIf { it.isNotBlank() } ?: return true
        player.enqueue(listOf(SpeechPlayer.Item.Speech(text, body.optDouble("rate", 1.0).toFloat())), speechVoice(body).copy(rate = 1f), flush)
        if (wait) {
            val until = System.currentTimeMillis() + 120_000
            Thread.sleep(150)
            while (player.isSpeaking() && System.currentTimeMillis() < until) Thread.sleep(100)
        }
        return true
    }

    private fun configureVoice(body: JSONObject) {
        if (body.has("engine") || body.has("voice") || body.has("pitch"))
            voice.configure(body.optString("engine"), body.optString("voice").takeIf { it.isNotBlank() }, body.optDouble("pitch", 1.0).toFloat())
    }
}
