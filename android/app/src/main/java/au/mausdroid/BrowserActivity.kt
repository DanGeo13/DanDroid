package au.mausdroid

import android.app.Activity
import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.net.HttpURLConnection
import java.net.URL

/**
 * "Take control": the bot's own page, full screen, in the person's hands. It is the same page, not a copy, so
 * whatever is filled in is still there. Bots can't read or touch it until it's handed back (BackgroundBrowser.held).
 */
class BrowserActivity : Activity() {
    private var tab = ""
    private var web: WebView? = null
    private lateinit var site: TextView
    private val ui = Handler(Looper.getMainLooper())
    private var shown = ""

    /** The address, always in view, so the person can see which site they're about to type into. */
    private val watchSite = object : Runnable {
        override fun run() {
            val now = web?.url.orEmpty()
            if (now != shown) {
                shown = now
                val u = Uri.parse(now)
                site.text = if (u.scheme == "https") u.host.orEmpty() else "Not secure: ${u.host.orEmpty()}"
                site.setTextColor(if (u.scheme == "https") Color.WHITE else Color.rgb(255, 180, 160))
            }
            ui.postDelayed(this, 300)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        tab = intent.getStringExtra("tab").orEmpty()
        val page = BackgroundBrowser.current?.attach(tab, this) ?: return finish()
        web = page
        val reason = intent.getStringExtra("reason").orEmpty()
        val d = resources.displayMetrics.density
        fun dp(n: Int) = (n * d).toInt()
        site = TextView(this).apply { textSize = 16f; setTextColor(Color.WHITE); maxLines = 1 }
        val words = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(site)
            addView(TextView(context).apply {
                text = reason.ifBlank { "You're in control. DanDroid can't see this page." }
                textSize = 13f
                setTextColor(Color.rgb(200, 200, 205))
                maxLines = 2
            })
        }
        val bar = LinearLayout(this).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(16), dp(8), dp(12), dp(8))
            addView(words, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(Button(context).apply {
                text = "Hand back"
                isAllCaps = false
                setOnClickListener { finish() }
            })
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(20, 20, 24))
            addView(bar)
            addView(page, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        }
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val i = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            v.setPadding(i.left, i.top, i.right, i.bottom)
            WindowInsetsCompat.CONSUMED
        }
        setContentView(root)
        page.requestFocus()
        watchSite.run()
    }

    /** Back steps back through the website's pages first, then hands the page back. */
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        val w = web
        if (w != null && w.canGoBack()) w.goBack() else @Suppress("DEPRECATION") super.onBackPressed()
    }

    override fun onDestroy() {
        ui.removeCallbacksAndMessages(null)
        if (web != null) {
            web = null
            val browser = BackgroundBrowser.current
            browser?.detach(tab, this)
            // Closed by the person. If Android closed it to save memory, the page stays theirs: the card still says so.
            if (isFinishing) {
                browser?.handBack(tab)
                tellEngine(applicationContext, tab)
            }
        }
        super.onDestroy()
    }

    private fun tellEngine(ctx: Context, tab: String) = Thread {
        try {
            val c = URL("http://127.0.0.1:${MausApp.ENGINE_PORT}/api/browser-tab/$tab/back").openConnection() as HttpURLConnection
            c.requestMethod = "POST"
            c.doOutput = true
            c.connectTimeout = 5_000
            c.readTimeout = 10_000
            c.setRequestProperty("content-type", "application/json")
            c.setRequestProperty("authorization", "Bearer ${MausApp.secret(ctx, "ui-token")}")
            c.outputStream.use { it.write("{}".toByteArray()) }
            c.responseCode
        } catch (_: Exception) {
            // The card asks the phone itself when it's next looked at.
        }
    }.start()
}
