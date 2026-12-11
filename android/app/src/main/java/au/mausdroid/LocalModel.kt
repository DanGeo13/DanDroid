package au.mausdroid

import android.app.ActivityManager
import android.content.Context
import android.net.LocalServerSocket
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.UUID

/**
 * DanDroid's on-phone AI model: llama.cpp's llama-server (built into the app as libllamaserver.so) running a GGUF
 * model file on 127.0.0.1 only. It speaks the OpenAI chat API, so the engine's "Local" provider talks to it like any
 * other model. Models are downloaded on request (Hugging Face or GitHub links), resumable, into the app's own storage.
 * Nothing runs until the person starts it; it keeps running (and restarts after a crash) until stopped.
 */
class LocalModel(private val ctx: Context) {
    companion object {
        const val TAG = "MausLocalModel"
        /** Only these hosts may be downloaded from (Dan allowed Hugging Face and GitHub, 3 Dec 2026). */
        // Hugging Face sends downloads on to its CDN (e.g. us.aws.cdn.hf.co, cas-bridge.xethub.hf.co).
        private val ALLOWED_HOSTS = Regex("""^(([a-z0-9-]+\.)*huggingface\.co|([a-z0-9-]+\.)*hf\.co|github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)$""")
        private val SAFE_NAME = Regex("""^[A-Za-z0-9._-]{1,120}\.gguf$""")
    }

    private val dir = File(ctx.filesDir, "models").apply { mkdirs() }
    /** The chat model (the "Local" provider) and the decision model (Decision-4B), each its own llama-server and port. */
    private val chat = Runner("chat", MausApp.LOCAL_MODEL_PORT)
    private val decision = Runner("decision", MausApp.LOCAL_MODEL_PORT + 30)
    private val expert = Runner("expert", MausApp.LOCAL_MODEL_PORT + 60)
    private var expertSocket: LocalServerSocket? = null
    private val metadata = mutableMapOf<String, JSONObject>()

    private fun runner(slot: String?) = if (slot == "decision") decision else chat

    // One download at a time.
    @Volatile private var dlName: String? = null
    @Volatile private var dlDone = 0L
    @Volatile private var dlTotal = -1L
    @Volatile private var dlError: String? = null
    @Volatile private var dlCancel = false

    private fun file(name: String): File {
        require(SAFE_NAME.matches(name)) { "Model file names end in .gguf and use letters, numbers, dots, dashes or underscores." }
        return File(dir, name)
    }

    fun download(url: String, name: String): JSONObject {
        val u = URL(url)
        require(u.protocol == "https" && ALLOWED_HOSTS.matches(u.host)) { "Downloads only from Hugging Face or GitHub (https)." }
        val target = file(name)
        synchronized(this) {
            if (dlName != null) throw IllegalStateException("Already downloading ${dlName}.")
            if (target.exists()) return JSONObject().put("ok", true).put("already", true)
            dlName = name; dlDone = 0; dlTotal = -1; dlError = null; dlCancel = false
        }
        Thread {
            try {
                fetch(url, target)
            } catch (e: Exception) {
                Log.w(TAG, "download failed", e)
                dlError = e.message ?: e.toString()
            } finally {
                dlName = null
            }
        }.apply { isDaemon = true }.start()
        return JSONObject().put("ok", true)
    }

    fun cancelDownload() { dlCancel = true }

