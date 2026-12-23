package au.mausdroid

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.sin

class AutoGainTest {
    private fun tone(level: Float, n: Int = 512) = FloatArray(n) { (level * sin(2 * PI * it / 40)).toFloat() }

    @Test fun quietSpeechIsTurnedUpAndLoudIsLeftAlone() {
        assertEquals(0.3f, AutoGain().boost(tone(0.01f)).maxOrNull()!!, 0.01f)
        val loud = tone(0.5f)
        assertTrue(AutoGain().boost(loud) === loud)
    }

    @Test fun nearSilenceStaysSmall() = assertTrue(AutoGain().boost(tone(0.0005f)).maxOrNull()!! < 0.03f)

    @Test fun oneBoostForAWholeRecording() {
        val x = AutoGain.level(tone(0.02f) + tone(0.01f))
        assertEquals(0.6f, x.take(512).maxOrNull()!!, 0.01f)
        assertEquals(0.3f, x.drop(512).maxOrNull()!!, 0.01f)
    }
}
