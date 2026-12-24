package com.fromsub.app.ui

import android.graphics.BitmapFactory
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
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
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fromsub.app.core.AppCatalog
import com.fromsub.app.core.DiagnosticsLog
import com.fromsub.app.core.KeyPool
import com.fromsub.app.core.SubCue
import com.fromsub.app.core.SubLyterController
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun SettingsOverlayScreen(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val scope = rememberCoroutineScope()
    val pagerState = rememberPagerState(
        initialPage = controller.settingsInitialTab.coerceIn(0, 3),
        pageCount = { 4 }
    )

    val tabs = listOf(
        controller.tr("settings.tabDesign"),
        controller.tr("settings.tabSubtitles"),
        controller.tr("settings.tabStyle"),
        controller.tr("settings.tabAdvanced")
    )

    Surface(
        color = scheme.background,
        modifier = Modifier.fillMaxSize()
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .imePadding()
        ) {
            // Top bar
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 8.dp)
            ) {
                IconButton(onClick = {
                    controller.haptic("click")
                    controller.showSettingsSheet = false
                }) {
                    Icon(AppIcons.Back, contentDescription = "Close", tint = scheme.onSurface)
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = controller.tr("settings.title"),
                        color = scheme.onSurface,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Bold
                    )
                    Text(
                        text = controller.tr("settings.subtitle"),
                        color = scheme.onSurfaceVariant,
                        fontSize = 12.sp
                    )
                }
            }

            // Tab Strip
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 14.dp, vertical = 4.dp)
                    .clip(RoundedCornerShape(18.dp))
                    .background(scheme.surfaceContainerHigh)
                    .padding(4.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                tabs.forEachIndexed { idx, label ->
                    val selected = pagerState.currentPage == idx
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(14.dp))
                            .background(if (selected) scheme.primary else Color.Transparent)
                            .clickable {
                                controller.haptic("segment")
                                scope.launch { pagerState.animateScrollToPage(idx) }
                            }
                            .padding(vertical = 9.dp, horizontal = 4.dp)
                    ) {
                        Text(
                            text = label,
                            color = if (selected) scheme.onPrimary else scheme.onSurfaceVariant,
                            fontSize = 12.sp,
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
                    0 -> DesignSettingsTab(controller)
                    1 -> SubtitlesSettingsTab(controller)
                    2 -> StyleSettingsTab(controller)
                    else -> AdvancedSettingsTab(controller)
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DesignSettingsTab(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val settings = controller.settings
    val isRu = controller.strings.resolveLang(settings.uiLang) == "ru"
    var showAccentPicker by remember { mutableStateOf(false) }
    var showWallPicker by remember { mutableStateOf(false) }

    Column(
        verticalArrangement = Arrangement.spacedBy(14.dp),
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 10.dp)
    ) {
        SectionCard {
            Text(controller.tr("settings.cardTheme"), color = scheme.primary, fontWeight = FontWeight.Bold, fontSize = 14.sp)

            // Language (only Auto, English, Русский)
            Text(controller.tr("settings.language"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
            val sysName = if (controller.strings.detectSystemLang() == "ru") "Русский" else "English"
            SegmentedOptionRow(
                options = listOf(
                    "auto" to controller.tr("settings.langAuto", mapOf("lang" to sysName)),
                    "en" to "English",
                    "ru" to "Русский"
                ),
                selectedKey = settings.uiLang,
                onSelect = { lang ->
                    controller.haptic("segment")
                    controller.updateSettings { it.copy(uiLang = lang) }
                }
            )

            // Appearance (Dark / Light / Auto)
            Text(controller.tr("settings.appearance"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
            SegmentedOptionRow(
                options = listOf(
                    "dark" to controller.tr("settings.dark"),
                    "light" to controller.tr("settings.light"),
                    "system" to controller.tr("settings.auto")
                ),
                selectedKey = settings.themeMode,
                onSelect = { mode ->
                    controller.haptic("segment")
                    controller.updateSettings { it.copy(themeMode = mode) }
                }
            )

            // Dynamic Colors (Material You, Android 12+)
            if (isDynamicColorSupported()) {
                LabeledSpringSwitchRow(
                    title = controller.tr("settings.dynamicColors"),
                    checked = settings.dynamicColors,
                    onCheckedChange = { enabled ->
                        controller.updateSettings { it.copy(dynamicColors = enabled) }
                    },
                    onHaptic = { controller.haptic(it) }
                )
            }

            // Accent presets + HSL picker
            Column(
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.alpha(if (settings.dynamicColors && isDynamicColorSupported()) 0.45f else 1f)
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        controller.tr("settings.accentColor"),
                        color = scheme.onSurfaceVariant,
                        fontSize = 12.sp,
                        modifier = Modifier.weight(1f)
                    )
                    TextButton(
                        onClick = {
                            controller.haptic("click")
                            showAccentPicker = !showAccentPicker
                        },
                        enabled = !(settings.dynamicColors && isDynamicColorSupported())
                    ) {
                        Text(controller.tr("settings.colorBtn"))
                    }
                }
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    AppCatalog.ACCENT_PRESETS.forEach { hex ->
                        val active = !settings.dynamicColors && settings.accentHex.equals(hex, ignoreCase = true)
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(34.dp)
                                .clip(CircleShape)
                                .background(parseHexColor(hex))
                                .border(
                                    width = if (active) 3.dp else 1.dp,
                                    color = if (active) scheme.onSurface else scheme.outlineVariant,
                                    shape = CircleShape
                                )
                                .clickable(enabled = !(settings.dynamicColors && isDynamicColorSupported())) {
                                    controller.haptic("segment")
                                    controller.updateSettings { it.copy(accentHex = hex) }
                                }
                        ) {
                            if (active) {
                                Icon(
                                    AppIcons.Check,
                                    contentDescription = null,
                                    tint = if (hex.equals("#ffffff", true)) Color.Black else Color.White,
                                    modifier = Modifier.size(16.dp)
                                )
                            }
                        }
                    }
                }

                AnimatedVisibility(visible = showAccentPicker && !(settings.dynamicColors && isDynamicColorSupported())) {
                    HslColorPickerBlock(
                        hexColor = settings.accentHex,
                        onHexChange = { hex -> controller.updateSettings { it.copy(accentHex = hex) } },
                        onHaptic = { controller.haptic(it) }
                    )
                }

                // Theme Background
                Text(controller.tr("settings.themeBg"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
                SegmentedOptionRow(
                    options = listOf(
                        "dark-gray" to (if (isRu) "Тёмный" else "Dark Gray"),
                        "gray" to (if (isRu) "Серый" else "Gray"),
                        "light-slate" to (if (isRu) "Сланец" else "Slate"),
                        "warm-gray" to (if (isRu) "Тёплый" else "Warm")
                    ),
                    selectedKey = settings.bgTheme,
                    onSelect = { bg ->
                        controller.haptic("segment")
                        controller.updateSettings { it.copy(bgTheme = bg) }
                    }
                )
            }
        }

        // Snowfall Wallpaper Card (only Snowfall & None)
        SectionCard {
            Text(controller.tr("settings.accentWallpaper"), color = scheme.primary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            SegmentedOptionRow(
                options = listOf(
                    "snow" to (if (isRu) "❄ Снегопад" else "❄ Snowfall"),
                    "none" to (if (isRu) "Выкл" else "None")
                ),
                selectedKey = settings.wallpaperMode,
                onSelect = { mode ->
                    controller.haptic("segment")
                    controller.updateSettings { it.copy(wallpaperMode = mode) }
                }
            )
            AnimatedVisibility(visible = settings.wallpaperMode == "snow") {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    LabeledSpringSwitchRow(
                        title = controller.tr("settings.matchAccent"),
                        checked = settings.wallpaperFollowAccent,
                        onCheckedChange = { follow ->
                            controller.updateSettings { it.copy(wallpaperFollowAccent = follow) }
                        },
                        onHaptic = { controller.haptic(it) }
                    )
                    if (!settings.wallpaperFollowAccent) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(controller.tr("settings.wallpaperColor"), color = scheme.onSurfaceVariant, fontSize = 12.sp, modifier = Modifier.weight(1f))
                            TextButton(onClick = { showWallPicker = !showWallPicker }) {
                                Text(controller.tr("settings.colorBtn"))
                            }
                        }
                        if (showWallPicker) {
                            HslColorPickerBlock(
                                hexColor = settings.wallpaperColorHex,
                                onHexChange = { hex -> controller.updateSettings { it.copy(wallpaperColorHex = hex) } },
                                onHaptic = { controller.haptic(it) }
                            )
                        }
                    }
                    LabeledSpringSliderRow(
                        title = controller.tr("settings.wallpaperOpacity"),
                        valueLabel = "${settings.wallpaperOpacity}%",
                        value = settings.wallpaperOpacity.toFloat(),
                        valueRange = 10f..100f,
                        onValueChange = { v -> controller.updateSettings { it.copy(wallpaperOpacity = v.roundToInt()) } },
                        onHaptic = { controller.haptic(it) }
                    )
                }
            }
        }

        // Title Font & Size
        SectionCard {
            Text(controller.tr("settings.cardPlayback"), color = scheme.primary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            Text(controller.tr("settings.titleFont"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                AppCatalog.TITLE_FONTS.forEach { (id, label) ->
                    val active = settings.titleFontId == id
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (active) scheme.primary else scheme.surfaceContainerHigh,
                        modifier = Modifier.clickable {
                            controller.haptic("segment")
                            controller.updateSettings { it.copy(titleFontId = id) }
                        }
                    ) {
                        Text(
                            text = label,
                            color = if (active) scheme.onPrimary else scheme.onSurface,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)
                        )
                    }
                }
            }
            LabeledSpringSliderRow(
                title = controller.tr("settings.titleSize"),
                valueLabel = "${settings.titleSizeSp} sp",
                value = settings.titleSizeSp.toFloat(),
                valueRange = 22f..46f,
                onValueChange = { v -> controller.updateSettings { it.copy(titleSizeSp = v.roundToInt()) } },
                onHaptic = { controller.haptic(it) }
            )
            val (tf, tw) = resolveTitleFont(settings.titleFontId)
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(14.dp))
                    .background(scheme.surfaceContainerHigh)
                    .padding(vertical = 12.dp)
            ) {
                Text(
                    text = "SubLyter",
                    color = scheme.primary,
                    fontFamily = tf,
                    fontWeight = tw,
                    fontSize = settings.titleSizeSp.sp
                )
            }
        }
        Spacer(Modifier.height(20.dp))
    }
}