    /**
     * Copies a model file the person picked on the phone (e.g. one copied over from a laptop into Downloads) into the
     * app's model folder, where the runner can load it. Same progress and cancel as a download.
     */
    fun importFrom(uriText: String): JSONObject {
        val uri = android.net.Uri.parse(uriText)
        require(uri.scheme == "content") { "Pick the file with the phone's file picker." }
        val cr = ctx.contentResolver
        var display: String? = null
        var size = -1L
        cr.query(uri, arrayOf(android.provider.OpenableColumns.DISPLAY_NAME, android.provider.OpenableColumns.SIZE), null, null, null)?.use { c ->
            if (c.moveToFirst()) {
                display = c.getString(0)
                if (!c.isNull(1)) size = c.getLong(1)
            }
        }
        var name = (display ?: "model.gguf").replace(Regex("[^A-Za-z0-9._-]"), "_").takeLast(120)
        if (!name.endsWith(".gguf", ignoreCase = true)) name = name.substringBeforeLast('.') + ".gguf"
        else name = name.dropLast(5) + ".gguf"
        val target = file(name)
        // Only real GGUF files.
        val magic = ByteArray(4)
        (cr.openInputStream(uri) ?: throw IllegalStateException("Couldn't open that file.")).use { it.read(magic) }
        require(String(magic, Charsets.US_ASCII) == "GGUF") { "That file isn't a GGUF model (.gguf)." }
        if (size > 0 && size > dir.usableSpace - 500L * 1024 * 1024) throw IllegalStateException("Not enough free space to copy it (needs ${size / 1_000_000} MB, ${dir.usableSpace / 1_000_000} MB free).")
        synchronized(this) {
            if (dlName != null) throw IllegalStateException("Already downloading ${dlName}.")
            if (target.exists() && size > 0 && target.length() == size) return JSONObject().put("ok", true).put("name", name).put("already", true)
            dlName = name; dlDone = 0; dlTotal = size; dlError = null; dlCancel = false
        }
        Thread {
            val part = File(target.path + ".part")
            try {
                (cr.openInputStream(uri) ?: throw IllegalStateException("Couldn't open that file.")).use { inp ->
                    part.outputStream().use { out ->
                        val buf = ByteArray(1 shl 20)
                        while (true) {
                            if (dlCancel) throw IllegalStateException("Cancelled")
                            val n = inp.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            dlDone += n
                        }
                    }
                }
                if (size > 0 && part.length() != size) throw IllegalStateException("The copy was incomplete.")
                target.delete()
                if (!part.renameTo(target)) throw IllegalStateException("Couldn't save the model.")
            } catch (e: Exception) {
                Log.w(TAG, "import failed", e)
                part.delete()
                dlError = e.message ?: e.toString()
            } finally {
                dlName = null
            }
        }.apply { isDaemon = true }.start()
        return JSONObject().put("ok", true).put("name", name)
    }

    private fun fetch(url: String, target: File) {
        val part = File(target.path + ".part")
        var current = url
        var hops = 0
        while (true) {
            val have = if (part.exists()) part.length() else 0L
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
            if (code == 416 && have > 0) { part.renameTo(target); return }
            if (code != 200 && code != 206) throw IllegalStateException("HTTP $code")
            val append = code == 206
            val len = c.getHeaderFieldLong("Content-Length", -1)
            dlTotal = if (len >= 0) (if (append) have + len else len) else -1
            dlDone = if (append) have else 0
            val free = dir.usableSpace
            if (len > 0 && len > free - 500L * 1024 * 1024) throw IllegalStateException("Not enough free space (needs ${len / 1_000_000} MB, ${free / 1_000_000} MB free).")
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
            // Only real GGUF files are kept.
            val magic = ByteArray(4)
            part.inputStream().use { it.read(magic) }
            if (String(magic, Charsets.US_ASCII) != "GGUF") { part.delete(); throw IllegalStateException("That file isn't a GGUF model.") }
            if (!part.renameTo(target)) throw IllegalStateException("Couldn't save the model.")
            return
        }
    }

    fun delete(name: String): JSONObject {
        for (r in listOf(chat, decision)) if (r.wanted == name) r.stop()
        file(name).delete()
        File(file(name).path + ".part").delete()
        return JSONObject().put("ok", true)
    }

    @Synchronized
    fun start(name: String, context: Int, threads: Int, slot: String? = null, lowMemory: Boolean = false): JSONObject {
        require(!expert.hasProcess() && expert.wanted == null) { "A specialist is using the model runner. Try again when it finishes." }
        val f = file(name)
        require(f.isFile) { "Download $name first." }
        runner(slot).start(f.absolutePath, context, threads, lowMemory)
        return JSONObject().put("ok", true)
    }

