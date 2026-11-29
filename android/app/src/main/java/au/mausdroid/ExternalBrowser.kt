package au.mausdroid

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri

/** External websites use Chrome's own passwords and cookies. */
object ExternalBrowser {
    fun open(ctx: Context, uri: Uri) {
        val intent = Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (uri.scheme != "https" && uri.scheme != "http") {
            ctx.startActivity(intent)
            return
        }
        try {
            ctx.startActivity(Intent(intent).setPackage("com.android.chrome"))
        } catch (_: ActivityNotFoundException) {
            ctx.startActivity(intent)
        }
    }
}
