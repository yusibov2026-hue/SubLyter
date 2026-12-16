package com.fromsub.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.content.ComponentCallbacks2
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Base64
import android.util.Log
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.OptIn
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color as ComposeColor
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.PlayerView
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.sin

@OptIn(UnstableApi::class)
class MainActivity : ComponentActivity() {

    private lateinit var exoPlayerManager: ExoPlayerManager
    private lateinit var secureBridge: SecureWebMessageBridge
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var webViewRef: WebView? = null
    private var pendingExternalJson: String = ""
    private var pendingExternalImageJson: String = ""
    private var pendingExternalLink: String = ""
    private var pendingAudioPermissionRequest: PermissionRequest? = null
    private var pendingNativeMicRequest: Boolean = false
    private val intentIoExecutor = Executors.newSingleThreadExecutor()

    private val micPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val req = pendingAudioPermissionRequest
        pendingAudioPermissionRequest = null
        if (req != null) {
            val allowed = req.resources.filter {
                it == PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID ||
                    (granted && it == PermissionRequest.RESOURCE_AUDIO_CAPTURE)
            }.toTypedArray()
            if (allowed.isNotEmpty()) req.grant(allowed) else req.deny()
        }
        if (pendingNativeMicRequest) {
            pendingNativeMicRequest = false
            val wv = webViewRef
            wv?.post {
                wv.evaluateJavascript(
                    "window.__onNativeMicPermission && window.__onNativeMicPermission($granted);",
                    null
                )
            }
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = filePathCallback
        filePathCallback = null

        if (result.resultCode == Activity.RESULT_OK) {
            val data = result.data
            val uris = mutableListOf<Uri>()
            if (data?.clipData != null) {
                val clip = data.clipData!!
                for (i in 0 until clip.itemCount) {
                    clip.getItemAt(i).uri?.let { uris.add(it) }
                }
            } else if (data?.data != null) {
                uris.add(data.data!!)
            }

            if (uris.isNotEmpty()) {
                val chosenUri = uris.first()
                try {
                    contentResolver.takePersistableUriPermission(
                        chosenUri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION
                    )
                } catch (_: Exception) {
                }

                val mimeType = contentResolver.getType(chosenUri) ?: ""
                val pathStr = chosenUri.toString().lowercase()
                val isSubtitleFile = pathStr.endsWith(".vtt") || pathStr.endsWith(".srt") || pathStr.endsWith(".ass")
                val isImageFile = mimeType.startsWith("image/") ||
                    pathStr.endsWith(".jpg") || pathStr.endsWith(".jpeg") ||
                    pathStr.endsWith(".png") || pathStr.endsWith(".webp")
                if (!isSubtitleFile && !isImageFile && (mimeType.startsWith("video/") || mimeType.startsWith("audio/") || !mimeType.startsWith("text/"))) {
                    exoPlayerManager.storeMediaUri(chosenUri)
                }
                callback?.onReceiveValue(uris.toTypedArray())
            } else {
                callback?.onReceiveValue(null)
            }
        } else {
            callback?.onReceiveValue(null)
        }
    }

    private var immersiveFullscreen = false
    private var currentSurfaceColor: Int = 0xFF161922.toInt()
    private var lastImeInsetDp: Int = -1

    private fun dispatchImeInsets(insets: WindowInsetsCompat) {
        val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
        val navBottom = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
        val density = resources.displayMetrics.density.coerceAtLeast(1f)
        val dp = ((imeBottom - navBottom).coerceAtLeast(0) / density + 0.5f).toInt()
        if (dp == lastImeInsetDp) return
        lastImeInsetDp = dp
        val isOpen = dp > 40
        webViewRef?.evaluateJavascript(
            "document.documentElement.style.setProperty('--ime-inset','${dp}px');" +
                "document.body.classList.toggle('ime-open',$isOpen);" +
                "if(window.__onImeInsetChange)window.__onImeInsetChange(${dp},$isOpen);",
            null
        )
    }

