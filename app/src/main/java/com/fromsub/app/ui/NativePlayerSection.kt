package com.fromsub.app.ui

import android.annotation.SuppressLint
import android.graphics.Color as AndroidColor
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.annotation.OptIn
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.PlayerView
import com.fromsub.app.core.AppCatalog
import com.fromsub.app.core.SubCue
import com.fromsub.app.core.SubLyterController
import com.fromsub.app.core.SubtitlesEngine
import com.fromsub.app.core.SubtitleStyleConfig
import kotlinx.coroutines.delay
import java.util.Locale

@OptIn(UnstableApi::class)
@Composable
fun NativePlayerSection(
    controller: SubLyterController,
    isFullscreenView: Boolean,
    modifier: Modifier = Modifier
) {
    val media = controller.activeMedia ?: return
    val isYouTube = controller.isYouTubeActive
    val style = controller.style
    val settings = controller.settings
    val accent = MaterialTheme.colorScheme.primary

    val isPlaying = if (isYouTube) controller.ytIsPlaying else controller.exoPlayerManager.isPlayingState.value
    val livePosSec = if (isYouTube) controller.ytPositionSec else (controller.exoPlayerManager.positionMsState.longValue / 1000.0)
    val durationSec = if (isYouTube) controller.ytDurationSec else (controller.exoPlayerManager.durationMsState.longValue / 1000.0)

    var controlsVisible by remember { mutableStateOf(true) }
    var controlsBump by remember { mutableIntStateOf(0) }
    var scrubbing by remember { mutableStateOf(false) }
    var scrubSec by remember { mutableFloatStateOf(0f) }
    var seekFlashSign by remember { mutableIntStateOf(0) } // -1 rewind, +1 forward
    var seekFlashCount by remember { mutableIntStateOf(0) }

    LaunchedEffect(controlsVisible, isPlaying, controlsBump, scrubbing) {
        if (controlsVisible && isPlaying && !scrubbing) {
            delay(3200L)
            controlsVisible = false
        }
    }

    LaunchedEffect(seekFlashCount) {
        if (seekFlashCount > 0) {
            delay(520L)
            seekFlashSign = 0
        }
    }

    val containerModifier = if (isFullscreenView) {
        modifier
            .fillMaxSize()
            .background(Color.Black)
    } else {
        val vw = controller.exoPlayerManager.videoWidthState.intValue
        val vh = controller.exoPlayerManager.videoHeightState.intValue
        val portrait = media.isPortrait || (vh > vw && vw > 0)
        val aspect = when {
            isYouTube -> 16f / 9f
            vw > 0 && vh > 0 -> (vw.toFloat() / vh.toFloat()).coerceIn(0.56f, 2.2f)
            portrait -> 9f / 14f
            else -> 16f / 9f
        }
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .background(Color.Black)
            .aspectRatio(aspect)
    }

    Box(modifier = containerModifier) {
        // 1. Video surface: Native Media3 PlayerView OR isolated YouTube IFrame WebView
        if (isYouTube) {
            YouTubePlayerHost(
                youtubeId = media.youtubeId,
                controller = controller,
                modifier = Modifier.fillMaxSize()
            )
        } else {
            NativeExoPlayerHost(
                controller = controller,
                modifier = Modifier.fillMaxSize()
            )
        }

        // 2. Touch gesture layer (tap to show/hide controls, double tap left/right +/-10s)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .pointerInput(isYouTube) {
                    detectTapGestures(
                        onTap = {
                            controlsVisible = !controlsVisible
                            controlsBump++
                        },
                        onDoubleTap = { offset ->
                            val isLeft = offset.x < size.width / 2f
                            controller.seekBySec(if (isLeft) -10.0 else 10.0)
                            seekFlashSign = if (isLeft) -1 else 1
                            seekFlashCount++
                            controlsBump++
                        }
                    )
                }
        )

        // 3. Double-tap seek flash indicator
        AnimatedVisibility(
            visible = seekFlashSign != 0,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier
                .align(if (seekFlashSign < 0) Alignment.CenterStart else Alignment.CenterEnd)
                .padding(horizontal = 28.dp)
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .clip(RoundedCornerShape(24.dp))
                    .background(Color.Black.copy(alpha = 0.56f))
                    .padding(horizontal = 16.dp, vertical = 10.dp)
            ) {
                Icon(
                    imageVector = if (seekFlashSign < 0) AppIcons.FastRewind else AppIcons.FastForward,
                    contentDescription = null,
                    tint = Color.White,
                    modifier = Modifier.size(28.dp)
                )
                Text(
                    text = if (seekFlashSign < 0) "-10s" else "+10s",
                    color = Color.White,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }
        }

        // 4. Native Jetpack Compose Subtitle Overlay (always clickable for word lookup!)
        SubtitleOverlayLayer(
            cues = controller.cues,
            secondaryCues = if (settings.dualSubEnabled) controller.secondaryCues else emptyList(),
            originalCues = controller.originalCues,
            currentTimeSec = if (scrubbing) scrubSec.toDouble() else livePosSec,
            style = style,
            accentColor = accent,
            controlsVisible = controlsVisible,
            isFullscreen = isFullscreenView,
            onWordClick = { word, mainLine, origLine ->
                controller.onWordTapped(word, mainLine, origLine)
            },
            modifier = Modifier.fillMaxSize()
        )

        // 5. Controls Overlay (Top bar in fullscreen, Center Play/Pause, Bottom Spring Seekbar & Tools)
        AnimatedVisibility(
            visible = controlsVisible,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier.fillMaxSize()
        ) {
            Box(modifier = Modifier.fillMaxSize()) {
                // Top scrim & fullscreen header
                if (isFullscreenView) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .align(Alignment.TopCenter)
                            .background(
                                Brush.verticalGradient(
                                    listOf(Color.Black.copy(alpha = 0.72f), Color.Transparent)
                                )
                            )
                            .padding(horizontal = 12.dp, vertical = 10.dp)
                    ) {
                        IconButton(onClick = {
                            controller.haptic("click")
                            controller.setFullscreenMode(false)
                        }) {
                            Icon(AppIcons.Back, contentDescription = "Back", tint = Color.White)
                        }
                        Text(
                            text = media.name,
                            color = Color.White,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        if (settings.playbackSpeed != 1f) {
                            Text(
                                text = String.format(Locale.US, "%.2gx", settings.playbackSpeed),
                                color = accent,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(Color.Black.copy(alpha = 0.5f))
                                    .padding(horizontal = 8.dp, vertical = 3.dp)
                            )
                        }
                    }
                }

                // Center Play/Pause floating pill
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .align(Alignment.Center)
                        .size(56.dp)
                        .clip(CircleShape)
                        .background(Color.Black.copy(alpha = 0.52f))
                        .border(1.dp, Color.White.copy(alpha = 0.2f), CircleShape)
                        .clickable {
                            controller.togglePlay()
                            controlsBump++
                        }
                ) {
                    Icon(
                        imageVector = if (isPlaying) AppIcons.Pause else AppIcons.Play,
                        contentDescription = if (isPlaying) "Pause" else "Play",
                        tint = Color.White,
                        modifier = Modifier.size(30.dp)
                    )
                }

                // Bottom controls bar
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .align(Alignment.BottomCenter)
                        .background(
                            Brush.verticalGradient(
                                listOf(Color.Transparent, Color.Black.copy(alpha = 0.82f))
                            )
                        )
                        .padding(horizontal = 10.dp, vertical = 6.dp)
                ) {
                    val maxDur = durationSec.coerceAtLeast(1.0).toFloat()
                    val displayPos = if (scrubbing) scrubSec else livePosSec.toFloat().coerceIn(0f, maxDur)

                    NativeSpringSlider(
                        value = displayPos,
                        onValueChange = { v ->
                            scrubbing = true
                            scrubSec = v
                            controlsBump++
                        },
                        valueRange = 0f..maxDur,
                        compact = true,
                        accentColor = accent,
                        inactiveTrackColor = Color.White.copy(alpha = 0.30f),
                        onHaptic = { controller.haptic(it) },
                        onValueChangeFinished = {
                            controller.seekToSec(scrubSec.toDouble())
                            scrubbing = false
                            controlsBump++
                        }
                    )

                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        IconButton(
                            onClick = {
                                controller.togglePlay()
                                controlsBump++
                            },
                            modifier = Modifier.size(34.dp)
                        ) {
                            Icon(
                                imageVector = if (isPlaying) AppIcons.Pause else AppIcons.Play,
                                contentDescription = null,
                                tint = Color.White,
                                modifier = Modifier.size(20.dp)
                            )
                        }

                        Text(
                            text = "${SubtitlesEngine.formatTimeDisplay(displayPos.toDouble())} / ${SubtitlesEngine.formatTimeDisplay(durationSec)}",
                            color = Color.White.copy(alpha = 0.92f),
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.padding(start = 4.dp)
                        )

                        Spacer(modifier = Modifier.weight(1f))

                        // Subtitle track & style menu
                        IconButton(
                            onClick = {
                                controller.haptic("click")
                                controller.showPlayerSubMenu = true
                            },
                            modifier = Modifier.size(36.dp)
                        ) {
                            Icon(
                                imageVector = AppIcons.Subtitles,
                                contentDescription = "Subtitles",
                                tint = if (controller.cues.isNotEmpty()) accent else Color.White.copy(alpha = 0.85f),
                                modifier = Modifier.size(20.dp)
                            )
                        }

                        // Player settings (speed, volume, boost, offset, fit, tracks)
                        IconButton(
                            onClick = {
                                controller.haptic("click")
                                controller.refreshAudioTracks()
                                controller.showPlayerSettingsSheet = true
                            },
                            modifier = Modifier.size(36.dp)
                        ) {
                            Icon(
                                imageVector = AppIcons.Tune,
                                contentDescription = "Player settings",
                                tint = Color.White,
                                modifier = Modifier.size(20.dp)
                            )
                        }

                        // Fullscreen toggle
                        IconButton(
                            onClick = {
                                controller.haptic("click")
                                controller.setFullscreenMode(!isFullscreenView)
                            },
                            modifier = Modifier.size(36.dp)
                        ) {
                            Icon(
                                imageVector = if (isFullscreenView) AppIcons.FullscreenExit else AppIcons.Fullscreen,
                                contentDescription = "Fullscreen",
                                tint = Color.White,
                                modifier = Modifier.size(20.dp)
                            )
                        }
                    }
                }
            }
        }
    }
}

