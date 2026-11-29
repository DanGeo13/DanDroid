package au.mausdroid

import android.annotation.SuppressLint
import android.app.Activity
import android.os.Bundle
import android.net.Uri
import android.widget.Toast
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Where YOU sign in to a website a bot needs (school intranet, Drive, etc.).
 * It runs in the engine's process, so the background browser shares the
 * login afterwards. The bot never sees your password.
 */
class LoginActivity : Activity() {
    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val url = intent.getStringExtra("url") ?: return finish()
        val bot = intent.getStringExtra("bot").orEmpty()
        val reason = intent.getStringExtra("reason").orEmpty()
        val web = WebView(this)
        web.settings.javaScriptEnabled = true
        web.settings.domStorageEnabled = true
        web.webViewClient = WebViewClient()
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true)
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(24, 48, 24, 16)
            addView(TextView(context).apply {
                text = "Sign in for ${bot.ifBlank { "your bot" }}${if (reason.isNotBlank()) " — $reason" else ""}"
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            })
            addView(Button(context).apply {
                text = "Done"
                setOnClickListener {
                    CookieManager.getInstance().flush()
                    finish()
                }
            })
        }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(bar)
            addView(web, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        })
        val chrome = Button(this).apply {
            text = "Open in Chrome (saved passwords)"
            setOnClickListener {
                try { ExternalBrowser.open(this@LoginActivity, Uri.parse(url)) }
                catch (_: Exception) { Toast.makeText(this@LoginActivity, "Couldn’t open a browser. Sign in below.", Toast.LENGTH_LONG).show() }
            }
        }
        (web.parent as LinearLayout).addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(chrome)
            addView(TextView(context).apply {
                text = "Chrome sign-ins stay in Chrome. To connect this site to your bot, sign in below."
                setPadding(24, 8, 24, 16)
            })
        }, 1)
        web.loadUrl(url)
        this.web = web
    }

    private var web: WebView? = null

    /** Back steps back through the website's pages first, then closes the sign-in screen. */
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        val w = web
        if (w != null && w.canGoBack()) w.goBack() else {
            CookieManager.getInstance().flush()
            @Suppress("DEPRECATION") super.onBackPressed()
        }
    }

    override fun onPause() {
        CookieManager.getInstance().flush()
        super.onPause()
    }
}
