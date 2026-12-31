package com.fromsub.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.content.ComponentCallbacks2
import android.content.Context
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
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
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
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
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
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

@OptIn(UnstableApi::class)
class MainActivity : ComponentActivity() {

    private lateinit var exoPlayerManager: ExoPlayerManager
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

    private var lastHapticTimeMs: Long = 0L

    @Suppress("DEPRECATION")
    private fun resolveVibrator(): Vibrator? {
        return try {
            val v = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val vm = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                vm?.defaultVibrator
            } else {
                getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            if (v != null && v.hasVibrator()) v else null
        } catch (_: Exception) {
            null
        }
    }

    @Suppress("DEPRECATION")
    private fun triggerFallbackViewHaptic(kind: String) {
        val code = when (kind) {
            "click" -> HapticFeedbackConstants.CONTEXT_CLICK
            "confirm" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.LONG_PRESS
            "reject" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
            "segment" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) HapticFeedbackConstants.SEGMENT_TICK else HapticFeedbackConstants.CLOCK_TICK
            "slider" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) HapticFeedbackConstants.SEGMENT_FREQUENT_TICK else HapticFeedbackConstants.CLOCK_TICK
            "heavy" -> HapticFeedbackConstants.LONG_PRESS
            else -> HapticFeedbackConstants.CLOCK_TICK
        }
        window.decorView.performHapticFeedback(code, HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING)
    }

    @Suppress("DEPRECATION")
    fun performHaptic(kind: String) {
        val now = SystemClock.uptimeMillis()
        val minGap = if (kind == "slider") 30L else 20L
        if (now - lastHapticTimeMs < minGap && kind != "confirm" && kind != "reject") return
        lastHapticTimeMs = now

        runOnUiThread {
            val vibrator = resolveVibrator()
            if (vibrator == null) {
                runCatching { triggerFallbackViewHaptic(kind) }
                return@runOnUiThread
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    // Use crisp hardware predefined effects when natively supported on API 30+ (LRA motors),
                    // otherwise fall back to clean calibrated one-shot / waveform vibrations (works on ALL OEMs).
                    val predefinedId = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        when (kind) {
                            "click" -> VibrationEffect.EFFECT_CLICK
                            "segment", "tick", "slider" -> VibrationEffect.EFFECT_TICK
                            "confirm" -> VibrationEffect.EFFECT_DOUBLE_CLICK
                            "heavy" -> VibrationEffect.EFFECT_HEAVY_CLICK
                            else -> -1
                        }
                    } else -1

                    val predefinedSupported = predefinedId != -1 &&
                        Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
                        runCatching {
                            vibrator.areAllEffectsSupported(predefinedId) == Vibrator.VIBRATION_EFFECT_SUPPORT_YES
                        }.getOrDefault(false)

                    val effect = if (predefinedSupported && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        VibrationEffect.createPredefined(predefinedId)
                    } else {
                        val hasAmp = vibrator.hasAmplitudeControl()
                        fun amp(v: Int): Int = if (hasAmp) v else VibrationEffect.DEFAULT_AMPLITUDE
                        when (kind) {
                            "confirm" -> {
                                val timings = longArrayOf(0L, 16L, 42L, 24L)
                                if (hasAmp) VibrationEffect.createWaveform(timings, intArrayOf(0, 160, 0, 220), -1)
                                else VibrationEffect.createWaveform(timings, -1)
                            }
                            "reject" -> {
                                val timings = longArrayOf(0L, 22L, 36L, 22L, 36L, 26L)
                                if (hasAmp) VibrationEffect.createWaveform(timings, intArrayOf(0, 190, 0, 190, 0, 220), -1)
                                else VibrationEffect.createWaveform(timings, -1)
                            }
                            "heavy" -> VibrationEffect.createOneShot(32L, amp(225))
                            "click" -> VibrationEffect.createOneShot(18L, amp(165))
                            "segment" -> VibrationEffect.createOneShot(13L, amp(125))
                            "slider" -> VibrationEffect.createOneShot(9L, amp(85))
                            else -> VibrationEffect.createOneShot(12L, amp(115))
                        }
                    }
                    vibrator.vibrate(effect)
                } else {
                    when (kind) {
                        "confirm" -> vibrator.vibrate(longArrayOf(0L, 16L, 42L, 24L), -1)
                        "reject" -> vibrator.vibrate(longArrayOf(0L, 22L, 36L, 22L, 36L, 26L), -1)
                        "heavy" -> vibrator.vibrate(32L)
                        "click" -> vibrator.vibrate(18L)
                        "segment" -> vibrator.vibrate(13L)
                        "slider" -> vibrator.vibrate(9L)
                        else -> vibrator.vibrate(12L)
                    }
                }
            } catch (_: Exception) {
                runCatching { triggerFallbackViewHaptic(kind) }
            }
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
            destroy()
        }
        webViewRef = null
        exoPlayerManager.release()
        super.onDestroy()
    }
}