@OptIn(UnstableApi::class)
@Composable
private fun NativeExoPlayerHost(
    controller: SubLyterController,
    modifier: Modifier = Modifier
) {
    val resizeMode by controller.exoPlayerManager.resizeModeState
    var playerViewRef by remember { mutableStateOf<PlayerView?>(null) }

    DisposableEffect(Unit) {
        onDispose {
            playerViewRef?.player = null
            playerViewRef = null
        }
    }

    AndroidView(
        factory = { ctx ->
            PlayerView(ctx).apply {
                useController = false
                this.resizeMode = resizeMode
                isFocusable = false
                isFocusableInTouchMode = false
                setBackgroundColor(AndroidColor.BLACK)
                setShutterBackgroundColor(AndroidColor.BLACK)
                setKeepContentOnPlayerReset(false)
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
                player = controller.exoPlayerManager.exoPlayer
                playerViewRef = this
            }
        },
        update = { pv ->
            if (pv.player !== controller.exoPlayerManager.exoPlayer) {
                pv.player = controller.exoPlayerManager.exoPlayer
            }
            pv.resizeMode = resizeMode
        },
        modifier = modifier
    )
}

/**
 * Isolated minimal WebView created ONLY while a YouTube video is active,
 * strictly hosting the official YouTube IFrame Player API underneath native Compose subtitles & controls.
 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun YouTubePlayerHost(
    youtubeId: String,
    controller: SubLyterController,
    modifier: Modifier = Modifier
) {
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    val safeId = remember(youtubeId) { youtubeId.replace(Regex("[^a-zA-Z0-9_-]"), "") }

    DisposableEffect(safeId) {
        onDispose {
            controller.ytCommandHandler = null
            webViewRef?.let { wv ->
                runCatching {
                    wv.stopLoading()
                    wv.removeJavascriptInterface("YTHost")
                    wv.destroy()
                }
            }
            webViewRef = null
        }
    }

    val html = remember(safeId) {
        """
        <!DOCTYPE html>
        <html>
        <head>
        <meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
        <style>
          html,body,#player{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden;}
        </style>
        </head>
        <body>
        <div id="player"></div>
        <script src="https://www.youtube.com/iframe_api"></script>
        <script>
          var player = null;
          var timer = null;
          function onYouTubeIframeAPIReady() {
            player = new YT.Player('player', {
              videoId: '$safeId',
              width: '100%',
              height: '100%',
              playerVars: {
                playsinline: 1,
                controls: 0,
                rel: 0,
                modestbranding: 1,
                iv_load_policy: 3,
                fs: 0,
                disablekb: 1
              },
              events: {
                onReady: function(e) {
                  try {
                    var dur = player.getDuration ? (player.getDuration() || 0) : 0;
                    YTHost.onReady(dur);
                  } catch(_) {}
                  if (timer) clearInterval(timer);
                  timer = setInterval(function() {
                    if (!player || !player.getCurrentTime) return;
                    try {
                      YTHost.onTime(player.getCurrentTime() || 0, player.getDuration() || 0);
                    } catch(_) {}
                  }, 100);
                },
                onStateChange: function(e) {
                  try { YTHost.onState(e.data === YT.PlayerState.PLAYING); } catch(_) {}
                },
                onError: function(e) {
                  try { YTHost.onError(e.data || 0); } catch(_) {}
                }
              }
            });
          }
          window.__ytCmd = function(action, arg) {
            if (!player) return;
            try {
              if (action === 'play') player.playVideo();
              else if (action === 'pause') player.pauseVideo();
              else if (action === 'seek') player.seekTo(arg, true);
              else if (action === 'rate') player.setPlaybackRate(arg);
              else if (action === 'volume') player.setVolume(Math.max(0, Math.min(100, arg)));
            } catch(_) {}
          };
        </script>
        </body>
        </html>
        """.trimIndent()
    }

    AndroidView(
        factory = { ctx ->
            val mainHandler = android.os.Handler(android.os.Looper.getMainLooper())
            val bridge = object {
                @JavascriptInterface
                fun onReady(dur: Double) {
                    mainHandler.post { controller.ytDurationSec = dur }
                }

                @JavascriptInterface
                fun onState(playing: Boolean) {
                    mainHandler.post { controller.ytIsPlaying = playing }
                }

                @JavascriptInterface
                fun onTime(pos: Double, dur: Double) {
                    mainHandler.post {
                        controller.ytPositionSec = pos
                        if (dur > 0.0) controller.ytDurationSec = dur
                    }
                }

                @JavascriptInterface
                fun onError(code: Int) {
                    mainHandler.post {
                        controller.reportYouTubeError(code)
                    }
                }
            }

            WebView(ctx).apply {
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
                setBackgroundColor(AndroidColor.BLACK)
                settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    mediaPlaybackRequiresUserGesture = false
                    allowFileAccess = false
                    mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                }
                addJavascriptInterface(bridge, "YTHost")
                webViewClient = object : WebViewClient() {
                    override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                        val host = request?.url?.host?.lowercase().orEmpty()
                        val allowed = host.endsWith("youtube.com") || host.endsWith("youtube-nocookie.com")
                        return !allowed
                    }
                }
                controller.ytCommandHandler = { action, arg ->
                    post {
                        evaluateJavascript("window.__ytCmd && window.__ytCmd('$action', $arg);", null)
                    }
                }
                loadDataWithBaseURL("https://www.youtube-nocookie.com", html, "text/html", "utf-8", null)
                webViewRef = this
            }
        },
        modifier = modifier
    )
}

/**
 * 100% Native Jetpack Compose Subtitle Overlay supporting:
 * - progressive word reveal ("hidden"), karaoke highlight ("karaoke"), full line ("full")
 * - all 4 dual layouts (trans-top, orig-top, split-orig-top, split-trans-top)
 * - speaker tinting, drop shadow, dark/glass/accent pill backdrops, clickable words for AI lookup
 */
