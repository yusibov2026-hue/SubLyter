package com.fromsub.app.core

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.fromsub.app.ExoPlayerManager
import com.fromsub.app.LinkMediaResolver
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max
import kotlin.math.min

class SubLyterController(
    private val context: Context,
    val exoPlayerManager: ExoPlayerManager,
    val strings: AppStrings,
    private val db: LocalDatabase,
    val settingsStore: SettingsStore
) {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    // ---- Reactive Settings & Keys ----
    var settings by mutableStateOf(settingsStore.loadSettings())
        private set
    var style by mutableStateOf(settingsStore.loadStyle())
        private set
    var groqKeysRaw by mutableStateOf("")
        private set
    var deepgramKeysRaw by mutableStateOf("")
        private set
    var geminiKeysRaw by mutableStateOf("")
        private set

    val groqKeyPool = KeyPool { KeyPool.parseMultiKeys(groqKeysRaw) }
    val deepgramKeyPool = KeyPool { KeyPool.parseMultiKeys(deepgramKeysRaw) }

    // ---- Navigation & Modals ----
    var activeTabIndex by mutableIntStateOf(0) // 0=Subtitle, 1=Learn, 2=History, 3=Voice
    var showSettingsSheet by mutableStateOf(false)
    var settingsInitialTab by mutableIntStateOf(0)
    var showMediaSourceSheet by mutableStateOf(false)
    var showModelPickerSheet by mutableStateOf(false)
    var showPlayerSubMenu by mutableStateOf(false)
    var showPlayerSettingsSheet by mutableStateOf(false)
    var showPlayerStyleSheet by mutableStateOf(false)
    var showWelcomeDialog by mutableStateOf(false)
    var showReviewDialog by mutableStateOf(false)
    var showReviewPromptDialog by mutableStateOf(false)
    var reviewThanksActive by mutableStateOf(false)
    var isFullscreen by mutableStateOf(false)
    var showAiChatBox by mutableStateOf(false)
    var showTextPreview by mutableStateOf(false)
    var exportFormat by mutableStateOf("srt")

    // ---- Link source sheet state ----
    var linkInputText by mutableStateOf("")
    var linkResolving by mutableStateOf(false)
    var linkStatusMsg by mutableStateOf("")
    var linkNeedsIgLogin by mutableStateOf(false)

    // ---- Media & Subtitles ----
    var activeMedia by mutableStateOf<MediaSource?>(null)
        private set
    var cues by mutableStateOf<List<SubCue>>(emptyList())
        private set
    var originalCues by mutableStateOf<List<SubCue>>(emptyList())
        private set
    var secondaryCues by mutableStateOf<List<SubCue>>(emptyList())
        private set
    private val cachedTranslations = ConcurrentHashMap<String, List<SubCue>>()
    var activeSubtitleLang by mutableStateOf("")
        private set
    var audioTracks by mutableStateOf<List<AudioTrackInfo>>(emptyList())
        private set

    // ---- Isolated YouTube IFrame Player Bridge ----
    var ytPositionSec by mutableStateOf(0.0)
    var ytDurationSec by mutableStateOf(0.0)
    var ytIsPlaying by mutableStateOf(false)
    var ytCommandHandler: ((action: String, arg: Double) -> Unit)? = null

    val isYouTubeActive: Boolean
        get() = activeMedia?.linkKind == "youtube" && !activeMedia?.youtubeId.isNullOrBlank()

    // ---- Generation Pipeline State ----
    var isGenerating by mutableStateOf(false)
        private set
    var generationProgress by mutableFloatStateOf(0f) // 0f..1f
        private set
    var statusText by mutableStateOf("")
        private set
    var statusShowOpenSettings by mutableStateOf(false)
        private set
    var isTranslatingDual by mutableStateOf(false)
        private set

    private var generationJob: Job? = null
    private var dualTranslationJob: Job? = null

    // ---- Word Lookup (Learn) ----
    var showWordLookupSheet by mutableStateOf(false)
    var wordLookupLoading by mutableStateOf(false)
    var wordLookupError by mutableStateOf("")
    var wordLookupResult by mutableStateOf<WordLookupResult?>(null)
    var wordLookupContext by mutableStateOf("")
    var wordLookupSaved by mutableStateOf(false)
    private var wordLookupWasPlaying = false
    private var wordLookupJob: Job? = null

    // ---- AI Video Chat (Gemini) ----
    val aiMessages = mutableStateListOf<AiChatMessage>()
    var aiChatBusy by mutableStateOf(false)
        private set
    var aiActiveModelLabel by mutableStateOf("")
        private set
    private var aiChatJob: Job? = null
    private val msgIdGen = AtomicLong(1L)

    // ---- History, Flashcards, Voice Notes ----
    val historyItems = mutableStateListOf<HistoryProject>()
    val flashcards = mutableStateListOf<Flashcard>()
    val voiceNotes = mutableStateListOf<VoiceNote>()

    // ---- Voice Recorder State ----
    var isVoiceRecording by mutableStateOf(false)
        private set
    var isVoiceProcessing by mutableStateOf(false)
        private set
    var voiceRecordSeconds by mutableIntStateOf(0)
        private set
    var voiceStatusText by mutableStateOf("")
        private set
    var voiceLiveTranscript by mutableStateOf("")
        private set
    var voiceIsLiveMode by mutableStateOf(false)
        private set
    private var voiceTimerJob: Job? = null
    private var voiceProcessJob: Job? = null
    private var dgLiveSession: AiClients.DeepgramLiveSession? = null

    // ---- Callbacks into Activity ----
    var onRequestPickMediaFile: (() -> Unit)? = null
    var onRequestPickSubtitleFile: (() -> Unit)? = null
    var onRequestPickVoiceFile: (() -> Unit)? = null
    var onRequestMicPermission: (() -> Unit)? = null
    var onRequestInstagramLogin: (() -> Unit)? = null
    var onHaptic: ((String) -> Unit)? = null
    var onShowToast: ((String) -> Unit)? = null
    var onFullscreenChanged: ((Boolean, Boolean) -> Unit)? = null // (enabled, landscape)

    init {
        exoPlayerManager.setVolume(settings.volumePercent)
        exoPlayerManager.setBoost(settings.boostPercent)
        exoPlayerManager.setSpeed(settings.playbackSpeed)
        exoPlayerManager.setResizeMode(settings.fitMode)

        exoPlayerManager.onCancelFromNotificationListener = {
            scope.launch { cancelGeneration() }
        }
        exoPlayerManager.onPlaybackErrorListener = { msg ->
            scope.launch {
                DiagnosticsLog.logError("player.error", msg)
                statusText = tr("source.playbackError")
            }
        }
        exoPlayerManager.onVoicePcmChunkListener = { bytes, len ->
            dgLiveSession?.sendPcm(bytes, len)
        }

        aiActiveModelLabel = settings.geminiModel
        resetAiChat(silent = true)

        scope.launch(Dispatchers.IO) {
            val gKeys = settingsStore.getGroqKeysRaw()
            val dKeys = settingsStore.getDeepgramKeysRaw()
            val gemKeys = settingsStore.getGeminiKeysRaw()
            val hist = db.listHistorySummaries()
            val cards = db.listFlashcards()
            val notes = db.listVoiceNotes()
            withContext(Dispatchers.Main) {
                groqKeysRaw = gKeys
                deepgramKeysRaw = dKeys
                geminiKeysRaw = gemKeys
                historyItems.clear(); historyItems.addAll(hist)
                flashcards.clear(); flashcards.addAll(cards)
                voiceNotes.clear(); voiceNotes.addAll(notes)
                refreshMissingApiStatusHint()
                if (!settings.welcomeSeen) {
                    showWelcomeDialog = true
                } else {
                    checkDailyReviewPrompt()
                }
            }
        }
    }

    fun tr(key: String, vars: Map<String, Any> = emptyMap()): String =
        strings.t(settings.uiLang, key, vars)

    fun haptic(kind: String = "click") {
        onHaptic?.invoke(kind)
    }

    fun reportYouTubeError(code: Int) {
        statusText = tr("status.ytEmbedBlocked", mapOf("code" to code))
    }

    // ---- Settings & Style Updates ----

    fun updateSettings(transform: (AppSettings) -> AppSettings) {
        val next = transform(settings)
        settings = next
        settingsStore.saveSettings(next)
        exoPlayerManager.setVolume(next.volumePercent)
        exoPlayerManager.setBoost(next.boostPercent)
        exoPlayerManager.setSpeed(next.playbackSpeed)
        exoPlayerManager.setResizeMode(next.fitMode)
        if (isYouTubeActive) {
            ytCommandHandler?.invoke("rate", next.playbackSpeed.toDouble())
            ytCommandHandler?.invoke("volume", next.volumePercent.coerceIn(0, 100).toDouble())
        }
        refreshMissingApiStatusHint()
    }

    fun updateStyle(transform: (SubtitleStyleConfig) -> SubtitleStyleConfig) {
        val next = transform(style)
        style = next
        settingsStore.saveStyle(next)
    }

    fun applyStylePreset(presetId: String) {
        haptic("segment")
        updateStyle { AppCatalog.stylePreset(presetId, it) }
    }

    fun resetStyle() {
        haptic("click")
        updateStyle { SubtitleStyleConfig() }
    }

    fun updateGroqKeys(raw: String) {
        groqKeysRaw = raw
        groqKeyPool.reset()
        scope.launch(Dispatchers.IO) { settingsStore.saveGroqKeysRaw(raw) }
        refreshMissingApiStatusHint()
    }

    fun updateDeepgramKeys(raw: String) {
        deepgramKeysRaw = raw
        deepgramKeyPool.reset()
        scope.launch(Dispatchers.IO) { settingsStore.saveDeepgramKeysRaw(raw) }
        refreshMissingApiStatusHint()
    }

    fun updateGeminiKeys(raw: String) {
        geminiKeysRaw = raw
        scope.launch(Dispatchers.IO) { settingsStore.saveGeminiKeysRaw(raw) }
    }

    fun selectSpeechModel(modelId: String) {
        haptic("segment")
        updateSettings { it.copy(speechModel = modelId) }
        if (modelId == "deepgram-nova-3" && !style.speakerSep) {
            updateStyle { it.copy(speakerSep = true) }
        }
        showModelPickerSheet = false
    }

    fun dismissWelcome(openSettingsAfter: Boolean = false) {
        showWelcomeDialog = false
        updateSettings { it.copy(welcomeSeen = true) }
        if (openSettingsAfter) {
            settingsInitialTab = 3
            showSettingsSheet = true
        }
    }

    private fun refreshMissingApiStatusHint() {
        if (isGenerating || cues.isNotEmpty()) {
            statusShowOpenSettings = false
            return
        }
        val isDg = AiClients.isDeepgramModel(settings.speechModel)
        val missing = if (isDg) deepgramKeyPool.getKeys().isEmpty() else groqKeyPool.getKeys().isEmpty()
        if (missing && statusText.isBlank()) {
            statusText = if (isDg) tr("status.missingDeepgramKey") else tr("status.missingApiIdle")
            statusShowOpenSettings = true
        } else if (!missing && statusShowOpenSettings) {
            statusText = ""
            statusShowOpenSettings = false
        }
    }

    // ---- Player Unified Controls ----

    fun currentPlaybackSec(): Double =
        if (isYouTubeActive) ytPositionSec else (exoPlayerManager.positionMsState.longValue / 1000.0)

    fun currentDurationSec(): Double =
        if (isYouTubeActive) ytDurationSec else (exoPlayerManager.durationMsState.longValue / 1000.0)

    fun isPlaybackPlaying(): Boolean =
        if (isYouTubeActive) ytIsPlaying else exoPlayerManager.isPlayingState.value

    fun togglePlay() {
        haptic("click")
        if (isYouTubeActive) {
            ytCommandHandler?.invoke(if (ytIsPlaying) "pause" else "play", 0.0)
        } else {
            exoPlayerManager.togglePlay()
        }
    }

    fun pausePlayback() {
        if (isYouTubeActive) ytCommandHandler?.invoke("pause", 0.0)
        else exoPlayerManager.pause()
    }

    fun playPlayback() {
        if (isYouTubeActive) ytCommandHandler?.invoke("play", 0.0)
        else exoPlayerManager.play()
    }

    fun seekToSec(sec: Double) {
        val safe = sec.coerceAtLeast(0.0)
        if (isYouTubeActive) {
            ytPositionSec = safe
            ytCommandHandler?.invoke("seek", safe)
        } else {
            exoPlayerManager.seekTo(safe)
        }
    }

    fun seekBySec(delta: Double) {
        haptic("tick")
        val dur = currentDurationSec()
        val target = (currentPlaybackSec() + delta).coerceIn(0.0, if (dur > 0.0) dur else Double.MAX_VALUE)
        seekToSec(target)
    }

    fun setFullscreenMode(enabled: Boolean) {
        isFullscreen = enabled
        val media = activeMedia
        val portrait = media?.isPortrait == true ||
            (exoPlayerManager.videoHeightState.intValue > exoPlayerManager.videoWidthState.intValue &&
                exoPlayerManager.videoWidthState.intValue > 0)
        onFullscreenChanged?.invoke(enabled, enabled && !portrait)
    }

    fun refreshAudioTracks() {
        if (isYouTubeActive || activeMedia == null) {
            audioTracks = emptyList()
            return
        }
        scope.launch(Dispatchers.IO) {
            val raw = exoPlayerManager.getAudioTracksJson()
            val list = runCatching {
                val arr = JSONArray(raw)
                (0 until arr.length()).mapNotNull { i ->
                    val o = arr.optJSONObject(i) ?: return@mapNotNull null
                    AudioTrackInfo(
                        index = o.optInt("index", i),
                        title = o.optString("title", "Track ${i + 1}"),
                        lang = o.optString("lang", ""),
                        selected = o.optBoolean("selected", false)
                    )
                }
            }.getOrDefault(emptyList())
            withContext(Dispatchers.Main) { audioTracks = list }
        }
    }

    fun selectAudioTrack(index: Int) {
        haptic("segment")
        exoPlayerManager.selectAudioTrack(index)
        audioTracks = audioTracks.map { it.copy(selected = it.index == index) }
    }

    // ---- Media Loading & Link Resolving ----

    fun openLocalFile(uri: Uri, name: String, size: Long, mime: String, fromExternal: Boolean = false) {
        if (isGenerating) {
            cancelGeneration()
            statusText = tr("status.fileStopped")
        }
        val uriStr = uri.toString()
        val ok = exoPlayerManager.setMediaUri(uriStr, mime)
        if (!ok) {
            statusText = tr("source.playbackError")
            return
        }
        val sig = "local_${name}_${size}"
        activeMedia = MediaSource(
            sig = sig,
            name = name,
            uri = uriStr,
            isStream = false,
            mime = mime,
            size = size
        )
        resetMediaCuesState()
        exoPlayerManager.prepareStoredVideo()
        refreshAudioTracks()
        showMediaSourceSheet = false
        activeTabIndex = 0
        if (fromExternal) {
            statusText = tr("status.externalOpened")
            statusShowOpenSettings = false
        }
        tryRestoreHistoryForActiveMedia()
    }

    fun openExternalStream(uri: Uri, name: String, mime: String) {
        if (isGenerating) cancelGeneration()
        val url = uri.toString()
        exoPlayerManager.setMediaUri(url, mime)
        activeMedia = MediaSource(
            sig = "stream_${url.hashCode()}",
            name = name,
            uri = url,
            isStream = true,
            mime = mime,
            linkKind = "direct",
            resolvedUrl = url
        )
        resetMediaCuesState()
        exoPlayerManager.prepareStoredVideo()
        refreshAudioTracks()
        activeTabIndex = 0
        statusText = tr("status.streamOpened")
        statusShowOpenSettings = false
        tryRestoreHistoryForActiveMedia()
    }

    fun pasteUrlFromClipboard() {
        val clip = exoPlayerManager.getClipboardText()
        val extracted = LinkMediaResolver.extractFirstUrl(clip)
        if (extracted.isNotEmpty()) {
            linkInputText = extracted
            linkStatusMsg = ""
            haptic("click")
        } else {
            linkStatusMsg = tr("source.clipboardEmpty")
            haptic("reject")
        }
    }

    fun resolveAndOpenLink(rawInput: String) {
        val url = LinkMediaResolver.extractFirstUrl(rawInput).ifBlank { rawInput.trim() }
        if (url.isBlank()) {
            linkStatusMsg = tr("source.invalidUrl")
            haptic("reject")
            return
        }
        if (linkResolving) return
        linkResolving = true
        linkNeedsIgLogin = false
        linkStatusMsg = tr("source.resolving")

        scope.launch {
            val resJson = withContext(Dispatchers.IO) {
                runCatching { LinkMediaResolver.resolveMediaUrl(url, context) }
                    .getOrElse { JSONObject().put("ok", false).put("error", it.message ?: "resolve_failed") }
            }
            linkResolving = false
            if (!resJson.optBoolean("ok", false)) {
                val err = resJson.optString("error", "")
                linkNeedsIgLogin = err == "instagram_login_required" || err == "instagram_blocked"
                linkStatusMsg = when (err) {
                    "invalid_url" -> tr("source.invalidUrl")
                    "instagram_login_required", "instagram_blocked" -> tr("source.instagramBlocked")
                    "torrent_engine_missing" -> tr("source.torrentEngineMissing")
                    "no_direct_video" -> tr("source.noDirectVideo")
                    else -> tr("source.resolveFailed")
                }
                haptic("reject")
                return@launch
            }

            if (isGenerating) cancelGeneration()
            val kind = resJson.optString("kind", "direct")
            val title = resJson.optString("title", "Stream").ifBlank { "Stream" }
            val ytId = resJson.optString("youtubeId", "")
            val resolvedUrl = resJson.optString("resolvedUrl", resJson.optString("url", url))
            val audioUrl = resJson.optString("audioUrl", "")
            val mime = resJson.optString("mime", "")
            val isPortrait = resJson.optBoolean("isPortrait", false)
            val width = resJson.optInt("width", 0)
            val height = resJson.optInt("height", 0)
            val headersObj = resJson.optJSONObject("headers")
            val headersMap = LinkedHashMap<String, String>()
            if (headersObj != null) {
                val ks = headersObj.keys()
                while (ks.hasNext()) {
                    val k = ks.next()
                    headersMap[k] = headersObj.optString(k, "")
                }
            }

            resetMediaCuesState()
            if (kind == "youtube" && ytId.isNotBlank()) {
                exoPlayerManager.pause()
                activeMedia = MediaSource(
                    sig = "yt_$ytId",
                    name = title,
                    uri = url,
                    isStream = true,
                    linkKind = "youtube",
                    youtubeId = ytId,
                    resolvedUrl = url,
                    audioUrl = audioUrl,
                    httpHeaders = headersMap,
                    width = width,
                    height = height,
                    isPortrait = isPortrait
                )
                statusText = tr("status.ytOpened")
            } else {
                val headersJsonStr = headersObj?.toString()
                exoPlayerManager.setMediaUriWithHeadersAndAudio(
                    uriString = resolvedUrl,
                    mimeHint = mime,
                    headersJson = headersJsonStr,
                    audioUriString = audioUrl.takeIf { it.isNotBlank() }
                )
                exoPlayerManager.prepareStoredVideo()
                refreshAudioTracks()
                activeMedia = MediaSource(
                    sig = "link_${url.hashCode()}",
                    name = title,
                    uri = url,
                    isStream = true,
                    mime = mime,
                    linkKind = "direct",
                    resolvedUrl = resolvedUrl,
                    audioUrl = audioUrl,
                    httpHeaders = headersMap,
                    width = width,
                    height = height,
                    isPortrait = isPortrait
                )
                statusText = tr("status.streamOpened")
            }
            statusShowOpenSettings = false
            linkStatusMsg = ""
            showMediaSourceSheet = false
            activeTabIndex = 0
            haptic("confirm")
            tryRestoreHistoryForActiveMedia()
        }
    }

    fun onInstagramLoginSuccess() {
        linkNeedsIgLogin = false
        if (linkInputText.isNotBlank()) {
            resolveAndOpenLink(linkInputText)
        }
    }

    private fun resetMediaCuesState() {
        cues = emptyList()
        originalCues = emptyList()
        secondaryCues = emptyList()
        cachedTranslations.clear()
        activeSubtitleLang = ""
        showTextPreview = false
        ytPositionSec = 0.0
        ytDurationSec = 0.0
        ytIsPlaying = false
        resetAiChat(silent = true)
    }

    private fun tryRestoreHistoryForActiveMedia() {
        val m = activeMedia ?: return
        scope.launch(Dispatchers.IO) {
            val found = db.findHistoryByMedia(m.sig, m.uri, m.name, m.size)
            if (found != null && found.cues.isNotEmpty()) {
                withContext(Dispatchers.Main) {
                    if (activeMedia?.sig != m.sig) return@withContext
                    cues = found.cues
                    originalCues = found.originalCues.ifEmpty { found.cues }
                    cachedTranslations.clear()
                    cachedTranslations.putAll(found.translations)
                    activeSubtitleLang = found.activeLang
                    syncDualTrackDisplay()
                    statusText = if (found.isComplete) tr("status.restoredHistory") else tr("status.unfinishedHistory")
                    statusShowOpenSettings = false
                }
            }
        }
    }

    fun loadExternalSubtitlesFile(content: String, fileName: String) {
        val parsed = SubtitlesEngine.parseSubtitleText(content)
        if (parsed.isEmpty()) {
            statusText = tr("status.subLoadErr")
            haptic("reject")
            return
        }
        cues = parsed
        originalCues = parsed
        cachedTranslations.clear()
        activeSubtitleLang = ""
        syncDualTrackDisplay()
        showSettingsSheet = false
        val hasMedia = activeMedia != null
        statusText = if (hasMedia) {
            tr("status.subLoadedPlay", mapOf("n" to parsed.size))
        } else {
            tr("status.subLoadedNoVid", mapOf("n" to parsed.size))
        }
        statusShowOpenSettings = false
        haptic("confirm")
        saveCurrentToHistory(modelLabel = "subtitles", fallbackName = fileName)
    }

    // ---- Dual Subtitles ----

    fun setDualSubEnabled(enabled: Boolean) {
        haptic("segment")
        updateSettings { it.copy(dualSubEnabled = enabled) }
        if (enabled && style.wordMode != "full") {
            updateStyle { it.copy(wordMode = "full") }
        }
        syncDualTrackDisplay()
    }

    fun setDualSubLang(lang: String) {
        haptic("segment")
        updateSettings { it.copy(dualSubLang = lang) }
        syncDualTrackDisplay()
    }

    fun syncDualTrackDisplay() {
        if (!settings.dualSubEnabled || cues.isEmpty()) {
            secondaryCues = emptyList()
            return
        }
        val secondLang = settings.dualSubLang
        if (secondLang.isBlank() || secondLang == "original") {
            val orig = originalCues
            secondaryCues = if (orig.isNotEmpty() && orig !== cues) orig else emptyList()
            return
        }
        cachedTranslations[secondLang]?.let {
            secondaryCues = it
            return
        }
        if (secondLang == activeSubtitleLang) {
            secondaryCues = emptyList()
            return
        }
        val base = originalCues.ifEmpty { cues }
        if (base.isEmpty()) return
        val hasGroq = groqKeyPool.getKeys().isNotEmpty()
        val gemKey = KeyPool.parseMultiKeys(geminiKeysRaw).firstOrNull().orEmpty()
        if (!hasGroq && gemKey.isBlank()) {
            secondaryCues = originalCues
            return
        }

        dualTranslationJob?.cancel()
        isTranslatingDual = true
        dualTranslationJob = scope.launch {
            try {
                val conc = max(2, min(8, groqKeyPool.getKeys().size * 3))
                val (translated, _) = AiClients.translateAllParallel(
                    cues = base,
                    targetLang = secondLang,
                    primaryModel = settings.translateModel,
                    keyPool = groqKeyPool,
                    geminiKey = gemKey,
                    geminiModel = settings.geminiModel,
                    concurrency = conc
                )
                cachedTranslations[secondLang] = translated
                if (settings.dualSubEnabled && settings.dualSubLang == secondLang) {
                    secondaryCues = translated
                }
                saveCurrentToHistory()
            } catch (ce: CancellationException) {
                throw ce
            } catch (e: Exception) {
                DiagnosticsLog.logWarn("dual.translate", e)
            } finally {
                isTranslatingDual = false
            }
        }
    }

    // ---- Subtitle Generation Pipeline ----

    fun startOrCancelGeneration() {
        if (isGenerating) {
            cancelGeneration()
            return
        }
        val media = activeMedia
        if (media == null) {
            haptic("click")
            showMediaSourceSheet = true
            return
        }
        val targetLang = settings.translateLang
        val modelId = settings.speechModel
        val isDg = AiClients.isDeepgramModel(modelId)

        // Check cache shortcut first
        if (originalCues.isNotEmpty() && media.sig.isNotBlank()) {
            if (targetLang.isBlank()) {
                cues = originalCues
                activeSubtitleLang = ""
                syncDualTrackDisplay()
                statusText = tr("status.doneLoaded")
                haptic("confirm")
                return
            }
            cachedTranslations[targetLang]?.let { cached ->
                cues = cached
                activeSubtitleLang = targetLang
                syncDualTrackDisplay()
                statusText = tr("status.doneLoaded")
                haptic("confirm")
                return
            }
            // Quick translate from cached original cues
            launchQuickTranslateFromCache(targetLang)
            return
        }

        // Validate keys (except YouTube where captions might exist without keys)
        val hasGroq = groqKeyPool.getKeys().isNotEmpty()
        val hasDg = deepgramKeyPool.getKeys().isNotEmpty()
        val gemKey = KeyPool.parseMultiKeys(geminiKeysRaw).firstOrNull().orEmpty()
        if (!isYouTubeActive) {
            if (isDg && !hasDg) {
                statusText = tr("status.missingDeepgramKey")
                statusShowOpenSettings = true
                haptic("reject")
                return
            }
            if (!isDg && !hasGroq) {
                statusText = tr("status.missingApiGen")
                statusShowOpenSettings = true
                haptic("reject")
                return
            }
        }

        haptic("click")
        generationJob?.cancel()
        generationJob = scope.launch {
            runFullGeneration(media, modelId, isDg, targetLang, hasGroq, hasDg, gemKey)
        }
    }

    fun retryGeneration() {
        originalCues = emptyList()
        cachedTranslations.clear()
        cues = emptyList()
        secondaryCues = emptyList()
        startOrCancelGeneration()
    }

    fun cancelGeneration() {
        generationJob?.cancel()
        generationJob = null
        exoPlayerManager.cancelNativeAudioExtraction()
        isGenerating = false
        generationProgress = 0f
        statusText = tr("status.cancelled")
        haptic("tick")
    }

    private fun launchQuickTranslateFromCache(targetLang: String) {
        val hasGroq = groqKeyPool.getKeys().isNotEmpty()
        val gemKey = KeyPool.parseMultiKeys(geminiKeysRaw).firstOrNull().orEmpty()
        if (!hasGroq && gemKey.isBlank()) {
            statusText = tr("status.missingApiGen")
            statusShowOpenSettings = true
            return
        }
        generationJob?.cancel()
        generationJob = scope.launch {
            isGenerating = true
            generationProgress = 0.55f
            statusShowOpenSettings = false
            updateFgStatus(tr("status.usingCache"), 55)
            try {
                val (translated, failed) = AiClients.translateAllParallel(
                    cues = originalCues,
                    targetLang = targetLang,
                    primaryModel = settings.translateModel,
                    keyPool = groqKeyPool,
                    geminiKey = gemKey,
                    geminiModel = settings.geminiModel,
                    concurrency = max(3, min(10, groqKeyPool.getKeys().size * 3)),
                    onProgress = { done, total, from, to ->
                        val pct = 55 + ((done * 43) / max(1, total))
                        val msg = tr("status.translatingBatch", mapOf("done" to done, "total" to total, "from" to from, "to" to to))
                        scope.launch { updateFgStatus(msg, pct) }
                    }
                )
                cues = SubtitlesEngine.normalizeCueSequence(translated)
                cachedTranslations[targetLang] = cues
                activeSubtitleLang = targetLang
                syncDualTrackDisplay()
                saveCurrentToHistory()
                val warn = if (failed > 0) tr("status.untranslatedWarn", mapOf("n" to failed)) else ""
                statusText = tr("status.doneSaved") + warn
                generationProgress = 1f
                haptic("confirm")
            } catch (ce: CancellationException) {
                statusText = tr("status.cancelled")
            } catch (e: Exception) {
                DiagnosticsLog.logError("gen.quickTranslate", e)
                statusText = e.message ?: "Translation error"
                haptic("reject")
            } finally {
                isGenerating = false
                exoPlayerManager.stopForegroundService()
            }
        }
    }

    private fun updateFgStatus(msg: String, pct: Int = -1) {
        statusText = msg
        if (pct >= 0) generationProgress = (pct / 100f).coerceIn(0f, 1f)
        exoPlayerManager.updateForegroundProgress(msg, pct)
    }

    private suspend fun runFullGeneration(
        media: MediaSource,
        modelId: String,
        isDg: Boolean,
        targetLang: String,
        hasGroq: Boolean,
        hasDg: Boolean,
        gemKey: String
    ) {
        isGenerating = true
        generationProgress = 0.04f
        statusShowOpenSettings = false
        exoPlayerManager.startForegroundServiceLocalized(tr("status.generating"), tr("notif.cancel"))

        try {
            // 1. YouTube Captions shortcut (with automatic fallback to STT audio stream)
            if (media.linkKind == "youtube" && media.youtubeId.isNotBlank()) {
                updateFgStatus(tr("status.ytLoadingCaptions"), 12)
                val ytRes = withContext(Dispatchers.IO) { LinkMediaResolver.fetchYouTubeSubtitles(media.youtubeId) }
                val captionsBody = ytRes.optString("body", "")
                val captionsFormat = ytRes.optString("format", "")
                val ytAudioUrl = ytRes.optString("audioUrl", media.audioUrl)
                val ytAudioHeaders = ytRes.optJSONObject("audioHeaders")

                if (ytRes.optBoolean("ok", false) && captionsBody.isNotBlank()) {
                    val parsed = withContext(Dispatchers.Default) {
                        if (captionsFormat == "json3") {
                            AiClients.parseYouTubeJson3Captions(JSONObject(captionsBody))
                        } else {
                            TranscriptionResult(SubtitlesEngine.parseYouTubeXmlCaptions(captionsBody), emptyList())
                        }
                    }
                    val built = SubtitlesEngine.buildCues(parsed.segments, parsed.words, settings.smartSplit)
                    if (built.isNotEmpty()) {
                        originalCues = built
                        updateFgStatus(tr("status.ytCaptionsLoaded", mapOf("n" to built.size)), 55)
                        finishWithOriginalCues(built, targetLang, gemKey, modelId)
                        return
                    }
                }

                // Fallback to STT via YouTube audio stream
                if (ytAudioUrl.isNotBlank()) {
                    if (isDg && !hasDg) throw IllegalStateException(tr("status.missingDeepgramKey"))
                    if (!isDg && !hasGroq) throw IllegalStateException(tr("status.missingApiGen"))
                    exoPlayerManager.setMediaUriWithHeadersAndAudio(
                        uriString = ytAudioUrl,
                        mimeHint = "audio/mp4",
                        headersJson = ytAudioHeaders?.toString(),
                        audioUriString = ytAudioUrl
                    )
                } else {
                    throw IllegalStateException(tr("status.ytNoCaptions"))
                }
            }

            // 2. Embedded subtitles shortcut (local files)
            if (!media.isStream) {
                val embeddedJson = withContext(Dispatchers.IO) { exoPlayerManager.extractEmbeddedSubtitleSegmentsJson() }
                if (embeddedJson.length > 4) {
                    val arr = JSONArray(embeddedJson)
                    if (arr.length() >= 5) {
                        val segs = (0 until arr.length()).mapNotNull { i ->
                            val o = arr.optJSONObject(i) ?: return@mapNotNull null
                            RawSegment(o.optDouble("start"), o.optDouble("end"), o.optString("text"))
                        }
                        val built = SubtitlesEngine.buildCues(segs, emptyList(), settings.smartSplit)
                        if (built.isNotEmpty()) {
                            originalCues = built
                            updateFgStatus(tr("status.embeddedExtracted", mapOf("n" to built.size)), 55)
                            finishWithOriginalCues(built, targetLang, gemKey, modelId)
                            return
                        }
                    }
                }
            }

            // 3. Native Audio Chunk Extraction + Parallel Cloud STT
            val isBatchMode = settings.genMode == "all"
            val initMsg = if (isBatchMode) tr("status.extractingAll") else tr("status.extractingProg")
            updateFgStatus(initMsg, 8)

            data class NativeChunkPacket(
                val index: Int,
                val path: String,
                val pos: Double,
                val cutoff: Double,
                val nextCutoff: Double,
                val peak: Int
            )

            val chunkChannel = Channel<NativeChunkPacket>(Channel.UNLIMITED)
            val extractionDone = CompletableDeferred<Int>()
            val extractionError = CompletableDeferred<String>()

            exoPlayerManager.audioChunkExtractor.onChunkReadyListener = { obj, _ ->
                val pkt = NativeChunkPacket(
                    index = obj.optInt("index", 0),
                    path = obj.optString("path", ""),
                    pos = obj.optDouble("pos", 0.0),
                    cutoff = obj.optDouble("cutoff", 0.0),
                    nextCutoff = obj.optDouble("nextCutoff", Double.POSITIVE_INFINITY),
                    peak = obj.optInt("peak", 0)
                )
                chunkChannel.trySend(pkt)
            }
            exoPlayerManager.audioChunkExtractor.onChunkDoneListener = { count ->
                extractionDone.complete(count)
                chunkChannel.close()
            }
            exoPlayerManager.audioChunkExtractor.onChunkErrorListener = { err ->
                extractionError.complete(err)
                chunkChannel.close()
            }

            val started = exoPlayerManager.startNativeAudioExtractionMode(0.0, isBatchMode)
            if (!started) throw IllegalStateException("Audio extraction failed to start.")

            val keyCount = if (isDg) max(1, deepgramKeyPool.getKeys().size) else max(1, groqKeyPool.getKeys().size)
            val concurrency = if (isBatchMode) min(8, keyCount * 4) else min(10, keyCount * 4)
            val streamingTranslate = !isBatchMode && targetLang.isNotBlank() && (hasGroq || gemKey.isNotBlank())

            val completedChunks = ConcurrentHashMap<Int, ChunkResult>()
            val liveTranslatedMap = ConcurrentHashMap<Int, List<SubCue>>()
            val liveOrigMap = ConcurrentHashMap<Int, List<SubCue>>()
            val liveMutex = Mutex()
            var nextLivePublishIdx = 0
            val livePublishedCues = mutableListOf<SubCue>()
            val livePublishedOrig = mutableListOf<SubCue>()
            var liveStartedAutoPlay = false
            val doneChunksCount = AtomicInteger(0)

            suspend fun publishProgressiveReady(drainAll: Boolean = false) {
                if (isBatchMode) return
                liveMutex.withLock {
                    var changed = false
                    while (liveOrigMap.containsKey(nextLivePublishIdx)) {
                        val origSlice = liveOrigMap.remove(nextLivePublishIdx).orEmpty()
                        val mainSlice = if (streamingTranslate) {
                            liveTranslatedMap.remove(nextLivePublishIdx) ?: origSlice
                        } else origSlice
                        nextLivePublishIdx++
                        if (origSlice.isNotEmpty()) {
                            livePublishedOrig.addAll(origSlice)
                            livePublishedCues.addAll(mainSlice)
                            changed = true
                        }
                    }
                    if (drainAll && liveOrigMap.isNotEmpty()) {
                        val rem = liveOrigMap.keys.sorted()
                        for (k in rem) {
                            val origSlice = liveOrigMap.remove(k).orEmpty()
                            val mainSlice = if (streamingTranslate) {
                                liveTranslatedMap.remove(k) ?: origSlice
                            } else origSlice
                            if (origSlice.isNotEmpty()) {
                                livePublishedOrig.addAll(origSlice)
                                livePublishedCues.addAll(mainSlice)
                                changed = true
                            }
                        }
                    }
                    if (changed) {
                        val normMain = SubtitlesEngine.normalizeCueSequence(livePublishedCues.toList())
                        val normOrig = SubtitlesEngine.normalizeCueSequence(livePublishedOrig.toList())
                        withContext(Dispatchers.Main) {
                            cues = normMain
                            originalCues = normOrig
                            if (settings.dualSubEnabled && settings.dualSubLang == "original" && streamingTranslate) {
                                secondaryCues = normOrig
                            }
                            if (!liveStartedAutoPlay) {
                                liveStartedAutoPlay = true
                                statusText = tr("status.firstSubsReady")
                                if (settings.autoPlay && !isPlaybackPlaying()) playPlayback()
                            }
                        }
                    }
                }
            }

            try {
                val workers = (0 until concurrency).map {
                    scope.async(Dispatchers.IO) {
                        for (pkt in chunkChannel) {
                            val file = File(pkt.path)
                            val wavBytes = try {
                                if (file.exists()) file.readBytes() else ByteArray(0)
                            } finally {
                                exoPlayerManager.deleteChunkFile(pkt.path)
                            }
                            if (wavBytes.size < 44) continue

                            val res = if (isDg) {
                                AiClients.sendToDeepgram(
                                    audioBytes = wavBytes,
                                    mimeType = "audio/wav",
                                    modelId = modelId,
                                    keyPool = deepgramKeyPool,
                                    chunkPeak = pkt.peak,
                                    onStatus = { s -> scope.launch { statusText = s } }
                                )
                            } else {
                                AiClients.sendToGroq(
                                    wavBytes = wavBytes,
                                    filename = "chunk_${pkt.index}.wav",
                                    model = modelId,
                                    promptHint = settings.glossaryPrompt,
                                    keyPool = groqKeyPool,
                                    hallucinationFilter = settings.hallucinationFilter,
                                    chunkPeak = pkt.peak,
                                    onStatus = { s -> scope.launch { statusText = s } }
                                )
                            }

                            val cr = ChunkResult(pkt.index, pkt.pos, pkt.cutoff, pkt.nextCutoff, res.segments, res.words)
                            completedChunks[pkt.index] = cr

                            val doneNow = doneChunksCount.incrementAndGet()
                            val startS = pkt.pos.toInt()
                            val endS = max(startS + 1, if (pkt.nextCutoff.isFinite()) pkt.nextCutoff.toInt() else startS + 60)
                            val pct = min(84, 14 + doneNow * 8)
                            scope.launch {
                                updateFgStatus(
                                    tr("status.transcribedChunks", mapOf("done" to doneNow, "start" to startS, "end" to endS)),
                                    pct
                                )
                            }

                            if (!isBatchMode) {
                                val chunkCues = SubtitlesEngine.sliceChunkToCues(cr, settings.smartSplit)
                                if (streamingTranslate && chunkCues.isNotEmpty()) {
                                    val (translatedSlice, _) = AiClients.translateCuesBatch(
                                        batch = chunkCues,
                                        prevContext = emptyList(),
                                        targetLang = targetLang,
                                        primaryModel = settings.translateModel,
                                        keyPool = groqKeyPool,
                                        geminiKey = gemKey,
                                        geminiModel = settings.geminiModel
                                    )
                                    liveTranslatedMap[pkt.index] = translatedSlice
                                }
                                liveOrigMap[pkt.index] = chunkCues
                                publishProgressiveReady(false)
                            }
                        }
                    }
                }
                workers.awaitAll()
                publishProgressiveReady(true)

                if (extractionError.isCompleted && completedChunks.isEmpty()) {
                    throw IllegalStateException(extractionError.await())
                }
            } finally {
                exoPlayerManager.audioChunkExtractor.onChunkReadyListener = null
                exoPlayerManager.audioChunkExtractor.onChunkDoneListener = null
                exoPlayerManager.audioChunkExtractor.onChunkErrorListener = null
            }

            val ordered = completedChunks.keys.sorted().mapNotNull { completedChunks[it] }
            if (ordered.isEmpty()) throw IllegalStateException(tr("voice.noSpeech"))

            val (allSegs, allWords) = SubtitlesEngine.mergeChunkResults(ordered)
            val finalOrig = SubtitlesEngine.buildCues(allSegs, allWords, settings.smartSplit)
            originalCues = finalOrig

            if (targetLang.isBlank()) {
                cues = finalOrig
                activeSubtitleLang = ""
                syncDualTrackDisplay()
                saveCurrentToHistory(modelLabel = modelId)
                statusText = tr("status.doneSaved")
                generationProgress = 1f
                if (settings.autoPlay && !isPlaybackPlaying()) playPlayback()
                haptic("confirm")
            } else {
                // Full clean translation (or finalize batch mode)
                finishWithOriginalCues(finalOrig, targetLang, gemKey, modelId)
            }
        } catch (ce: CancellationException) {
            statusText = tr("status.cancelled")
        } catch (e: Exception) {
            DiagnosticsLog.logError("gen.pipeline", e)
            statusText = e.message ?: "Generation error"
            haptic("reject")
        } finally {
            isGenerating = false
            exoPlayerManager.stopForegroundService()
        }
    }

    private suspend fun finishWithOriginalCues(
        orig: List<SubCue>,
        targetLang: String,
        gemKey: String,
        modelId: String
    ) {
        if (targetLang.isBlank()) {
            cues = orig
            activeSubtitleLang = ""
            syncDualTrackDisplay()
            saveCurrentToHistory(modelLabel = modelId)
            statusText = tr("status.doneSaved")
            generationProgress = 1f
            if (settings.autoPlay && !isPlaybackPlaying()) playPlayback()
            haptic("confirm")
            return
        }

        val hasGroq = groqKeyPool.getKeys().isNotEmpty()
        if (!hasGroq && gemKey.isBlank()) {
            cues = orig
            activeSubtitleLang = ""
            statusText = tr("status.doneLoaded")
            generationProgress = 1f
            haptic("confirm")
            return
        }

        val conc = max(3, min(10, groqKeyPool.getKeys().size * 3))
        val (translated, failed) = AiClients.translateAllParallel(
            cues = orig,
            targetLang = targetLang,
            primaryModel = settings.translateModel,
            keyPool = groqKeyPool,
            geminiKey = gemKey,
            geminiModel = settings.geminiModel,
            concurrency = conc,
            onProgress = { done, total, from, to ->
                val pct = 55 + ((done * 43) / max(1, total))
                val msg = tr("status.translatingBatch", mapOf("done" to done, "total" to total, "from" to from, "to" to to))
                scope.launch { updateFgStatus(msg, pct) }
            },
            onStatus = { s -> scope.launch { statusText = s } }
        )
        val norm = SubtitlesEngine.normalizeCueSequence(translated)
        cues = norm
        cachedTranslations[targetLang] = norm
        activeSubtitleLang = targetLang
        syncDualTrackDisplay()
        saveCurrentToHistory(modelLabel = modelId)
        val warn = if (failed > 0) tr("status.untranslatedWarn", mapOf("n" to failed)) else ""
        statusText = tr("status.doneSaved") + warn
        generationProgress = 1f
        if (settings.autoPlay && !isPlaybackPlaying()) playPlayback()
        haptic("confirm")
    }

    // ---- Exports & Sharing ----

    fun buildExportContent(format: String): String {
        val spPrefix = tr("style.speakerLabel", mapOf("n" to "")).trim().ifBlank { "Speaker" }
        return when (format.lowercase(Locale.US)) {
            "vtt" -> SubtitlesEngine.generateVTT(cues, style.speakerSep, spPrefix)
            "ass" -> SubtitlesEngine.generateASS(cues, style, settings.accentHex, spPrefix)
            "txt" -> SubtitlesEngine.generateTXT(cues, style.speakerSep, spPrefix)
            else -> SubtitlesEngine.generateSRT(cues, style.speakerSep, spPrefix)
        }
    }

    fun exportSubtitles(format: String, share: Boolean = false) {
        if (cues.isEmpty()) {
            statusText = tr("status.genFirst")
            return
        }
        haptic("click")
        val baseName = (activeMedia?.name ?: "subtitles").substringBeforeLast('.').ifBlank { "subtitles" }
        val ext = format.lowercase(Locale.US)
        val fileName = "$baseName.$ext"
        val content = buildExportContent(ext)
        if (share) {
            exoPlayerManager.shareSubtitleFile(fileName, content, ext)
        } else {
            val ok = exoPlayerManager.saveSubtitleFile(fileName, content, ext)
            if (ok) statusText = tr("status.savedDownloads", mapOf("name" to fileName))
        }
    }

    fun copyToClipboard(label: String, text: String): Boolean {
        return try {
            val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return false
            cm.setPrimaryClip(ClipData.newPlainText(label, text))
            true
        } catch (_: Exception) {
            false
        }
    }

    // ---- History ----

    private fun saveCurrentToHistory(modelLabel: String = settings.speechModel, fallbackName: String = "subtitles") {
        val m = activeMedia
        val currentCues = cues
        if (currentCues.isEmpty()) return
        val proj = HistoryProject(
            fileSig = m?.sig ?: "sub_${fallbackName.hashCode()}",
            fileName = m?.name ?: fallbackName,
            fileSize = m?.size ?: 0L,
            fileUri = m?.uri ?: "",
            fileMime = m?.mime ?: "",
            isStream = m?.isStream ?: false,
            linkKind = m?.linkKind ?: "",
            youtubeId = m?.youtubeId ?: "",
            resolvedUrl = m?.resolvedUrl ?: "",
            audioUrl = m?.audioUrl ?: "",
            isPortrait = m?.isPortrait ?: false,
            width = m?.width ?: 0,
            height = m?.height ?: 0,
            httpHeaders = m?.httpHeaders ?: emptyMap(),
            updatedAt = System.currentTimeMillis(),
            model = modelLabel,
            isComplete = true,
            activeLang = activeSubtitleLang,
            cues = currentCues,
            originalCues = originalCues.ifEmpty { currentCues },
            translations = HashMap(cachedTranslations)
        )
        scope.launch(Dispatchers.IO) {
            db.saveHistoryProject(proj)
            val refreshed = db.listHistorySummaries()
            withContext(Dispatchers.Main) {
                historyItems.clear()
                historyItems.addAll(refreshed)
            }
        }
    }

    fun openHistoryProject(fileSig: String) {
        haptic("click")
        scope.launch(Dispatchers.IO) {
            val full = db.loadHistoryProjectFull(fileSig) ?: return@launch
            withContext(Dispatchers.Main) {
                cues = full.cues
                originalCues = full.originalCues.ifEmpty { full.cues }
                cachedTranslations.clear()
                cachedTranslations.putAll(full.translations)
                activeSubtitleLang = full.activeLang
                activeTabIndex = 0

                if (full.linkKind == "youtube" && full.youtubeId.isNotBlank()) {
                    exoPlayerManager.pause()
                    activeMedia = MediaSource(
                        sig = full.fileSig, name = full.fileName, uri = full.fileUri,
                        isStream = true, linkKind = "youtube", youtubeId = full.youtubeId,
                        resolvedUrl = full.resolvedUrl, audioUrl = full.audioUrl,
                        httpHeaders = full.httpHeaders, width = full.width, height = full.height,
                        isPortrait = full.isPortrait
                    )
                    statusText = tr("history.opened", mapOf("name" to full.fileName))
                } else if (full.fileUri.isNotBlank()) {
                    val targetUrl = full.resolvedUrl.ifBlank { full.fileUri }
                    val hdrJson = if (full.httpHeaders.isNotEmpty()) JSONObject(full.httpHeaders).toString() else null
                    val ok = exoPlayerManager.setMediaUriWithHeadersAndAudio(
                        targetUrl, full.fileMime.takeIf { it.isNotBlank() }, hdrJson, full.audioUrl.takeIf { it.isNotBlank() }
                    )
                    if (ok) {
                        activeMedia = MediaSource(
                            sig = full.fileSig, name = full.fileName, uri = full.fileUri,
                            isStream = full.isStream, mime = full.fileMime, linkKind = full.linkKind,
                            resolvedUrl = full.resolvedUrl, audioUrl = full.audioUrl,
                            httpHeaders = full.httpHeaders, size = full.fileSize,
                            width = full.width, height = full.height, isPortrait = full.isPortrait
                        )
                        exoPlayerManager.prepareStoredVideo()
                        refreshAudioTracks()
                        statusText = tr("history.opened", mapOf("name" to full.fileName))
                    } else {
                        statusText = tr("history.videoMissing", mapOf("name" to full.fileName))
                    }
                } else {
                    statusText = tr("history.videoMissing", mapOf("name" to full.fileName))
                }
                syncDualTrackDisplay()
            }
        }
    }

    fun exportHistoryItemSrt(fileSig: String) {
        haptic("click")
        scope.launch(Dispatchers.IO) {
            val full = db.loadHistoryProjectFull(fileSig) ?: return@launch
            val srt = SubtitlesEngine.generateSRT(full.cues)
            val base = full.fileName.substringBeforeLast('.').ifBlank { "subtitles" }
            exoPlayerManager.saveSubtitleFile("$base.srt", srt, "srt")
        }
    }

    fun copyHistoryItemText(fileSig: String) {
        haptic("click")
        scope.launch(Dispatchers.IO) {
            val full = db.loadHistoryProjectFull(fileSig) ?: return@launch
            val txt = SubtitlesEngine.generateTXT(full.cues)
            withContext(Dispatchers.Main) {
                copyToClipboard("Subtitles", txt)
                onShowToast?.invoke(tr("history.copied"))
            }
        }
    }

    fun deleteHistoryProject(fileSig: String) {
        haptic("tick")
        historyItems.removeAll { it.fileSig == fileSig }
        scope.launch(Dispatchers.IO) { db.deleteHistoryProject(fileSig) }
    }

    fun clearHistory() {
        haptic("click")
        historyItems.clear()
        scope.launch(Dispatchers.IO) { db.clearHistory() }
    }

    // ---- Learn: Word Lookup & Flashcards ----

    fun onWordTapped(rawWord: String, sentence: String, originalSentence: String) {
        val word = SubtitlesEngine.cleanTappedWord(rawWord)
        if (word.isBlank()) return
        haptic("click")
        wordLookupWasPlaying = isPlaybackPlaying()
        if (wordLookupWasPlaying) pausePlayback()

        wordLookupResult = null
        wordLookupError = ""
        wordLookupContext = sentence
        wordLookupSaved = flashcards.any { it.word.equals(word, ignoreCase = true) }
        wordLookupLoading = true
        showWordLookupSheet = true

        wordLookupJob?.cancel()
        wordLookupJob = scope.launch {
            try {
                if (groqKeyPool.getKeys().isEmpty()) {
                    throw IllegalStateException(tr("status.missingApiGen"))
                }
                val outLang = strings.getAiOutputLanguageName(settings.uiLang)
                val res = AiClients.explainWordInContext(word, sentence, originalSentence, outLang, groqKeyPool)
                wordLookupResult = res
            } catch (ce: CancellationException) {
                throw ce
            } catch (e: Exception) {
                DiagnosticsLog.logWarn("learn.lookup", e)
                wordLookupError = e.message ?: tr("lookup.failed")
            } finally {
                wordLookupLoading = false
            }
        }
    }

    fun saveWordLookupFlashcard() {
        val res = wordLookupResult ?: return
        haptic("confirm")
        val card = Flashcard(
            id = "fc_${System.currentTimeMillis()}_${res.word.hashCode()}",
            word = res.word,
            translation = res.translation,
            partOfSpeech = res.partOfSpeech,
            meaning = res.meaning,
            nuance = res.nuance,
            example = res.example,
            context = wordLookupContext,
            sourceTitle = activeMedia?.name ?: ""
        )
        flashcards.removeAll { it.word.equals(card.word, ignoreCase = true) }
        flashcards.add(0, card)
        wordLookupSaved = true
        scope.launch(Dispatchers.IO) { db.saveFlashcard(card) }
    }

    fun closeWordLookup(resumeVideo: Boolean) {
        wordLookupJob?.cancel()
        showWordLookupSheet = false
        if (resumeVideo && wordLookupWasPlaying) {
            playPlayback()
        }
    }

    fun rateFlashcard(card: Flashcard, rating: String) {
        haptic("segment")
        val now = System.currentTimeMillis()
        val dayMs = 86_400_000L
        val steps = listOf(1, 3, 7, 14, 30)
        val updated = when (rating) {
            "again" -> card.copy(reps = 0, dueAt = now + 10 * 60 * 1000L)
            "easy" -> {
                val days = max(4, (steps[min(steps.lastIndex, card.reps)] * 1.8).toInt())
                card.copy(reps = card.reps + 2, dueAt = now + days * dayMs)
            }
            else -> {
                val days = steps[min(steps.lastIndex, card.reps)]
                card.copy(reps = card.reps + 1, dueAt = now + days * dayMs)
            }
        }
        val idx = flashcards.indexOfFirst { it.id == card.id }
        if (idx >= 0) flashcards[idx] = updated
        scope.launch(Dispatchers.IO) { db.saveFlashcard(updated) }
    }

    fun deleteFlashcard(id: String) {
        haptic("tick")
        flashcards.removeAll { it.id == id }
        scope.launch(Dispatchers.IO) { db.deleteFlashcard(id) }
    }

    fun clearFlashcards() {
        haptic("click")
        flashcards.clear()
        scope.launch(Dispatchers.IO) { db.clearFlashcards() }
    }

    // ---- AI Video Chat (Gemini) ----

    fun resetAiChat(silent: Boolean = false) {
        aiChatJob?.cancel()
        aiChatBusy = false
        aiMessages.clear()
        aiMessages.add(
            AiChatMessage(
                id = msgIdGen.incrementAndGet(),
                isUser = false,
                text = if (silent) tr("ai.greeting") else tr("ai.cleared")
            )
        )
    }

    fun stopAiChat() {
        aiChatJob?.cancel()
        aiChatBusy = false
    }

    fun askAiVideo(question: String, forceVisual: Boolean = false) {
        val clean = question.trim()
        if (clean.isEmpty()) return
        if (aiChatBusy) {
            stopAiChat()
            return
        }
        val gemKeys = KeyPool.parseMultiKeys(geminiKeysRaw)
        if (gemKeys.isEmpty()) {
            aiMessages.add(AiChatMessage(msgIdGen.incrementAndGet(), isUser = false, text = tr("ai.needKey"), needsKeyAction = true))
            haptic("reject")
            return
        }
        haptic("click")
        val historySnapshot = aiMessages.filter { !it.needsKeyAction && !it.isError }.drop(1)
        aiMessages.add(AiChatMessage(msgIdGen.incrementAndGet(), isUser = true, text = clean))
        val botId = msgIdGen.incrementAndGet()
        aiMessages.add(AiChatMessage(botId, isUser = false, text = tr("ai.thinking"), isStreaming = true))
        aiChatBusy = true

        aiChatJob = scope.launch {
            try {
                val frameB64 = if (AiClients.shouldAttachVideoFrame(clean, forceVisual) && !isYouTubeActive) {
                    withContext(Dispatchers.IO) { exoPlayerManager.getCurrentFrameBase64().takeIf { it.length > 32 } }
                } else null
                val outLang = strings.getAiOutputLanguageName(settings.uiLang)
                val (answer, usedModel) = AiClients.streamGeminiVideoQA(
                    question = clean,
                    history = historySnapshot,
                    cues = cues,
                    currentTimeSec = currentPlaybackSec(),
                    outLang = outLang,
                    geminiKeys = gemKeys,
                    preferredModel = settings.geminiModel,
                    frameBase64 = frameB64,
                    onChunk = { partial ->
                        scope.launch(Dispatchers.Main) {
                            val idx = aiMessages.indexOfFirst { it.id == botId }
                            if (idx >= 0) aiMessages[idx] = aiMessages[idx].copy(text = partial, isStreaming = true)
                        }
                    }
                )
                aiActiveModelLabel = usedModel
                val idx = aiMessages.indexOfFirst { it.id == botId }
                if (idx >= 0) aiMessages[idx] = aiMessages[idx].copy(text = answer, isStreaming = false)
            } catch (ce: CancellationException) {
                val idx = aiMessages.indexOfFirst { it.id == botId }
                if (idx >= 0) aiMessages[idx] = aiMessages[idx].copy(isStreaming = false)
            } catch (e: Exception) {
                DiagnosticsLog.logError("gemini.qa", e)
                val idx = aiMessages.indexOfFirst { it.id == botId }
                if (idx >= 0) {
                    aiMessages[idx] = aiMessages[idx].copy(
                        text = "Gemini API error: ${e.message ?: "failed"}",
                        isStreaming = false,
                        isError = true
                    )
                }
            } finally {
                aiChatBusy = false
            }
        }
    }

    // ---- Voice Recorder & Notes ----

    fun toggleVoiceRecording() {
        if (isVoiceProcessing) return
        if (isVoiceRecording) {
            stopVoiceRecording()
            return
        }
        val isDg = AiClients.isDeepgramModel(settings.speechModel)
        val hasDg = deepgramKeyPool.getKeys().isNotEmpty()
        val hasGroq = groqKeyPool.getKeys().isNotEmpty()
        if (isDg && !hasDg) {
            voiceStatusText = tr("status.missingDeepgramKey")
            haptic("reject")
            return
        }
        if (!isDg && !hasGroq) {
            voiceStatusText = tr("status.missingApiGen")
            haptic("reject")
            return
        }
        if (!exoPlayerManager.hasMicPermission()) {
            voiceStatusText = tr("voice.requestingPerm")
            onRequestMicPermission?.invoke()
            return
        }
        startVoiceRecordingNow()
    }

    fun onMicPermissionResult(granted: Boolean) {
        if (granted) {
            startVoiceRecordingNow()
        } else {
            voiceStatusText = tr("voice.micDenied")
            haptic("reject")
        }
    }

    private fun startVoiceRecordingNow() {
        val isDg = AiClients.isDeepgramModel(settings.speechModel) && deepgramKeyPool.getKeys().isNotEmpty()
        voiceLiveTranscript = ""
        voiceIsLiveMode = isDg
        if (isDg) {
            val dgKey = deepgramKeyPool.pickKey().key
            voiceStatusText = tr("voice.liveConnecting")
            dgLiveSession = AiClients.DeepgramLiveSession(
                apiKey = dgKey,
                modelId = settings.speechModel,
                onTranscript = { fullText, _ ->
                    scope.launch { voiceLiveTranscript = fullText }
                },
                onOpen = {
                    scope.launch { voiceStatusText = tr("voice.liveListening") }
                },
                onError = { err ->
                    scope.launch { DiagnosticsLog.logWarn("voice.dgLive", err) }
                }
            )
        } else {
            voiceStatusText = tr("voice.speakClearly")
        }

        val res = exoPlayerManager.startNativeVoiceRecordingStream(isDg)
        if (res != "ok") {
            dgLiveSession?.abort()
            dgLiveSession = null
            voiceStatusText = tr("voice.micError", mapOf("msg" to res))
            haptic("reject")
            return
        }

        haptic("confirm")
        isVoiceRecording = true
        voiceRecordSeconds = 0
        voiceTimerJob?.cancel()
        voiceTimerJob = scope.launch {
            while (isVoiceRecording) {
                delay(1000L)
                voiceRecordSeconds++
            }
        }
    }

    private fun stopVoiceRecording() {
        haptic("click")
        isVoiceRecording = false
        voiceTimerJob?.cancel()
        isVoiceProcessing = true

        voiceProcessJob?.cancel()
        voiceProcessJob = scope.launch {
            try {
                val liveSession = dgLiveSession
                dgLiveSession = null
                val liveFinalText = if (liveSession != null) liveSession.finish() else ""

                val recJsonStr = withContext(Dispatchers.IO) { exoPlayerManager.stopNativeVoiceRecording() }
                if (recJsonStr.isBlank() && liveFinalText.isBlank()) {
                    voiceStatusText = tr("voice.tooShort")
                    return@launch
                }
                val recJson = if (recJsonStr.isNotBlank()) JSONObject(recJsonStr) else JSONObject()
                val wavPath = recJson.optString("path", "")
                val durSec = max(voiceRecordSeconds, recJson.optInt("durationSec", 1))

                val transcript = if (liveFinalText.isNotBlank()) {
                    if (wavPath.isNotBlank()) runCatching { File(wavPath).delete() }
                    liveFinalText
                } else {
                    voiceStatusText = tr("voice.transcribing")
                    val bytes = withContext(Dispatchers.IO) {
                        val f = File(wavPath)
                        try { if (f.exists()) f.readBytes() else ByteArray(0) } finally { runCatching { f.delete() } }
                    }
                    transcribeVoiceBytes(bytes, "voice.wav", "audio/wav")
                }

                if (transcript.isBlank()) {
                    voiceStatusText = tr("voice.noSpeech")
                    return@launch
                }
                finalizeAndSaveVoiceNote(transcript, durSec)
            } catch (ce: CancellationException) {
                throw ce
            } catch (e: Exception) {
                DiagnosticsLog.logError("voice.stop", e)
                voiceStatusText = e.message ?: "Voice error"
                haptic("reject")
            } finally {
                isVoiceProcessing = false
                voiceIsLiveMode = false
            }
        }
    }

    fun importVoiceAudioFile(uri: Uri, name: String, mime: String) {
        if (isVoiceProcessing || isVoiceRecording) return
        val isDg = AiClients.isDeepgramModel(settings.speechModel)
        if (isDg && deepgramKeyPool.getKeys().isEmpty()) {
            voiceStatusText = tr("status.missingDeepgramKey")
            haptic("reject")
            return
        }
        if (!isDg && groqKeyPool.getKeys().isEmpty()) {
            voiceStatusText = tr("status.missingApiGen")
            haptic("reject")
            return
        }
        isVoiceProcessing = true
        voiceStatusText = tr("voice.transcribing")
        haptic("click")
        voiceProcessJob?.cancel()
        voiceProcessJob = scope.launch {
            try {
                val bytes = withContext(Dispatchers.IO) {
                    context.contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: ByteArray(0)
                }
                if (bytes.size < 100) throw IllegalStateException(tr("voice.tooShort"))
                val transcript = transcribeVoiceBytes(bytes, name.ifBlank { "audio.m4a" }, mime.ifBlank { "audio/mp4" })
                if (transcript.isBlank()) {
                    voiceStatusText = tr("voice.noSpeech")
                    return@launch
                }
                finalizeAndSaveVoiceNote(transcript, 0)
            } catch (ce: CancellationException) {
                throw ce
            } catch (e: Exception) {
                DiagnosticsLog.logError("voice.import", e)
                voiceStatusText = e.message ?: "Voice import error"
                haptic("reject")
            } finally {
                isVoiceProcessing = false
            }
        }
    }

    private suspend fun transcribeVoiceBytes(bytes: ByteArray, fileName: String, mime: String): String {
        val isDg = AiClients.isDeepgramModel(settings.speechModel)
        val res = if (isDg) {
            AiClients.sendToDeepgram(bytes, mime, settings.speechModel, deepgramKeyPool)
        } else {
            AiClients.sendToGroq(bytes, fileName, "whisper-large-v3-turbo", "", groqKeyPool, settings.hallucinationFilter)
        }
        return res.segments.joinToString(" ") { it.text.trim() }.trim()
    }

    private suspend fun finalizeAndSaveVoiceNote(rawTranscript: String, durationSec: Int) {
        val targetLang = settings.voiceTranslateLang
        val outLang = targetLang.ifBlank { strings.getAiOutputLanguageName(settings.uiLang) }
        var note = VoiceNote(
            id = "vo_${System.currentTimeMillis()}",
            title = tr("voice.badgeDefault"),
            durationSec = durationSec,
            summary = "",
            transcript = rawTranscript
        )
        if (groqKeyPool.getKeys().isNotEmpty()) {
            voiceStatusText = tr("voice.structuring")
            runCatching {
                val sum = AiClients.summarizeVoiceTranscript(
                    transcriptText = rawTranscript,
                    targetLang = outLang,
                    forceTranslate = targetLang.isNotBlank(),
                    keyPool = groqKeyPool
                )
                note = note.copy(
                    title = sum.title,
                    summary = sum.summary,
                    actionItems = sum.actionItems,
                    keyDates = sum.keyDates,
                    tags = sum.tags,
                    transcript = sum.translatedTranscript.ifBlank { rawTranscript }
                )
            }.onFailure { DiagnosticsLog.logWarn("voice.summarize", it) }
        }
        voiceNotes.add(0, note)
        withContext(Dispatchers.IO) { db.saveVoiceNote(note) }
        voiceStatusText = tr("voice.saved")
        voiceLiveTranscript = ""
        haptic("confirm")
    }

    fun deleteVoiceNote(id: String) {
        haptic("tick")
        voiceNotes.removeAll { it.id == id }
        scope.launch(Dispatchers.IO) { db.deleteVoiceNote(id) }
    }

    // ---- Review ----

    private fun todayKey(): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())

    private fun checkDailyReviewPrompt() {
        if (settings.reviewDone) return
        val today = todayKey()
        if (settings.lastReviewPromptDay != today) {
            updateSettings { it.copy(lastReviewPromptDay = today) }
            showReviewPromptDialog = true
        }
    }

    fun submitReview(rating: Int, pros: String, cons: String, ideas: String) {
        val safeRating = rating.coerceIn(0, 5)
        val stars = if (safeRating > 0) "${"★".repeat(safeRating)}${"☆".repeat(5 - safeRating)} ($safeRating/5)" else "—"
        val md = buildString {
            appendLine("Rating: $stars")
            appendLine()
            appendLine("+ Pros:\n${pros.trim().ifEmpty { "—" }}")
            appendLine()
            appendLine("- Cons:\n${cons.trim().ifEmpty { "—" }}")
            appendLine()
            appendLine("* What to add:\n${ideas.trim().ifEmpty { "—" }}")
            appendLine()
            append("(SubLyter 1.5.0 Native | lang=${strings.resolveLang(settings.uiLang)})")
        }
        val title = if (safeRating > 0) "Review ($safeRating/5 stars)" else "User Review"
        val url = "https://github.com/yusibov2026-hue/SubLyter/issues/new?title=" +
            URLEncoder.encode(title, "UTF-8") + "&body=" + URLEncoder.encode(md.take(3500), "UTF-8")
        copyToClipboard("SubLyter Review", md)
        exoPlayerManager.openUri(url)
        updateSettings { it.copy(reviewDone = true, lastReviewPromptDay = todayKey()) }
        showReviewDialog = false
        reviewThanksActive = true
        haptic("confirm")
        scope.launch {
            delay(2400L)
            reviewThanksActive = false
        }
    }

    fun release() {
        generationJob?.cancel()
        dualTranslationJob?.cancel()
        wordLookupJob?.cancel()
        aiChatJob?.cancel()
        voiceTimerJob?.cancel()
        voiceProcessJob?.cancel()
        dgLiveSession?.abort()
        dgLiveSession = null
        scope.cancel()
        runCatching { db.close() }
    }
}