    @Synchronized
    fun stop(slot: String? = null): JSONObject {
        runner(slot).stop()
        return JSONObject().put("ok", true)
    }

    /** True if something is already listening on that port. */
    private fun portInUse(at: Int): Boolean = try {
        java.net.Socket().use { it.connect(java.net.InetSocketAddress("127.0.0.1", at), 300) }
        true
    } catch (e: Exception) { false }

    /** True if this app can listen on the port (nothing else has it). */
    private fun canBind(at: Int): Boolean = try {
        java.net.ServerSocket().use { it.reuseAddress = true; it.bind(java.net.InetSocketAddress("127.0.0.1", at)) }
        true
    } catch (e: Exception) { false }

    private data class FolderModel(val name: String, val uri: Uri, val size: Long, val modified: Long) {
        val id: String get() = MessageDigest.getInstance("SHA-256")
            .digest("${uri}|${size}|${modified}".toByteArray()).joinToString("") { "%02x".format(it) }
    }

    private fun folderModels(tree: String): List<FolderModel> {
        if (tree.isBlank()) return emptyList()
        val t = Uri.parse(tree)
        require(t.scheme == "content" && ctx.contentResolver.persistedUriPermissions.any {
            it.uri == t && it.isReadPermission
        }) { "Choose the AIModels folder again to grant DanDroid access." }
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(t, DocumentsContract.getTreeDocumentId(t))
        val doc = ctx.contentResolver.query(children, arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        ), null, null, null) ?: error("Couldn't list the model files.")
        return doc.use { c ->
            buildList {
                while (c.moveToNext()) {
                    val name = c.getString(1) ?: continue
                    if (!name.endsWith(".gguf", ignoreCase = true)) continue
                    add(FolderModel(name, DocumentsContract.buildDocumentUriUsingTree(t, c.getString(0)), c.getLong(2), c.getLong(3)))
                }
            }
        }
    }

    @Synchronized
    fun experts(tree: String, refresh: Boolean): JSONObject {
        val files = folderModels(tree)
        if (refresh) metadata.clear()
        metadata.keys.retainAll(files.map { it.id }.toSet())
        return JSONObject().put("models", JSONArray(files.map { f ->
            metadata.getOrPut(f.id) {
                val entry = JSONObject().put("id", f.id).put("name", f.name).put("size", f.size)
                try {
                    val input = ctx.contentResolver.openFileDescriptor(f.uri, "r") ?: error("Couldn't open the GGUF file.")
                    ParcelFileDescriptor.AutoCloseInputStream(input).use { stream ->
                        entry.put("metadata", JSONObject(readGguf(stream.channel)))
                        entry.put("size", stream.channel.size())
                    }
                } catch (e: Exception) {
                    entry.put("error", e.message ?: "Couldn't read the GGUF directory.")
                }
                entry
            }
        }))
    }

    @Synchronized
    fun startExpert(body: JSONObject): JSONObject {
        require(!chat.hasProcess() && !decision.hasProcess() && chat.wanted == null && decision.wanted == null) { "Stop the other on-phone model before starting a specialist." }
        require(!expert.hasProcess() && expert.wanted == null) { "Another specialist is already running." }
        val tree = body.getString("tree")
        val files = folderModels(tree)
        val model = files.find { it.id == body.getString("id") } ?: error("The model file changed. Refresh the AIModels folder.")
        val projector = body.optString("projector").takeIf { it.isNotBlank() }?.let { id ->
            files.find { it.id == id } ?: error("The vision file changed. Refresh the AIModels folder.")
        }
        val available = ActivityManager.MemoryInfo().also { (ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(it) }
        val device = deviceState()
        require(device.optInt("thermalStatus") < 3) { "The phone is too hot to load a specialist." }
        // The model's files plus 768 MB of working room must fit in what Android reports free and in the
        // "Maximum model memory" setting. (The 768 MB used to be taken off twice, so a model needed 1.5 GB spare.)
        val maxBytes = body.getLong("maxBytes")
        val limit = minOf(available.availMem, maxBytes)
        val apiKey = body.getString("apiKey")
        require(apiKey.matches(Regex("[a-f0-9]{64}"))) { "Invalid specialist session key." }
        val handles = mutableListOf<ParcelFileDescriptor>()
        try {
            for (f in listOfNotNull(model, projector)) {
                val fd = ctx.contentResolver.openFileDescriptor(f.uri, "r") ?: error("Couldn't open the model file.")
                handles.add(fd)
                require(fd.statSize > 0) { "The model needs a seekable file on this phone." }
            }
            val need = handles.sumOf { it.statSize } + 768L * 1024 * 1024
            val gb = { b: Long -> String.format(java.util.Locale.ROOT, "%.1f", b / 1e9) }
            require(!available.lowMemory && need <= limit) {
                if (maxBytes < available.availMem) "This model needs about ${gb(need)} GB, more than your Maximum model memory setting (${gb(maxBytes)} GB). Raise it in Settings → AI → Routing and memory settings."
                else "There isn't enough available phone memory for this model: it needs about ${gb(need)} GB and ${gb(available.availMem)} GB is free. Close other apps and try again."
            }
            val args = mutableListOf("-b", body.getInt("batch").coerceIn(16, 256).toString(),
                "-ub", body.getInt("microBatch").coerceIn(16, 128).toString(), "-ngl", "0",
                "--reasoning-budget", "96", "--reasoning-format", "deepseek", "--no-reasoning-preserve")
            if (body.optBoolean("check")) args.add("--check-tensors")
            if (projector != null) args.addAll(listOf("--mmproj", "dandroid-projector.gguf"))
            val socketName = "dandroid-model-${UUID.randomUUID()}"
            val socket = LocalServerSocket(socketName)
            expertSocket = socket
            expert.start("dandroid-model.gguf", body.getInt("contextSize").coerceIn(1024, 8192),
                body.getInt("threads").coerceIn(1, 6), true, model.id, args, mapOf("DANDROID_MODEL_SOCKET" to socketName, "LLAMA_API_KEY" to apiKey))
            require(expert.wanted != null) { expert.lastError ?: "The specialist couldn't start." }
            Thread {
                try {
                    socket.use {
                        val ready = StructPollfd().apply {
                            fd = socket.fileDescriptor
                            events = OsConstants.POLLIN.toShort()
                        }
                        check(Os.poll(arrayOf(ready), 12_000) > 0 && (ready.revents.toInt() and OsConstants.POLLIN) != 0) {
                            "The native runner did not request its model file."
                        }
                        it.accept().use { peer ->
                            require(peer.peerCredentials.uid == android.os.Process.myUid()) { "Unexpected model runner identity." }
                            peer.setFileDescriptorsForSend(handles.map { fd -> fd.fileDescriptor }.toTypedArray())
                            peer.outputStream.write(1)
                        }
                    }
                } catch (e: Exception) {
                    Log.w(TAG, "Specialist file descriptor handoff ended", e)
                } finally {
                    handles.forEach { runCatching { it.close() } }
                }
            }.apply { isDaemon = true; start() }
            return JSONObject().put("ok", true)
        } catch (e: Exception) {
            try { stopExpert() } finally { handles.forEach { runCatching { it.close() } } }
            throw e
        }
    }

    @Synchronized
    fun stopExpert(): JSONObject {
        val socket = expertSocket
        expertSocket = null
        runCatching { socket?.close() }
        expert.stop()
        return JSONObject().put("ok", true)
    }

    private fun defaultThreads() = (Runtime.getRuntime().availableProcessors() - 2).coerceIn(2, 6)

    /**
     * One llama-server: its model, port (base, or the next free one up to base + 20 if another app holds it),
     * restarts after a crash (3 times), and a short log tail. Nothing runs until started.
     */
    private inner class Runner(val slot: String, val basePort: Int) {
        @Volatile var proc: Process? = null
        @Volatile var wanted: String? = null
        @Volatile var lastError: String? = null
        @Volatile var restarts = 0
        @Volatile var ctxSize = 4096
        @Volatile var port = basePort
        @Volatile var startedAt = 0L
        /** Read weights straight from the file instead of a repacked copy in memory (desktop test: 3 GB → 0.2 GB working memory, about 5% slower). */
        @Volatile var noRepack = false
        val logTail = ArrayDeque<String>()

        @Synchronized
        fun start(modelPath: String, context: Int, threads: Int, lowMemory: Boolean,
                  alias: String = File(modelPath).name.removeSuffix(".gguf"), extra: List<String> = emptyList(), environment: Map<String, String> = emptyMap()) {
            ctxSize = context.coerceIn(512, 32768)
            noRepack = lowMemory
            wanted = alias
            restarts = 0
            lastError = null
            stopProcess()
            launch(modelPath, threads, alias, extra, environment)
        }

        @Synchronized
        fun stop() {
            wanted = null
            stopProcess()
        }

        private fun stopProcess() {
            val p = proc
            if (p != null) {
                // Keep the handle until the process has actually exited.
                p.destroy()
                if (!p.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)) {
                    p.destroyForcibly()
                    check(p.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)) { "The model runner did not stop." }
                }
                proc = null
            }
        }

        fun hasProcess() = proc?.isAlive == true

        private fun ports() = basePort..basePort + 20

        /**
         * A runner of this slot left over from before (the engine restarted or the app updated while a model was on)
         * keeps holding a port. Stop those: only this app's libllamaserver.so processes started on this slot's ports,
         * so the other slot's runner is never touched.
         */
        private fun clearLeftovers() {
            if (ports().none { portInUse(it) }) return
            val me = android.os.Process.myPid()
            var stopped = 0
            File("/proc").listFiles()?.forEach { d ->
                val pid = d.name.toIntOrNull() ?: return@forEach
                if (pid == me) return@forEach
                val args = try { File(d, "cmdline").readText().split('\u0000') } catch (e: Exception) { return@forEach }
                if (args.none { it.endsWith("libllamaserver.so") }) return@forEach
                val at = args.indexOf("--port").takeIf { it >= 0 }?.let { args.getOrNull(it + 1)?.toIntOrNull() } ?: return@forEach
                if (at in ports()) {
                    Log.w(TAG, "stopping leftover $slot runner $pid")
                    stopped++
                    try { android.os.Process.killProcess(pid) } catch (e: Exception) { Log.w(TAG, "couldn't stop $pid", e) }
                }
            }
            if (stopped == 0) return
            for (i in 0 until 25) { if (!portInUse(basePort)) return; Thread.sleep(200) }
        }

        private fun freePort(): Int? = ports().firstOrNull { !portInUse(it) && canBind(it) }

        fun launch(modelPath: String, threadsAsked: Int, alias: String, extra: List<String>, environment: Map<String, String>) {
            val bin = File(ctx.applicationInfo.nativeLibraryDir, "libllamaserver.so")
            if (!bin.exists()) { lastError = "This app version has no built-in model runner."; wanted = null; return }
            val threads = if (threadsAsked > 0) threadsAsked else defaultThreads()
            clearLeftovers()
            val at = freePort()
            if (at == null) {
                lastError = "Other apps on the phone are using all the model runner's ports (${basePort}–${basePort + 20}). Restart the phone, then try again."
                wanted = null
                return
            }
            if (at != basePort) Log.w(TAG, "port $basePort is used by another app; $slot runner uses $at")
            port = at
            val pb = ProcessBuilder(
                bin.absolutePath,
                "-m", modelPath,
                "--host", "127.0.0.1",
                "--port", at.toString(),
                "-c", ctxSize.toString(),
                "-t", threads.toString(),
                "--alias", alias,
                "--jinja",
                "--no-webui",
                // One request at a time, and a bounded prompt cache: llama.cpp's default (4 slots, an 8 GB prompt
                // cache) grew to 13 GB in a desktop test with a Qwen3.5 model (about 156 MB per cached prompt).
                "-np", "1",
                "--cache-ram", if (slot == "chat") "1024" else "0",
                *extra.toTypedArray(),
                *(if (noRepack) arrayOf("--no-repack") else emptyArray()),
            ).redirectErrorStream(true)
            pb.environment()["HOME"] = dir.absolutePath
            pb.environment()["TMPDIR"] = ctx.cacheDir.absolutePath
            pb.environment().putAll(environment)
            val p = pb.start()
            proc = p
            startedAt = System.currentTimeMillis()
            Thread {
              // Never let this watcher crash the app: an uncaught exception here closes all of DanDroid.
              try {
                try {
                    p.inputStream.bufferedReader().forEachLine { line ->
                        if (slot != "expert") Log.i(TAG, "[$slot] $line")
                        synchronized(logTail) { logTail.addLast(line.take(300)); while (logTail.size > 40) logTail.removeFirst() }
                    }
                } catch (e: java.io.IOException) {
                    // Stopping the runner closes its output while this thread is reading it
                    // ("read interrupted by close() on another thread"). That's expected.
                }
                val code = p.waitFor()
                Log.w(TAG, "$slot llama-server exited with $code")
                if (proc === p) {
                    lastError = "The model runner stopped (code $code)." +
                        if (slot == "expert") "" else " " + synchronized(logTail) { logTail.takeLast(3).joinToString(" | ") }
                    // Restart a few times while it's switched on (e.g. after the system killed it), then give up.
                    if (slot != "expert" && wanted == alias && restarts < 3) {
                        restarts++
                        Thread.sleep(3000)
                        synchronized(this) { if (wanted == alias && proc === p) launch(modelPath, threadsAsked, alias, extra, environment) }
                    } else if (proc === p) proc = null
                }
              } catch (e: Exception) {
                Log.w(TAG, "$slot runner watcher ended", e)
              }
            }.apply { isDaemon = true }.start()
        }

        private fun rssBytes(): Long? {
            return File("/proc").listFiles()?.firstNotNullOfOrNull { d ->
                if (d.name.toIntOrNull() == null) return@firstNotNullOfOrNull null
                runCatching {
                    val args = File(d, "cmdline").readText().split('\u0000')
                    if (args.firstOrNull()?.endsWith("/libllamaserver.so") != true ||
                        args.getOrNull(args.indexOf("--port").takeIf { it >= 0 }?.plus(1) ?: -1) != port.toString()) return@runCatching null
                    File(d, "status").useLines { lines ->
                        lines.firstOrNull { it.startsWith("VmRSS:") }?.trim()?.split(Regex("\\s+"))?.getOrNull(1)?.toLongOrNull()?.times(1024)
                    }
                }.getOrNull()
            }
        }

        /** True once llama-server answers its health check (the model is loaded). */
        private fun healthy(): Boolean = try {
            val c = URL("http://127.0.0.1:$port/health").openConnection() as HttpURLConnection
            c.connectTimeout = 800; c.readTimeout = 800
            val ok = c.responseCode == 200
            c.disconnect()
            ok
        } catch (e: Exception) { false }

        fun status(): JSONObject {
            val running = proc?.isAlive == true
            val state = when {
                wanted == null -> "off"
                running && healthy() -> "ready"
                running -> "loading"
                else -> "stopped"
            }
            return JSONObject()
                .put("state", state)
                .put("model", wanted ?: JSONObject.NULL)
                .put("port", port)
                .put("contextSize", ctxSize)
                .put("error", lastError ?: JSONObject.NULL)
                .put("startedAt", if (running) startedAt else 0)
                .put("lowMemory", noRepack)
                .put("rssBytes", if (slot == "expert" && running) rssBytes() ?: JSONObject.NULL else JSONObject.NULL)
        }
    }

    /** Phone state that decides whether background AI work should wait: battery, charging, temperature (Android 10+). */
    private fun deviceState(): JSONObject {
        val o = JSONObject()
        try {
            val bm = ctx.getSystemService(Context.BATTERY_SERVICE) as android.os.BatteryManager
            o.put("batteryPct", bm.getIntProperty(android.os.BatteryManager.BATTERY_PROPERTY_CAPACITY))
            o.put("charging", bm.isCharging)
            val charge = bm.getIntProperty(android.os.BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER)
            if (charge > 0) o.put("chargeMicroAh", charge)
        } catch (e: Exception) { }
        try {
            val pm = ctx.getSystemService(Context.POWER_SERVICE) as android.os.PowerManager
            if (android.os.Build.VERSION.SDK_INT >= 29) o.put("thermalStatus", pm.currentThermalStatus) // 0 none … 6 shutdown
            o.put("powerSave", pm.isPowerSaveMode)
        } catch (e: Exception) { }
        return o
    }

    fun status(): JSONObject {
        val mem = ActivityManager.MemoryInfo().also { (ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(it) }
        val models = JSONArray()
        dir.listFiles()?.filter { it.name.endsWith(".gguf") }?.sortedBy { it.name }?.forEach { models.put(JSONObject().put("name", it.name).put("size", it.length())) }
        val c = chat.status()
        // The chat runner's fields stay at the top level (older engines read them there).
        val out = JSONObject()
            .put("available", File(ctx.applicationInfo.nativeLibraryDir, "libllamaserver.so").exists())
            .put("models", models)
            .put("ramTotal", mem.totalMem)
            .put("ramFree", mem.availMem)
            .put("lowMemory", mem.lowMemory)
            .put("storageFree", dir.usableSpace)
            .put("download", dlName?.let { JSONObject().put("name", it).put("done", dlDone).put("total", dlTotal) } ?: JSONObject.NULL)
            .put("downloadError", dlError ?: JSONObject.NULL)
            .put("decision", decision.status())
            .put("expert", expert.status())
            .put("device", deviceState())
            .put("slots", true)
        for (k in c.keys()) out.put(k, c.get(k))
        return out
    }

    // ---------------- The AIModels folder (one folder, granted once through Android's folder picker) ----------------

    /**
     * The .gguf files in the folder the person granted (a tree link from ACTION_OPEN_DOCUMENT_TREE, kept by the engine;
     * the app holds a lasting read grant for it), with name, size and a link to import, or why it can't be read.
     */
    fun folderList(tree: String?): JSONObject {
        if (tree.isNullOrBlank()) return JSONObject().put("granted", false).put("files", JSONArray())
        require(tree.startsWith("content://")) { "Choose the folder with the phone's folder picker." }
        val out = JSONArray()
        try {
            val t = android.net.Uri.parse(tree)
            val children = android.provider.DocumentsContract.buildChildDocumentsUriUsingTree(t, android.provider.DocumentsContract.getTreeDocumentId(t))
            ctx.contentResolver.query(children, arrayOf(
                android.provider.DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                android.provider.DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                android.provider.DocumentsContract.Document.COLUMN_SIZE,
            ), null, null, null)?.use { c ->
                while (c.moveToNext()) {
                    val name = c.getString(1) ?: continue
                    if (!name.endsWith(".gguf", ignoreCase = true)) continue
                    val doc = android.provider.DocumentsContract.buildDocumentUriUsingTree(t, c.getString(0))
                    out.put(JSONObject().put("name", name).put("size", if (c.isNull(2)) -1 else c.getLong(2)).put("uri", doc.toString()))
                }
            }
        } catch (e: Exception) {
            return JSONObject().put("granted", true).put("files", out).put("error", "Couldn't read the folder: ${e.message}. Choose it again.")
        }
        val label = android.net.Uri.decode(tree.substringAfterLast("/")).substringAfter(":", "")
        return JSONObject().put("granted", true).put("folder", label).put("files", out)
    }
}