@Composable
fun SubtitleOverlayLayer(
    cues: List<SubCue>,
    secondaryCues: List<SubCue>,
    originalCues: List<SubCue>,
    currentTimeSec: Double,
    style: SubtitleStyleConfig,
    accentColor: Color,
    controlsVisible: Boolean,
    isFullscreen: Boolean,
    onWordClick: (word: String, mainSentence: String, origSentence: String) -> Unit,
    modifier: Modifier = Modifier
) {
    if (cues.isEmpty()) return

    val offsetSec = style.offsetMs / 1000.0
    val holdSec = style.holdMs / 1000.0
    val activeIdx = SubtitlesEngine.findActiveCueIndex(cues, currentTimeSec, offsetSec, holdSec)
    if (activeIdx < 0) return
    val mainCue = cues[activeIdx]

    val dualCue = if (secondaryCues.isNotEmpty()) {
        SubtitlesEngine.findBestDualCue(secondaryCues, mainCue, currentTimeSec, offsetSec, holdSec)
    } else null

    val origSentence = remember(mainCue, originalCues) {
        if (originalCues.isEmpty()) mainCue.text
        else SubtitlesEngine.findBestDualCue(originalCues, mainCue, currentTimeSec, offsetSec, holdSec)?.text ?: mainCue.text
    }

    val isSplit = dualCue != null && (style.dualLayout == "split-orig-top" || style.dualLayout == "split-trans-top")

    BoxWithConstraints(modifier = modifier) {
        val hDp = maxHeight
        val bottomOffsetDp = (hDp * (style.bottomPercent.coerceIn(0, 40) / 100f)) +
            (if (controlsVisible && style.verticalPos == "bottom") 48.dp else 8.dp)

        val horizAlign = when (style.align) {
            "left" -> Alignment.Start
            "right" -> Alignment.End
            else -> Alignment.CenterHorizontally
        }
        val boxAlign = when (style.verticalPos) {
            "top" -> when (style.align) {
                "left" -> Alignment.TopStart
                "right" -> Alignment.TopEnd
                else -> Alignment.TopCenter
            }
            "middle" -> when (style.align) {
                "left" -> Alignment.CenterStart
                "right" -> Alignment.CenterEnd
                else -> Alignment.Center
            }
            else -> when (style.align) {
                "left" -> Alignment.BottomStart
                "right" -> Alignment.BottomEnd
                else -> Alignment.BottomCenter
            }
        }

        val maxPillWidth = maxWidth * (style.widthPercent.coerceIn(45, 100) / 100f)
        val scaleFactor = if (isFullscreen) 1.15f else 0.92f

        if (isSplit && dualCue != null) {
            val topIsOrig = style.dualLayout == "split-orig-top"
            // Top split cue
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = if (isFullscreen) 46.dp else 10.dp, start = 10.dp, end = 10.dp)
                    .widthIn(max = maxPillWidth)
            ) {
                if (topIsOrig) {
                    SubtitlePillBlock(
                        cue = dualCue,
                        currentTimeSec = currentTimeSec,
                        style = style,
                        accentColor = accentColor,
                        isSecondary = true,
                        scaleFactor = scaleFactor,
                        onWordClick = { w -> onWordClick(w, dualCue.text, origSentence) }
                    )
                } else {
                    SubtitlePillBlock(
                        cue = mainCue,
                        currentTimeSec = currentTimeSec,
                        style = style,
                        accentColor = accentColor,
                        isSecondary = false,
                        scaleFactor = scaleFactor,
                        onWordClick = { w -> onWordClick(w, mainCue.text, origSentence) }
                    )
                }
            }
            // Bottom split cue
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = bottomOffsetDp, start = 10.dp, end = 10.dp)
                    .widthIn(max = maxPillWidth)
            ) {
                if (topIsOrig) {
                    SubtitlePillBlock(
                        cue = mainCue,
                        currentTimeSec = currentTimeSec,
                        style = style,
                        accentColor = accentColor,
                        isSecondary = false,
                        scaleFactor = scaleFactor,
                        onWordClick = { w -> onWordClick(w, mainCue.text, origSentence) }
                    )
                } else {
                    SubtitlePillBlock(
                        cue = dualCue,
                        currentTimeSec = currentTimeSec,
                        style = style,
                        accentColor = accentColor,
                        isSecondary = true,
                        scaleFactor = scaleFactor,
                        onWordClick = { w -> onWordClick(w, dualCue.text, origSentence) }
                    )
                }
            }
        } else {
            val padMod = when (style.verticalPos) {
                "top" -> Modifier.padding(top = if (isFullscreen) 48.dp else 12.dp, start = 10.dp, end = 10.dp)
                "middle" -> Modifier.padding(horizontal = 10.dp)
                else -> Modifier.padding(bottom = bottomOffsetDp, start = 10.dp, end = 10.dp)
            }

            Column(
                horizontalAlignment = horizAlign,
                verticalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier
                    .align(boxAlign)
                    .then(padMod)
                    .widthIn(max = maxPillWidth)
            ) {
                if (dualCue != null && style.dualLayout == "orig-top") {
                    SubtitlePillBlock(
                        cue = dualCue,
                        currentTimeSec = currentTimeSec,
                        style = style,
                        accentColor = accentColor,
                        isSecondary = true,
                        scaleFactor = scaleFactor,
                        onWordClick = { w -> onWordClick(w, dualCue.text, origSentence) }
                    )
                }

                SubtitlePillBlock(
                    cue = mainCue,
                    currentTimeSec = currentTimeSec,
                    style = style,
                    accentColor = accentColor,
                    isSecondary = false,
                    scaleFactor = scaleFactor,
                    onWordClick = { w -> onWordClick(w, mainCue.text, origSentence) }
                )

                if (dualCue != null && style.dualLayout != "orig-top") {
                    SubtitlePillBlock(
                        cue = dualCue,
                        currentTimeSec = currentTimeSec,
                        style = style,
                        accentColor = accentColor,
                        isSecondary = true,
                        scaleFactor = scaleFactor,
                        onWordClick = { w -> onWordClick(w, dualCue.text, origSentence) }
                    )
                }
            }
        }
    }
}

