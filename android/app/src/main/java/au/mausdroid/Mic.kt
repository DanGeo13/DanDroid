package au.mausdroid

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.os.Build

/**
 * Opening the microphone so that DanDroid is the one that hears you. When two apps record at once, Android gives one of
 * them pure silence without telling it. An app that marks its recording as private wins over one that doesn't, so a
 * recorder or keyboard helper running in the background can't make DanDroid deaf.
 */
object Mic {
    const val BLOCKED = "Your phone is blocking the microphone."
    const val TAKEN = "Another app is using the microphone."
    /** The "Hey Google" kind of listening; it never takes the microphone from anyone. */
    private const val HOTWORD = 1999

    /** 16-bit mono, or null if it can't be opened. */
    @SuppressLint("MissingPermission")
    fun open(source: Int, rate: Int, bytes: Int): AudioRecord? {
        val size = maxOf(AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT), bytes)
        val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_IN_MONO).build()
        fun make(private: Boolean): AudioRecord? = runCatching {
            AudioRecord.Builder().setAudioSource(source).setAudioFormat(format).setBufferSizeInBytes(size)
                .apply { if (private && Build.VERSION.SDK_INT >= 30) setPrivacySensitive(true) }.build()
        }.getOrNull()?.let { if (it.state == AudioRecord.STATE_INITIALIZED) it else { it.release(); null } }
        return make(true) ?: make(false)
    }

    /** Android is handing this recording silence instead of sound. */
    fun silenced(rec: AudioRecord): Boolean =
        Build.VERSION.SDK_INT >= 29 && runCatching { rec.activeRecordingConfiguration?.isClientSilenced == true }.getOrDefault(false)

    /** Recordings going on now, apart from ours ([mine]: its audio session) and "Hey Google". Android doesn't say whose. */
    fun others(ctx: Context, mine: Int?): Int = runCatching {
        ctx.getSystemService(AudioManager::class.java).activeRecordingConfigurations.count { it.clientAudioSource != HOTWORD && it.clientAudioSessionId != mine }
    }.getOrDefault(0)

    /** Why there's no sound, in words for the person. */
    fun why(ctx: Context, mine: Int?) = if (others(ctx, mine) > 0) TAKEN else BLOCKED
}
