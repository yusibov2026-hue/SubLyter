package com.fromsub.app.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fromsub.app.core.AppCatalog
import com.fromsub.app.core.SubLyterController
import com.fromsub.app.core.SubtitlesEngine
import kotlinx.coroutines.launch
import java.util.Locale

private val TIMESTAMP_REGEX = Regex("\\[?(\\d{1,2}:\\d{2}(?::\\d{2})?)\\]?")

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun SubLyterRootApp(
    controller: SubLyterController,
    onSurfaceColorChanged: (Int) -> Unit,
    onOpenInstagramLogin: () -> Unit
) {
    SubLyterTheme(
        settings = controller.settings,
        onSurfaceColorChanged = onSurfaceColorChanged
    ) {
        val scheme = MaterialTheme.colorScheme
        val settings = controller.settings
        val scope = rememberCoroutineScope()
        val pagerState = rememberPagerState(initialPage = controller.activeTabIndex.coerceIn(0, 3), pageCount = { 4 })

        // Sync controller.activeTabIndex -> pager
        LaunchedEffect(controller.activeTabIndex) {
            val target = controller.activeTabIndex.coerceIn(0, 3)
            if (pagerState.currentPage != target) {
                pagerState.animateScrollToPage(target)
            }
        }
        // Sync pager swipe -> controller.activeTabIndex
        LaunchedEffect(pagerState.currentPage) {
            if (controller.activeTabIndex != pagerState.currentPage) {
                controller.activeTabIndex = pagerState.currentPage
                controller.haptic("segment")
            }
        }

        val wallColor = if (settings.wallpaperFollowAccent) {
            scheme.primary
        } else {
            parseHexColor(settings.wallpaperColorHex, scheme.primary)
        }

        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(scheme.background)
        ) {
            // Pure GPU Snowfall wallpaper (paused during fullscreen or settings overlay)
            SnowfallCanvas(
                enabled = settings.wallpaperMode == "snow",
                color = wallColor,
                opacityPercent = settings.wallpaperOpacity,
                paused = controller.isFullscreen || controller.showSettingsSheet,
                modifier = Modifier.fillMaxSize()
            )

            // Main Native App Content
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .statusBarsPadding()
                    .navigationBarsPadding()
                    .imePadding()
            ) {
                TopHeaderBar(controller = controller)

                // Material 3 Pill Tab Strip
                val tabLabels = listOf(
                    controller.tr("tab.subtitle"),
                    controller.tr("tab.learn"),
                    controller.tr("tab.history"),
                    controller.tr("tab.voice")
                )
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp)
                        .clip(RoundedCornerShape(20.dp))
                        .background(scheme.surfaceContainerHigh.copy(alpha = 0.88f))
                        .padding(4.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp)
                ) {
                    tabLabels.forEachIndexed { idx, label ->
                        val selected = pagerState.currentPage == idx
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(16.dp))
                                .background(if (selected) scheme.primary else Color.Transparent)
                                .clickable {
                                    controller.haptic("segment")
                                    controller.activeTabIndex = idx
                                    scope.launch { pagerState.animateScrollToPage(idx) }
                                }
                                .padding(vertical = 10.dp, horizontal = 4.dp)
                        ) {
                            Text(
                                text = label,
                                color = if (selected) scheme.onPrimary else scheme.onSurfaceVariant,
                                fontSize = 13.sp,
                                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }

                Spacer(Modifier.height(6.dp))

                HorizontalPager(
                    state = pagerState,
                    modifier = Modifier.weight(1f)
                ) { page ->
                    when (page) {
                        0 -> SubtitleHomeTab(controller)
                        1 -> LearnTab(controller)
                        2 -> HistoryTab(controller)
                        else -> VoiceTab(controller)
                    }
                }
            }

            // Fullscreen Native Player Overlay
            if (controller.isFullscreen && controller.activeMedia != null) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(Color.Black)
                ) {
                    NativePlayerSection(
                        controller = controller,
                        isFullscreenView = true,
                        modifier = Modifier.fillMaxSize()
                    )
                }
            }

            // Fullscreen Animated Settings Screen
            AnimatedVisibility(
                visible = controller.showSettingsSheet,
                enter = slideInVertically(initialOffsetY = { it / 6 }) + fadeIn(),
                exit = slideOutVertically(targetOffsetY = { it / 6 }) + fadeOut()
            ) {
                SettingsOverlayScreen(controller = controller)
            }

            // Modal Bottom Sheets & Dialogs
            if (controller.showMediaSourceSheet) {
                MediaSourceSheet(controller = controller, onOpenInstagramLogin = onOpenInstagramLogin)
            }
            if (controller.showModelPickerSheet) {
                ModelPickerSheet(controller = controller)
            }
            if (controller.showPlayerSubMenu) {
                PlayerSubMenuSheet(controller = controller)
            }
            if (controller.showPlayerSettingsSheet) {
                PlayerSettingsSheet(controller = controller)
            }
            if (controller.showPlayerStyleSheet) {
                PlayerStyleQuickSheet(controller = controller)
            }
            if (controller.showWordLookupSheet) {
                WordLookupSheet(controller = controller)
            }
            if (controller.showWelcomeDialog) {
                WelcomeDialog(controller = controller)
            }
            if (controller.showReviewDialog) {
                ReviewDialog(controller = controller)
            }
            if (controller.showReviewPromptDialog) {
                ReviewPromptDialog(controller = controller)
            }
        }
    }
}

