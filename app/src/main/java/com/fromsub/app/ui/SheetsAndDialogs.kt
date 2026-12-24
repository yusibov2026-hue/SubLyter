package com.fromsub.app.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import com.fromsub.app.core.AppCatalog
import com.fromsub.app.core.SubLyterController
import java.util.Locale
import kotlin.math.roundToInt

// ---------------- Shared Material 3 Building Blocks ----------------

@Composable
fun SectionCard(
    modifier: Modifier = Modifier,
    content: @Composable ColumnScope.() -> Unit
) {
    val extra = LocalSubLyterColors.current
    Surface(
        shape = RoundedCornerShape(22.dp),
        color = extra.cardSurface,
        border = BorderStroke(1.dp, extra.subtleBorder),
        modifier = modifier.fillMaxWidth()
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            content = content
        )
    }
}

@Composable
fun SegmentedOptionRow(
    options: List<Pair<String, String>>,
    selectedKey: String,
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier
) {
    val scheme = MaterialTheme.colorScheme
    Row(
        modifier = modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(scheme.surfaceContainerHigh)
            .padding(4.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp)
    ) {
        options.forEach { (key, label) ->
            val selected = key == selectedKey
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(12.dp))
                    .background(if (selected) scheme.primary else Color.Transparent)
                    .clickable { onSelect(key) }
                    .padding(vertical = 9.dp, horizontal = 6.dp)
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
}

@Composable
fun LabeledSpringSwitchRow(
    title: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    onHaptic: (String) -> Unit,
    subtitle: String? = null,
    enabled: Boolean = true
) {
    val scheme = MaterialTheme.colorScheme
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled) {
                onHaptic("segment")
                onCheckedChange(!checked)
            }
            .padding(vertical = 2.dp)
    ) {
        Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
            Text(
                text = title,
                color = scheme.onSurface,
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium
            )
            if (!subtitle.isNullOrBlank()) {
                Text(
                    text = subtitle,
                    color = scheme.onSurfaceVariant,
                    fontSize = 12.sp,
                    lineHeight = 16.sp
                )
            }
        }
        NativeSpringSwitch(
            checked = checked,
            onCheckedChange = onCheckedChange,
            enabled = enabled,
            accentColor = scheme.primary,
            onAccentColor = scheme.onPrimary,
            onHaptic = onHaptic,
            description = title
        )
    }
}

@Composable
fun LabeledSpringSliderRow(
    title: String,
    valueLabel: String,
    value: Float,
    valueRange: ClosedFloatingPointRange<Float>,
    onValueChange: (Float) -> Unit,
    onHaptic: (String) -> Unit,
    enabled: Boolean = true,
    onValueChangeFinished: (() -> Unit)? = null
) {
    val scheme = MaterialTheme.colorScheme
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth()
        ) {
            Text(
                text = title,
                color = scheme.onSurface,
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier.weight(1f)
            )
            Text(
                text = valueLabel,
                color = scheme.primary,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold
            )
        }
        NativeSpringSlider(
            value = value,
            onValueChange = onValueChange,
            valueRange = valueRange,
            enabled = enabled,
            accentColor = scheme.primary,
            inactiveTrackColor = scheme.surfaceContainerHighest,
            onHaptic = onHaptic,
            onValueChangeFinished = onValueChangeFinished
        )
    }
}

