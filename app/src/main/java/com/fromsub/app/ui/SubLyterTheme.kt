package com.fromsub.app.ui

import android.os.Build
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.fromsub.app.core.AppSettings
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.random.Random

data class SubLyterExtraColors(
    val isDark: Boolean,
    val activeAccent: Color,
    val cardSurface: Color,
    val cardSurfaceHigh: Color,
    val subtleBorder: Color,
    val success: Color,
    val warning: Color,
    val danger: Color
)

val LocalSubLyterColors = compositionLocalOf {
    SubLyterExtraColors(
        isDark = true,
        activeAccent = Color(0xFF1B8EF2),
        cardSurface = Color(0xFF1C202B),
        cardSurfaceHigh = Color(0xFF242938),
        subtleBorder = Color(0x26FFFFFF),
        success = Color(0xFF34D399),
        warning = Color(0xFFFBBF24),
        danger = Color(0xFFF87171)
    )
}

fun isDynamicColorSupported(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S

fun parseHexColor(hex: String, fallback: Color = Color(0xFF1B8EF2)): Color {
    return try {
        val clean = hex.trim().removePrefix("#")
        val parsed = when (clean.length) {
            6 -> 0xFF000000L or clean.toLong(16)
            8 -> clean.toLong(16)
            3 -> {
                val r = clean[0].toString().repeat(2)
                val g = clean[1].toString().repeat(2)
                val b = clean[2].toString().repeat(2)
                0xFF000000L or "$r$g$b".toLong(16)
            }
            else -> return fallback
        }
        Color(parsed.toInt())
    } catch (_: Exception) {
        fallback
    }
}

fun colorToHex(color: Color): String {
    val rgb = color.toArgb() and 0xFFFFFF
    return String.format("#%06x", rgb)
}

data class HslColor(val h: Float, val s: Float, val l: Float) // h: 0..360, s: 0..100, l: 0..100

fun colorToHsl(color: Color): HslColor {
    val r = color.red
    val g = color.green
    val b = color.blue
    val maxC = max(r, max(g, b))
    val minC = min(r, min(g, b))
    val l = (maxC + minC) / 2f
    if (maxC == minC) return HslColor(0f, 0f, l * 100f)
    val d = maxC - minC
    val s = if (l > 0.5f) d / (2f - maxC - minC) else d / (maxC + minC)
    val h = when (maxC) {
        r -> ((g - b) / d + (if (g < b) 6f else 0f)) * 60f
        g -> ((b - r) / d + 2f) * 60f
        else -> ((r - g) / d + 4f) * 60f
    }
    return HslColor(h.coerceIn(0f, 360f), (s * 100f).coerceIn(0f, 100f), (l * 100f).coerceIn(0f, 100f))
}

fun hslToColor(h: Float, s: Float, l: Float): Color {
    val hn = ((h % 360f) + 360f) % 360f
    val sn = (s / 100f).coerceIn(0f, 1f)
    val ln = (l / 100f).coerceIn(0f, 1f)
    val c = (1f - abs(2f * ln - 1f)) * sn
    val x = c * (1f - abs((hn / 60f) % 2f - 1f))
    val m = ln - c / 2f
    val (r1, g1, b1) = when {
        hn < 60f -> Triple(c, x, 0f)
        hn < 120f -> Triple(x, c, 0f)
        hn < 180f -> Triple(0f, c, x)
        hn < 240f -> Triple(0f, x, c)
        hn < 300f -> Triple(x, 0f, c)
        else -> Triple(c, 0f, x)
    }
    return Color(
        red = (r1 + m).coerceIn(0f, 1f),
        green = (g1 + m).coerceIn(0f, 1f),
        blue = (b1 + m).coerceIn(0f, 1f),
        alpha = 1f
    )
}

private fun blend(a: Color, b: Color, ratio: Float): Color {
    val t = ratio.coerceIn(0f, 1f)
    return Color(
        red = a.red + (b.red - a.red) * t,
        green = a.green + (b.green - a.green) * t,
        blue = a.blue + (b.blue - a.blue) * t,
        alpha = 1f
    )
}

fun resolveTitleFont(id: String): Pair<FontFamily, FontWeight> = when (id) {
    "serif" -> FontFamily.Serif to FontWeight.Bold
    "mono" -> FontFamily.Monospace to FontWeight.Bold
    "cursive" -> FontFamily.Cursive to FontWeight.Bold
    "condensed" -> FontFamily.SansSerif to FontWeight.Black
    "sans" -> FontFamily.SansSerif to FontWeight.Bold
    else -> FontFamily.SansSerif to FontWeight.ExtraBold
}

fun resolveSubtitleFont(id: String): Pair<FontFamily, FontWeight> = when (id) {
    "serif" -> FontFamily.Serif to FontWeight.SemiBold
    "mono" -> FontFamily.Monospace to FontWeight.Medium
    "bold" -> FontFamily.SansSerif to FontWeight.ExtraBold
    "outfit" -> FontFamily.SansSerif to FontWeight.SemiBold
    else -> FontFamily.SansSerif to FontWeight.SemiBold
}

private fun buildCustomColorScheme(
    isDark: Boolean,
    accentHex: String,
    bgTheme: String
): ColorScheme {
    val rawAccent = parseHexColor(accentHex, Color(0xFF1B8EF2))
    val hsl = colorToHsl(rawAccent)
    val isAchromatic = hsl.s < 8f

    if (isDark) {
        val bgBase = when (bgTheme) {
            "gray" -> Color(0xFF1E222B)
            "light-slate" -> Color(0xFF1B2330)
            "warm-gray" -> Color(0xFF1E1C1A)
            else -> Color(0xFF12151C)
        }
        val surfLow = blend(bgBase, Color.White, 0.04f)
        val surf = blend(bgBase, Color.White, 0.07f)
        val surfHigh = blend(bgBase, Color.White, 0.11f)
        val surfHighest = blend(bgBase, Color.White, 0.16f)

        val primary = if (isAchromatic) {
            if (hsl.l < 45f) Color(0xFFE5E7EB) else rawAccent
        } else {
            hslToColor(hsl.h, hsl.s.coerceIn(55f, 94f), hsl.l.coerceIn(58f, 76f))
        }
        val onPrimary = if (primary.luminance() > 0.42f) Color(0xFF0E131B) else Color(0xFFFFFFFF)
        val primaryContainer = blend(surfHigh, primary, 0.28f)
        val onPrimaryContainer = blend(Color.White, primary, 0.18f)
        val secondary = blend(primary, Color(0xFFCBD5E1), 0.35f)
        val secondaryContainer = blend(surfHigh, primary, 0.18f)
        val onSecondaryContainer = Color(0xFFE9EEF7)

        return darkColorScheme(
            primary = primary,
            onPrimary = onPrimary,
            primaryContainer = primaryContainer,
            onPrimaryContainer = onPrimaryContainer,
            secondary = secondary,
            onSecondary = Color(0xFF111827),
            secondaryContainer = secondaryContainer,
            onSecondaryContainer = onSecondaryContainer,
            tertiary = hslToColor((hsl.h + 45f) % 360f, hsl.s.coerceIn(30f, 75f), 72f),
            background = bgBase,
            onBackground = Color(0xFFECEFF6),
            surface = bgBase,
            onSurface = Color(0xFFECEFF6),
            surfaceVariant = surfHigh,
            onSurfaceVariant = Color(0xFFA7B1C2),
            surfaceContainerLowest = bgBase,
            surfaceContainerLow = surfLow,
            surfaceContainer = surf,
            surfaceContainerHigh = surfHigh,
            surfaceContainerHighest = surfHighest,
            outline = Color(0xFF7B8599),
            outlineVariant = Color(0xFF2F3646),
            error = Color(0xFFF87171),
            onError = Color(0xFF2B0B0B)
        )
    } else {
        val bgBase = when (bgTheme) {
            "gray" -> Color(0xFFF2F4F8)
            "light-slate" -> Color(0xFFEEF3FA)
            "warm-gray" -> Color(0xFFF7F4EF)
            else -> Color(0xFFF7F9FD)
        }
        val surfLow = Color(0xFFFFFFFF)
        val surf = blend(bgBase, Color.Black, 0.025f)
        val surfHigh = blend(bgBase, Color.Black, 0.055f)
        val surfHighest = blend(bgBase, Color.Black, 0.095f)

        val primary = if (isAchromatic) {
            Color(0xFF1F2937)
        } else {
            hslToColor(hsl.h, hsl.s.coerceIn(55f, 92f), hsl.l.coerceIn(36f, 52f))
        }
        val onPrimary = if (primary.luminance() > 0.55f) Color(0xFF111827) else Color.White
        val primaryContainer = blend(Color.White, primary, 0.16f)
        val onPrimaryContainer = blend(Color(0xFF0F172A), primary, 0.4f)
        val secondaryContainer = blend(bgBase, primary, 0.13f)

        return lightColorScheme(
            primary = primary,
            onPrimary = onPrimary,
            primaryContainer = primaryContainer,
            onPrimaryContainer = onPrimaryContainer,
            secondary = blend(primary, Color(0xFF475569), 0.4f),
            onSecondary = Color.White,
            secondaryContainer = secondaryContainer,
            onSecondaryContainer = Color(0xFF111827),
            tertiary = hslToColor((hsl.h + 45f) % 360f, hsl.s.coerceIn(35f, 70f), 42f),
            background = bgBase,
            onBackground = Color(0xFF111827),
            surface = bgBase,
            onSurface = Color(0xFF111827),
            surfaceVariant = surfHigh,
            onSurfaceVariant = Color(0xFF526075),
            surfaceContainerLowest = Color.White,
            surfaceContainerLow = surfLow,
            surfaceContainer = surf,
            surfaceContainerHigh = surfHigh,
            surfaceContainerHighest = surfHighest,
            outline = Color(0xFF64748B),
            outlineVariant = Color(0xFFD5DCE8),
            error = Color(0xFFDC2626),
            onError = Color.White
        )
    }
}

@Composable
fun SubLyterTheme(
    settings: AppSettings,
    onSurfaceColorChanged: (Int) -> Unit = {},
    content: @Composable () -> Unit
) {
    val context = LocalContext.current
    val systemDark = isSystemInDarkTheme()
    val isDark = when (settings.themeMode) {
        "dark" -> true
        "light" -> false
        else -> systemDark
    }

    val colorScheme = remember(isDark, settings.dynamicColors, settings.accentHex, settings.bgTheme, context) {
        if (settings.dynamicColors && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (isDark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context)
        } else {
            buildCustomColorScheme(isDark, settings.accentHex, settings.bgTheme)
        }
    }

    LaunchedEffect(colorScheme.background) {
        onSurfaceColorChanged(colorScheme.background.toArgb())
    }

    val extra = remember(colorScheme, isDark) {
        SubLyterExtraColors(
            isDark = isDark,
            activeAccent = colorScheme.primary,
            cardSurface = colorScheme.surfaceContainerLow,
            cardSurfaceHigh = colorScheme.surfaceContainerHigh,
            subtleBorder = if (isDark) Color(0x22FFFFFF) else Color(0x18000000),
            success = if (isDark) Color(0xFF34D399) else Color(0xFF059669),
            warning = if (isDark) Color(0xFFFBBF24) else Color(0xFFD97706),
            danger = colorScheme.error
        )
    }

    CompositionLocalProvider(LocalSubLyterColors provides extra) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = Typography(),
            content = content
        )
    }
}