@Composable
private fun TopHeaderBar(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val extra = LocalSubLyterColors.current
    val settings = controller.settings
    val (titleFont, titleWeight) = resolveTitleFont(settings.titleFontId)
    val gearRot by animateFloatAsState(
        targetValue = if (controller.showSettingsSheet) 90f else 0f,
        animationSpec = spring(dampingRatio = 0.65f, stiffness = 360f),
        label = "gearRot"
    )

    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp)
    ) {
        Text(
            text = "SubLyter",
            color = scheme.onSurface,
            fontFamily = titleFont,
            fontWeight = titleWeight,
            fontSize = settings.titleSizeSp.coerceIn(22, 42).sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f)
        )

        // Review Star Button
        Surface(
            shape = CircleShape,
            color = scheme.surfaceContainerHigh,
            border = BorderStroke(1.dp, extra.subtleBorder),
            modifier = Modifier.size(42.dp)
        ) {
            IconButton(onClick = {
                controller.haptic("click")
                controller.showReviewDialog = true
            }) {
                Icon(
                    imageVector = if (controller.reviewThanksActive) AppIcons.Check else AppIcons.StarOutline,
                    contentDescription = controller.tr("review.btnAria"),
                    tint = if (controller.reviewThanksActive) extra.success else scheme.primary,
                    modifier = Modifier.size(20.dp)
                )
            }
        }

        Spacer(Modifier.width(8.dp))

        // Settings Gear Button
        Surface(
            shape = CircleShape,
            color = scheme.surfaceContainerHigh,
            border = BorderStroke(1.dp, extra.subtleBorder),
            modifier = Modifier.size(42.dp)
        ) {
            IconButton(onClick = {
                controller.haptic("click")
                controller.settingsInitialTab = 0
                controller.showSettingsSheet = true
            }) {
                Icon(
                    imageVector = AppIcons.Gear,
                    contentDescription = controller.tr("settings.title"),
                    tint = scheme.onSurface,
                    modifier = Modifier
                        .size(21.dp)
                        .rotate(gearRot)
                )
            }
        }
    }
}

// ---------------- Tab 0: Subtitles Home ----------------

