package app.luma.desktop

import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    val content = findViewById<View>(android.R.id.content)
    setBars(dark = true, immersive = false)
    // Apply each inset once around the WebView, including landscape cutouts.
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val safe = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(safe.left, safe.top, safe.right, safe.bottom)
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(content)
  }

  private fun setBars(dark: Boolean, immersive: Boolean) {
    val content = findViewById<View>(android.R.id.content)
    content.setBackgroundColor(when {
      immersive -> Color.BLACK
      dark -> Color.rgb(18, 18, 22)
      else -> Color.rgb(250, 250, 251)
    })
    val controller = WindowCompat.getInsetsController(window, content)
    controller.isAppearanceLightStatusBars = !dark && !immersive
    controller.isAppearanceLightNavigationBars = !dark && !immersive
    controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    val bars = WindowInsetsCompat.Type.systemBars()
    if (immersive) controller.hide(bars) else controller.show(bars)
    ViewCompat.requestApplyInsets(content)
  }

  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return

    val exitPlayer = object : OnBackPressedCallback(false) {
      override fun handleOnBackPressed() {
        webView.evaluateJavascript(
          """(() => {
            if (document.querySelector('[role="dialog"],[role="alertdialog"],[role="menu"]')) {
              document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}));
            } else {
              window.dispatchEvent(new Event('luma-exit-immersive'));
            }
          })()""".trimIndent(), null
        )
      }
    }
    onBackPressedDispatcher.addCallback(this, exitPlayer)
    // This narrow host bridge has no navigation, file access or command execution.
    WebViewCompat.addWebMessageListener(
      webView, "lumaBars", setOf("https://tauri.localhost", "http://tauri.localhost")
    ) { _, message, _, mainFrame, _ ->
      if (!mainFrame) return@addWebMessageListener
      val mode = try { message.data } catch (_: IllegalStateException) { null }
      if (mode !in setOf("dark-app", "light-app", "dark-player", "light-player")) {
        return@addWebMessageListener
      }
      val immersive = mode!!.endsWith("-player")
      exitPlayer.isEnabled = immersive
      setBars(mode.startsWith("dark-"), immersive)
    }
  }
}