private data class Snowflake(
    var x: Float,
    var y: Float,
    val radiusDp: Float,
    val speedY: Float,
    val swayAmp: Float,
    val swayFreq: Float,
    val phase: Float,
    val alpha: Float
)

/**
 * Pure GPU Jetpack Compose Canvas Snowfall wallpaper (the only wallpaper kept per user preference).
 */
@Composable
fun SnowfallCanvas(
    enabled: Boolean,
    color: Color,
    opacityPercent: Int,
    paused: Boolean,
    modifier: Modifier = Modifier
) {
    if (!enabled || opacityPercent <= 0) return

    val flakes = remember {
        val rnd = Random(42)
        List(76) { i ->
            val depth = (i % 3) / 2f // 0f far, 0.5f mid, 1f near
            Snowflake(
                x = rnd.nextFloat(),
                y = rnd.nextFloat(),
                radiusDp = 1.4f + depth * 2.4f + rnd.nextFloat() * 0.9f,
                speedY = 0.028f + depth * 0.048f + rnd.nextFloat() * 0.015f,
                swayAmp = 0.008f + depth * 0.014f,
                swayFreq = 0.5f + rnd.nextFloat() * 0.9f,
                phase = rnd.nextFloat() * (2f * PI.toFloat()),
                alpha = 0.25f + depth * 0.45f + rnd.nextFloat() * 0.2f
            )
        }
    }

    var tick by remember { mutableLongStateOf(0L) }
    var elapsed by remember { mutableLongStateOf(0L) }

    LaunchedEffect(paused) {
        if (paused) return@LaunchedEffect
        var lastNs = 0L
        while (true) {
            withFrameNanos { now ->
                val dt = if (lastNs == 0L) 1f / 60f else ((now - lastNs) / 1_000_000_000f).coerceIn(0.001f, 0.05f)
                lastNs = now
                elapsed += (dt * 1000f).roundToInt()
                val tSec = elapsed / 1000f
                for (f in flakes) {
                    f.y += f.speedY * dt
                    f.x += sin(tSec * f.swayFreq + f.phase) * f.swayAmp * dt
                    if (f.y > 1.04f) {
                        f.y = -0.04f
                        f.x = (f.x + 0.37f) % 1f
                    }
                    if (f.x < -0.03f) f.x = 1.03f
                    if (f.x > 1.03f) f.x = -0.03f
                }
                tick = now
            }
        }
    }

    val globalAlpha = (opacityPercent / 100f).coerceIn(0f, 1f)

    Canvas(modifier = modifier) {
        @Suppress("UNUSED_VARIABLE")
        val frame = tick
        val w = size.width
        val h = size.height
        if (w <= 1f || h <= 1f) return@Canvas

        for (f in flakes) {
            val r = f.radiusDp.dp.toPx()
            val a = (f.alpha * globalAlpha).coerceIn(0f, 0.95f)
            val center = Offset(f.x * w, f.y * h)
            drawCircle(
                color = color.copy(alpha = a * 0.32f),
                radius = r * 1.9f,
                center = center
            )
            drawCircle(
                color = color.copy(alpha = a),
                radius = r,
                center = center
            )
        }
    }
}