@Composable
fun HslColorPickerBlock(
    hexColor: String,
    onHexChange: (String) -> Unit,
    onHaptic: (String) -> Unit,
    enabled: Boolean = true
) {
    val scheme = MaterialTheme.colorScheme
    val currentColor = remember(hexColor) { parseHexColor(hexColor, scheme.primary) }
    val hsl = remember(currentColor) { colorToHsl(currentColor) }
    var hexInput by remember(hexColor) { mutableStateOf(hexColor) }

    Column(
        verticalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(scheme.surfaceContainerHigh.copy(alpha = 0.7f))
            .padding(12.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(CircleShape)
                    .background(currentColor)
                    .border(2.dp, scheme.outlineVariant, CircleShape)
            )
            OutlinedTextField(
                value = hexInput,
                onValueChange = { raw ->
                    hexInput = raw
                    val clean = raw.trim()
                    if (Regex("^#?[0-9a-fA-F]{6}$").matches(clean)) {
                        val normalized = if (clean.startsWith("#")) clean.lowercase(Locale.US) else "#${clean.lowercase(Locale.US)}"
                        onHexChange(normalized)
                    }
                },
                enabled = enabled,
                singleLine = true,
                label = { Text("HEX", fontSize = 11.sp) },
                modifier = Modifier.weight(1f)
            )
        }
        LabeledSpringSliderRow(
            title = "Hue",
            valueLabel = "${hsl.h.roundToInt()}°",
            value = hsl.h,
            valueRange = 0f..360f,
            enabled = enabled,
            onValueChange = { newH ->
                onHexChange(colorToHex(hslToColor(newH, hsl.s.coerceAtLeast(10f), hsl.l.coerceIn(10f, 92f))))
            },
            onHaptic = onHaptic
        )
        LabeledSpringSliderRow(
            title = "Saturation",
            valueLabel = "${hsl.s.roundToInt()}%",
            value = hsl.s,
            valueRange = 0f..100f,
            enabled = enabled,
            onValueChange = { newS ->
                onHexChange(colorToHex(hslToColor(hsl.h, newS, hsl.l)))
            },
            onHaptic = onHaptic
        )
        LabeledSpringSliderRow(
            title = "Lightness",
            valueLabel = "${hsl.l.roundToInt()}%",
            value = hsl.l,
            valueRange = 8f..98f,
            enabled = enabled,
            onValueChange = { newL ->
                onHexChange(colorToHex(hslToColor(hsl.h, hsl.s, newL)))
            },
            onHaptic = onHaptic
        )
    }
}