@OptIn(UnstableApi::class)
@SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
@Composable
fun HybridVideoApp(
    exoPlayerManager: ExoPlayerManager,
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

                    webViewClient = object : WebViewClient() {
                        override fun shouldOverrideUrlLoading(
                            view: WebView?,
                            request: WebResourceRequest?
                        ): Boolean {
                            val uri = request?.url ?: return true
                            val urlStr = uri.toString()
                            if (request.isForMainFrame == false) {
                                return false
                            }
                            if (
                                urlStr.startsWith("https://appassets.androidplatform.net/") ||
                                urlStr.startsWith("file:///android_asset/")
                            ) {
                                return false
                            }
                            if (urlStr.startsWith("https://") || urlStr.startsWith("http://")) {
                                try {
                                    context.startActivity(Intent(Intent.ACTION_VIEW, uri).apply {
                                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                    })
                                } catch (_: Exception) {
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
                                return exoPlayerManager.buildChunkStreamResponse(url)
                            }
                            val res = assetLoader.shouldInterceptRequest(uri) ?: return null
                            val lowerPath = (uri.path ?: "").lowercase(java.util.Locale.ROOT)
                            val mime = when {
                                lowerPath.endsWith(".wasm") -> "application/wasm"
                                lowerPath.endsWith(".js") || lowerPath.endsWith(".mjs") -> "application/javascript"
                                else -> res.mimeType
                            }
                            val headers = HashMap<String, String>()
                            res.responseHeaders?.let { headers.putAll(it) }
                            headers["Cross-Origin-Opener-Policy"] = "same-origin"
                            headers["Cross-Origin-Embedder-Policy"] = "credentialless"
                            headers["Cross-Origin-Resource-Policy"] = "same-origin"
                            val safeStatusCode = if (res.statusCode in 100..299 || res.statusCode in 400..599) {
                                res.statusCode
                            } else {
                                200
                            }
                            val safeReasonPhrase = res.reasonPhrase?.takeIf { it.isNotBlank() }
                                ?: if (safeStatusCode == 404) "Not Found" else "OK"
                            return WebResourceResponse(
                                mime,
                                res.encoding,
                                safeStatusCode,
                                safeReasonPhrase,
                                headers,
                                res.data
                            )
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
                                } catch (_: Exception) {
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

    val glowAlpha = remember { Animatable(0f) }
    val ringProgress = remember { Animatable(0f) }
    val squircleScale = remember { Animatable(0.62f) }
    val squircleAlpha = remember { Animatable(0f) }
    val squircleRotation = remember { Animatable(-10f) }

    val pill1 = remember { Animatable(0f) }
    val pill2 = remember { Animatable(0f) }
    val pill3 = remember { Animatable(0f) }

    val exitAlpha = remember { Animatable(1f) }
    val exitScale = remember { Animatable(1f) }

    LaunchedEffect(Unit) {
        try {
            launch {
                glowAlpha.animateTo(1f, tween(480, easing = FastOutSlowInEasing))
            }
            launch {
                ringProgress.animateTo(1f, tween(680, easing = emphasizedDecel))
            }
            launch {
                squircleAlpha.animateTo(1f, tween(280, easing = FastOutSlowInEasing))
            }
            launch {
                squircleScale.animateTo(1f, tween(420, easing = emphasizedDecel))
            }
            launch {
                squircleRotation.animateTo(0f, tween(420, easing = emphasizedDecel))
            }

            delay(90L)
            launch { pill1.animateTo(1f, tween(300, easing = emphasizedDecel)) }

            delay(90L)
            launch { pill2.animateTo(1f, tween(300, easing = emphasizedDecel)) }

            delay(80L)
            launch { pill3.animateTo(1f, tween(300, easing = emphasizedDecel)) }

            delay(380L)
            if (!currentReady) {
                withTimeoutOrNull(2000L) {
                    snapshotFlow { currentReady }.first { it }
                }
            }

            launch { exitAlpha.animateTo(0f, tween(280, easing = FastOutSlowInEasing)) }
            exitScale.animateTo(1.06f, tween(280, easing = FastOutSlowInEasing))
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
        val tintColor = palette.primaryContainer.copy(alpha = (0.20f * glowAlpha.value).coerceIn(0f, 1f))
        val secondaryTint = palette.secondaryContainer.copy(alpha = (0.12f * glowAlpha.value).coerceIn(0f, 1f))
        Canvas(modifier = Modifier.fillMaxSize()) {
            val radius = maxOf(size.width, size.height) * 0.55f
            if (radius > 1f && glowAlpha.value > 0.001f) {
                val center = Offset(size.width * 0.5f, size.height * 0.5f)
                drawCircle(
                    brush = Brush.radialGradient(
                        colors = listOf(tintColor, secondaryTint, ComposeColor.Transparent),
                        center = center,
                        radius = radius
                    ),
                    center = center,
                    radius = radius
                )
            }
        }

        Canvas(
            modifier = Modifier
                .size(112.dp)
                .graphicsLayer {
                    scaleX = exitScale.value
                    scaleY = exitScale.value
                }
        ) {
            if (size.width <= 1f || size.height <= 1f) return@Canvas
            val center = Offset(size.width * 0.5f, size.height * 0.5f)

            val rp = ringProgress.value.coerceIn(0f, 1f)
            val ringAlpha = ((1f - rp) * 0.65f).coerceIn(0f, 1f)
            if (ringAlpha > 0.01f) {
                val ringRadius = (30.dp + 24.dp * rp).toPx()
                if (ringRadius > 1f) {
                    drawCircle(
                        color = palette.primaryContainer.copy(alpha = ringAlpha),
                        radius = ringRadius,
                        center = center,
                        style = Stroke(width = (2.5.dp * (1f - 0.35f * rp)).toPx())
                    )
                }
            }

            val sqAlpha = squircleAlpha.value.coerceIn(0f, 1f)
            val sqSide = 68.dp.toPx() * squircleScale.value.coerceAtLeast(0.05f)
            val cornerPx = 22.dp.toPx() * squircleScale.value.coerceAtLeast(0.05f)
            if (sqSide > 1f && sqAlpha > 0.01f) {
                rotate(degrees = squircleRotation.value, pivot = center) {
                    drawRoundRect(
                        color = palette.primaryContainer.copy(alpha = sqAlpha),
                        topLeft = Offset(center.x - sqSide * 0.5f, center.y - sqSide * 0.5f),
                        size = Size(sqSide, sqSide),
                        cornerRadius = CornerRadius(cornerPx, cornerPx)
                    )

                    val pillH = 7.dp.toPx()
                    val pillGap = 5.5.dp.toPx()
                    val startX = center.x - 21.dp.toPx()
                    val blockTop = center.y - (pillH * 3f + pillGap * 2f) * 0.5f

                    fun drawCaptionPill(rowIdx: Int, targetW: Float, progress: Float, color: ComposeColor) {
                        val p = progress.coerceIn(0f, 1f)
                        if (p <= 0.01f) return
                        val w = targetW * (0.45f + 0.55f * p)
                        val x = startX + (1f - p) * (-8.dp.toPx())
                        val y = blockTop + rowIdx * (pillH + pillGap) + (1f - p) * 3.dp.toPx()
                        if (w > 1f && pillH > 1f) {
                            drawRoundRect(
                                color = color.copy(alpha = p),
                                topLeft = Offset(x, y),
                                size = Size(w, pillH),
                                cornerRadius = CornerRadius(pillH * 0.5f, pillH * 0.5f)
                            )
                        }
                    }

                    drawCaptionPill(0, 34.dp.toPx(), pill1.value, palette.primary)
                    drawCaptionPill(1, 42.dp.toPx(), pill2.value, palette.onPrimaryContainer)
                    drawCaptionPill(2, 24.dp.toPx(), pill3.value, palette.tertiary)
                }
            }
        }
    }
}
