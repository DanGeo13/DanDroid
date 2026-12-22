package au.mausdroid

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import org.json.JSONArray
import org.json.JSONObject
import java.util.Collections
import java.util.Locale
import java.util.TimeZone

/** The phone's own on-device recognizer, in the list of services that refused the hints. */
const val ON_DEVICE = "on-device"

/**
 * What every speech request asks for: your kind of English, several guesses, and your own names and words as hints.
 * The words come from Settings → Voice & assistant → Words I use and go only to the phone's speech service.
 */
object SpeechHints {
    @Volatile private var words: List<String> = emptyList()

    /** Speech services that failed with the hints but worked without them: asked plainly from then on. */
    private val refused: MutableSet<String> = Collections.synchronizedSet(mutableSetOf())

    fun setWords(list: JSONArray?) {
        if (list == null) return
        words = (0 until minOf(list.length(), 100)).map { list.optString(it).trim().take(60) }.filter { it.isNotEmpty() }
    }

    /** The phone's language. Plain "English" on a phone kept in Australian time means Australian English. */
    fun language(locale: Locale = Locale.getDefault(), zone: String = TimeZone.getDefault().id): String =
        if (locale.language == "en" && locale.country.isEmpty() && zone.startsWith("Australia/")) "en-AU" else locale.toLanguageTag()

    fun allowed(service: String) = Build.VERSION.SDK_INT >= 33 && service !in refused
    fun refuse(service: String) { refused.add(service) }

    /** Adds several guesses and, unless [plain], your words and tidy punctuation (Android 13 and later). */
    fun add(intent: Intent, plain: Boolean = false): Intent {
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
        if (!plain && Build.VERSION.SDK_INT >= 33) {
            intent.putExtra(RecognizerIntent.EXTRA_ENABLE_FORMATTING, RecognizerIntent.FORMATTING_OPTIMIZE_QUALITY)
            if (words.isNotEmpty()) intent.putStringArrayListExtra(RecognizerIntent.EXTRA_BIASING_STRINGS, ArrayList(words))
        }
        return intent
    }

    /** Everything the phone thinks you may have said, best first, with how sure it is of each (when it says). */
    class Guesses(val texts: List<String>, private val scores: FloatArray?) {
        fun scoresJson(): JSONArray? = scores?.takeIf { it.size >= texts.size && it.all { s -> s.isFinite() } }
            ?.let { s -> JSONArray().apply { s.forEach { put(it.toDouble()) } } }
        fun addTo(json: JSONObject): JSONObject {
            if (texts.isEmpty()) return json
            json.put("guesses", JSONArray(texts))
            scoresJson()?.let { json.put("scores", it) }
            return json
        }
    }

    val none = Guesses(emptyList(), null)
    fun from(results: Bundle?) = Guesses(
        results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty().take(5),
        results?.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES),
    )
    fun from(data: Intent?) = Guesses(
        data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS).orEmpty().take(5),
        data?.getFloatArrayExtra(RecognizerIntent.EXTRA_CONFIDENCE_SCORES),
    )
}