@Composable
fun LanguagePickerField(
    selectedValue: String,
    emptyOptionLabel: String,
    emptyOptionValue: String = "",
    onSelect: (String) -> Unit,
    modifier: Modifier = Modifier,
    leadingLabel: String? = null
) {
    val scheme = MaterialTheme.colorScheme
    val extra = LocalSubLyterColors.current
    var showDialog by remember { mutableStateOf(false) }

    val displayText = if (selectedValue.isBlank() || selectedValue == emptyOptionValue) {
        emptyOptionLabel
    } else selectedValue

    Surface(
        shape = RoundedCornerShape(16.dp),
        color = extra.cardSurfaceHigh,
        border = BorderStroke(1.dp, extra.subtleBorder),
        modifier = modifier
            .fillMaxWidth()
            .clickable { showDialog = true }
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp)
        ) {
            Icon(
                imageVector = AppIcons.Translate,
                contentDescription = null,
                tint = scheme.primary,
                modifier = Modifier.size(18.dp)
            )
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                if (!leadingLabel.isNullOrBlank()) {
                    Text(leadingLabel, color = scheme.onSurfaceVariant, fontSize = 11.sp)
                }
                Text(
                    text = displayText,
                    color = scheme.onSurface,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Medium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Icon(
                imageVector = AppIcons.ChevronDown,
                contentDescription = null,
                tint = scheme.onSurfaceVariant,
                modifier = Modifier.size(18.dp)
            )
        }
    }

    if (showDialog) {
        var query by remember { mutableStateOf("") }
        val filtered = remember(query) {
            val q = query.trim().lowercase(Locale.US)
            if (q.isEmpty()) AppCatalog.TRANSLATE_LANGUAGES
            else AppCatalog.TRANSLATE_LANGUAGES.filter { it.lowercase(Locale.US).contains(q) }
        }
        Dialog(onDismissRequest = { showDialog = false }) {
            Surface(
                shape = RoundedCornerShape(24.dp),
                color = scheme.surfaceContainerHigh,
                modifier = Modifier.fillMaxWidth().heightIn(max = 520.dp)
            ) {
                Column(modifier = Modifier.padding(16.dp)) {
                    OutlinedTextField(
                        value = query,
                        onValueChange = { query = it },
                        singleLine = true,
                        leadingIcon = { Icon(AppIcons.Search, contentDescription = null, modifier = Modifier.size(18.dp)) },
                        placeholder = { Text("Search language...") },
                        modifier = Modifier.fillMaxWidth()
                    )
                    Spacer(Modifier.height(10.dp))
                    LazyColumn(modifier = Modifier.weight(1f, fill = false)) {
                        if (query.isBlank()) {
                            item {
                                val sel = selectedValue == emptyOptionValue || selectedValue.isBlank()
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(12.dp))
                                        .background(if (sel) scheme.primaryContainer else Color.Transparent)
                                        .clickable {
                                            onSelect(emptyOptionValue)
                                            showDialog = false
                                        }
                                        .padding(horizontal = 12.dp, vertical = 12.dp)
                                ) {
                                    Text(
                                        text = emptyOptionLabel,
                                        color = if (sel) scheme.onPrimaryContainer else scheme.onSurface,
                                        fontWeight = if (sel) FontWeight.SemiBold else FontWeight.Normal,
                                        modifier = Modifier.weight(1f)
                                    )
                                    if (sel) Icon(AppIcons.Check, contentDescription = null, tint = scheme.primary, modifier = Modifier.size(18.dp))
                                }
                            }
                        }
                        items(filtered) { lang ->
                            val sel = selectedValue == lang
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(if (sel) scheme.primaryContainer else Color.Transparent)
                                    .clickable {
                                        onSelect(lang)
                                        showDialog = false
                                    }
                                    .padding(horizontal = 12.dp, vertical = 11.dp)
                            ) {
                                Text(
                                    text = lang,
                                    color = if (sel) scheme.onPrimaryContainer else scheme.onSurface,
                                    fontWeight = if (sel) FontWeight.SemiBold else FontWeight.Normal,
                                    modifier = Modifier.weight(1f)
                                )
                                if (sel) Icon(AppIcons.Check, contentDescription = null, tint = scheme.primary, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}

// ---------------- Bottom Sheets ----------------

@kotlin.OptIn(ExperimentalMaterial3Api::class)
@Composable
fun MediaSourceSheet(
    controller: SubLyterController,
    onOpenInstagramLogin: () -> Unit
) {
    val scheme = MaterialTheme.colorScheme
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var linkExpanded by remember { mutableStateOf(controller.linkInputText.isNotBlank()) }

    ModalBottomSheet(
        onDismissRequest = { controller.showMediaSourceSheet = false },
        sheetState = sheetState,
        containerColor = scheme.surfaceContainerLow
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .imePadding()
                .padding(horizontal = 18.dp, vertical = 8.dp)
        ) {
            Text(
                text = controller.tr("source.sheetTitle"),
                color = scheme.onSurface,
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold
            )

            // Pick local file option
            Surface(
                shape = RoundedCornerShape(18.dp),
                color = scheme.surfaceContainerHigh,
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable {
                        controller.haptic("click")
                        controller.showMediaSourceSheet = false
                        controller.onRequestPickMediaFile?.invoke()
                    }
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(16.dp)
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .size(44.dp)
                            .clip(RoundedCornerShape(14.dp))
                            .background(scheme.primaryContainer)
                    ) {
                        Icon(AppIcons.Folder, contentDescription = null, tint = scheme.onPrimaryContainer)
                    }
                    Spacer(Modifier.width(14.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(controller.tr("source.pickFile"), color = scheme.onSurface, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Text(controller.tr("source.pickFileDesc"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
                    }
                    Icon(AppIcons.ChevronRight, contentDescription = null, tint = scheme.onSurfaceVariant)
                }
            }

            // Paste Link option
            Surface(
                shape = RoundedCornerShape(18.dp),
                color = scheme.surfaceContainerHigh,
                modifier = Modifier.fillMaxWidth()
            ) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                controller.haptic("click")
                                linkExpanded = !linkExpanded
                            }
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(44.dp)
                                .clip(RoundedCornerShape(14.dp))
                                .background(scheme.secondaryContainer)
                        ) {
                            Icon(AppIcons.LinkClean, contentDescription = null, tint = scheme.onSecondaryContainer)
                        }
                        Spacer(Modifier.width(14.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(controller.tr("source.pasteLink"), color = scheme.onSurface, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                            Text(controller.tr("source.linkHint"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
                        }
                        Icon(AppIcons.ChevronDown, contentDescription = null, tint = scheme.onSurfaceVariant)
                    }

                    AnimatedVisibility(visible = linkExpanded) {
                        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            OutlinedTextField(
                                value = controller.linkInputText,
                                onValueChange = { controller.linkInputText = it },
                                singleLine = true,
                                placeholder = { Text(controller.tr("source.urlPlaceholder"), fontSize = 13.sp) },
                                modifier = Modifier.fillMaxWidth()
                            )
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                                OutlinedButton(
                                    onClick = { controller.pasteUrlFromClipboard() },
                                    modifier = Modifier.weight(1f)
                                ) {
                                    Text(controller.tr("source.pasteBtn"))
                                }
                                Button(
                                    onClick = { controller.resolveAndOpenLink(controller.linkInputText) },
                                    enabled = !controller.linkResolving && controller.linkInputText.isNotBlank(),
                                    modifier = Modifier.weight(1f)
                                ) {
                                    if (controller.linkResolving) {
                                        CircularProgressIndicator(
                                            strokeWidth = 2.dp,
                                            color = scheme.onPrimary,
                                            modifier = Modifier.size(16.dp)
                                        )
                                    } else {
                                        Text(controller.tr("source.openBtn"))
                                    }
                                }
                            }
                            if (controller.linkStatusMsg.isNotBlank()) {
                                Text(
                                    text = controller.linkStatusMsg,
                                    color = if (controller.linkResolving) scheme.primary else scheme.error,
                                    fontSize = 12.sp
                                )
                            }
                            if (controller.linkNeedsIgLogin) {
                                OutlinedButton(
                                    onClick = { onOpenInstagramLogin() },
                                    modifier = Modifier.fillMaxWidth()
                                ) {
                                    Text(controller.tr("source.instagramLoginBtn"))
                                }
                            }
                        }
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
        }
    }
}

@kotlin.OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ModelPickerSheet(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    ModalBottomSheet(
        onDismissRequest = { controller.showModelPickerSheet = false },
        sheetState = sheetState,
        containerColor = scheme.surfaceContainerLow
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = 18.dp, vertical = 8.dp)
        ) {
            Text(
                text = controller.tr("model.sheet.title"),
                color = scheme.onSurface,
                fontSize = 18.sp,
                fontWeight = FontWeight.Bold
            )

            AppCatalog.SPEECH_MODELS.forEach { spec ->
                val selected = controller.settings.speechModel == spec.id
                Surface(
                    shape = RoundedCornerShape(18.dp),
                    color = if (selected) scheme.primaryContainer.copy(alpha = 0.65f) else scheme.surfaceContainerHigh,
                    border = if (selected) BorderStroke(1.5.dp, scheme.primary) else null,
                    modifier = Modifier
                        .fillMaxWidth()
                        .clickable { controller.selectSpeechModel(spec.id) }
                ) {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = controller.tr(spec.titleKey),
                                color = scheme.onSurface,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 15.sp,
                                modifier = Modifier.weight(1f)
                            )
                            Text(
                                text = controller.tr(spec.badgeKey),
                                color = if (selected) scheme.onPrimary else scheme.primary,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(if (selected) scheme.primary else scheme.primary.copy(alpha = 0.14f))
                                    .padding(horizontal = 8.dp, vertical = 3.dp)
                            )
                        }
                        Text(
                            text = controller.tr(spec.descKey),
                            color = scheme.onSurfaceVariant,
                            fontSize = 12.sp,
                            lineHeight = 16.sp
                        )
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
        }
    }
}

@kotlin.OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PlayerSubMenuSheet(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val settings = controller.settings

    ModalBottomSheet(
        onDismissRequest = { controller.showPlayerSubMenu = false },
        sheetState = sheetState,
        containerColor = scheme.surfaceContainerLow
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 18.dp, vertical = 8.dp)
        ) {
            Text(controller.tr("subMenu.title"), color = scheme.onSurface, fontSize = 18.sp, fontWeight = FontWeight.Bold)

            SegmentedOptionRow(
                options = listOf(
                    "single" to controller.tr("subMenu.singleTitle"),
                    "dual" to controller.tr("subMenu.dualTitle")
                ),
                selectedKey = if (settings.dualSubEnabled) "dual" else "single",
                onSelect = { controller.setDualSubEnabled(it == "dual") }
            )

            AnimatedVisibility(visible = settings.dualSubEnabled) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    LanguagePickerField(
                        selectedValue = settings.dualSubLang,
                        emptyOptionLabel = controller.tr("subMenu.origSpeech"),
                        emptyOptionValue = "original",
                        leadingLabel = controller.tr("subMenu.dualLang"),
                        onSelect = { controller.setDualSubLang(it) }
                    )
                    if (controller.isTranslatingDual) {
                        Text(controller.tr("subMenu.translating"), color = scheme.primary, fontSize = 12.sp)
                    }
                }
            }

            Surface(
                shape = RoundedCornerShape(16.dp),
                color = scheme.surfaceContainerHigh,
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable {
                        controller.haptic("click")
                        controller.showPlayerSubMenu = false
                        controller.showPlayerStyleSheet = true
                    }
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier.padding(14.dp)
                ) {
                    Icon(AppIcons.Palette, contentDescription = null, tint = scheme.primary)
                    Spacer(Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(controller.tr("playerStyle.title"), color = scheme.onSurface, fontWeight = FontWeight.SemiBold)
                        Text(controller.tr("subMenu.styleDesc"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
                    }
                    Icon(AppIcons.ChevronRight, contentDescription = null, tint = scheme.onSurfaceVariant)
                }
            }
            Spacer(Modifier.height(14.dp))
        }
    }
}

