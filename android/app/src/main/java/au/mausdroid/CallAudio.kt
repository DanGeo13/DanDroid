package au.mausdroid

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import org.json.JSONObject

/**
 * Where a call's voice comes out. Phone-call sound goes to the earpiece unless told otherwise, and Android quietly drops
 * that choice (for example a few seconds after the phone-call microphone closes). Then a call talks to nobody. So the
 * loudspeaker, or plugged-in earphones, is asked for again whenever it's lost, and what really happened is kept to show.
 */
object CallAudio {
    private val WIRED = setOf(AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_USB_HEADSET)
    /** Phone-call sound won't leave the earpiece on this phone: play it like music instead. */
    @Volatile var plainSound = false
        private set
    @Volatile private var through = ""
    private var wrong = 0
    /** Volumes turned up for the call: stream to (before, set to). */
    private val raised = mutableMapOf<Int, Pair<Int, Int>>()

    private fun audio(ctx: Context) = ctx.getSystemService(AudioManager::class.java)

    @Synchronized
    fun begin(ctx: Context) {
        plainSound = false; wrong = 0; through = ""
        route(ctx)
        loudEnough(ctx, AudioManager.STREAM_VOICE_CALL)
    }

    @Synchronized
    fun end(ctx: Context) {
        val am = audio(ctx)
        for ((stream, v) in raised) runCatching { if (am.getStreamVolume(stream) == v.second) am.setStreamVolume(stream, v.first, 0) }
        raised.clear()
        runCatching {
            if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice()
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = false
            am.mode = AudioManager.MODE_NORMAL
        }
        plainSound = false
    }

    /** Asks for the loudspeaker (or earphones that are plugged in). */
    private fun route(ctx: Context) {
        val am = audio(ctx)
        runCatching { if (am.mode != AudioManager.MODE_IN_COMMUNICATION) am.mode = AudioManager.MODE_IN_COMMUNICATION }
        val wired = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type in WIRED }
        val ok = Build.VERSION.SDK_INT >= 31 && runCatching {
            val all = am.availableCommunicationDevices
            val d = all.firstOrNull { it.type in WIRED } ?: all.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
            d != null && am.setCommunicationDevice(d)
        }.getOrDefault(false)
        @Suppress("DEPRECATION")
        if (!ok) runCatching { am.isSpeakerphoneOn = !wired }
    }

    /** The device a call's sound should use, asked for on the sound itself too. */
    fun wanted(ctx: Context): AudioDeviceInfo? {
        val all = audio(ctx).getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        return all.firstOrNull { it.type in WIRED } ?: all.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
    }

    /** While the voice plays: is it coming out where you can hear it? Puts it right if not. */
    @Synchronized
    fun check(ctx: Context, track: AudioTrack) {
        val am = audio(ctx)
        val type = track.routedDevice?.type ?: return
        val now = name(type)
        if (now != through) { Diag.log(ctx, "call voice through the $now (mode ${am.mode})"); through = now }
        if (type != AudioDeviceInfo.TYPE_BUILTIN_EARPIECE) { wrong = 0; return }
        route(ctx)
        if (++wrong >= 2 && !plainSound) {
            Diag.log(ctx, "call voice stuck on the earpiece; playing it like music")
            plainSound = true
            loudEnough(ctx, AudioManager.STREAM_MUSIC)
        }
    }

    /** At least 70% for the length of the call. Turn it down during the call and that's respected. */
    private fun loudEnough(ctx: Context, stream: Int) {
        val am = audio(ctx)
        runCatching {
            val was = am.getStreamVolume(stream)
            val want = Math.ceil(am.getStreamMaxVolume(stream) * 0.7).toInt()
            if (was < want && stream !in raised) { am.setStreamVolume(stream, want, 0); raised[stream] = was to am.getStreamVolume(stream) }
        }
    }

    private fun name(type: Int) = when (type) {
        AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "loudspeaker"
        AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> "earpiece"
        in WIRED -> "earphones"
        else -> "device type $type"
    }

    fun state(ctx: Context): JSONObject {
        val am = audio(ctx)
        val s = if (plainSound) AudioManager.STREAM_MUSIC else AudioManager.STREAM_VOICE_CALL
        return JSONObject().put("through", through).put("volume", am.getStreamVolume(s) * 100 / maxOf(1, am.getStreamMaxVolume(s)))
    }
}