@Composable
private fun SubtitleHomeTab(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val extra = LocalSubLyterColors.current
    val settings = controller.settings
    val media = controller.activeMedia
    var plusTapTrigger by remember { mutableIntStateOf(0) }
    var showExportMenu by remember { mutableStateOf(false) }

    val activeModelSpec = remember(settings.speechModel) {
        AppCatalog.SPEECH_MODELS.firstOrNull { it.id == settings.speechModel } ?: AppCatalog.SPEECH_MODELS.first()
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 6.dp)
    ) {
        // Model Picker Pill
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = extra.cardSurface,
            border = BorderStroke(1.dp, extra.subtleBorder),
            modifier = Modifier
                .fillMaxWidth()
                .clickable {
                    controller.haptic("click")
                    controller.showModelPickerSheet = true
                }
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp)
            ) {
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size(34.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(scheme.primaryContainer)
                ) {
                    Icon(AppIcons.Sparkles, contentDescription = null, tint = scheme.onPrimaryContainer, modifier = Modifier.size(18.dp))
                }
                Spacer(Modifier.width(12.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = controller.tr(activeModelSpec.titleKey),
                        color = scheme.onSurface,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = 14.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = controller.tr(activeModelSpec.badgeKey),
                        color = scheme.primary,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium
                    )
                }
                Icon(AppIcons.ChevronDown, contentDescription = null, tint = scheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
            }
        }

        // Translation Language Picker (54 languages + None)
        LanguagePickerField(
            selectedValue = settings.translateLang,
            emptyOptionLabel = controller.tr("lang.none"),
            emptyOptionValue = "",
            onSelect = { lang ->
                controller.haptic("segment")
                controller.updateSettings { it.copy(translateLang = lang) }
            }
        )

        // Borderless M3 Expressive Video / Audio Picker Card with Morphing '+' Badge
        Surface(
            shape = RoundedCornerShape(24.dp),
            color = extra.cardSurface.copy(alpha = 0.92f),
            border = BorderStroke(1.dp, if (media != null) scheme.primary.copy(alpha = 0.45f) else extra.subtleBorder),
            modifier = Modifier
                .fillMaxWidth()
                .clickable {
                    plusTapTrigger++
                    controller.haptic("click")
                    controller.showMediaSourceSheet = true
                }
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier.padding(16.dp)
            ) {
                ExpressiveMorphPlusBadge(
                    containerColor = scheme.primaryContainer,
                    contentColor = scheme.onPrimaryContainer,
                    paused = controller.isFullscreen || controller.showSettingsSheet,
                    tapTrigger = plusTapTrigger,
                    modifier = Modifier.size(58.dp)
                )
                Spacer(Modifier.width(14.dp))
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                        text = media?.name ?: controller.tr("source.sheetTitle"),
                        color = scheme.onSurface,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = if (media != null) {
                            when {
                                media.linkKind == "youtube" -> "YouTube"
                                media.isStream -> "Stream"
                                media.size > 0L -> String.format(Locale.US, "%.1f MB", media.size / (1024.0 * 1024.0))
                                else -> controller.tr("file.pill")
                            }
                        } else {
                            controller.tr("source.linkHint")
                        },
                        color = if (media != null) scheme.primary else scheme.onSurfaceVariant,
                        fontSize = 12.sp,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }
        }

        // Primary Generate / Cancel Action Button
        Button(
            onClick = { controller.startOrCancelGeneration() },
            shape = RoundedCornerShape(18.dp),
            colors = if (controller.isGenerating) {
                ButtonDefaults.buttonColors(containerColor = scheme.errorContainer, contentColor = scheme.onErrorContainer)
            } else {
                ButtonDefaults.buttonColors(containerColor = scheme.primary, contentColor = scheme.onPrimary)
            },
            contentPadding = PaddingValues(vertical = 15.dp),
            modifier = Modifier.fillMaxWidth()
        ) {
            if (controller.isGenerating) {
                CircularProgressIndicator(
                    strokeWidth = 2.dp,
                    color = scheme.onErrorContainer,
                    modifier = Modifier.size(18.dp)
                )
                Spacer(Modifier.width(10.dp))
                Text(controller.tr("btn.cancel"), fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
            } else {
                Text(controller.tr("btn.generate"), fontWeight = FontWeight.Bold, fontSize = 15.sp)
            }
        }

        if (controller.isGenerating && controller.generationProgress > 0f) {
            LinearProgressIndicator(
                progress = { controller.generationProgress.coerceIn(0f, 1f) },
                color = scheme.primary,
                trackColor = scheme.surfaceContainerHighest,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(6.dp)
                    .clip(RoundedCornerShape(4.dp))
            )
        }

        // Status Banner
        if (controller.statusText.isNotBlank()) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = scheme.surfaceContainerHigh,
                border = BorderStroke(1.dp, extra.subtleBorder),
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = controller.statusText,
                        color = scheme.onSurface,
                        fontSize = 13.sp,
                        lineHeight = 18.sp
                    )
                    if (controller.statusShowOpenSettings) {
                        OutlinedButton(
                            onClick = {
                                controller.haptic("click")
                                controller.settingsInitialTab = 3
                                controller.showSettingsSheet = true
                            },
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp)
                        ) {
                            Text(controller.tr("status.openSettings"), fontSize = 12.sp)
                        }
                    }
                }
            }
        }

        // Inline Native Media3 / YouTube Player (hidden when fullscreen is open to avoid duplicate surface attachment)
        if (media != null && !controller.isFullscreen) {
            NativePlayerSection(
                controller = controller,
                isFullscreenView = false
            )
        }

        // Subtitle Action Bar (Retry, Download, Text, AI Video)
        if (controller.cues.isNotEmpty() || media != null) {
            Row(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
            ) {
                if (media != null) {
                    OutlinedButton(
                        onClick = { controller.retryGeneration() },
                        shape = RoundedCornerShape(14.dp),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)
                    ) {
                        Icon(AppIcons.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(controller.tr("btn.retry"), fontSize = 12.sp)
                    }
                }

                if (controller.cues.isNotEmpty()) {
                    Box {
                        OutlinedButton(
                            onClick = { controller.haptic("click"); showExportMenu = true },
                            shape = RoundedCornerShape(14.dp),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)
                        ) {
                            Icon(AppIcons.Download, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(Modifier.width(6.dp))
                            Text(controller.tr("btn.download"), fontSize = 12.sp)
                        }
                        DropdownMenu(expanded = showExportMenu, onDismissRequest = { showExportMenu = false }) {
                            DropdownMenuItem(
                                text = { Text(".SRT · ${controller.tr("dl.standard")}") },
                                onClick = { showExportMenu = false; controller.exportSubtitles("srt") }
                            )
                            DropdownMenuItem(
                                text = { Text(".VTT · ${controller.tr("dl.universal")}") },
                                onClick = { showExportMenu = false; controller.exportSubtitles("vtt") }
                            )
                            DropdownMenuItem(
                                text = { Text(".ASS · ${controller.tr("dl.karaoke")}") },
                                onClick = { showExportMenu = false; controller.exportSubtitles("ass") }
                            )
                            DropdownMenuItem(
                                text = { Text(".TXT · ${controller.tr("dl.plain")}") },
                                onClick = { showExportMenu = false; controller.exportSubtitles("txt") }
                            )
                            HorizontalDivider()
                            DropdownMenuItem(
                                text = { Text(controller.tr("dl.share")) },
                                onClick = { showExportMenu = false; controller.exportSubtitles("srt", share = true) }
                            )
                        }
                    }

                    OutlinedButton(
                        onClick = {
                            controller.haptic("click")
                            controller.showTextPreview = !controller.showTextPreview
                        },
                        shape = RoundedCornerShape(14.dp),
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)
                    ) {
                        Icon(AppIcons.Description, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(if (controller.showTextPreview) controller.tr("btn.hide") else controller.tr("btn.text"), fontSize = 12.sp)
                    }
                }

                Button(
                    onClick = {
                        controller.haptic("click")
                        controller.showAiChatBox = !controller.showAiChatBox
                    },
                    shape = RoundedCornerShape(14.dp),
                    colors = ButtonDefaults.buttonColors(
                        containerColor = if (controller.showAiChatBox) scheme.primary else scheme.secondaryContainer,
                        contentColor = if (controller.showAiChatBox) scheme.onPrimary else scheme.onSecondaryContainer
                    ),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp)
                ) {
                    Text(controller.tr("btn.aiVideo"), fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }

        // Copyable Subtitle Text Preview
        AnimatedVisibility(visible = controller.showTextPreview && controller.cues.isNotEmpty()) {
            val previewText = remember(controller.cues, controller.style.speakerSep) {
                controller.buildExportContent("txt")
            }
            SectionCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        "${controller.cues.size} lines",
                        color = scheme.primary,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.weight(1f)
                    )
                    TextButton(onClick = {
                        if (controller.copyToClipboard("Subtitles", previewText)) {
                            controller.haptic("confirm")
                            controller.onShowToast?.invoke(controller.tr("status.subCopied"))
                        }
                    }) {
                        Icon(AppIcons.Copy, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(4.dp))
                        Text(controller.tr("history.copy"))
                    }
                }
                Text(
                    text = previewText.take(4000),
                    color = scheme.onSurface,
                    fontSize = 13.sp,
                    lineHeight = 19.sp,
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 240.dp)
                        .verticalScroll(rememberScrollState())
                )
            }
        }

        // Inline AI Video Assistant (Gemini)
        AnimatedVisibility(visible = controller.showAiChatBox) {
            AiVideoChatCard(controller = controller)
        }

        Spacer(Modifier.height(24.dp))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AiVideoChatCard(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    var input by remember { mutableStateOf("") }

    SectionCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = controller.tr("ai.badge"),
                color = scheme.primary,
                fontWeight = FontWeight.Bold,
                fontSize = 15.sp,
                modifier = Modifier.weight(1f)
            )
            Text(
                text = controller.aiActiveModelLabel.substringAfterLast('/'),
                color = scheme.onSurfaceVariant,
                fontSize = 11.sp,
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .background(scheme.surfaceContainerHigh)
                    .padding(horizontal = 8.dp, vertical = 3.dp)
            )
            TextButton(onClick = { controller.resetAiChat(silent = false) }) {
                Text(controller.tr("ai.clear"), fontSize = 12.sp)
            }
            IconButton(onClick = { controller.showAiChatBox = false }, modifier = Modifier.size(30.dp)) {
                Icon(AppIcons.Close, contentDescription = null, modifier = Modifier.size(16.dp))
            }
        }

        // Quick prompt chips
        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
        ) {
            listOf(
                Triple("ai.chip.summary", "ai.chip.summaryQ", false),
                Triple("ai.chip.timestamps", "ai.chip.timestampsQ", false),
                Triple("ai.chip.takeaways", "ai.chip.takeawaysQ", false),
                Triple("ai.chip.frame", "ai.chip.frameQ", true)
            ).forEach { (labelKey, qKey, visual) ->
                Surface(
                    shape = RoundedCornerShape(14.dp),
                    color = scheme.surfaceContainerHigh,
                    modifier = Modifier.clickable {
                        controller.askAiVideo(controller.tr(qKey), forceVisual = visual)
                    }
                ) {
                    Text(
                        text = controller.tr(labelKey),
                        color = scheme.onSurface,
                        fontSize = 12.sp,
                        modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp)
                    )
                }
            }
        }

        // Messages
        Column(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(max = 320.dp)
                .verticalScroll(rememberScrollState())
        ) {
            controller.aiMessages.forEach { msg ->
                val bg = when {
                    msg.isUser -> scheme.primary
                    msg.isError -> scheme.errorContainer
                    else -> scheme.surfaceContainerHigh
                }
                val fg = when {
                    msg.isUser -> scheme.onPrimary
                    msg.isError -> scheme.onErrorContainer
                    else -> scheme.onSurface
                }

                Column(
                    horizontalAlignment = if (msg.isUser) Alignment.End else Alignment.Start,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Surface(
                        shape = RoundedCornerShape(16.dp),
                        color = bg,
                        modifier = Modifier.fillMaxWidth(0.92f)
                    ) {
                        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text(msg.text, color = fg, fontSize = 13.sp, lineHeight = 19.sp)

                            // Extract clickable timestamps from AI answer
                            if (!msg.isUser && !msg.isError) {
                                val timestamps = remember(msg.text) {
                                    TIMESTAMP_REGEX.findAll(msg.text)
                                        .map { it.groupValues[1] }
                                        .distinct()
                                        .take(10)
                                        .toList()
                                }
                                if (timestamps.isNotEmpty()) {
                                    FlowRow(
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        verticalArrangement = Arrangement.spacedBy(6.dp)
                                    ) {
                                        timestamps.forEach { ts ->
                                            Surface(
                                                shape = RoundedCornerShape(10.dp),
                                                color = scheme.primary.copy(alpha = 0.16f),
                                                modifier = Modifier.clickable {
                                                    val sec = parseTimestampToSec(ts)
                                                    controller.seekToSec(sec)
                                                    controller.playPlayback()
                                                    controller.haptic("click")
                                                }
                                            ) {
                                                Text(
                                                    text = "▶ $ts",
                                                    color = scheme.primary,
                                                    fontSize = 11.sp,
                                                    fontWeight = FontWeight.Bold,
                                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp)
                                                )
                                            }
                                        }
                                    }
                                }
                            }

                            if (msg.needsKeyAction) {
                                OutlinedButton(
                                    onClick = {
                                        controller.settingsInitialTab = 3
                                        controller.showSettingsSheet = true
                                    }
                                ) {
                                    Text(controller.tr("ai.openSettings"), fontSize = 12.sp)
                                }
                            }
                        }
                    }
                }
            }
        }

        // Input row
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = input,
                onValueChange = { input = it },
                placeholder = { Text(controller.tr("ai.placeholder"), fontSize = 13.sp) },
                singleLine = true,
                modifier = Modifier.weight(1f)
            )
            Surface(
                shape = CircleShape,
                color = if (controller.aiChatBusy) scheme.error else scheme.primary,
                modifier = Modifier
                    .size(46.dp)
                    .clickable {
                        if (controller.aiChatBusy) {
                            controller.stopAiChat()
                        } else if (input.isNotBlank()) {
                            val q = input
                            input = ""
                            controller.askAiVideo(q)
                        }
                    }
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = if (controller.aiChatBusy) AppIcons.Stop else AppIcons.Send,
                        contentDescription = null,
                        tint = if (controller.aiChatBusy) scheme.onError else scheme.onPrimary,
                        modifier = Modifier.size(20.dp)
                    )
                }
            }
        }
    }
}