@kotlin.OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun PlayerSettingsSheet(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    val style = controller.style
    val settings = controller.settings

    ModalBottomSheet(
        onDismissRequest = { controller.showPlayerSettingsSheet = false },
        sheetState = sheetState,
        containerColor = scheme.surfaceContainerLow
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = 18.dp, vertical = 8.dp)
        ) {
            Text(controller.tr("player.menuTitle"), color = scheme.onSurface, fontSize = 18.sp, fontWeight = FontWeight.Bold)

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
            LabeledSpringSliderRow(
                title = "Speed",
                valueLabel = String.format(Locale.US, "%.2fx", settings.playbackSpeed),
                value = settings.playbackSpeed,
                valueRange = 0.5f..2.0f,
                onValueChange = { v ->
                    val stepped = (v * 20f).roundToInt() / 20f
                    controller.updateSettings { it.copy(playbackSpeed = stepped) }
                },
                onHaptic = { controller.haptic(it) }
            )
            LabeledSpringSliderRow(
                title = controller.tr("player.boost"),
                valueLabel = "${settings.boostPercent}%",
                value = settings.boostPercent.toFloat(),
                valueRange = 100f..300f,
                onValueChange = { v -> controller.updateSettings { it.copy(boostPercent = v.roundToInt()) } },
                onHaptic = { controller.haptic(it) }
            )
            LabeledSpringSliderRow(
                title = controller.tr("player.offset"),
                valueLabel = "${style.offsetMs} ms",
                value = style.offsetMs.toFloat(),
                valueRange = -1000f..1000f,
                onValueChange = { v -> controller.updateStyle { it.copy(offsetMs = (v / 25f).roundToInt() * 25) } },
                onHaptic = { controller.haptic(it) }
            )
            LabeledSpringSliderRow(
                title = controller.tr("player.hold"),
                valueLabel = "${style.holdMs} ms",
                value = style.holdMs.toFloat(),
                valueRange = 0f..1000f,
                onValueChange = { v -> controller.updateStyle { it.copy(holdMs = (v / 25f).roundToInt() * 25) } },
                onHaptic = { controller.haptic(it) }
            )

            Text(controller.tr("player.wordMode"), color = scheme.onSurfaceVariant, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
            SegmentedOptionRow(
                options = listOf(
                    "hidden" to controller.tr("player.wordMode.hidden"),
                    "karaoke" to controller.tr("player.wordMode.karaoke"),
                    "full" to controller.tr("player.wordMode.full")
                ),
                selectedKey = style.wordMode,
                onSelect = { m ->
                    controller.haptic("segment")
                    controller.updateStyle { it.copy(wordMode = m) }
                }
            )

            SegmentedOptionRow(
                options = listOf("contain" to "Fit", "cover" to "Zoom", "fill" to "Fill"),
                selectedKey = settings.fitMode,
                onSelect = { f ->
                    controller.haptic("segment")
                    controller.updateSettings { it.copy(fitMode = f) }
                }
            )

            if (controller.audioTracks.size > 1) {
                Text(controller.tr("player.audioTrack"), color = scheme.onSurfaceVariant, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    controller.audioTracks.forEach { track ->
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = if (track.selected) scheme.primary else scheme.surfaceContainerHigh,
                            modifier = Modifier.clickable { controller.selectAudioTrack(track.index) }
                        ) {
                            Text(
                                text = track.title,
                                color = if (track.selected) scheme.onPrimary else scheme.onSurface,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp)
                            )
                        }
                    }
                }
            }

            HorizontalDivider(color = scheme.outlineVariant.copy(alpha = 0.5f))

            LabeledSpringSwitchRow(
                title = controller.tr("player.background"),
                checked = style.bgEnabled,
                onCheckedChange = { b -> controller.updateStyle { it.copy(bgEnabled = b) } },
                onHaptic = { controller.haptic(it) }
            )
            LabeledSpringSwitchRow(
                title = controller.tr("player.dualSubs"),
                checked = settings.dualSubEnabled,
                onCheckedChange = { controller.setDualSubEnabled(it) },
                onHaptic = { controller.haptic(it) }
            )
            Spacer(Modifier.height(14.dp))
        }
    }
}

