package au.mausdroid

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import java.nio.ByteBuffer
import java.nio.ByteOrder

/** Captures first, then feeds the complete recording to the phone's offline recognizer. */
class InstructionDictation(
    private val context: Context,
    private val report: (id: String, state: String, value: String?) -> Unit,
) {
    companion object {
        private const val SAMPLE_RATE = 16_000
        private const val MAX_SECONDS = 120
        private const val TRANSCRIBE_TIMEOUT_MS = 45_000L

        fun available(context: Context): Boolean = Build.VERSION.SDK_INT >= 33 &&
            runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }.getOrDefault(false)
    }

    private class Capture(val id: String, val microphone: AudioRecord) {
        @Volatile var finished = false
        var cancelled = false
    }

    private class Transcription(
        val id: String,
        val recognizer: SpeechRecognizer,
        val audio: ParcelFileDescriptor,
    ) {
        val segments = mutableListOf<String>()
    }

    // The WebView calls into these methods on the activity's main thread.
    private val main = Handler(Looper.getMainLooper())
    private var capture: Capture? = null
    private var transcription: Transcription? = null
    private var timeout: Runnable? = null

    @SuppressLint("MissingPermission") // MainActivity checks RECORD_AUDIO before calling.
    fun start(id: String) {
        if (capture != null || transcription != null) {
            report(id, "error", "A recording is already open.")
            return
        }
        val minimum = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val microphone = runCatching {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(minimum, 4096),
            )
        }.getOrNull()
        if (microphone == null || microphone.state != AudioRecord.STATE_INITIALIZED) {
            microphone?.release()
            report(id, "error", "Couldn’t open the microphone. Close other recording apps and try again.")
            return
        }
        if (!runCatching { microphone.startRecording(); microphone.recordingState == AudioRecord.RECORDSTATE_RECORDING }.getOrDefault(false)) {
            microphone.release()
            report(id, "error", "The microphone couldn’t start. Check its permission and try again.")
            return
        }
        val current = Capture(id, microphone)
        capture = current
        Thread({ read(current) }, "instruction-mic").apply { isDaemon = true; start() }
        report(id, "recording", null)
    }

    private fun read(current: Capture) {
        val samples = ShortArray(SAMPLE_RATE * MAX_SECONDS)
        var count = 0
        val readFailed = runCatching {
            while (!current.finished && count < samples.size) {
                val size = minOf(1024, samples.size - count)
                val read = current.microphone.read(samples, count, size, AudioRecord.READ_BLOCKING)
                if (read <= 0) return@runCatching !current.finished
                count += read
            }
            false
        }.getOrDefault(!current.finished)
        runCatching { current.microphone.stop() }
        current.microphone.release()
        main.post {
            if (capture !== current) return@post
            capture = null
            if (current.cancelled) return@post
            if (readFailed) report(current.id, "error", "The microphone stopped. Please try again.")
            else if (count == 0) report(current.id, "error", "No speech was recorded. Please try again.")
            else transcribe(current.id, samples, count)
        }
    }

    fun finish(id: String) {
        val current = capture?.takeIf { it.id == id } ?: return
        current.finished = true
        runCatching { current.microphone.stop() }
        report(id, "processing", null)
    }

    fun cancel(id: String? = null) {
        val recording = capture?.takeIf { id == null || it.id == id }
        if (recording != null && !recording.cancelled) {
            recording.cancelled = true
            recording.finished = true
            runCatching { recording.microphone.stop() }
            report(recording.id, "cancelled", null)
        }
        transcription?.takeIf { id == null || it.id == id }?.let { complete(it, "cancelled", null) }
    }

    private fun transcribe(id: String, samples: ShortArray, count: Int) {
        report(id, "processing", null)
        val recognizer = runCatching { SpeechRecognizer.createOnDeviceSpeechRecognizer(context) }.getOrElse {
            report(id, "error", "On-device speech recognition couldn’t start. Try again or type your instructions.")
            return
        }
        val (input, output) = runCatching { ParcelFileDescriptor.createPipe() }.getOrElse {
            recognizer.destroy()
            report(id, "error", "Couldn’t open the recording for transcription.")
            return
        }
        val current = Transcription(id, recognizer, input)
        transcription = current
        recognizer.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onEvent(eventType: Int, params: Bundle?) {}
            override fun onPartialResults(partialResults: Bundle?) {}
            override fun onSegmentResults(segmentResults: Bundle) {
                words(segmentResults)?.let { current.segments.add(it) }
            }
            override fun onEndOfSegmentedSession() = completeText(current, null)
            override fun onResults(results: Bundle?) = completeText(current, words(results))
            override fun onError(error: Int) {
                if (current.segments.isNotEmpty() && (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT)) {
                    completeText(current, null)
                    return
                }
                // The speech service may not take the hints: the next try goes without them.
                if (error == SpeechRecognizer.ERROR_CLIENT) SpeechHints.refuse(ON_DEVICE)
                val message = when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                        "No speech was recognised. Please try again."
                    SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE, SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED ->
                        "Offline recognition isn’t ready for your language. Install it in your phone’s speech settings or type your instructions."
                    else -> "Couldn’t transcribe the recording. Try again or type your instructions."
                }
                complete(current, "error", message)
            }
        })
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, SpeechHints.language())
            .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, input)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_CHANNEL_COUNT, 1)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_ENCODING, AudioFormat.ENCODING_PCM_16BIT)
            .putExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE_SAMPLING_RATE, SAMPLE_RATE)
            .putExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION, RecognizerIntent.EXTRA_AUDIO_SOURCE)
        SpeechHints.add(intent, plain = !SpeechHints.allowed(ON_DEVICE))
        val started = runCatching { recognizer.startListening(intent) }
        if (started.isFailure) {
            runCatching { output.close() }
            complete(current, "error", "On-device speech recognition couldn’t start.")
            return
        }
        timeout = Runnable { complete(current, "error", "Transcribing took too long. Try again or type your instructions.") }
            .also { main.postDelayed(it, TRANSCRIBE_TIMEOUT_MS) }
        Thread({
            runCatching {
                ParcelFileDescriptor.AutoCloseOutputStream(output).use { stream ->
                    val buffer = ByteBuffer.allocate(4096).order(ByteOrder.LITTLE_ENDIAN)
                    var offset = 0
                    while (offset < count) {
                        buffer.clear()
                        val end = minOf(count, offset + buffer.capacity() / 2)
                        while (offset < end) buffer.putShort(samples[offset++])
                        stream.write(buffer.array(), 0, buffer.position())
                    }
                }
            }
        }, "instruction-transcription").apply { isDaemon = true; start() }
    }

    private fun words(result: Bundle?) =
        result?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()?.takeIf { it.isNotEmpty() }

    private fun completeText(current: Transcription, fallback: String?) {
        val text = current.segments.joinToString(" ").ifBlank { fallback.orEmpty() }
        if (text.isBlank()) complete(current, "error", "No speech was recognised. Please try again.")
        else complete(current, "done", text)
    }

    private fun complete(current: Transcription, state: String, value: String?) {
        if (transcription !== current) return
        transcription = null
        timeout?.let { main.removeCallbacks(it) }
        timeout = null
        runCatching { current.recognizer.destroy() }
        runCatching { current.audio.close() }
        report(current.id, state, value)
    }
}