private fun parseTimestampToSec(ts: String): Double {
    val parts = ts.split(":").mapNotNull { it.toIntOrNull() }
    return when (parts.size) {
        2 -> parts[0] * 60.0 + parts[1]
        3 -> parts[0] * 3600.0 + parts[1] * 60.0 + parts[2]
        else -> 0.0
    }
}

// ---------------- Tab 1: Learn ----------------

@Composable
private fun LearnTab(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val settings = controller.settings
    val now = System.currentTimeMillis()
    val dueCards = controller.flashcards.filter { it.dueAt <= now }
    val activeCard = dueCards.firstOrNull()
    var cardFlipped by remember(activeCard?.id) { mutableStateOf(false) }

    Column(
        verticalArrangement = Arrangement.spacedBy(14.dp),
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 6.dp)
    ) {
        SectionCard {
            Text(controller.tr("learn.kicker"), color = scheme.primary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            Text(controller.tr("learn.title"), color = scheme.onSurface, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            Text(controller.tr("learn.sub"), color = scheme.onSurfaceVariant, fontSize = 13.sp, lineHeight = 18.sp)
        }

        // Dual Subtitles & Shadowing Practice
        SectionCard {
            LabeledSpringSwitchRow(
                title = controller.tr("learn.dualTitle"),
                subtitle = controller.tr("learn.dualDesc"),
                checked = settings.dualSubEnabled,
                onCheckedChange = { controller.setDualSubEnabled(it) },
                onHaptic = { controller.haptic(it) }
            )
            AnimatedVisibility(visible = settings.dualSubEnabled) {
                LanguagePickerField(
                    selectedValue = settings.dualSubLang,
                    emptyOptionLabel = controller.tr("subMenu.origSpeech"),
                    emptyOptionValue = "original",
                    leadingLabel = controller.tr("learn.dualLangLabel"),
                    onSelect = { controller.setDualSubLang(it) }
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                OutlinedButton(
                    onClick = {
                        if (controller.cues.isEmpty()) {
                            controller.onShowToast?.invoke(controller.tr("learn.needSubtitles"))
                        } else {
                            val idx = SubtitlesEngine.findActiveCueIndex(
                                controller.cues,
                                controller.currentPlaybackSec(),
                                controller.style.offsetMs / 1000.0,
                                controller.style.holdMs / 1000.0
                            ).coerceAtLeast(0)
                            controller.seekToSec(controller.cues[idx].start)
                            controller.playPlayback()
                            controller.activeTabIndex = 0
                        }
                    },
                    modifier = Modifier.weight(1f)
                ) {
                    Text(controller.tr("learn.repeatBtn"), fontSize = 12.sp)
                }
                val isSlow = settings.playbackSpeed in 0.7f..0.8f
                Button(
                    onClick = {
                        controller.haptic("segment")
                        controller.updateSettings { it.copy(playbackSpeed = if (isSlow) 1.0f else 0.75f) }
                    },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = if (isSlow) scheme.primary else scheme.secondaryContainer,
                        contentColor = if (isSlow) scheme.onPrimary else scheme.onSecondaryContainer
                    ),
                    modifier = Modifier.weight(1f)
                ) {
                    Text(if (isSlow) controller.tr("learn.slowActive") else controller.tr("learn.slowBtn"), fontSize = 12.sp)
                }
            }
        }

        // Flashcards Review Deck
        SectionCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(controller.tr("learn.flashTitle"), color = scheme.onSurface, fontWeight = FontWeight.Bold, fontSize = 15.sp, modifier = Modifier.weight(1f))
                Text(
                    text = if (controller.flashcards.isEmpty()) controller.tr("learn.dueZero")
                    else controller.tr("learn.dueProgress", mapOf("due" to dueCards.size, "total" to controller.flashcards.size)),
                    color = scheme.primary,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.SemiBold
                )
            }

            if (controller.flashcards.isEmpty()) {
                Text(controller.tr("learn.empty"), color = scheme.onSurfaceVariant, fontSize = 13.sp)
            } else if (activeCard == null) {
                Text(
                    controller.tr("learn.caughtUp", mapOf("total" to controller.flashcards.size)),
                    color = LocalSubLyterColors.current.success,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium
                )
            } else {
                Surface(
                    shape = RoundedCornerShape(18.dp),
                    color = scheme.surfaceContainerHigh,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                            controller.haptic("click")
                            cardFlipped = !cardFlipped
                        }
                ) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                        modifier = Modifier.padding(18.dp)
                    ) {
                        Text(activeCard.word, color = scheme.onSurface, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                        if (activeCard.partOfSpeech.isNotBlank()) {
                            Text(activeCard.partOfSpeech, color = scheme.primary, fontSize = 12.sp)
                        }
                        if (!cardFlipped) {
                            Text(
                                controller.tr("learn.cardHint"),
                                color = scheme.onSurfaceVariant,
                                fontSize = 12.sp,
                                textAlign = TextAlign.Center
                            )
                        } else {
                            HorizontalDivider(color = scheme.outlineVariant.copy(0.4f))
                            if (activeCard.translation.isNotBlank()) {
                                Text(activeCard.translation, color = scheme.primary, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                            }
                            if (activeCard.meaning.isNotBlank()) {
                                Text(activeCard.meaning, color = scheme.onSurface, fontSize = 13.sp, textAlign = TextAlign.Center)
                            }
                            if (activeCard.context.isNotBlank()) {
                                Text("«${activeCard.context}»", color = scheme.onSurfaceVariant, fontSize = 12.sp, textAlign = TextAlign.Center)
                            }
                        }
                    }
                }
                if (cardFlipped) {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        OutlinedButton(
                            onClick = { controller.rateFlashcard(activeCard, "again"); cardFlipped = false },
                            modifier = Modifier.weight(1f),
                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp)
                        ) { Text(controller.tr("learn.rateAgain"), fontSize = 11.sp, maxLines = 1) }
                        Button(
                            onClick = { controller.rateFlashcard(activeCard, "good"); cardFlipped = false },
                            modifier = Modifier.weight(1f),
                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp)
                        ) { Text(controller.tr("learn.rateGood"), fontSize = 11.sp, maxLines = 1) }
                        OutlinedButton(
                            onClick = { controller.rateFlashcard(activeCard, "easy"); cardFlipped = false },
                            modifier = Modifier.weight(1f),
                            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp)
                        ) { Text(controller.tr("learn.rateEasy"), fontSize = 11.sp, maxLines = 1) }
                    }
                }
            }
        }

        // Saved Words List
        if (controller.flashcards.isNotEmpty()) {
            SectionCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(controller.tr("learn.savedWords"), color = scheme.onSurface, fontWeight = FontWeight.Bold, fontSize = 15.sp, modifier = Modifier.weight(1f))
                    TextButton(onClick = { controller.clearFlashcards() }) {
                        Text(controller.tr("learn.clear"))
                    }
                }
                controller.flashcards.forEach { card ->
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(scheme.surfaceContainerHigh)
                            .padding(horizontal = 12.dp, vertical = 10.dp)
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(card.word, color = scheme.onSurface, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                            if (card.translation.isNotBlank()) {
                                Text(card.translation, color = scheme.primary, fontSize = 12.sp)
                            }
                        }
                        IconButton(onClick = { controller.deleteFlashcard(card.id) }, modifier = Modifier.size(32.dp)) {
                            Icon(AppIcons.Delete, contentDescription = null, tint = scheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}

// ---------------- Tab 2: History ----------------

@Composable
private fun HistoryTab(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    var query by remember { mutableStateOf("") }
    var filter by remember { mutableStateOf("all") }

    val filtered = remember(controller.historyItems.toList(), query, filter) {
        val q = query.trim().lowercase(Locale.US)
        controller.historyItems.filter { item ->
            val passFilter = when (filter) {
                "translated" -> item.activeLang.isNotBlank() || item.languages.isNotEmpty()
                "incomplete" -> !item.isComplete
                else -> true
            }
            val passQuery = q.isEmpty() ||
                item.fileName.lowercase(Locale.US).contains(q) ||
                item.preview.lowercase(Locale.US).contains(q) ||
                item.activeLang.lowercase(Locale.US).contains(q)
            passFilter && passQuery
        }
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 6.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(controller.tr("history.title"), color = scheme.onSurface, fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
            if (controller.historyItems.isNotEmpty()) {
                TextButton(onClick = { controller.clearHistory() }) {
                    Text(controller.tr("history.clear"))
                }
            }
        }

        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            singleLine = true,
            leadingIcon = { Icon(AppIcons.Search, contentDescription = null, modifier = Modifier.size(18.dp)) },
            placeholder = { Text(controller.tr("history.searchPlaceholder"), fontSize = 13.sp) },
            modifier = Modifier.fillMaxWidth()
        )

        SegmentedOptionRow(
            options = listOf(
                "all" to controller.tr("history.filterAll"),
                "translated" to controller.tr("history.filterTranslated"),
                "incomplete" to controller.tr("history.filterIncomplete")
            ),
            selectedKey = filter,
            onSelect = { controller.haptic("segment"); filter = it }
        )

        if (filtered.isEmpty()) {
            SectionCard {
                Text(
                    text = if (controller.historyItems.isEmpty()) controller.tr("history.empty") else controller.tr("history.emptyFiltered"),
                    color = scheme.onSurfaceVariant,
                    fontSize = 13.sp
                )
            }
        } else {
            filtered.forEach { item ->
                SectionCard(modifier = Modifier.clickable { controller.openHistoryProject(item.fileSig) }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(
                            text = item.fileName,
                            color = scheme.onSurface,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 15.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        if (item.activeLang.isNotBlank()) {
                            Text(
                                text = item.activeLang,
                                color = scheme.onPrimaryContainer,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(scheme.primaryContainer)
                                    .padding(horizontal = 8.dp, vertical = 2.dp)
                            )
                        }
                    }
                    Text(
                        text = "${controller.tr("history.linesCount", mapOf("n" to item.lineCount))} · ${SubtitlesEngine.formatTimeDisplay(item.durationSec.toDouble())}",
                        color = scheme.primary,
                        fontSize = 12.sp
                    )
                    if (item.preview.isNotBlank()) {
                        Text(
                            text = item.preview,
                            color = scheme.onSurfaceVariant,
                            fontSize = 12.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = { controller.openHistoryProject(item.fileSig) },
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp)
                        ) {
                            Text(controller.tr("history.open"), fontSize = 12.sp)
                        }
                        OutlinedButton(
                            onClick = { controller.copyHistoryItemText(item.fileSig) },
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)
                        ) {
                            Text(controller.tr("history.copy"), fontSize = 12.sp)
                        }
                        OutlinedButton(
                            onClick = { controller.exportHistoryItemSrt(item.fileSig) },
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp)
                        ) {
                            Text(controller.tr("history.export"), fontSize = 12.sp)
                        }
                        Spacer(Modifier.weight(1f))
                        IconButton(onClick = { controller.deleteHistoryProject(item.fileSig) }, modifier = Modifier.size(34.dp)) {
                            Icon(AppIcons.Delete, contentDescription = null, tint = scheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}

// ---------------- Tab 3: Voice Recorder & Notes ----------------

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun VoiceTab(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val extra = LocalSubLyterColors.current
    var query by remember { mutableStateOf("") }

    val filteredNotes = remember(controller.voiceNotes.toList(), query) {
        val q = query.trim().lowercase(Locale.US)
        if (q.isEmpty()) controller.voiceNotes.toList()
        else controller.voiceNotes.filter {
            it.title.lowercase(Locale.US).contains(q) ||
                it.summary.lowercase(Locale.US).contains(q) ||
                it.transcript.lowercase(Locale.US).contains(q)
        }
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(12.dp),
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 6.dp)
    ) {
        // Recorder Card
        SectionCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(controller.tr("voice.kicker"), color = scheme.primary, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                    Text(controller.tr("voice.title"), color = scheme.onSurface, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                }
                if (controller.voiceIsLiveMode) {
                    Text(
                        text = controller.tr("voice.liveBadge"),
                        color = extra.success,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(10.dp))
                            .background(extra.success.copy(alpha = 0.16f))
                            .padding(horizontal = 8.dp, vertical = 4.dp)
                    )
                }
            }

            LanguagePickerField(
                selectedValue = controller.settings.voiceTranslateLang,
                emptyOptionLabel = controller.tr("lang.none"),
                emptyOptionValue = "",
                onSelect = { lang ->
                    controller.haptic("segment")
                    controller.updateSettings { it.copy(voiceTranslateLang = lang) }
                }
            )

            // Big Center Mic Button
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.fillMaxWidth().padding(vertical = 8.dp)
            ) {
                val micScale = rememberSpringScale(controller.isVoiceRecording, pressedScale = 1.06f)
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .size((76 * micScale).dp)
                        .clip(CircleShape)
                        .background(if (controller.isVoiceRecording) scheme.error else scheme.primary)
                        .border(4.dp, (if (controller.isVoiceRecording) scheme.error else scheme.primary).copy(alpha = 0.25f), CircleShape)
                        .clickable(enabled = !controller.isVoiceProcessing) {
                            controller.toggleVoiceRecording()
                        }
                ) {
                    if (controller.isVoiceProcessing) {
                        CircularProgressIndicator(color = scheme.onPrimary, strokeWidth = 2.5.dp, modifier = Modifier.size(28.dp))
                    } else {
                        Icon(
                            imageVector = if (controller.isVoiceRecording) AppIcons.Stop else AppIcons.Mic,
                            contentDescription = "Record",
                            tint = if (controller.isVoiceRecording) scheme.onError else scheme.onPrimary,
                            modifier = Modifier.size(32.dp)
                        )
                    }
                }

                if (controller.isVoiceRecording) {
                    Text(
                        text = SubtitlesEngine.formatTimeDisplay(controller.voiceRecordSeconds.toDouble()),
                        color = scheme.error,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Bold,
                        fontFamily = FontFamily.Monospace
                    )
                }

                Text(
                    text = controller.voiceStatusText.ifBlank {
                        if (controller.isVoiceRecording) controller.tr("voice.recording") else controller.tr("voice.tapToRecord")
                    },
                    color = scheme.onSurfaceVariant,
                    fontSize = 13.sp,
                    textAlign = TextAlign.Center
                )

                if (controller.voiceLiveTranscript.isNotBlank()) {
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = scheme.surfaceContainerHigh,
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Text(
                            text = controller.voiceLiveTranscript,
                            color = scheme.onSurface,
                            fontSize = 13.sp,
                            modifier = Modifier.padding(12.dp)
                        )
                    }
                }

                OutlinedButton(
                    onClick = {
                        controller.haptic("click")
                        controller.onRequestPickVoiceFile?.invoke()
                    },
                    enabled = !controller.isVoiceRecording && !controller.isVoiceProcessing,
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(controller.tr("voice.importAudio"))
                }
            }
        }

        // Search Voice Notes
        OutlinedTextField(
            value = query,
            onValueChange = { query = it },
            singleLine = true,
            leadingIcon = { Icon(AppIcons.Search, contentDescription = null, modifier = Modifier.size(18.dp)) },
            placeholder = { Text(controller.tr("voice.searchPlaceholder"), fontSize = 13.sp) },
            modifier = Modifier.fillMaxWidth()
        )

        if (filteredNotes.isEmpty()) {
            SectionCard {
                Text(
                    text = if (controller.voiceNotes.isEmpty()) controller.tr("voice.empty") else controller.tr("voice.emptyFiltered"),
                    color = scheme.onSurfaceVariant,
                    fontSize = 13.sp
                )
            }
        } else {
            filteredNotes.forEach { note ->
                var expanded by remember(note.id) { mutableStateOf(false) }
                SectionCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(note.title, color = scheme.onSurface, fontWeight = FontWeight.Bold, fontSize = 15.sp, modifier = Modifier.weight(1f))
                        if (note.durationSec > 0) {
                            Text(
                                text = SubtitlesEngine.formatTimeDisplay(note.durationSec.toDouble()),
                                color = scheme.primary,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold
                            )
                        }
                    }

                    if (note.summary.isNotBlank()) {
                        Text(note.summary, color = scheme.onSurface, fontSize = 13.sp, lineHeight = 19.sp)
                    }

                    if (note.actionItems.isNotEmpty()) {
                        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            note.actionItems.forEach { task ->
                                Text("• $task", color = scheme.onSurfaceVariant, fontSize = 12.sp)
                            }
                        }
                    }

                    if (note.tags.isNotEmpty() || note.keyDates.isNotEmpty()) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            note.keyDates.forEach { d ->
                                Text(
                                    text = "📅 $d",
                                    color = scheme.onSecondaryContainer,
                                    fontSize = 11.sp,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(scheme.secondaryContainer)
                                        .padding(horizontal = 8.dp, vertical = 3.dp)
                                )
                            }
                            note.tags.forEach { tag ->
                                Text(
                                    text = "#$tag",
                                    color = scheme.primary,
                                    fontSize = 11.sp,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(scheme.primary.copy(alpha = 0.14f))
                                        .padding(horizontal = 8.dp, vertical = 3.dp)
                                )
                            }
                        }
                    }

                    AnimatedVisibility(visible = expanded && note.transcript.isNotBlank()) {
                        Text(
                            text = note.transcript,
                            color = scheme.onSurfaceVariant,
                            fontSize = 12.sp,
                            lineHeight = 18.sp
                        )
                    }

                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        TextButton(onClick = { expanded = !expanded }) {
                            Text(controller.tr("voice.fullTranscript"), fontSize = 12.sp)
                        }
                        Spacer(Modifier.weight(1f))
                        TextButton(onClick = {
                            val full = buildString {
                                appendLine(note.title)
                                if (note.summary.isNotBlank()) appendLine(note.summary)
                                if (note.transcript.isNotBlank()) {
                                    appendLine()
                                    append(note.transcript)
                                }
                            }
                            if (controller.copyToClipboard("Voice Note", full)) {
                                controller.haptic("confirm")
                                controller.onShowToast?.invoke(controller.tr("voice.copied"))
                            }
                        }) {
                            Text(controller.tr("voice.copy"), fontSize = 12.sp)
                        }
                        IconButton(onClick = { controller.deleteVoiceNote(note.id) }, modifier = Modifier.size(34.dp)) {
                            Icon(AppIcons.Delete, contentDescription = null, tint = scheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}