@kotlin.OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun PlayerStyleQuickSheet(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var tab by remember { mutableIntStateOf(0) }
    val style = controller.style

    ModalBottomSheet(
        onDismissRequest = { controller.showPlayerStyleSheet = false },
        sheetState = sheetState,
        containerColor = scheme.surfaceContainerLow
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .navigationBarsPadding()
                .padding(horizontal = 18.dp, vertical = 8.dp)
        ) {
            Text(controller.tr("playerStyle.title"), color = scheme.onSurface, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            SegmentedOptionRow(
                options = listOf(
                    "0" to controller.tr("playerStyle.tabLook"),
                    "1" to controller.tr("playerStyle.tabLayout"),
                    "2" to controller.tr("playerStyle.tabDual")
                ),
                selectedKey = tab.toString(),
                onSelect = {
                    controller.haptic("segment")
                    tab = it.toIntOrNull() ?: 0
                }
            )

            when (tab) {
                0 -> {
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
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                                )
                            }
                        }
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
                    LabeledSpringSwitchRow(
                        title = controller.tr("player.background"),
                        checked = style.bgEnabled,
                        onCheckedChange = { b -> controller.updateStyle { it.copy(bgEnabled = b) } },
                        onHaptic = { controller.haptic(it) }
                    )
                    LabeledSpringSliderRow(
                        title = controller.tr("style.bgOpacity"),
                        valueLabel = "${style.bgOpacity}%",
                        value = style.bgOpacity.toFloat(),
                        valueRange = 10f..100f,
                        onValueChange = { v -> controller.updateStyle { it.copy(bgOpacity = v.roundToInt()) } },
                        onHaptic = { controller.haptic(it) }
                    )
                }
                1 -> {
                    LabeledSpringSliderRow(
                        title = controller.tr("player.size"),
                        valueLabel = "${style.sizeSp} sp",
                        value = style.sizeSp.toFloat(),
                        valueRange = 12f..34f,
                        onValueChange = { v -> controller.updateStyle { it.copy(sizeSp = v.roundToInt()) } },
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
                    SegmentedOptionRow(
                        options = listOf(
                            "bottom" to controller.tr("style.posBottom"),
                            "middle" to controller.tr("style.posMiddle"),
                            "top" to controller.tr("style.posTop")
                        ),
                        selectedKey = style.verticalPos,
                        onSelect = { p -> controller.haptic("segment"); controller.updateStyle { it.copy(verticalPos = p) } }
                    )
                    SegmentedOptionRow(
                        options = listOf(
                            "left" to controller.tr("style.alignLeft"),
                            "center" to controller.tr("style.alignCenter"),
                            "right" to controller.tr("style.alignRight")
                        ),
                        selectedKey = style.align,
                        onSelect = { a -> controller.haptic("segment"); controller.updateStyle { it.copy(align = a) } }
                    )
                }
                else -> {
                    SegmentedOptionRow(
                        options = listOf(
                            "hidden" to controller.tr("player.wordMode.hidden"),
                            "karaoke" to controller.tr("player.wordMode.karaoke"),
                            "full" to controller.tr("player.wordMode.full")
                        ),
                        selectedKey = style.wordMode,
                        onSelect = { m -> controller.haptic("segment"); controller.updateStyle { it.copy(wordMode = m) } }
                    )
                    LabeledSpringSwitchRow(
                        title = controller.tr("style.speakers"),
                        subtitle = controller.tr("style.speakersDesc"),
                        checked = style.speakerSep,
                        onCheckedChange = { s -> controller.updateStyle { it.copy(speakerSep = s) } },
                        onHaptic = { controller.haptic(it) }
                    )
                    LabeledSpringSwitchRow(
                        title = controller.tr("player.dualSubs"),
                        checked = controller.settings.dualSubEnabled,
                        onCheckedChange = { controller.setDualSubEnabled(it) },
                        onHaptic = { controller.haptic(it) }
                    )
                }
            }
            Spacer(Modifier.height(14.dp))
        }
    }
}