    fun performHaptic(kind: String) {
        runOnUiThread {
            val code = when (kind) {
                "click" -> HapticFeedbackConstants.CONTEXT_CLICK
                "confirm" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS
                "reject" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
                else -> HapticFeedbackConstants.CLOCK_TICK
            }
            window.decorView.performHapticFeedback(code)
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun openInstagramLoginDialog() {
        runOnUiThread {
            val cm = CookieManager.getInstance()
            cm.setAcceptCookie(true)
            var loginWv: WebView?
            var settled = false
            val dialog = Dialog(this, android.R.style.Theme_DeviceDefault_NoActionBar)

            val root = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setBackgroundColor(0xFF11131A.toInt())
            }
            val bar = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setBackgroundColor(0xFF1A1E29.toInt())
                val padH = (16 * resources.displayMetrics.density).toInt()
                val padV = (12 * resources.displayMetrics.density).toInt()
                setPadding(padH, padV, padH, padV)
            }
            val titleView = TextView(this).apply {
                text = "Instagram"
                setTextColor(Color.WHITE)
                textSize = 16f
                layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
            }
            val closeBtn = TextView(this).apply {
                text = "✕"
                setTextColor(Color.WHITE)
                textSize = 18f
                val pad = (8 * resources.displayMetrics.density).toInt()
                setPadding(pad, pad / 2, pad, pad / 2)
                setOnClickListener { dialog.dismiss() }
            }
            bar.addView(titleView)
            bar.addView(closeBtn)

            val wv = WebView(this).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f)
                settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    databaseEnabled = true
                }
                cm.setAcceptThirdPartyCookies(this, true)
                webViewClient = object : WebViewClient() {
                    private fun checkLoggedIn(currentUrl: String?) {
                        if (settled) return
                        val cookies = cm.getCookie("https://www.instagram.com") ?: ""
                        val onLogin = currentUrl?.contains("/accounts/login", ignoreCase = true) == true
                        if (cookies.contains("sessionid=") && !onLogin) {
                            settled = true
                            cm.flush()
                            runOnUiThread {
                                dialog.dismiss()
                                webViewRef?.evaluateJavascript(
                                    "window.__onInstagramLoginSuccess && window.__onInstagramLoginSuccess();",
                                    null
                                )
                            }
                        }
                    }

                    override fun onPageFinished(view: WebView?, url: String?) {
                        super.onPageFinished(view, url)
                        checkLoggedIn(url)
                    }
                }
            }
            loginWv = wv
            root.addView(bar)
            root.addView(wv)
            dialog.setContentView(root)
            dialog.setOnDismissListener {
                runCatching {
                    loginWv?.stopLoading()
                    loginWv?.destroy()
                }
                loginWv = null
            }
            dialog.show()
            wv.loadUrl("https://www.instagram.com/accounts/login/")
        }
    }

    fun applyImmersiveMode(fullscreen: Boolean) {
        runOnUiThread {
            immersiveFullscreen = fullscreen
            applyImmersiveNow()
        }
    }

    fun applyStatusBarColor(color: Int) {
        runOnUiThread {
            currentSurfaceColor = color
            if (!immersiveFullscreen) {
                window.statusBarColor = Color.TRANSPARENT
                window.navigationBarColor = Color.TRANSPARENT
                applyBarIconAppearance(color)
            }
        }
    }

    fun statusBarInsetPx(): Int = systemBarHeightPx("status_bar_height")

    fun navigationBarInsetPx(): Int = systemBarHeightPx("navigation_bar_height")

    private fun systemBarHeightPx(name: String): Int {
        val resId = resources.getIdentifier(name, "dimen", "android")
        if (resId <= 0) return 0
        val rawPx = resources.getDimensionPixelSize(resId)
        val density = resources.displayMetrics.density.coerceAtLeast(1f)
        return (rawPx / density + 0.5f).toInt()
    }

    @Suppress("DEPRECATION")
    private fun applyBarIconAppearance(color: Int) {
        val luma = (0.299 * Color.red(color) + 0.587 * Color.green(color) + 0.114 * Color.blue(color)) / 255.0
        val isLightBg = luma > 0.6
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val appearance = if (isLightBg) {
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                    WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            } else {
                0
            }
            window.insetsController?.setSystemBarsAppearance(
                appearance,
                WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                    WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            )
        } else {
            var flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            if (isLightBg) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    flags = flags or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    flags = flags or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
                }
            }
            window.decorView.systemUiVisibility = flags
        }
    }

    private fun applyCutoutMode(fullscreen: Boolean) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
        val attrs = window.attributes
        attrs.layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && fullscreen) {
            WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        } else {
            WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        }
        window.attributes = attrs
    }

    private fun applyImmersiveNow() {
        applyCutoutMode(immersiveFullscreen)
        if (immersiveFullscreen) {
            window.statusBarColor = Color.BLACK
            window.navigationBarColor = Color.BLACK
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                window.setDecorFitsSystemWindows(false)
                window.insetsController?.let { controller ->
                    controller.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    controller.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                }
            } else {
                @Suppress("DEPRECATION")
                window.decorView.systemUiVisibility = (
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        or View.SYSTEM_UI_FLAG_FULLSCREEN
                        or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                        or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                )
            }
        } else {
            window.statusBarColor = Color.TRANSPARENT
            window.navigationBarColor = Color.TRANSPARENT
            requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                window.setDecorFitsSystemWindows(false)
                window.insetsController?.show(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                applyBarIconAppearance(currentSurfaceColor)
            } else {
                applyBarIconAppearance(currentSurfaceColor)
            }
        }
    }

    fun applyLandscapeOrientation(landscape: Boolean) {
        runOnUiThread {
            requestedOrientation = if (landscape) {
                ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            } else {
                ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            splashScreen.setOnExitAnimationListener { splashScreenView ->
                splashScreenView.remove()
            }
        }

        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
        }
        applyCutoutMode(false)
        val isNight = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        currentSurfaceColor = if (isNight) 0xFF161922.toInt() else 0xFFF8F9FF.toInt()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1001)
            }
        }

        exoPlayerManager = ExoPlayerManager(applicationContext, this)
        secureBridge = SecureWebMessageBridge(exoPlayerManager)
        handleExternalIntent(intent)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val wv = webViewRef
                if (wv != null) {
                    wv.evaluateJavascript(
                        "(function(){ var wm = document.getElementById('m3WelcomeModal'); if (wm && wm.classList.contains('show')) { var wb = document.getElementById('welcomeStartBtn'); if (wb) wb.click(); return 'handled'; } var ms = document.getElementById('mediaSourceSheet'); if (ms && ms.classList.contains('show')) { if (typeof window.__closeMediaSourceSheet === 'function') window.__closeMediaSourceSheet(); else { var msc = document.getElementById('closeMediaSourceBtn'); if (msc) msc.click(); } return 'handled'; } var rm = document.getElementById('m3ReviewModal'); if (rm && rm.classList.contains('show')) { var rc = document.getElementById('reviewCloseBtn'); if (rc) rc.click(); return 'handled'; } var rpm = document.getElementById('m3ReviewPromptModal'); if (rpm && rpm.classList.contains('show')) { var rpl = document.getElementById('reviewPromptLaterBtn'); if (rpl) rpl.click(); return 'handled'; } var dm = document.getElementById('m3DonateModal'); if (dm && dm.classList.contains('show')) { var dc = document.getElementById('donateCloseBtn'); if (dc) dc.click(); return 'handled'; } var dpm = document.getElementById('m3DonatePromptModal'); if (dpm && dpm.classList.contains('show')) { var dpl = document.getElementById('donatePromptLaterBtn'); if (dpl) dpl.click(); return 'handled'; } var ps = document.getElementById('playerStyleSheet'); if (ps && ps.classList.contains('show')) { var psc = document.getElementById('closePlayerStyleBtn'); if (psc) psc.click(); return 'handled'; } var gs = document.getElementById('globalSettings'); if (gs && gs.classList.contains('show')) { var cb = document.getElementById('closeSettingsBtn'); if (cb) cb.click(); return 'handled'; } var pm = document.getElementById('settingsMenu'); if (pm && pm.classList.contains('show')) { pm.classList.remove('show'); var pb = document.getElementById('settingsBtn'); if (pb) pb.classList.remove('open'); return 'handled'; } var sm = document.getElementById('subMenu'); if (sm && sm.classList.contains('show')) { sm.classList.remove('show'); return 'handled'; } var mps = document.getElementById('modelPickerSheet'); if (mps && mps.classList.contains('show')) { var mc = document.getElementById('closeModelPickerBtn'); if (mc) mc.click(); return 'handled'; } var wls = document.getElementById('wordLookupSheet'); if (wls && wls.classList.contains('show')) { var c = document.getElementById('closeWordLookupBtn'); if (c) c.click(); return 'handled'; } var ab = document.getElementById('aiSummaryBox'); if (ab && ab.classList.contains('show')) { var ac = document.getElementById('closeAiBox'); if (ac) ac.click(); return 'handled'; } if (document.body.classList.contains('player-fullscreen-open')) { var fs = document.getElementById('fsBtn'); if (fs) fs.click(); return 'handled'; } return 'exit'; })()"
                    ) { res ->
                        if (res != null && res.contains("handled")) {
                            // Вышли из полноэкранного плеера обратно в главное меню
                        } else if (wv.canGoBack()) {
                            wv.goBack()
                        } else {
                            isEnabled = false
                            onBackPressedDispatcher.onBackPressed()
                        }
                    }
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        setContent {
            HybridVideoApp(
                exoPlayerManager = exoPlayerManager,
                secureBridge = secureBridge,
                onOpenFileChooser = { callback, fileChooserParams ->
                    filePathCallback?.onReceiveValue(null)
                    filePathCallback = callback
                    val acceptTypes = fileChooserParams?.acceptTypes?.map { it.lowercase() } ?: emptyList()
                    val wantsMedia = acceptTypes.any { it.contains("video") || it.contains("audio") || it.contains(".mkv") }
                    val wantsSubtitles = acceptTypes.isNotEmpty() && acceptTypes.all { it.contains(".vtt") || it.contains(".srt") }
                    val intent = try {
                        if (wantsMedia && !wantsSubtitles) {
                            Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                                addCategory(Intent.CATEGORY_OPENABLE)
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
                                type = "*/*"
                                putExtra(
                                    Intent.EXTRA_MIME_TYPES,
                                    arrayOf("video/*", "audio/*", "application/octet-stream")
                                )
                            }
                        } else {
                            fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                                addCategory(Intent.CATEGORY_OPENABLE)
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
                                type = "*/*"
                            }
                        }
                    } catch (_: Exception) {
                        Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                            addCategory(Intent.CATEGORY_OPENABLE)
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
                            type = "*/*"
                        }
                    }
                    fileChooserLauncher.launch(intent)
                    true
                },
                onPermissionRequest = { req -> handleWebPermissionRequest(req) },
                onWebViewCreated = { wv ->
                    webViewRef = wv
                }
            )
        }
        window.decorView.post {
            runCatching { applyBarIconAppearance(currentSurfaceColor) }
        }
        ViewCompat.setOnApplyWindowInsetsListener(window.decorView) { view, insets ->
            dispatchImeInsets(insets)
            ViewCompat.onApplyWindowInsets(view, insets)
        }
        ViewCompat.setWindowInsetsAnimationCallback(
            window.decorView,
            object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                override fun onStart(
                    animation: WindowInsetsAnimationCompat,
                    bounds: WindowInsetsAnimationCompat.BoundsCompat
                ): WindowInsetsAnimationCompat.BoundsCompat {
                    webViewRef?.evaluateJavascript("document.body.classList.add('ime-animating');", null)
                    return super.onStart(animation, bounds)
                }

                override fun onProgress(
                    insets: WindowInsetsCompat,
                    runningAnimations: MutableList<WindowInsetsAnimationCompat>
                ): WindowInsetsCompat {
                    dispatchImeInsets(insets)
                    return insets
                }

                override fun onEnd(animation: WindowInsetsAnimationCompat) {
                    super.onEnd(animation)
                    webViewRef?.evaluateJavascript("document.body.classList.remove('ime-animating');", null)
                    ViewCompat.getRootWindowInsets(window.decorView)?.let { dispatchImeInsets(it) }
                }
            }
        )
    }

    override fun onPause() {
        super.onPause()
        exoPlayerManager.pause()
        webViewRef?.let { wv ->
            wv.evaluateJavascript(
                "window.__onAppVisibilityChanged && window.__onAppVisibilityChanged(false);",
                null
            )
            wv.onPause()
            if (exoPlayerManager.isGenerationActive()) {
                wv.resumeTimers()
            } else {
                wv.pauseTimers()
            }
        }
    }

    override fun onResume() {
        super.onResume()
        webViewRef?.let { wv ->
            wv.onResume()
            wv.resumeTimers()
            wv.evaluateJavascript(
                "window.__onAppVisibilityChanged && window.__onAppVisibilityChanged(true);",
                null
            )
        }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        exoPlayerManager.onTrimMemory(level)
        val wv = webViewRef ?: return
        wv.post {
            wv.evaluateJavascript(
                "window.__onLowMemoryTrim && window.__onLowMemoryTrim($level);",
                null
            )
            if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
                try { wv.clearCache(false) } catch (_: Exception) {}
            }
        }
    }

    override fun onLowMemory() {
        super.onLowMemory()
        onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_COMPLETE)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && immersiveFullscreen) applyImmersiveNow()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleExternalIntent(intent)
    }

    private fun handleExternalIntent(intent: Intent?) {
        if (intent == null) return
        if (intent.action != Intent.ACTION_VIEW && intent.action != Intent.ACTION_SEND) return

        if (intent.action == Intent.ACTION_SEND) {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)
            if (!sharedText.isNullOrBlank()) {
                val extracted = LinkMediaResolver.extractFirstUrl(sharedText)
                if (extracted.isNotEmpty()) {
                    pendingExternalLink = extracted
                    flushPendingExternalLink()
                    return
                }
            }
        }

        val uri: Uri = when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            else -> {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
            }
        } ?: return

        val scheme = uri.scheme?.lowercase() ?: ""
        if (scheme == "magnet") {
            pendingExternalLink = uri.toString()
            flushPendingExternalLink()
            return
        }
        if (scheme != "content" && scheme != "file" && scheme != "http" && scheme != "https") return
        val isStream = scheme == "http" || scheme == "https"
        if (isStream) {
            val urlStr = uri.toString()
            val host = uri.host?.lowercase()?.removePrefix("www.") ?: ""
            if (LinkMediaResolver.extractYouTubeVideoId(urlStr) != null ||
                LinkMediaResolver.extractVimeoVideoId(urlStr) != null ||
                LinkMediaResolver.extractInstagramShortcode(urlStr) != null ||
                urlStr.substringBefore('?').endsWith(".torrent", ignoreCase = true) ||
                host.endsWith("tiktok.com") || host.endsWith("instagram.com") || host == "instagr.am" ||
                host == "x.com" || host == "twitter.com" || host.endsWith("dailymotion.com") || host == "dai.ly" ||
                host.endsWith("streamable.com") || host.endsWith("coub.com") || host.contains("torrentio") ||
                host.endsWith("reddit.com") || host == "redd.it" || host == "v.redd.it" ||
                host.endsWith("rutube.ru") || host.endsWith("vk.com") || host.endsWith("vkvideo.ru")
            ) {
                pendingExternalLink = urlStr
                flushPendingExternalLink()
            } else {
                handleStreamIntent(uri, intent)
            }
            return
        }

        val resolvedMime = (intent.type ?: contentResolver.getType(uri) ?: "").lowercase()
        val pathLower = uri.toString().lowercase()
        val isImageShare = intent.action == Intent.ACTION_SEND && (
            resolvedMime.startsWith("image/") ||
                pathLower.endsWith(".jpg") || pathLower.endsWith(".jpeg") ||
                pathLower.endsWith(".png") || pathLower.endsWith(".webp")
            )
        if (isImageShare) {
            handleExternalImageIntent(uri)
            return
        }

        try {
            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (_: Exception) {
        }

        var displayName = ""
        var size = 0L
        var mime = intent.type ?: ""
        try {
            contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0) displayName = cursor.getString(nameIdx) ?: ""
                    val sizeIdx = cursor.getColumnIndex(android.provider.OpenableColumns.SIZE)
                    if (sizeIdx >= 0) size = cursor.getLong(sizeIdx)
                }
            }
        } catch (_: Exception) {
        }
        if (displayName.isBlank()) displayName = uri.lastPathSegment?.substringAfterLast('/') ?: "video"
        if (mime.isBlank()) mime = contentResolver.getType(uri) ?: "video/*"
        if (!mime.startsWith("video/") && !mime.startsWith("audio/")) {
            mime = guessMediaMimeByExt(displayName, mime.ifBlank { "video/*" })
        }

        exoPlayerManager.storeMediaUri(uri)
        pendingExternalJson = org.json.JSONObject().apply {
            put("uri", uri.toString())
            put("name", displayName)
            put("size", size)
            put("mime", mime)
            put("lastModified", System.currentTimeMillis())
        }.toString()

        flushPendingExternalMedia()
    }

    private fun handleStreamIntent(uri: Uri, intent: Intent) {
        var displayName = uri.lastPathSegment?.substringBefore('?')?.substringAfterLast('/') ?: ""
        displayName = Uri.decode(displayName).orEmpty().trim()
        if (displayName.isBlank()) displayName = "Stream"

        var mime = intent.type ?: ""
        if (mime.isBlank() || mime == "application/octet-stream" || mime == "*/*") {
            mime = guessMediaMimeByExt(uri.lastPathSegment ?: "", mime.ifBlank { "video/*" })
        }

        exoPlayerManager.storeMediaUri(uri, mime)
        pendingExternalJson = org.json.JSONObject().apply {
            put("uri", uri.toString())
            put("name", displayName)
            put("size", 0L)
            put("mime", mime)
            put("isStream", true)
            put("lastModified", System.currentTimeMillis())
        }.toString()

        flushPendingExternalMedia()
    }

    private fun guessMediaMimeByExt(name: String, fallback: String): String {
        return when (name.substringAfterLast('.', "").lowercase()) {
            "mp4", "m4v" -> "video/mp4"
            "mkv" -> "video/x-matroska"
            "webm" -> "video/webm"
            "avi" -> "video/x-msvideo"
            "mov" -> "video/quicktime"
            "ts", "m2ts" -> "video/mp2t"
            "m3u8" -> "application/x-mpegURL"
            "mpd" -> "application/dash+xml"
            "mp3" -> "audio/mpeg"
            "m4a" -> "audio/mp4"
            "flac" -> "audio/flac"
            "wav" -> "audio/wav"
            "ogg", "opus" -> "audio/ogg"
            "aac" -> "audio/aac"
            else -> fallback
        }
    }

    private fun flushPendingExternalMedia() {
        if (pendingExternalJson.isBlank()) return
        val wv = webViewRef ?: return
        val json = pendingExternalJson
        pendingExternalJson = ""
        wv.post {
            wv.evaluateJavascript(
                "window.__onExternalMedia && window.__onExternalMedia(${org.json.JSONObject.quote(json)});",
                null
            )
        }
    }

    fun consumePendingExternalMedia(): String {
        val json = pendingExternalJson
        pendingExternalJson = ""
        return json
    }

    private fun handleExternalImageIntent(uri: Uri) {
        intentIoExecutor.execute {
            try {
                var displayName = "Screenshot"
                contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val nameIdx = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                        if (nameIdx >= 0) {
                            val candidate = cursor.getString(nameIdx)
                            if (!candidate.isNullOrBlank()) displayName = candidate
                        }
                    }
                }
                val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                contentResolver.openInputStream(uri)?.use { stream ->
                    BitmapFactory.decodeStream(stream, null, opts)
                }
                val maxDim = 1024
                var sampleSize = 1
                val srcW = opts.outWidth
                val srcH = opts.outHeight
                if (srcW > maxDim || srcH > maxDim) {
                    var halfW = srcW / 2
                    var halfH = srcH / 2
                    while ((halfW / sampleSize) >= maxDim && (halfH / sampleSize) >= maxDim) {
                        sampleSize *= 2
                    }
                }
                val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
                val decoded = contentResolver.openInputStream(uri)?.use { stream ->
                    BitmapFactory.decodeStream(stream, null, decodeOpts)
                } ?: return@execute
                val scale = minOf(1f, maxDim.toFloat() / maxOf(decoded.width, decoded.height).coerceAtLeast(1))
                val scaled = if (scale < 1f) {
                    Bitmap.createScaledBitmap(
                        decoded,
                        (decoded.width * scale).toInt().coerceAtLeast(1),
                        (decoded.height * scale).toInt().coerceAtLeast(1),
                        true
                    )
                } else decoded
                val baos = ByteArrayOutputStream()
                scaled.compress(Bitmap.CompressFormat.JPEG, 82, baos)
                if (scaled != decoded) scaled.recycle()
                decoded.recycle()
                val b64 = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                val payload = org.json.JSONObject().apply {
                    put("name", displayName)
                    put("mime", "image/jpeg")
                    put("base64", b64)
                }.toString()
                runOnUiThread {
                    pendingExternalImageJson = payload
                    flushPendingExternalImage()
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun flushPendingExternalImage() {
        if (pendingExternalImageJson.isBlank()) return
        val wv = webViewRef ?: return
        val json = pendingExternalImageJson
        pendingExternalImageJson = ""
        wv.post {
            wv.evaluateJavascript(
                "window.__onExternalImage && window.__onExternalImage(${org.json.JSONObject.quote(json)});",
                null
            )
        }
    }

    fun consumePendingExternalImage(): String {
        val json = pendingExternalImageJson
        pendingExternalImageJson = ""
        return json
    }

    private fun flushPendingExternalLink() {
        if (pendingExternalLink.isBlank()) return
        val wv = webViewRef ?: return
        val url = pendingExternalLink
        pendingExternalLink = ""
        wv.post {
            wv.evaluateJavascript(
                "window.__onExternalLink && window.__onExternalLink(${org.json.JSONObject.quote(url)});",
                null
            )
        }
    }

    fun consumePendingExternalLink(): String {
        val url = pendingExternalLink
        pendingExternalLink = ""
        return url
    }

    fun requestNativeMicPermission() {
        runOnUiThread {
            if (ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.RECORD_AUDIO
                ) == PackageManager.PERMISSION_GRANTED
            ) {
                webViewRef?.evaluateJavascript(
                    "window.__onNativeMicPermission && window.__onNativeMicPermission(true);",
                    null
                )
            } else {
                pendingNativeMicRequest = true
                micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
    }

    fun handleWebPermissionRequest(request: PermissionRequest) {
        runOnUiThread {
            val needsMic = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
            if (needsMic && ContextCompat.checkSelfPermission(
                    this,
                    Manifest.permission.RECORD_AUDIO
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                pendingAudioPermissionRequest?.deny()
                pendingAudioPermissionRequest = request
                micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                return@runOnUiThread
            }
            val allowed = request.resources.filter {
                it == PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID ||
                    it == PermissionRequest.RESOURCE_AUDIO_CAPTURE
            }.toTypedArray()
            if (allowed.isNotEmpty()) {
                request.grant(allowed)
            } else {
                request.deny()
            }
        }
    }

    override fun onDestroy() {
        intentIoExecutor.shutdownNow()
        pendingAudioPermissionRequest?.deny()
        pendingAudioPermissionRequest = null
        exoPlayerManager.attachWebView(null)
        webViewRef?.apply {
            stopLoading()
            removeJavascriptInterface("ExoPlayerManager")
            removeJavascriptInterface("AndroidBridge")
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                runCatching { WebViewCompat.removeWebMessageListener(this, SecureWebMessageBridge.JS_OBJECT_NAME) }
            }
            destroy()
        }
        webViewRef = null
        if (::secureBridge.isInitialized) secureBridge.release()
        exoPlayerManager.release()
        super.onDestroy()
    }
}

@OptIn(UnstableApi::class)
@SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
@Composable
fun HybridVideoApp(
    exoPlayerManager: ExoPlayerManager,
    secureBridge: SecureWebMessageBridge,
    onOpenFileChooser: (ValueCallback<Array<Uri>>, WebChromeClient.FileChooserParams?) -> Boolean,
    onPermissionRequest: (PermissionRequest) -> Unit,
    onWebViewCreated: (WebView) -> Unit
) {
    val resizeMode by exoPlayerManager.resizeModeState
    val bounds by exoPlayerManager.videoBoundsState
    val hostSurfaceColor by exoPlayerManager.hostSurfaceColorState
    val isPlayerPrepared by exoPlayerManager.isPlayerReadyForAttach
    var splashVisible by remember { mutableStateOf(true) }
    var webPageReady by remember { mutableStateOf(false) }

    DisposableEffect(Unit) {
        onDispose { }
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(if (bounds.isFullscreen) ComposeColor(0xFF000000) else ComposeColor(hostSurfaceColor))
    ) {
        val maxW = maxWidth
        val maxH = maxHeight

        val playerModifier = if (!bounds.isVisible) {
            Modifier
                .width(maxW * 0f)
                .height(maxH * 0f)
        } else if (bounds.isFullscreen) {
            Modifier.fillMaxSize()
        } else {
            Modifier
                .offset(
                    x = maxW * bounds.leftRatio,
                    y = maxH * bounds.topRatio
                )
                .width(maxW * bounds.widthRatio)
                .height(maxH * bounds.heightRatio)
                .clip(RoundedCornerShape(16.dp))
        }

        AndroidView(
            factory = { ctx ->
                PlayerView(ctx).apply {
                    player = null
                    useController = false
                    this.resizeMode = resizeMode
                    isFocusable = false
                    isFocusableInTouchMode = false
                    setBackgroundColor(Color.BLACK)
                    setShutterBackgroundColor(Color.BLACK)
                    setKeepContentOnPlayerReset(false)
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                }
            },
            update = { playerView ->
                if ((isPlayerPrepared || bounds.isVisible) && playerView.player == null) {
                    playerView.player = exoPlayerManager.exoPlayer
                }
                playerView.resizeMode = resizeMode
            },
            modifier = playerModifier
        )

        AndroidView(
            factory = { ctx ->
                val assetLoader = WebViewAssetLoader.Builder()
                    .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(ctx))
                    .build()
                val nativeBridge = NativeBridge(exoPlayerManager)

                WebView(ctx).apply {
                    CookieManager.getInstance().setAcceptCookie(true)
                    CookieManager.getInstance().setAcceptThirdPartyCookies(this, true)
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                    setBackgroundColor(Color.TRANSPARENT)
                    isFocusable = true
                    isFocusableInTouchMode = true
                    setOnTouchListener { v, _ ->
                        if (!v.hasFocus()) v.requestFocus()
                        false
                    }

                    settings.apply {
                        javaScriptEnabled = true
                        domStorageEnabled = true
                        databaseEnabled = true
                        allowFileAccess = false
                        allowContentAccess = true
                        mediaPlaybackRequiresUserGesture = false
                        mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                        cacheMode = WebSettings.LOAD_DEFAULT
                    }

                    addJavascriptInterface(nativeBridge, "ExoPlayerManager")
                    addJavascriptInterface(nativeBridge, "AndroidBridge")
                    secureBridge.attach(this)

                    webViewClient = object : WebViewClient() {
                        private fun isAllowedSubframeUrl(uri: Uri): Boolean {
                            if (uri.toString().equals("about:blank", ignoreCase = true)) return true
                            if (!uri.scheme.equals("https", ignoreCase = true)) return false
                            val host = uri.host?.lowercase() ?: return false
                            return host == "appassets.androidplatform.net" ||
                                host == "youtube.com" ||
                                host.endsWith(".youtube.com") ||
                                host == "youtube-nocookie.com" ||
                                host.endsWith(".youtube-nocookie.com")
                        }

                        override fun shouldOverrideUrlLoading(
                            view: WebView?,
                            request: WebResourceRequest?
                        ): Boolean {
                            val uri = request?.url ?: return true
                            val urlStr = uri.toString()
                            if (request.isForMainFrame == false) {
                                val allowed = isAllowedSubframeUrl(uri)
                                if (!allowed) {
                                    Log.w("SubLyterWebView", "Blocked subframe navigation to: $uri")
                                }
                                return !allowed
                            }
                            if (urlStr.startsWith("${SecureWebMessageBridge.APP_ORIGIN}/")) {
                                return false
                            }
                            if (urlStr.startsWith("https://") || urlStr.startsWith("http://")) {
                                try {
                                    context.startActivity(Intent(Intent.ACTION_VIEW, uri).apply {
                                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                    })
                                } catch (e: Exception) {
                                    Log.w("SubLyterWebView", "Failed to open external URI: ${e.javaClass.simpleName}")
                                }
                            }
                            return true
                        }

                        override fun shouldInterceptRequest(
                            view: WebView?,
                            request: WebResourceRequest?
                        ): WebResourceResponse? {
                            val uri = request?.url ?: return null
                            val url = uri.toString()
                            if (exoPlayerManager.isChunkStreamUrl(url)) {
                                val headers = request.requestHeaders
                                var originHeader: String? = null
                                var refererHeader: String? = null
                                if (headers != null) {
                                    for ((k, v) in headers) {
                                        if (k.equals("Origin", ignoreCase = true)) originHeader = v
                                        else if (k.equals("Referer", ignoreCase = true)) refererHeader = v
                                    }
                                }
                                val originValid = originHeader == null || originHeader == SecureWebMessageBridge.APP_ORIGIN
                                val refererValid = refererHeader == null ||
                                    refererHeader == SecureWebMessageBridge.APP_ORIGIN ||
                                    refererHeader.startsWith("${SecureWebMessageBridge.APP_ORIGIN}/")
                                if ((originHeader == null && refererHeader == null) || !originValid || !refererValid) {
                                    Log.w("SubLyterWebView", "Blocked chunk request from untrusted origin=$originHeader referer=$refererHeader")
                                    return WebResourceResponse(
                                        "text/plain",
                                        "utf-8",
                                        403,
                                        "Forbidden",
                                        mapOf("Cache-Control" to "no-store"),
                                        ByteArrayInputStream(ByteArray(0))
                                    )
                                }
                                return exoPlayerManager.buildChunkStreamResponse(url)
                            }
                            return assetLoader.shouldInterceptRequest(uri)
                        }

                        override fun onPageFinished(view: WebView?, url: String?) {
                            super.onPageFinished(view, url)
                            if (view == null) return
                            val activity = view.context as? MainActivity
                            if (activity != null) {
                                val sbInset = activity.statusBarInsetPx()
                                val navInset = activity.navigationBarInsetPx()
                                view.evaluateJavascript(
                                    "document.documentElement.style.setProperty('--status-bar-inset','${sbInset}px');" +
                                        "document.documentElement.style.setProperty('--nav-bar-inset','${navInset}px');",
                                    null
                                )
                            }
                            webPageReady = true
                            val pending = activity?.consumePendingExternalMedia()
                            if (!pending.isNullOrBlank()) {
                                view.evaluateJavascript(
                                    "window.__onExternalMedia && window.__onExternalMedia(${org.json.JSONObject.quote(pending)});",
                                    null
                                )
                            }
                            val pendingImg = activity?.consumePendingExternalImage()
                            if (!pendingImg.isNullOrBlank()) {
                                view.evaluateJavascript(
                                    "window.__onExternalImage && window.__onExternalImage(${org.json.JSONObject.quote(pendingImg)});",
                                    null
                                )
                            }
                            val pendingLink = activity?.consumePendingExternalLink()
                            if (!pendingLink.isNullOrBlank()) {
                                view.evaluateJavascript(
                                    "window.__onExternalLink && window.__onExternalLink(${org.json.JSONObject.quote(pendingLink)});",
                                    null
                                )
                            }
                        }

                        override fun onRenderProcessGone(
                            view: WebView?,
                            detail: RenderProcessGoneDetail?
                        ): Boolean {
                            Log.w("SubLyterWebView", "Render process gone (didCrash=${if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) detail?.didCrash() else false})")
                            view?.post {
                                try {
                                    view.loadUrl("https://appassets.androidplatform.net/assets/index.html")
                                } catch (e: Exception) {
                                    Log.w("SubLyterWebView", "Failed to reload after render process gone: ${e.javaClass.simpleName}")
                                }
                            }
                            return true
                        }
                    }
                    webChromeClient = object : WebChromeClient() {
                        override fun onShowFileChooser(
                            webView: WebView?,
                            filePathCallback: ValueCallback<Array<Uri>>?,
                            fileChooserParams: FileChooserParams?
                        ): Boolean {
                            if (filePathCallback == null) return false
                            return onOpenFileChooser(filePathCallback, fileChooserParams)
                        }

                        override fun onPermissionRequest(request: PermissionRequest?) {
                            if (request == null) return
                            onPermissionRequest(request)
                        }
                    }

                    exoPlayerManager.attachWebView(this)
                    loadUrl("https://appassets.androidplatform.net/assets/index.html")
                    onWebViewCreated(this)
                }
            },
            modifier = Modifier.fillMaxSize()
        )

        if (splashVisible) {
            MaterialYouLaunchSplash(
                readyToDismiss = webPageReady,
                onDismissed = { splashVisible = false }
            )
        }
    }
}

private data class SplashPalette(
    val surface: ComposeColor,
    val primary: ComposeColor,
    val primaryContainer: ComposeColor,
    val secondaryContainer: ComposeColor,
    val tertiary: ComposeColor,
    val onSurface: ComposeColor,
    val onPrimaryContainer: ComposeColor
)

private fun buildMorphScallopPath(
    path: Path,
    cx: Float,
    cy: Float,
    baseRadius: Float,
    lobes: Int,
    lobeAmp: Float,
    rotationRad: Float,
    steps: Int = 84
) {
    path.reset()
    val twoPi = (2.0 * PI).toFloat()
    for (i in 0 until steps) {
        val t = (i.toFloat() / steps.toFloat()) * twoPi
        val r = baseRadius * (1f + lobeAmp * cos(lobes * t))
        val angle = t + rotationRad
        val x = cx + r * cos(angle)
        val y = cy + r * sin(angle)
        if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
    }
    path.close()
}

@Composable
private fun MaterialYouLaunchSplash(
    readyToDismiss: Boolean,
    onDismissed: () -> Unit
) {
    val context = LocalContext.current
    val isDark = isSystemInDarkTheme()

    fun resolveSystemColor(resId: Int, fallback: ComposeColor): ComposeColor {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            runCatching { ComposeColor(ContextCompat.getColor(context, resId)) }.getOrDefault(fallback)
        } else {
            fallback
        }
    }

    val palette = remember(context, isDark) {
        if (isDark) {
            SplashPalette(
                surface = resolveSystemColor(android.R.color.system_neutral1_900, ComposeColor(0xFF161922)),
                primary = resolveSystemColor(android.R.color.system_accent1_200, ComposeColor(0xFF73BAF7)),
                primaryContainer = resolveSystemColor(android.R.color.system_accent1_700, ComposeColor(0xFF164B79)),
                secondaryContainer = resolveSystemColor(android.R.color.system_accent2_700, ComposeColor(0xFF28364A)),
                tertiary = resolveSystemColor(android.R.color.system_accent3_200, ComposeColor(0xFFCBB8FF)),
                onSurface = resolveSystemColor(android.R.color.system_neutral1_100, ComposeColor(0xFFE6E8F0)),
                onPrimaryContainer = resolveSystemColor(android.R.color.system_accent1_100, ComposeColor(0xFFD3E7FD))
            )
        } else {
            SplashPalette(
                surface = resolveSystemColor(android.R.color.system_neutral1_10, ComposeColor(0xFFF8F9FF)),
                primary = resolveSystemColor(android.R.color.system_accent1_600, ComposeColor(0xFF1B8EF2)),
                primaryContainer = resolveSystemColor(android.R.color.system_accent1_100, ComposeColor(0xFFD3E7FD)),
                secondaryContainer = resolveSystemColor(android.R.color.system_accent2_100, ComposeColor(0xFFDCE4F5)),
                tertiary = resolveSystemColor(android.R.color.system_accent3_600, ComposeColor(0xFF6B57A8)),
                onSurface = resolveSystemColor(android.R.color.system_neutral1_900, ComposeColor(0xFF111827)),
                onPrimaryContainer = resolveSystemColor(android.R.color.system_accent1_900, ComposeColor(0xFF062A47))
            )
        }
    }

    val currentReady by rememberUpdatedState(readyToDismiss)
    val emphasizedDecel = remember { CubicBezierEasing(0.05f, 0.7f, 0.1f, 1.0f) }
    val expressiveSpring = remember { CubicBezierEasing(0.18f, 0.92f, 0.22f, 1.0f) }

    val bloom = remember { Animatable(0f) }
    val morph = remember { Animatable(0f) }
    val ribbon = remember { Animatable(0f) }
    val drift = remember { Animatable(0f) }
    val exitAlpha = remember { Animatable(1f) }
    val exitScale = remember { Animatable(1f) }

    val outerPath = remember { Path() }
    val innerPath = remember { Path() }
    val ribbonPath = remember { Path() }

    LaunchedEffect(Unit) {
        try {
            launch { bloom.animateTo(1f, tween(620, easing = expressiveSpring)) }
            launch { morph.animateTo(1f, tween(940, easing = emphasizedDecel)) }
            launch { drift.animateTo(1f, tween(1100, easing = FastOutSlowInEasing)) }
            delay(85L)
            launch { ribbon.animateTo(1f, tween(780, easing = emphasizedDecel)) }

            delay(760L)
            if (!currentReady) {
                val idleJob = launch {
                    drift.animateTo(2.4f, tween(2000, easing = FastOutSlowInEasing))
                }
                withTimeoutOrNull(2000L) {
                    snapshotFlow { currentReady }.first { it }
                }
                idleJob.cancel()
            }

            launch { exitAlpha.animateTo(0f, tween(250, easing = FastOutSlowInEasing)) }
            exitScale.animateTo(1.07f, tween(250, easing = FastOutSlowInEasing))
        } finally {
            onDismissed()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .graphicsLayer { alpha = exitAlpha.value.coerceIn(0f, 1f) }
            .background(palette.surface),
        contentAlignment = Alignment.Center
    ) {
        // Layer 1: Dual counter-drifting Material You tonal atmosphere
        Canvas(modifier = Modifier.fillMaxSize()) {
            if (size.width <= 1f || size.height <= 1f) return@Canvas
            val b = bloom.value.coerceIn(0f, 1f)
            val d = drift.value
            if (b <= 0.005f) return@Canvas

            val maxDim = maxOf(size.width, size.height)
            val shiftX = size.width * 0.16f * cos(d * 1.35f)
            val shiftY = size.height * 0.11f * sin(d * 1.15f)

            val r1 = (maxDim * 0.48f).coerceAtLeast(2f)
            val c1 = Offset(size.width * 0.5f - shiftX, size.height * 0.5f - shiftY)
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        palette.primaryContainer.copy(alpha = (0.34f * b).coerceIn(0f, 1f)),
                        palette.secondaryContainer.copy(alpha = (0.12f * b).coerceIn(0f, 1f)),
                        ComposeColor.Transparent
                    ),
                    center = c1,
                    radius = r1
                ),
                center = c1,
                radius = r1
            )

            val r2 = (maxDim * 0.40f).coerceAtLeast(2f)
            val c2 = Offset(size.width * 0.5f + shiftX * 0.9f, size.height * 0.5f + shiftY * 0.9f)
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        palette.tertiary.copy(alpha = (0.20f * b).coerceIn(0f, 1f)),
                        ComposeColor.Transparent
                    ),
                    center = c2,
                    radius = r2
                ),
                center = c2,
                radius = r2
            )
        }

        // Layers 2-5: M3 Expressive Morphing Scalloped Blossom + Kinetic Lissajous Silk Ribbon + Satellites
        Canvas(
            modifier = Modifier
                .size(176.dp)
                .graphicsLayer {
                    scaleX = exitScale.value
                    scaleY = exitScale.value
                }
        ) {
            if (size.width <= 1f || size.height <= 1f) return@Canvas
            val cx = size.width * 0.5f
            val cy = size.height * 0.5f
            val b = bloom.value.coerceIn(0f, 1f)
            val m = morph.value.coerceIn(0f, 1f)
            val rb = ribbon.value.coerceIn(0f, 1f)
            val d = drift.value
            if (b <= 0.01f) return@Canvas

            val outerScale = (0.42f + 0.58f * b).coerceAtLeast(0.05f)
            val outerBaseR = (54.dp.toPx() * outerScale).coerceAtLeast(2f)
            // 8-lobe M3 Expressive cookie whose scallop depth gently breathes
            val outerAmp = 0.095f + 0.035f * sin(m * PI.toFloat())
            val outerRot = (m * 0.62f + d * 0.18f)

            buildMorphScallopPath(
                path = outerPath,
                cx = cx,
                cy = cy,
                baseRadius = outerBaseR,
                lobes = 8,
                lobeAmp = outerAmp,
                rotationRad = outerRot
            )
            drawPath(
                path = outerPath,
                brush = Brush.linearGradient(
                    colors = listOf(
                        palette.secondaryContainer.copy(alpha = (0.72f * b).coerceIn(0f, 1f)),
                        palette.primaryContainer.copy(alpha = (0.58f * b).coerceIn(0f, 1f))
                    ),
                    start = Offset(cx - outerBaseR, cy - outerBaseR),
                    end = Offset(cx + outerBaseR, cy + outerBaseR)
                )
            )
            drawPath(
                path = outerPath,
                color = palette.primary.copy(alpha = (0.24f * b).coerceIn(0f, 1f)),
                style = Stroke(width = 1.4.dp.toPx())
            )

            // Layer 3: Counter-rotating 4-lobe Clover morphing smoothly toward soft diamond/squircle
            val innerScale = (0.34f + 0.66f * b).coerceAtLeast(0.05f)
            val innerBaseR = (37.dp.toPx() * innerScale).coerceAtLeast(2f)
            val innerAmp = 0.145f * (1f - 0.36f * m) + 0.02f * cos(d * 2.2f)
            val innerRot = -(m * 0.85f + d * 0.22f) + (PI / 4.0).toFloat()

            buildMorphScallopPath(
                path = innerPath,
                cx = cx,
                cy = cy,
                baseRadius = innerBaseR,
                lobes = 4,
                lobeAmp = innerAmp,
                rotationRad = innerRot
            )
            drawPath(
                path = innerPath,
                brush = Brush.linearGradient(
                    colors = listOf(
                        palette.primary.copy(alpha = (0.94f * b).coerceIn(0f, 1f)),
                        palette.tertiary.copy(alpha = (0.86f * b).coerceIn(0f, 1f))
                    ),
                    start = Offset(cx - innerBaseR, cy - innerBaseR),
                    end = Offset(cx + innerBaseR, cy + innerBaseR)
                )
            )

            // Soft tonal inner depth disc
            val coreR = (24.dp.toPx() * innerScale).coerceAtLeast(1f)
            drawCircle(
                brush = Brush.radialGradient(
                    colors = listOf(
                        palette.primaryContainer.copy(alpha = (0.44f * b).coerceIn(0f, 1f)),
                        ComposeColor.Transparent
                    ),
                    center = Offset(cx, cy),
                    radius = coreR
                ),
                center = Offset(cx, cy),
                radius = coreR
            )

            // Layer 4: Harmonic Kinetic Lissajous Silk Ribbon drawn smoothly inside the clover
            if (rb > 0.02f) {
                ribbonPath.reset()
                val segs = 64
                val maxT = (2.0 * PI).toFloat() * rb
                val rx = 18.5.dp.toPx() * innerScale
                val ry = 12.dp.toPx() * innerScale
                val phase = d * 0.9f
                var tipX = cx
                var tipY = cy
                for (i in 0..segs) {
                    val s = (i.toFloat() / segs.toFloat()) * maxT
                    val px = cx + rx * sin(s + phase)
                    val py = cy + ry * sin(2f * s + phase * 1.25f)
                    if (i == 0) ribbonPath.moveTo(px, py) else ribbonPath.lineTo(px, py)
                    if (i == segs) {
                        tipX = px
                        tipY = py
                    }
                }
                // Soft luminous under-stroke
                drawPath(
                    path = ribbonPath,
                    color = palette.surface.copy(alpha = (0.28f * rb * b).coerceIn(0f, 1f)),
                    style = Stroke(
                        width = 5.2.dp.toPx(),
                        cap = StrokeCap.Round,
                        join = StrokeJoin.Round
                    )
                )
                // Crisp primary silk line
                drawPath(
                    path = ribbonPath,
                    color = palette.surface.copy(alpha = (0.95f * rb * b).coerceIn(0f, 1f)),
                    style = Stroke(
                        width = 2.4.dp.toPx(),
                        cap = StrokeCap.Round,
                        join = StrokeJoin.Round
                    )
                )
                // Leading luminous spark at the ribbon tip
                val sparkR = (3.4.dp.toPx() * innerScale).coerceAtLeast(1f)
                drawCircle(
                    color = palette.surface.copy(alpha = (0.98f * b).coerceIn(0f, 1f)),
                    radius = sparkR,
                    center = Offset(tipX, tipY)
                )
            }

            // Layer 5: 3 Tactile Material You Micro-Satellites peeling out along golden-angle arcs
            val satColors = listOf(palette.primary, palette.tertiary, palette.onPrimaryContainer)
            val satRadii = listOf(4.2.dp.toPx(), 3.2.dp.toPx(), 2.6.dp.toPx())
            val satOrbitBase = 64.dp.toPx() * (0.55f + 0.45f * m)
            for (k in 0 until 3) {
                val goldenOffset = k * 2.094395f + m * 1.15f + d * 0.35f
                val dist = satOrbitBase + (k * 4.dp.toPx()) * sin(m * PI.toFloat())
                val sx = cx + dist * cos(goldenOffset)
                val sy = cy + dist * sin(goldenOffset)
                val sr = (satRadii[k] * b).coerceAtLeast(1f)
                drawCircle(
                    color = satColors[k].copy(alpha = (0.85f * b).coerceIn(0f, 1f)),
                    radius = sr,
                    center = Offset(sx, sy)
                )
            }
        }
    }
}