@kotlin.OptIn(ExperimentalLayoutApi::class)
@Composable
fun SubtitlePillBlock(
    cue: SubCue,
    currentTimeSec: Double,
    style: SubtitleStyleConfig,
    accentColor: Color,
    isSecondary: Boolean,
    scaleFactor: Float = 1f,
    onWordClick: ((String) -> Unit)? = null
) {
    val (fontFamily, fontWeight) = resolveSubtitleFont(style.fontId)
    val baseSizeSp = (style.sizeSp * (if (isSecondary) 0.80f else 1f) * scaleFactor).coerceIn(11f, 38f)

    val speakerTint = if (style.speakerSep && cue.speaker != null && !isSecondary) {
        val spIdx = cue.speaker.coerceAtLeast(0) % AppCatalog.SPEAKER_COLORS.size
        Color(AppCatalog.SPEAKER_COLORS[spIdx])
    } else null

    val baseTextColor = when {
        isSecondary -> Color.White.copy(alpha = 0.86f)
        speakerTint != null -> speakerTint
        else -> parseHexColor(style.textColorHex, Color.White)
    }

    val bgAlpha = (style.bgOpacity.coerceIn(0, 100) / 100f)
    val bgColor = if (!style.bgEnabled) {
        Color.Transparent
    } else when (style.bgStyle) {
        "glass" -> Color(0xFF1E2636).copy(alpha = (bgAlpha * 0.72f).coerceIn(0.12f, 0.85f))
        "accent" -> accentColor.copy(alpha = (bgAlpha * 0.75f).coerceIn(0.18f, 0.88f))
        else -> Color.Black.copy(alpha = bgAlpha)
    }

    val borderColor = if (style.bgEnabled && style.bgStyle == "glass") {
        Color.White.copy(alpha = 0.22f)
    } else Color.Transparent

    val shadow = if (style.outlineEnabled) {
        Shadow(
            color = Color.Black.copy(alpha = 0.92f),
            offset = Offset(1.5f, 2f),
            blurRadius = 4f
        )
    } else null

    val arrangement = when (style.align) {
        "left" -> Arrangement.Start
        "right" -> Arrangement.End
        else -> Arrangement.Center
    }

    val effectiveTime = currentTimeSec + (style.offsetMs / 1000.0)
    val mode = if (isSecondary) "full" else style.wordMode

    val tokens = remember(cue) {
        if (cue.words.isNotEmpty()) cue.words
        else SubtitlesEngine.distributeWords(cue).words
    }

    val visibleTokens = if (mode == "hidden") {
        val revealed = tokens.filter { effectiveTime >= it.start - 0.04 }
        if (revealed.isEmpty() && tokens.isNotEmpty()) listOf(tokens.first()) else revealed
    } else {
        tokens
    }

    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(bgColor)
            .then(
                if (borderColor != Color.Transparent) {
                    Modifier.border(1.dp, borderColor, RoundedCornerShape(10.dp))
                } else Modifier
            )
            .padding(
                horizontal = if (style.bgEnabled) 10.dp else 4.dp,
                vertical = if (style.bgEnabled) 5.dp else 2.dp
            )
    ) {
        FlowRow(
            horizontalArrangement = arrangement,
            verticalArrangement = Arrangement.spacedBy(2.dp)
        ) {
            visibleTokens.forEachIndexed { idx, w ->
                val isSpoken = effectiveTime >= w.start - 0.04 && effectiveTime <= w.end + 0.08
                val isPast = effectiveTime > w.end + 0.08
                val wordColor = when (mode) {
                    "karaoke" -> when {
                        isSpoken -> accentColor
                        isPast -> baseTextColor
                        else -> baseTextColor.copy(alpha = 0.62f)
                    }
                    else -> baseTextColor
                }
                Text(
                    text = if (idx < visibleTokens.lastIndex) "${w.word} " else w.word,
                    style = TextStyle(
                        color = wordColor,
                        fontSize = baseSizeSp.sp,
                        fontFamily = fontFamily,
                        fontWeight = if (mode == "karaoke" && isSpoken) FontWeight.ExtraBold else fontWeight,
                        shadow = shadow,
                        textAlign = TextAlign.Center,
                        lineHeight = (baseSizeSp * 1.24f).sp
                    ),
                    modifier = if (onWordClick != null) {
                        Modifier.clickable { onWordClick(w.word) }
                    } else Modifier
                )
            }
        }
    }
}
