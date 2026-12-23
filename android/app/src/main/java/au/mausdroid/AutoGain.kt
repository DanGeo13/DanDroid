package au.mausdroid

import kotlin.math.abs
import kotlin.math.max

/**
 * Turns a quiet microphone up. Some phones hand over speech so softly that the voice detector takes it for silence,
 * and a call would sit there deaf. The boost follows the loudest recent sound (falling back slowly, over a few
 * seconds) and never exceeds [most], so an empty room isn't turned into a voice.
 */
class AutoGain(private val target: Float = 0.3f, private val most: Float = 40f) {
    private var peak = 0f

    /** A louder copy for the voice detector; loud sound is left as it is. */
    fun boost(x: FloatArray): FloatArray {
        var p = 0f
        for (v in x) p = max(p, abs(v))
        peak = max(p, peak * 0.995f)
        val g = (target / max(peak, 1e-5f)).coerceIn(1f, most)
        return if (g == 1f) x else FloatArray(x.size) { (x[it] * g).coerceIn(-1f, 1f) }
    }

    companion object {
        /** One steady boost for a whole recording, so its own ups and downs are kept. */
        fun level(x: FloatArray, target: Float = 0.6f, most: Float = 60f): FloatArray {
            var p = 0f
            for (v in x) p = max(p, abs(v))
            val g = (target / max(p, 1e-5f)).coerceIn(1f, most)
            return if (g == 1f) x else FloatArray(x.size) { x[it] * g }
        }
    }
}
