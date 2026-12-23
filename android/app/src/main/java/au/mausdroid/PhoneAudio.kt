package au.mausdroid

import android.app.ActivityManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject

/**
 * What spoken updates need to know before saying anything: are earbuds connected, is there a call, is the microphone
 * in use, is DanDroid on the screen. All of it comes from Android without any extra permission.
 */
object PhoneAudio {
    private val WIRED = setOf(AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_USB_HEADSET)
    private const val TYPE_BLE_HEADSET = 26 // AudioDeviceInfo.TYPE_BLE_HEADSET, from Android 12
    private val BLUETOOTH = setOf(AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_HEARING_AID, TYPE_BLE_HEADSET)
    /** Real recordings. The "Hey Google" listener uses its own source, so it doesn't count. */
    private val RECORDING = setOf(
        MediaRecorder.AudioSource.MIC, MediaRecorder.AudioSource.CAMCORDER, MediaRecorder.AudioSource.VOICE_RECOGNITION,
        MediaRecorder.AudioSource.VOICE_COMMUNICATION, MediaRecorder.AudioSource.UNPROCESSED,
    )
    private const val LONGEST_MS = 90_000L

    private val main = Handler(Looper.getMainLooper())
    private var focus: AudioFocusRequest? = null

    private fun audio(ctx: Context) = ctx.getSystemService(AudioManager::class.java)

    fun state(ctx: Context, speaking: Boolean): JSONObject {
        val am = audio(ctx)
        val seen = LinkedHashMap<String, String>()
        for (d in am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)) when (d.type) {
            in WIRED -> seen["Wired earphones"] = "wired"
            in BLUETOOTH -> seen[d.productName?.toString()?.trim().orEmpty().ifEmpty { "Bluetooth earbuds" }] = "bluetooth"
        }
        val devices = JSONArray()
        for ((name, kind) in seen) devices.put(JSONObject().put("name", name).put("kind", kind))
        return JSONObject()
            .put("visible", onScreen(ctx))
            .put("devices", devices)
            // Anything but normal: a call ringing or going on, on the phone or in an app such as WhatsApp.
            .put("inCall", am.mode != AudioManager.MODE_NORMAL)
            .put("recording", am.activeRecordingConfigurations.any { it.clientAudioSource in RECORDING })
            .put("speaking", speaking)
    }

    /** The screens run in the app's main process, the engine in its own, so this asks Android about the main one. */
    private fun onScreen(ctx: Context): Boolean =
        ctx.getSystemService(ActivityManager::class.java).runningAppProcesses.orEmpty().any {
            it.processName == ctx.packageName && it.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
        }

    /** Asks other sound to dip or pause for a moment. False = something (a call) mustn't be interrupted. */
    @Synchronized
    fun take(ctx: Context): Boolean {
        release(ctx)
        val r = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
            )
            .build()
        if (audio(ctx).requestAudioFocus(r) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) return false
        focus = r
        // Given back even if the engine stops half-way, so your music never stays quiet.
        main.postDelayed({ releaseIf(ctx, r) }, LONGEST_MS)
        return true
    }

    @Synchronized
    fun release(ctx: Context) {
        focus?.let { audio(ctx).abandonAudioFocusRequest(it) }
        focus = null
    }

    @Synchronized
    private fun releaseIf(ctx: Context, r: AudioFocusRequest) {
        if (focus === r) release(ctx)
    }
}