@kotlin.OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WordLookupSheet(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    ModalBottomSheet(
        onDismissRequest = { controller.closeWordLookup(resumeVideo = true) },
        sheetState = sheetState,
        containerColor = scheme.surfaceContainerLow
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(12.dp),
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 10.dp)
        ) {
            if (controller.wordLookupLoading) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    CircularProgressIndicator(strokeWidth = 2.5.dp, modifier = Modifier.size(22.dp))
                    Text(controller.tr("lookup.analyzing"), color = scheme.onSurface, fontSize = 15.sp)
                }
            } else if (controller.wordLookupError.isNotBlank()) {
                Text(controller.wordLookupError, color = scheme.error, fontSize = 14.sp)
            } else {
                val res = controller.wordLookupResult
                if (res != null) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(res.word, color = scheme.onSurface, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                        if (res.partOfSpeech.isNotBlank()) {
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = res.partOfSpeech,
                                color = scheme.primary,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .background(scheme.primaryContainer)
                                    .padding(horizontal = 8.dp, vertical = 2.dp)
                            )
                        }
                    }
                    if (res.translation.isNotBlank()) {
                        Text(res.translation, color = scheme.primary, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
                    }
                    if (res.meaning.isNotBlank()) {
                        Text(res.meaning, color = scheme.onSurface, fontSize = 14.sp)
                    }
                    if (res.nuance.isNotBlank()) {
                        Text(controller.tr("lookup.nuance", mapOf("text" to res.nuance)), color = scheme.onSurfaceVariant, fontSize = 13.sp)
                    }
                    if (res.example.isNotBlank()) {
                        Text(controller.tr("lookup.example", mapOf("text" to res.example)), color = scheme.onSurfaceVariant, fontSize = 13.sp)
                    }
                    if (controller.wordLookupContext.isNotBlank()) {
                        Text(
                            text = controller.tr("lookup.scene", mapOf("ctx" to controller.wordLookupContext)),
                            color = scheme.onSurfaceVariant,
                            fontSize = 12.sp
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                        Button(
                            onClick = { controller.saveWordLookupFlashcard() },
                            enabled = !controller.wordLookupSaved,
                            modifier = Modifier.weight(1f)
                        ) {
                            Text(if (controller.wordLookupSaved) controller.tr("lookup.savedCard") else controller.tr("lookup.saveCard"))
                        }
                        OutlinedButton(
                            onClick = { controller.closeWordLookup(resumeVideo = true) },
                            modifier = Modifier.weight(1f)
                        ) {
                            Text(controller.tr("lookup.resume"))
                        }
                    }
                }
            }
            Spacer(Modifier.height(14.dp))
        }
    }
}

