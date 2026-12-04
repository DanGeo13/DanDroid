package au.mausdroid

import android.app.ActivityManager
import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL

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
    @Volatile private var proc: Process? = null
    @Volatile private var wanted: String? = null
    @Volatile private var lastError: String? = null
    @Volatile private var restarts = 0
    @Volatile private var ctxSize = 4096
    private val logTail = ArrayDeque<String>()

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
        if (wanted == name) stop()
        file(name).delete()
        File(file(name).path + ".part").delete()
        return JSONObject().put("ok", true)
    }

    @Synchronized
    fun start(name: String, context: Int, threads: Int): JSONObject {
        val f = file(name)
        require(f.isFile) { "Download $name first." }
        ctxSize = context.coerceIn(512, 32768)
        wanted = name
        restarts = 0
        lastError = null
        stopProcess()
        launch(f, threads)
        return JSONObject().put("ok", true)
    }

    @Synchronized
    fun stop(): JSONObject {
        wanted = null
        stopProcess()
        return JSONObject().put("ok", true)
    }

    private fun stopProcess() {
        val p = proc
        proc = null
        if (p != null) {
            // Ask it to stop, then make sure it has really gone, so the port is free for the next start.
            p.destroy()
            if (!p.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)) {
                p.destroyForcibly()
                p.waitFor(3, java.util.concurrent.TimeUnit.SECONDS)
            }
        }
    }

    /** The port the runner is using: 8740 normally, or a nearby free one if another app holds 8740. */
    @Volatile private var port = MausApp.LOCAL_MODEL_PORT

    /** True if something is already listening on that port. */
    private fun portInUse(at: Int = MausApp.LOCAL_MODEL_PORT): Boolean = try {
        java.net.Socket().use { it.connect(java.net.InetSocketAddress("127.0.0.1", at), 300) }
        true
    } catch (e: Exception) { false }

    /** True if this app can listen on the port (nothing else has it). */
    private fun canBind(at: Int): Boolean = try {
        java.net.ServerSocket().use { it.reuseAddress = true; it.bind(java.net.InetSocketAddress("127.0.0.1", at)) }
        true
    } catch (e: Exception) { false }

    /** 8740 if it's free, else the first free port from 8741 to 8760 (another app on the phone may use 8740). */
    private fun freePort(): Int? = (MausApp.LOCAL_MODEL_PORT..MausApp.LOCAL_MODEL_PORT + 20).firstOrNull { !portInUse(it) && canBind(it) }

    /**
     * A runner left over from before (e.g. the engine restarted or the app updated while a model
     * was on) keeps holding the port, and a new one then can't start. Find our own leftover
     * runners and stop them. Only touches processes of this app running libllamaserver.so.
     */
    private fun clearLeftoverRunners() {
        if (!portInUse()) return
        val me = android.os.Process.myPid()
        var stopped = 0
        File("/proc").listFiles()?.forEach { d ->
            val pid = d.name.toIntOrNull() ?: return@forEach
            if (pid == me) return@forEach
            val cmd = try { File(d, "cmdline").readText() } catch (e: Exception) { return@forEach }
            if (cmd.contains("libllamaserver.so")) {
                Log.w(TAG, "stopping leftover model runner $pid")
                stopped++
                try { android.os.Process.killProcess(pid) } catch (e: Exception) { Log.w(TAG, "couldn't stop $pid", e) }
            }
        }
        if (stopped == 0) return // not ours: launch() picks another port
        // Give the system a moment to free the port.
        for (i in 0 until 25) { if (!portInUse()) return; Thread.sleep(200) }
        Log.w(TAG, "port ${MausApp.LOCAL_MODEL_PORT} is still busy")
    }

    private fun defaultThreads() = (Runtime.getRuntime().availableProcessors() - 2).coerceIn(2, 6)

    private fun launch(f: File, threadsAsked: Int) {
        val bin = File(ctx.applicationInfo.nativeLibraryDir, "libllamaserver.so")
        if (!bin.exists()) { lastError = "This app version has no built-in model runner."; wanted = null; return }
        val threads = if (threadsAsked > 0) threadsAsked else defaultThreads()
        clearLeftoverRunners()
        val at = freePort()
        if (at == null) {
            lastError = "Other apps on the phone are using all the model runner's ports (${MausApp.LOCAL_MODEL_PORT}–${MausApp.LOCAL_MODEL_PORT + 20}). Restart the phone, then try again."
            wanted = null
            return
        }
        if (at != MausApp.LOCAL_MODEL_PORT) Log.w(TAG, "port ${MausApp.LOCAL_MODEL_PORT} is used by another app; using $at")
        port = at
        val pb = ProcessBuilder(
            bin.absolutePath,
            "-m", f.absolutePath,
            "--host", "127.0.0.1",
            "--port", at.toString(),
            "-c", ctxSize.toString(),
            "-t", threads.toString(),
            "--alias", f.name.removeSuffix(".gguf"),
            "--jinja",
            "--no-webui",
        ).redirectErrorStream(true)
        pb.environment()["HOME"] = dir.absolutePath
        pb.environment()["TMPDIR"] = ctx.cacheDir.absolutePath
        val p = pb.start()
        proc = p
        Thread {
            p.inputStream.bufferedReader().forEachLine { line ->
                Log.i(TAG, line)
                synchronized(logTail) { logTail.addLast(line.take(300)); while (logTail.size > 40) logTail.removeFirst() }
            }
            val code = p.waitFor()
            Log.w(TAG, "llama-server exited with $code")
            if (proc === p) {
                lastError = "The model runner stopped (code $code). " + synchronized(logTail) { logTail.takeLast(3).joinToString(" | ") }
                // Restart a few times while it's switched on (e.g. after the system killed it), then give up.
                if (wanted == f.name && restarts < 3) {
                    restarts++
                    Thread.sleep(3000)
                    synchronized(this) { if (wanted == f.name && proc === p) launch(f, threadsAsked) }
                } else if (proc === p) proc = null
            }
        }.apply { isDaemon = true }.start()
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
        val mem = ActivityManager.MemoryInfo().also { (ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).getMemoryInfo(it) }
        val models = JSONArray()
        dir.listFiles()?.filter { it.name.endsWith(".gguf") }?.sortedBy { it.name }?.forEach { models.put(JSONObject().put("name", it.name).put("size", it.length())) }
        val running = proc?.isAlive == true
        val state = when {
            wanted == null -> "off"
            running && healthy() -> "ready"
            running -> "loading"
            else -> "stopped"
        }
        return JSONObject()
            .put("available", File(ctx.applicationInfo.nativeLibraryDir, "libllamaserver.so").exists())
            .put("state", state)
            .put("model", wanted ?: JSONObject.NULL)
            .put("port", port)
            .put("contextSize", ctxSize)
            .put("error", lastError ?: JSONObject.NULL)
            .put("models", models)
            .put("ramTotal", mem.totalMem)
            .put("ramFree", mem.availMem)
            .put("storageFree", dir.usableSpace)
            .put("download", dlName?.let { JSONObject().put("name", it).put("done", dlDone).put("total", dlTotal) } ?: JSONObject.NULL)
            .put("downloadError", dlError ?: JSONObject.NULL)
    }
}