@Composable
private fun SubtitlesSettingsTab(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val settings = controller.settings
    val style = controller.style
    var showColorPicker by remember { mutableStateOf(false) }

    Column(
        verticalArrangement = Arrangement.spacedBy(14.dp),
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 10.dp)
    ) {
        SectionCard {
            Text(controller.tr("settings.cardGeneration"), color = scheme.primary, fontWeight = FontWeight.Bold, fontSize = 14.sp)

            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(controller.tr("settings.subColor"), color = scheme.onSurface, fontSize = 14.sp, modifier = Modifier.weight(1f))
                TextButton(onClick = { showColorPicker = !showColorPicker }) {
                    Text(controller.tr("settings.colorBtn"))
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                AppCatalog.SUBTITLE_COLOR_SWATCHES.forEach { hex ->
                    val active = style.textColorHex.equals(hex, ignoreCase = true)
                    Box(
                        modifier = Modifier
                            .size(32.dp)
                            .clip(CircleShape)
                            .background(parseHexColor(hex))
                            .border(
                                width = if (active) 3.dp else 1.dp,
                                color = if (active) scheme.primary else scheme.outlineVariant,
                                shape = CircleShape
                            )
                            .clickable {
                                controller.haptic("segment")
                                controller.updateStyle { it.copy(textColorHex = hex) }
                            }
                    )
                }
            }
            AnimatedVisibility(visible = showColorPicker) {
                HslColorPickerBlock(
                    hexColor = style.textColorHex,
                    onHexChange = { hex -> controller.updateStyle { it.copy(textColorHex = hex) } },
                    onHaptic = { controller.haptic(it) }
                )
            }

            HorizontalDivider(color = scheme.outlineVariant.copy(alpha = 0.4f))

            LabeledSpringSwitchRow(
                title = controller.tr("settings.autoplay"),
                checked = settings.autoPlay,
                onCheckedChange = { v -> controller.updateSettings { it.copy(autoPlay = v) } },
                onHaptic = { controller.haptic(it) }
            )
            LabeledSpringSwitchRow(
                title = controller.tr("settings.hallucination"),
                checked = settings.hallucinationFilter,
                onCheckedChange = { v -> controller.updateSettings { it.copy(hallucinationFilter = v) } },
                onHaptic = { controller.haptic(it) }
            )
            LabeledSpringSwitchRow(
                title = controller.tr("settings.smartSplit"),
                checked = settings.smartSplit,
                onCheckedChange = { v -> controller.updateSettings { it.copy(smartSplit = v) } },
                onHaptic = { controller.haptic(it) }
            )
            LabeledSpringSwitchRow(
                title = controller.tr("settings.fastAudio"),
                checked = settings.fastAudioCompress,
                onCheckedChange = { v -> controller.updateSettings { it.copy(fastAudioCompress = v) } },
                onHaptic = { controller.haptic(it) }
            )

            Text(controller.tr("settings.genMode"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
            SegmentedOptionRow(
                options = listOf(
                    "progressive" to controller.tr("settings.genProgressive"),
                    "all" to controller.tr("settings.genAll")
                ),
                selectedKey = settings.genMode,
                onSelect = { mode ->
                    controller.haptic("segment")
                    controller.updateSettings { it.copy(genMode = mode) }
                }
            )

            OutlinedTextField(
                value = settings.glossaryPrompt,
                onValueChange = { txt -> controller.updateSettings { it.copy(glossaryPrompt = txt) } },
                label = { Text(controller.tr("settings.glossaryPlaceholder"), fontSize = 12.sp) },
                modifier = Modifier.fillMaxWidth()
            )

            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text(
                    controller.tr("settings.loadSub"),
                    color = scheme.onSurface,
                    fontSize = 14.sp,
                    modifier = Modifier.weight(1f)
                )
                OutlinedButton(onClick = {
                    controller.haptic("click")
                    controller.onRequestPickSubtitleFile?.invoke()
                }) {
                    Text(controller.tr("settings.choose"))
                }
            }
        }
        Spacer(Modifier.height(20.dp))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StyleSettingsTab(controller: SubLyterController) {
    val context = LocalContext.current
    val scheme = MaterialTheme.colorScheme
    val style = controller.style
    var showHsl by remember { mutableStateOf(false) }

    val previewBitmap: ImageBitmap? = remember(context) {
        runCatching {
            context.assets.open("img/style-preview.jpg").use { stream ->
                BitmapFactory.decodeStream(stream)?.asImageBitmap()
            }
        }.getOrNull()
    }

    val sampleMainCue = remember(controller.settings.uiLang) {
        val text = listOf(
            controller.tr("style.previewMainWord1"),
            controller.tr("style.previewMainWord2"),
            controller.tr("style.previewMainWord3"),
            controller.tr("style.previewMainWord4")
        ).joinToString(" ")
        SubCue(start = 0.0, end = 4.0, text = text, speaker = 0)
    }
    val sampleDualCue = remember(controller.settings.uiLang) {
        SubCue(start = 0.0, end = 4.0, text = controller.tr("style.previewDual"), speaker = 0)
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(14.dp),
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 10.dp)
    ) {
        // Live Preview Card
        SectionCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(controller.tr("style.previewTitle"), color = scheme.primary, fontWeight = FontWeight.Bold, fontSize = 14.sp, modifier = Modifier.weight(1f))
                TextButton(onClick = { controller.resetStyle() }) {
                    Text(controller.tr("style.reset"))
                }
            }

            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(175.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(Color(0xFF0E1118))
            ) {
                if (previewBitmap != null) {
                    Image(
                        bitmap = previewBitmap,
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize()
                    )
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(Brush.verticalGradient(listOf(Color.Black.copy(0.18f), Color.Black.copy(0.45f))))
                    )
                }
                SubtitleOverlayLayer(
                    cues = listOf(sampleMainCue),
                    secondaryCues = listOf(sampleDualCue),
                    originalCues = listOf(sampleDualCue),
                    currentTimeSec = 2.1,
                    style = style,
                    accentColor = scheme.primary,
                    controlsVisible = false,
                    isFullscreen = false,
                    onWordClick = { _, _, _ -> },
                    modifier = Modifier.fillMaxSize()
                )
            }
        }

        // Presets
        SectionCard {
            Text(controller.tr("style.presetsTitle"), color = scheme.primary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(
                    "classic" to "style.preset.classic",
                    "cinema" to "style.preset.cinema",
                    "minimal" to "style.preset.minimal",
                    "glass" to "style.preset.glass",
                    "karaoke" to "style.preset.karaoke",
                    "bold" to "style.preset.bold"
                ).forEach { (id, key) ->
                    val active = style.preset == id
                    Surface(
                        shape = RoundedCornerShape(14.dp),
                        color = if (active) scheme.primary else scheme.surfaceContainerHigh,
                        modifier = Modifier.clickable { controller.applyStylePreset(id) }
                    ) {
                        Text(
                            text = controller.tr(key),
                            color = if (active) scheme.onPrimary else scheme.onSurface,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.padding(horizontal = 13.dp, vertical = 8.dp)
                        )
                    }
                }
            }
        }

        // Layout & Position
        SectionCard {
            Text(controller.tr("style.layoutTitle"), color = scheme.primary, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            LabeledSpringSliderRow(
                title = controller.tr("player.size"),
                valueLabel = "${style.sizeSp} sp",
                value = style.sizeSp.toFloat(),
                valueRange = 12f..34f,
                onValueChange = { v -> controller.updateStyle { it.copy(sizeSp = v.roundToInt()) } },
                onHaptic = { controller.haptic(it) }
            )
            LabeledSpringSliderRow(
                title = controller.tr("player.width"),
                valueLabel = "${style.widthPercent}%",
                value = style.widthPercent.toFloat(),
                valueRange = 50f..100f,
                onValueChange = { v -> controller.updateStyle { it.copy(widthPercent = v.roundToInt()) } },
                onHaptic = { controller.haptic(it) }
            )
            LabeledSpringSliderRow(
                title = controller.tr("player.height"),
                valueLabel = "${style.bottomPercent}%",
                value = style.bottomPercent.toFloat(),
                valueRange = 0f..35f,
                onValueChange = { v -> controller.updateStyle { it.copy(bottomPercent = v.roundToInt()) } },
                onHaptic = { controller.haptic(it) }
            )

            Text(controller.tr("style.align"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
            SegmentedOptionRow(
                options = listOf(
                    "left" to controller.tr("style.alignLeft"),
                    "center" to controller.tr("style.alignCenter"),
                    "right" to controller.tr("style.alignRight")
                ),
                selectedKey = style.align,
                onSelect = { a -> controller.haptic("segment"); controller.updateStyle { it.copy(align = a) } }
            )

            Text(controller.tr("style.posTitle"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
            SegmentedOptionRow(
                options = listOf(
                    "bottom" to controller.tr("style.posBottom"),
                    "middle" to controller.tr("style.posMiddle"),
                    "top" to controller.tr("style.posTop")
                ),
                selectedKey = style.verticalPos,
                onSelect = { p -> controller.haptic("segment"); controller.updateStyle { it.copy(verticalPos = p) } }
            )

            Text(controller.tr("style.dualOrderTitle"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
            val dualOpts = listOf(
                "trans-top" to controller.tr("style.dualTransTop"),
                "orig-top" to controller.tr("style.dualOrigTop"),
                "split-orig-top" to controller.tr("style.dualSplitOrigTop"),
                "split-trans-top" to controller.tr("style.dualSplitTransTop")
            )
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                dualOpts.chunked(2).forEach { pair ->
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                        pair.forEach { (id, label) ->
                            val active = style.dualLayout == id
                            Surface(
                                shape = RoundedCornerShape(14.dp),
                                color = if (active) scheme.primary else scheme.surfaceContainerHigh,
                                modifier = Modifier
                                    .weight(1f)
                                    .clickable {
                                        controller.haptic("segment")
                                        controller.updateStyle { it.copy(dualLayout = id) }
                                    }
                            ) {
                                Text(
                                    text = label,
                                    color = if (active) scheme.onPrimary else scheme.onSurface,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Medium,
                                    modifier = Modifier.padding(10.dp)
                                )
                            }
                        }
                    }
                }
            }

            Text(controller.tr("style.font"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                AppCatalog.SUBTITLE_FONTS.forEach { (id, label) ->
                    val active = style.fontId == id
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (active) scheme.primary else scheme.surfaceContainerHigh,
                        modifier = Modifier.clickable {
                            controller.haptic("segment")
                            controller.updateStyle { it.copy(fontId = id) }
                        }
                    ) {
                        Text(
                            text = label,
                            color = if (active) scheme.onPrimary else scheme.onSurface,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)
                        )
                    }
                }
            }
        }

        // Colors & Backdrop
        SectionCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(controller.tr("style.colorsTitle"), color = scheme.primary, fontWeight = FontWeight.Bold, fontSize = 14.sp, modifier = Modifier.weight(1f))
                TextButton(onClick = { showHsl = !showHsl }) { Text(controller.tr("settings.colorBtn")) }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                AppCatalog.SUBTITLE_COLOR_SWATCHES.forEach { hex ->
                    val active = style.textColorHex.equals(hex, ignoreCase = true)
                    Box(
                        modifier = Modifier
                            .size(34.dp)
                            .clip(CircleShape)
                            .background(parseHexColor(hex))
                            .border(
                                width = if (active) 3.dp else 1.dp,
                                color = if (active) scheme.primary else scheme.outlineVariant,
                                shape = CircleShape
                            )
                            .clickable {
                                controller.haptic("segment")
                                controller.updateStyle { it.copy(textColorHex = hex) }
                            }
                    )
                }
            }
            AnimatedVisibility(visible = showHsl) {
                HslColorPickerBlock(
                    hexColor = style.textColorHex,
                    onHexChange = { hex -> controller.updateStyle { it.copy(textColorHex = hex) } },
                    onHaptic = { controller.haptic(it) }
                )
            }

            LabeledSpringSwitchRow(
                title = controller.tr("player.background"),
                subtitle = controller.tr("style.bgDesc"),
                checked = style.bgEnabled,
                onCheckedChange = { v -> controller.updateStyle { it.copy(bgEnabled = v) } },
                onHaptic = { controller.haptic(it) }
            )
            if (style.bgEnabled) {
                LabeledSpringSliderRow(
                    title = controller.tr("style.bgOpacity"),
                    valueLabel = "${style.bgOpacity}%",
                    value = style.bgOpacity.toFloat(),
                    valueRange = 10f..100f,
                    onValueChange = { v -> controller.updateStyle { it.copy(bgOpacity = v.roundToInt()) } },
                    onHaptic = { controller.haptic(it) }
                )
                Text(controller.tr("style.bgStyle"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
                SegmentedOptionRow(
                    options = listOf(
                        "dark" to controller.tr("style.bgBlack"),
                        "glass" to controller.tr("style.bgGlass"),
                        "accent" to controller.tr("style.bgAccent")
                    ),
                    selectedKey = style.bgStyle,
                    onSelect = { bs -> controller.haptic("segment"); controller.updateStyle { it.copy(bgStyle = bs) } }
                )
            }

            LabeledSpringSwitchRow(
                title = controller.tr("style.outline"),
                subtitle = controller.tr("style.outlineDesc"),
                checked = style.outlineEnabled,
                onCheckedChange = { v -> controller.updateStyle { it.copy(outlineEnabled = v) } },
                onHaptic = { controller.haptic(it) }
            )
            LabeledSpringSwitchRow(
                title = controller.tr("style.speakers"),
                subtitle = controller.tr("style.speakersDesc"),
                checked = style.speakerSep,
                onCheckedChange = { v -> controller.updateStyle { it.copy(speakerSep = v) } },
                onHaptic = { controller.haptic(it) }
            )
        }
        Spacer(Modifier.height(20.dp))
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AdvancedSettingsTab(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val extra = LocalSubLyterColors.current
    val settings = controller.settings
    var logCopied by remember { mutableStateOf(false) }

    val groqCount = remember(controller.groqKeysRaw) { KeyPool.parseMultiKeys(controller.groqKeysRaw).size }
    val dgCount = remember(controller.deepgramKeysRaw) { KeyPool.parseMultiKeys(controller.deepgramKeysRaw).size }
    val gemCount = remember(controller.geminiKeysRaw) { KeyPool.parseMultiKeys(controller.geminiKeysRaw).size }

    fun badgeText(n: Int): String = when (n) {
        0 -> controller.tr("keys.zero")
        1 -> controller.tr("keys.one")
        else -> controller.tr("keys.many", mapOf("n" to n))
    }

    LaunchedEffect(logCopied) {
        if (logCopied) {
            delay(1800L)
            logCopied = false
        }
    }

    Column(
        verticalArrangement = Arrangement.spacedBy(14.dp),
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 10.dp)
    ) {
        SectionCard {
            Text(controller.tr("settings.cardApi"), color = scheme.primary, fontWeight = FontWeight.Bold, fontSize = 14.sp)

            // Groq Keys
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(controller.tr("settings.groqKeys"), color = scheme.onSurface, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, modifier = Modifier.weight(1f))
                Text(
                    text = badgeText(groqCount),
                    color = if (groqCount > 0) extra.success else extra.danger,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background((if (groqCount > 0) extra.success else extra.danger).copy(alpha = 0.14f))
                        .padding(horizontal = 8.dp, vertical = 3.dp)
                )
                Spacer(Modifier.width(6.dp))
                TextButton(onClick = { controller.exoPlayerManager.openUri("https://console.groq.com/keys") }) {
                    Text("${controller.tr("settings.getApi")} ↗", fontSize = 12.sp)
                }
            }
            OutlinedTextField(
                value = controller.groqKeysRaw,
                onValueChange = { controller.updateGroqKeys(it) },
                placeholder = { Text(controller.tr("settings.groqPlaceholder"), fontSize = 12.sp) },
                minLines = 2,
                maxLines = 4,
                modifier = Modifier.fillMaxWidth()
            )

            // OR Divider
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                HorizontalDivider(modifier = Modifier.weight(1f), color = scheme.outlineVariant)
                Text(
                    text = controller.tr("settings.or"),
                    color = scheme.onSurfaceVariant,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(horizontal = 10.dp)
                )
                HorizontalDivider(modifier = Modifier.weight(1f), color = scheme.outlineVariant)
            }

            // Deepgram Keys
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(controller.tr("settings.deepgramKey"), color = scheme.onSurface, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, modifier = Modifier.weight(1f))
                Text(
                    text = badgeText(dgCount),
                    color = if (dgCount > 0) extra.success else scheme.onSurfaceVariant,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background((if (dgCount > 0) extra.success else scheme.outline).copy(alpha = 0.14f))
                        .padding(horizontal = 8.dp, vertical = 3.dp)
                )
                Spacer(Modifier.width(6.dp))
                TextButton(onClick = { controller.exoPlayerManager.openUri("https://console.deepgram.com/") }) {
                    Text("${controller.tr("settings.getApi")} ↗", fontSize = 12.sp)
                }
            }
            OutlinedTextField(
                value = controller.deepgramKeysRaw,
                onValueChange = { controller.updateDeepgramKeys(it) },
                placeholder = { Text(controller.tr("settings.deepgramPlaceholder"), fontSize = 12.sp) },
                minLines = 2,
                maxLines = 3,
                modifier = Modifier.fillMaxWidth()
            )

            HorizontalDivider(color = scheme.outlineVariant.copy(alpha = 0.4f))

            // Gemini API Key
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(controller.tr("settings.geminiKey"), color = scheme.onSurface, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, modifier = Modifier.weight(1f))
                Text(
                    text = badgeText(gemCount),
                    color = if (gemCount > 0) extra.success else scheme.onSurfaceVariant,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .background((if (gemCount > 0) extra.success else scheme.outline).copy(alpha = 0.14f))
                        .padding(horizontal = 8.dp, vertical = 3.dp)
                )
                Spacer(Modifier.width(6.dp))
                TextButton(onClick = { controller.exoPlayerManager.openUri("https://aistudio.google.com/apikey") }) {
                    Text("${controller.tr("settings.getApi")} ↗", fontSize = 12.sp)
                }
            }
            OutlinedTextField(
                value = controller.geminiKeysRaw,
                onValueChange = { controller.updateGeminiKeys(it) },
                placeholder = { Text(controller.tr("settings.geminiPlaceholder"), fontSize = 12.sp) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )

            // Gemini Model
            Text(controller.tr("settings.geminiModel"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                AppCatalog.GEMINI_MODELS.forEach { (id, label) ->
                    val active = settings.geminiModel == id
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (active) scheme.primary else scheme.surfaceContainerHigh,
                        modifier = Modifier.clickable {
                            controller.haptic("segment")
                            controller.updateSettings { it.copy(geminiModel = id) }
                        }
                    ) {
                        Text(
                            text = label,
                            color = if (active) scheme.onPrimary else scheme.onSurface,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp)
                        )
                    }
                }
            }

            // Translation Model
            Text(controller.tr("settings.translationModel"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                AppCatalog.TRANSLATE_MODELS.forEach { (id, label) ->
                    val active = settings.translateModel == id
                    Surface(
                        shape = RoundedCornerShape(12.dp),
                        color = if (active) scheme.primary else scheme.surfaceContainerHigh,
                        modifier = Modifier.clickable {
                            controller.haptic("segment")
                            controller.updateSettings { it.copy(translateModel = id) }
                        }
                    ) {
                        Text(
                            text = label,
                            color = if (active) scheme.onPrimary else scheme.onSurface,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.padding(horizontal = 11.dp, vertical = 7.dp)
                        )
                    }
                }
            }
        }

        // Diagnostics & Welcome Tour
        SectionCard {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text(controller.tr("settings.diagLog"), color = scheme.onSurface, fontSize = 14.sp, modifier = Modifier.weight(1f))
                OutlinedButton(onClick = {
                    val ok = controller.copyToClipboard("SubLyter Logs", DiagnosticsLog.formatLogsText())
                    if (ok) {
                        logCopied = true
                        controller.haptic("confirm")
                    }
                }) {
                    Text(if (logCopied) controller.tr("settings.copied") else controller.tr("settings.copyLog"))
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                Text(controller.tr("settings.welcomeTour"), color = scheme.onSurface, fontSize = 14.sp, modifier = Modifier.weight(1f))
                OutlinedButton(onClick = {
                    controller.haptic("click")
                    controller.showSettingsSheet = false
                    controller.showWelcomeDialog = true
                }) {
                    Text(controller.tr("settings.show"))
                }
            }
        }
        Spacer(Modifier.height(20.dp))
    }
}
