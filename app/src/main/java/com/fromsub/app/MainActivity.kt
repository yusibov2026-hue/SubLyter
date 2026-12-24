package com.fromsub.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Dialog
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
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
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color as ComposeColor
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.media3.common.util.UnstableApi
import com.fromsub.app.core.AppStrings
import com.fromsub.app.core.LocalDatabase
import com.fromsub.app.core.SettingsStore
import com.fromsub.app.core.SubLyterController
import com.fromsub.app.ui.SubLyterRootApp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

@OptIn(UnstableApi::class)
class MainActivity : ComponentActivity() {

    private lateinit var exoPlayerManager: ExoPlayerManager
    private lateinit var controller: SubLyterController

    private var immersiveFullscreen = false
    private var currentSurfaceColor: Int = 0xFF12151C.toInt()

    private val micPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (::controller.isInitialized) {
            controller.onMicPermissionResult(granted)
        }
    }

    private val mediaPickerLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri == null || !::controller.isInitialized) return@registerForActivityResult
        takePersistableReadPermission(uri)
        val meta = queryUriMeta(uri, "video", "video/*")
        controller.openLocalFile(uri, meta.name, meta.size, meta.mime, fromExternal = false)
    }

    private val subtitlePickerLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri == null || !::controller.isInitialized) return@registerForActivityResult
        val meta = queryUriMeta(uri, "subtitles.srt", "text/plain")
        val content = runCatching {
            contentResolver.openInputStream(uri)?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
        }.getOrDefault("")
        controller.loadExternalSubtitlesFile(content, meta.name)
    }

    private val voicePickerLauncher = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri == null || !::controller.isInitialized) return@registerForActivityResult
        val meta = queryUriMeta(uri, "voice.m4a", "audio/*")
        controller.importVoiceAudioFile(uri, meta.name, meta.mime)
    }

    private data class UriMeta(val name: String, val size: Long, val mime: String)

    private fun takePersistableReadPermission(uri: Uri) {
        try {
            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
        } catch (_: Exception) {
        }
    }

    private fun queryUriMeta(uri: Uri, fallbackName: String, fallbackMime: String): UriMeta {
        var displayName = ""
        var size = 0L
        try {
            contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0) displayName = cursor.getString(nameIdx) ?: ""
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIdx >= 0) size = cursor.getLong(sizeIdx)
                }
            }
        } catch (_: Exception) {
        }
        if (displayName.isBlank()) {
            displayName = uri.lastPathSegment?.substringAfterLast('/') ?: fallbackName
        }
        var mime = contentResolver.getType(uri) ?: ""
        if (mime.isBlank() || mime == "application/octet-stream" || mime == "*/*") {
            mime = guessMediaMimeByExt(displayName, fallbackMime)
        }
        return UriMeta(displayName, size, mime)
    }

    fun performHaptic(kind: String) {
        runOnUiThread {
            val code = when (kind) {
                "click" -> HapticFeedbackConstants.CONTEXT_CLICK
                "confirm" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS
                "reject" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
                "segment" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) HapticFeedbackConstants.SEGMENT_TICK else HapticFeedbackConstants.CLOCK_TICK
                "slider" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) HapticFeedbackConstants.SEGMENT_FREQUENT_TICK else HapticFeedbackConstants.CLOCK_TICK
                "heavy" -> HapticFeedbackConstants.LONG_PRESS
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
            var loginWv: WebView? = null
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
                                if (::controller.isInitialized) {
                                    controller.onInstagramLoginSuccess()
                                }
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

    fun applyLandscapeOrientation(landscape: Boolean) {
        runOnUiThread {
            requestedOrientation = if (landscape) {
                ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            } else {
                ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
        }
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
                window.insetsController?.let { c ->
                    c.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    c.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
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
        currentSurfaceColor = if (isNight) 0xFF12151C.toInt() else 0xFFF7F9FD.toInt()

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1001)
            }
        }

        exoPlayerManager = ExoPlayerManager(applicationContext, this)
        val strings = AppStrings(applicationContext)
        val db = LocalDatabase(applicationContext)
        val settingsStore = SettingsStore(applicationContext, exoPlayerManager.keyVault)
        controller = SubLyterController(
            context = applicationContext,
            exoPlayerManager = exoPlayerManager,
            strings = strings,
            db = db,
            settingsStore = settingsStore
        ).apply {
            onRequestPickMediaFile = {
                mediaPickerLauncher.launch(arrayOf("video/*", "audio/*", "application/octet-stream"))
            }
            onRequestPickSubtitleFile = {
                subtitlePickerLauncher.launch(arrayOf("*/*"))
            }
            onRequestPickVoiceFile = {
                voicePickerLauncher.launch(arrayOf("audio/*", "video/*", "application/octet-stream"))
            }
            onRequestMicPermission = {
                if (ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    onMicPermissionResult(true)
                } else {
                    micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                }
            }
            onRequestInstagramLogin = { openInstagramLoginDialog() }
            onHaptic = { kind -> performHaptic(kind) }
            onShowToast = { msg ->
                runOnUiThread { Toast.makeText(this@MainActivity, msg, Toast.LENGTH_SHORT).show() }
            }
            onFullscreenChanged = { enabled, landscape ->
                applyImmersiveMode(enabled)
                applyLandscapeOrientation(landscape)
            }
        }

        handleExternalIntent(intent)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                when {
                    controller.showWelcomeDialog -> controller.dismissWelcome(false)
                    controller.showReviewDialog -> controller.showReviewDialog = false
                    controller.showReviewPromptDialog -> controller.showReviewPromptDialog = false
                    controller.showWordLookupSheet -> controller.closeWordLookup(true)
                    controller.showMediaSourceSheet -> controller.showMediaSourceSheet = false
                    controller.showModelPickerSheet -> controller.showModelPickerSheet = false
                    controller.showPlayerStyleSheet -> controller.showPlayerStyleSheet = false
                    controller.showPlayerSettingsSheet -> controller.showPlayerSettingsSheet = false
                    controller.showPlayerSubMenu -> controller.showPlayerSubMenu = false
                    controller.showSettingsSheet -> controller.showSettingsSheet = false
                    controller.showAiChatBox -> controller.showAiChatBox = false
                    controller.isFullscreen -> controller.setFullscreenMode(false)
                    controller.activeTabIndex != 0 -> controller.activeTabIndex = 0
                    else -> {
                        isEnabled = false
                        onBackPressedDispatcher.onBackPressed()
                    }
                }
            }
        })

        setContent {
            var splashVisible by remember { mutableStateOf(true) }
            var appReady by remember { mutableStateOf(false) }

            LaunchedEffect(Unit) {
                appReady = true
            }

            Box(modifier = Modifier.fillMaxSize()) {
                SubLyterRootApp(
                    controller = controller,
                    onSurfaceColorChanged = { colorInt ->
                        applyStatusBarColor(colorInt)
                        exoPlayerManager.hostSurfaceColorState.value = colorInt
                    },
                    onOpenInstagramLogin = { openInstagramLoginDialog() }
                )

                if (splashVisible) {
                    MaterialYouLaunchSplash(
                        readyToDismiss = appReady,
                        onDismissed = { splashVisible = false }
                    )
                }
            }
        }

        window.decorView.post {
            runCatching { applyBarIconAppearance(currentSurfaceColor) }
        }
    }

    override fun onPause() {
        super.onPause()
        if (::exoPlayerManager.isInitialized) {
            exoPlayerManager.pause()
        }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (::exoPlayerManager.isInitialized) {
            exoPlayerManager.onTrimMemory(level)
        }
    }

    override fun onLowMemory() {
        super.onLowMemory()
        onTrimMemory(TRIM_MEMORY_COMPLETE)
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
        if (intent == null || !::controller.isInitialized) return
        if (intent.action != Intent.ACTION_VIEW && intent.action != Intent.ACTION_SEND) return

        if (intent.action == Intent.ACTION_SEND) {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT)
            if (!sharedText.isNullOrBlank()) {
                val extracted = LinkMediaResolver.extractFirstUrl(sharedText)
                if (extracted.isNotEmpty()) {
                    controller.linkInputText = extracted
                    controller.resolveAndOpenLink(extracted)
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
            controller.linkInputText = uri.toString()
            controller.resolveAndOpenLink(uri.toString())
            return
        }
        if (scheme == "http" || scheme == "https") {
            val urlStr = uri.toString()
            val host = uri.host?.lowercase()?.removePrefix("www.") ?: ""
            val needsResolver = LinkMediaResolver.extractYouTubeVideoId(urlStr) != null ||
                LinkMediaResolver.extractVimeoVideoId(urlStr) != null ||
                LinkMediaResolver.extractInstagramShortcode(urlStr) != null ||
                urlStr.substringBefore('?').endsWith(".torrent", ignoreCase = true) ||
                host.endsWith("tiktok.com") || host.endsWith("instagram.com") || host == "instagr.am" ||
                host == "x.com" || host == "twitter.com" || host.endsWith("dailymotion.com") || host == "dai.ly" ||
                host.endsWith("streamable.com") || host.endsWith("coub.com") || host.contains("torrentio") ||
                host.endsWith("reddit.com") || host == "redd.it" || host == "v.redd.it" ||
                host.endsWith("rutube.ru") || host.endsWith("vk.com") || host.endsWith("vkvideo.ru")
            if (needsResolver) {
                controller.linkInputText = urlStr
                controller.resolveAndOpenLink(urlStr)
            } else {
                var displayName = uri.lastPathSegment?.substringBefore('?')?.substringAfterLast('/') ?: ""
                displayName = Uri.decode(displayName).orEmpty().trim().ifBlank { "Stream" }
                val mime = guessMediaMimeByExt(displayName, intent.type ?: "video/*")
                controller.openExternalStream(uri, displayName, mime)
            }
            return
        }

        if (scheme != "content" && scheme != "file") return
        takePersistableReadPermission(uri)
        val meta = queryUriMeta(uri, "video", intent.type ?: "video/*")
        controller.openLocalFile(uri, meta.name, meta.size, meta.mime, fromExternal = true)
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

    override fun onDestroy() {
        if (::controller.isInitialized) controller.release()
        if (::exoPlayerManager.isInitialized) exoPlayerManager.release()
        super.onDestroy()
    }
}

private data class SplashPalette(
    val surface: ComposeColor,
    val primary: ComposeColor,
    val primaryContainer: ComposeColor
)

/**
 * Clean original Material You / Material 3 Expressive ContainedLoadingIndicator-style launch reveal:
 * solid tonal container + single smooth morphing primary M3 shape (Circle <-> Squircle <-> Soft 4-point Star),
 * Emphasized Decelerate entry and clean scale/fade exit.
 */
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
                primaryContainer = resolveSystemColor(android.R.color.system_accent1_700, ComposeColor(0xFF164B79))
            )
        } else {
            SplashPalette(
                surface = resolveSystemColor(android.R.color.system_neutral1_10, ComposeColor(0xFFF8F9FF)),
                primary = resolveSystemColor(android.R.color.system_accent1_600, ComposeColor(0xFF1B8EF2)),
                primaryContainer = resolveSystemColor(android.R.color.system_accent1_100, ComposeColor(0xFFD3E7FD))
            )
        }
    }

    val currentReady by rememberUpdatedState(readyToDismiss)
    val emphasizedDecel = remember { CubicBezierEasing(0.05f, 0.7f, 0.1f, 1.0f) }
    val emphasizedAccel = remember { CubicBezierEasing(0.3f, 0.0f, 0.8f, 0.15f) }

    val enterScale = remember { Animatable(0.76f) }
    val enterAlpha = remember { Animatable(0f) }
    val morphProgress = remember { Animatable(0f) }
    val exitAlpha = remember { Animatable(1f) }
    val exitScale = remember { Animatable(1f) }
    val emblemPath = remember { Path() }

    LaunchedEffect(Unit) {
        try {
            launch { enterAlpha.animateTo(1f, tween(220, easing = emphasizedDecel)) }
            launch { enterScale.animateTo(1f, tween(340, easing = emphasizedDecel)) }
            launch { morphProgress.animateTo(2f, tween(680, easing = emphasizedDecel)) }

            delay(540L)
            if (!currentReady) {
                withTimeoutOrNull(1000L) {
                    snapshotFlow { currentReady }.first { it }
                }
            }

            launch { exitAlpha.animateTo(0f, tween(210, easing = FastOutSlowInEasing)) }
            exitScale.animateTo(1.12f, tween(210, easing = emphasizedAccel))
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
        Canvas(
            modifier = Modifier
                .size(84.dp)
                .graphicsLayer {
                    val s = enterScale.value * exitScale.value
                    scaleX = s
                    scaleY = s
                    alpha = enterAlpha.value.coerceIn(0f, 1f)
                }
        ) {
            if (size.width <= 1f || size.height <= 1f) return@Canvas
            val cx = size.width * 0.5f
            val cy = size.height * 0.5f

            // Official Material 3 Expressive ContainedLoadingIndicator circular container
            drawCircle(
                color = palette.primaryContainer,
                radius = 36.dp.toPx(),
                center = Offset(cx, cy)
            )

            // Single canonical Material 3 Expressive morphing primary emblem
            // 0 = Circle -> 1 = Soft Rounded Squircle -> 2 = Soft 4-Point Pill/Star
            val mp = morphProgress.value.coerceIn(0f, 2f)
            val rot = mp * (PI / 4.0)
            val rBase = 17.5.dp.toPx()

            fun rCircle(): Double = 0.92
            fun rSquircle(t: Double): Double {
                val c = abs(cos(t))
                val s = abs(sin(t))
                return (c.pow(4.0) + s.pow(4.0)).pow(-0.25) * 0.86
            }
            fun rSoftStar4(t: Double): Double {
                val c = cos(t)
                val s = sin(t)
                val eps = 0.14
                val ac = sqrt(c * c + eps * eps)
                val asVal = sqrt(s * s + eps * eps)
                val p = 0.62
                val r = (ac.pow(p) + asVal.pow(p)).pow(-1.0 / p)
                val tip = (sqrt(1.0 + eps * eps).pow(p) + eps.pow(p)).pow(-1.0 / p)
                return (r / tip) * 1.08
            }

            val steps = 80
            val twoPi = 2.0 * PI
            emblemPath.reset()
            for (i in 0 until steps) {
                val t = (i.toDouble() / steps) * twoPi
                val factor = if (mp <= 1f) {
                    val f = mp.toDouble()
                    rCircle() * (1.0 - f) + rSquircle(t) * f
                } else {
                    val f = (mp - 1f).toDouble()
                    rSquircle(t) * (1.0 - f) + rSoftStar4(t) * f
                }
                val r = (rBase * factor).toFloat()
                val a = t + rot
                val x = cx + r * cos(a).toFloat()
                val y = cy + r * sin(a).toFloat()
                if (i == 0) emblemPath.moveTo(x, y) else emblemPath.lineTo(x, y)
            }
            emblemPath.close()

            drawPath(path = emblemPath, color = palette.primary)
        }
    }
}