// ---------------- Dialogs (Welcome, Review) ----------------

@Composable
fun WelcomeDialog(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    AlertDialog(
        onDismissRequest = { controller.dismissWelcome(false) },
        containerColor = scheme.surfaceContainerHigh,
        title = {
            Column {
                Text(controller.tr("welcome.title"), fontWeight = FontWeight.Bold, fontSize = 20.sp)
                Text(controller.tr("welcome.sub"), color = scheme.onSurfaceVariant, fontSize = 13.sp, lineHeight = 18.sp)
            }
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.verticalScroll(rememberScrollState())) {
                listOf(
                    "welcome.step1.title" to "welcome.step1.desc",
                    "welcome.step2.title" to "welcome.step2.desc",
                    "welcome.step3.title" to "welcome.step3.desc",
                    "welcome.step4.title" to "welcome.step4.desc"
                ).forEachIndexed { idx, (tk, dk) ->
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier
                                .size(24.dp)
                                .clip(CircleShape)
                                .background(scheme.primaryContainer)
                        ) {
                            Text("${idx + 1}", color = scheme.onPrimaryContainer, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(controller.tr(tk), color = scheme.onSurface, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                            Text(controller.tr(dk), color = scheme.onSurfaceVariant, fontSize = 12.sp, lineHeight = 16.sp)
                        }
                    }
                }
            }
        },
        dismissButton = {
            TextButton(onClick = { controller.dismissWelcome(openSettingsAfter = true) }) {
                Text(controller.tr("welcome.openSettingsBtn"))
            }
        },
        confirmButton = {
            Button(onClick = { controller.dismissWelcome(false) }) {
                Text(controller.tr("welcome.startBtn"))
            }
        }
    )
}

@Composable
fun ReviewDialog(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    var rating by remember { mutableIntStateOf(5) }
    var pros by remember { mutableStateOf("") }
    var cons by remember { mutableStateOf("") }
    var ideas by remember { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = { controller.showReviewDialog = false },
        containerColor = scheme.surfaceContainerHigh,
        title = { Text(controller.tr("review.title"), fontWeight = FontWeight.Bold) },
        text = {
            Column(
                verticalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.verticalScroll(rememberScrollState())
            ) {
                Text(controller.tr("review.subtitle"), color = scheme.onSurfaceVariant, fontSize = 12.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    (1..5).forEach { s ->
                        IconButton(onClick = { controller.haptic("segment"); rating = s }) {
                            Icon(
                                imageVector = if (s <= rating) AppIcons.Star else AppIcons.StarOutline,
                                contentDescription = "$s",
                                tint = if (s <= rating) scheme.primary else scheme.onSurfaceVariant
                            )
                        }
                    }
                }
                OutlinedTextField(
                    value = pros,
                    onValueChange = { pros = it },
                    label = { Text(controller.tr("review.prosLabel")) },
                    placeholder = { Text(controller.tr("review.prosPlaceholder")) },
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = cons,
                    onValueChange = { cons = it },
                    label = { Text(controller.tr("review.consLabel")) },
                    placeholder = { Text(controller.tr("review.consPlaceholder")) },
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = ideas,
                    onValueChange = { ideas = it },
                    label = { Text(controller.tr("review.ideasLabel")) },
                    placeholder = { Text(controller.tr("review.ideasPlaceholder")) },
                    modifier = Modifier.fillMaxWidth()
                )
            }
        },
        dismissButton = {
            TextButton(onClick = { controller.showReviewDialog = false }) {
                Text(controller.tr("review.close"))
            }
        },
        confirmButton = {
            Button(onClick = { controller.submitReview(rating, pros, cons, ideas) }) {
                Text(controller.tr("review.sendBtn"))
            }
        }
    )
}

@Composable
fun ReviewPromptDialog(controller: SubLyterController) {
    val scheme = MaterialTheme.colorScheme
    AlertDialog(
        onDismissRequest = { controller.showReviewPromptDialog = false },
        containerColor = scheme.surfaceContainerHigh,
        title = { Text(controller.tr("review.title"), fontWeight = FontWeight.Bold) },
        text = { Text(controller.tr("review.promptDesc"), color = scheme.onSurfaceVariant) },
        dismissButton = {
            TextButton(onClick = { controller.showReviewPromptDialog = false }) {
                Text(controller.tr("review.laterBtn"))
            }
        },
        confirmButton = {
            Button(onClick = {
                controller.showReviewPromptDialog = false
                controller.showReviewDialog = true
            }) {
                Text(controller.tr("review.btnAria"))
            }
        }
    )
}
