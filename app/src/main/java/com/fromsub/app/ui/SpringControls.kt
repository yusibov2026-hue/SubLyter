package com.fromsub.app.ui

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Pure damped 1D spring integrator matching the user's spring physics specification:
 *   brake = 2 * soft * sqrt(force), integrated with 4 sub-steps per frame.
 */
class Spring1D(
    var x: Float,
    var force: Float = 800f,
    var soft: Float = 0.6f
) {
    var v: Float = 0f
    var target: Float = x

    val settled: Boolean
        get() = abs(target - x) < 0.0005f && abs(v) < 0.0005f

    fun step(dtSeconds: Float) {
        val clampedDt = min(dtSeconds.coerceAtLeast(0.0001f), 0.05f)
        val sub = clampedDt / 4f
        val brake = 2f * soft * sqrt(force)
        var cx = x
        var cv = v
        val t = target
        repeat(4) {
            val a = (t - cx) * force - cv * brake
            cv += a * sub
            cx += cv * sub
        }
        if (abs(t - cx) < 0.0005f && abs(cv) < 0.0005f) {
            x = t
            v = 0f
        } else {
            x = cx
            v = cv
        }
    }

    fun snap(value: Float) {
        x = value
        target = value
        v = 0f
    }
}

/**
 * Smooth rubber-band overscroll formula:
 *   rubber(d, max) = max * d / (|d| + max * 1.4)
 */
fun springRubber(d: Float, max: Float): Float {
    if (d == 0f || max <= 0f) return 0f
    return max * d / (abs(d) + max * 1.4f)
}

/**
 * Native Jetpack Compose Spring-Physics Android Material 3 Switch (.google spec):
 * - 52x32 dp track, 2 dp outline when off -> solid active accent when on
 * - Thumb diameter: off=16 dp, on=24 dp, pressed=28 dp (force=800, soft=0.6)
 * - Travel way = 20 dp + horizontal drag + rubber-band overscroll + tap toggle + native haptic
 */
@Composable
fun NativeSpringSwitch(
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    accentColor: Color = MaterialTheme.colorScheme.primary,
    onAccentColor: Color = MaterialTheme.colorScheme.onPrimary,
    onHaptic: (String) -> Unit = {},
    description: String = ""
) {
    val colorScheme = MaterialTheme.colorScheme
    val density = LocalDensity.current
    val currentChecked by rememberUpdatedState(checked)
    val currentOnChanged by rememberUpdatedState(onCheckedChange)
    val currentOnHaptic by rememberUpdatedState(onHaptic)

    val posSpring = remember { Spring1D(if (checked) 1f else 0f, force = 800f, soft = 0.6f) }
    val sizeSpring = remember { Spring1D(if (checked) 24f else 16f, force = 800f, soft = 0.6f) }
    val overSpring = remember { Spring1D(0f, force = 620f, soft = 0.65f) }

    var isPressed by remember { mutableStateOf(false) }
    var isDragging by remember { mutableStateOf(false) }
    var animWake by remember { mutableIntStateOf(0) }
    var frameTick by remember { mutableLongStateOf(0L) }

    LaunchedEffect(checked) {
        if (!isDragging) {
            posSpring.target = if (checked) 1f else 0f
            sizeSpring.target = if (isPressed) 28f else if (checked) 24f else 16f
            animWake++
        }
    }

    LaunchedEffect(animWake, isDragging, isPressed) {
        var lastNs = 0L
        while (true) {
            val active = isDragging || isPressed || !posSpring.settled || !sizeSpring.settled || !overSpring.settled
            if (!active) break
            withFrameNanos { now ->
                val dt = if (lastNs == 0L) 1f / 60f else (now - lastNs) / 1_000_000_000f
                lastNs = now
                if (!isDragging) {
                    posSpring.step(dt)
                    overSpring.step(dt)
                }
                sizeSpring.step(dt)
                frameTick = now
            }
        }
    }

    val wayPx = with(density) { 20.dp.toPx() }
    val maxOverDp = 5f
    val tapSlopPx = with(density) { 4.dp.toPx() }

    Canvas(
        modifier = modifier
            .size(width = 52.dp, height = 32.dp)
            .semantics {
                role = Role.Switch
                if (description.isNotEmpty()) contentDescription = description
                stateDescription = if (checked) "On" else "Off"
            }
            .pointerInput(enabled) {
                if (!enabled) return@pointerInput
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    down.consume()
                    isPressed = true
                    sizeSpring.target = 28f
                    animWake++

                    var totalDx = 0f
                    var dragActive = false
                    val startPos = if (currentChecked) 1f else 0f
                    var lastMidSide = currentChecked
                    var pointerUp = false

                    while (!pointerUp) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == down.id } ?: event.changes.firstOrNull()
                        if (change == null || !change.pressed) {
                            pointerUp = true
                            break
                        }
                        val delta = change.positionChange()
                        totalDx += delta.x
                        if (!dragActive && abs(totalDx) > tapSlopPx) {
                            dragActive = true
                            isDragging = true
                        }
                        if (dragActive) {
                            change.consume()
                            val rawPos = startPos + (totalDx / wayPx)
                            val clamped = rawPos.coerceIn(0f, 1f)
                            val overDp = when {
                                rawPos < 0f -> springRubber(rawPos * 20f, maxOverDp)
                                rawPos > 1f -> springRubber((rawPos - 1f) * 20f, maxOverDp)
                                else -> 0f
                            }
                            posSpring.snap(clamped)
                            overSpring.snap(overDp)
                            val nowSide = clamped > 0.5f
                            if (nowSide != lastMidSide) {
                                lastMidSide = nowSide
                                currentOnHaptic("segment")
                            }
                            frameTick = System.nanoTime()
                        }
                    }

                    isPressed = false
                    isDragging = false
                    overSpring.target = 0f

                    val finalOn = if (dragActive) {
                        posSpring.x > 0.5f
                    } else {
                        !currentChecked
                    }

                    posSpring.target = if (finalOn) 1f else 0f
                    sizeSpring.target = if (finalOn) 24f else 16f
                    if (!dragActive) {
                        posSpring.v += if (finalOn) 1.6f else -1.6f
                    }
                    animWake++

                    if (finalOn != currentChecked) {
                        if (!dragActive) currentOnHaptic("segment")
                        currentOnChanged(finalOn)
                    } else if (!dragActive) {
                        currentOnHaptic("tick")
                    }
                }
            }
    ) {
        // Read frameTick so Compose redraws on spring frames
        @Suppress("UNUSED_VARIABLE")
        val tick = frameTick

        val pos = posSpring.x.coerceIn(-0.25f, 1.25f)
        val colorT = pos.coerceIn(0f, 1f)
        val alphaFactor = if (enabled) 1f else 0.42f

        val offTrackColor = colorScheme.surfaceContainerHighest
        val offBorderColor = colorScheme.outline
        val trackFill = lerp(offTrackColor, accentColor, colorT).copy(alpha = alphaFactor)
        val borderColor = lerp(offBorderColor, accentColor, colorT).copy(alpha = alphaFactor)

        val h = size.height
        val w = size.width
        val corner = CornerRadius(h / 2f, h / 2f)

        // Track fill
        drawRoundRect(
            color = trackFill,
            topLeft = Offset.Zero,
            size = Size(w, h),
            cornerRadius = corner
        )

        // Track 2 dp outline (fades cleanly into solid accent when ON)
        val strokeW = 2.dp.toPx()
        if (colorT < 0.99f) {
            drawRoundRect(
                color = borderColor.copy(alpha = (1f - colorT) * alphaFactor),
                topLeft = Offset(strokeW / 2f, strokeW / 2f),
                size = Size(w - strokeW, h - strokeW),
                cornerRadius = CornerRadius((h - strokeW) / 2f, (h - strokeW) / 2f),
                style = Stroke(width = strokeW)
            )
        }

        // Thumb
        val thumbDiameterPx = sizeSpring.x.coerceIn(12f, 30f).dp.toPx()
        val thumbRadius = thumbDiameterPx / 2f
        val baseLeftCx = 16.dp.toPx()
        val travelPx = 20.dp.toPx()
        val overPx = overSpring.x.dp.toPx()
        val cx = (baseLeftCx + pos * travelPx + overPx).coerceIn(thumbRadius + 1.dp.toPx(), w - thumbRadius - 1.dp.toPx())
        val cy = h / 2f

        val thumbColor = lerp(offBorderColor, onAccentColor, colorT).copy(alpha = alphaFactor)
        drawCircle(
            color = thumbColor,
            radius = thumbRadius,
            center = Offset(cx, cy)
        )

        // Subtle crisp checkmark inside ON thumb
        if (colorT > 0.55f) {
            val checkAlpha = ((colorT - 0.55f) / 0.45f).coerceIn(0f, 1f) * alphaFactor
            val s = thumbRadius * 0.52f
            val checkPath = Path().apply {
                moveTo(cx - s * 0.72f, cy + s * 0.02f)
                lineTo(cx - s * 0.16f, cy + s * 0.58f)
                lineTo(cx + s * 0.78f, cy - s * 0.52f)
            }
            drawPath(
                path = checkPath,
                color = accentColor.copy(alpha = checkAlpha),
                style = Stroke(
                    width = 2.dp.toPx(),
                    cap = StrokeCap.Round,
                    join = StrokeJoin.Round
                )
            )
        }
    }
}

/**
 * Native Jetpack Compose Spring-Physics Android Material 3 Expressive Split-Track Slider (.google spec):
 * - 16 dp split track (10 dp in compact player bar) with 8 dp outer & 2 dp inner corners
 * - 8 dp gap around vertical pill handle (4 dp -> 2 dp under finger, 44 dp tall)
 * - Active left track + pill handle + stop dot colored with active accent color
 * - Spring zip on tap, smooth finger tracking, rubber-band edge drag, throttled native slider haptic
 */
@Composable
fun NativeSpringSlider(
    value: Float,
    onValueChange: (Float) -> Unit,
    valueRange: ClosedFloatingPointRange<Float> = 0f..1f,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    compact: Boolean = false,
    accentColor: Color = MaterialTheme.colorScheme.primary,
    inactiveTrackColor: Color = MaterialTheme.colorScheme.surfaceContainerHighest,
    onHaptic: (String) -> Unit = {},
    onValueChangeFinished: (() -> Unit)? = null
) {
    val span = (valueRange.endInclusive - valueRange.start).takeIf { it > 0f } ?: 1f
    val externalFrac = ((value - valueRange.start) / span).coerceIn(0f, 1f)

    val currentOnChange by rememberUpdatedState(onValueChange)
    val currentOnFinished by rememberUpdatedState(onValueChangeFinished)
    val currentOnHaptic by rememberUpdatedState(onHaptic)
    val currentRange by rememberUpdatedState(valueRange)

    val posSpring = remember { Spring1D(externalFrac, force = 620f, soft = 0.72f) }
    val handleWSpring = remember { Spring1D(4f, force = 820f, soft = 0.62f) }
    val overSpring = remember { Spring1D(0f, force = 560f, soft = 0.68f) }

    var isDragging by remember { mutableStateOf(false) }
    var animWake by remember { mutableIntStateOf(0) }
    var frameTick by remember { mutableLongStateOf(0L) }

    LaunchedEffect(externalFrac) {
        if (!isDragging) {
            if (abs(posSpring.target - externalFrac) > 0.0005f) {
                posSpring.target = externalFrac
                animWake++
            }
        }
    }

    LaunchedEffect(animWake, isDragging) {
        var lastNs = 0L
        while (true) {
            val active = isDragging || !posSpring.settled || !handleWSpring.settled || !overSpring.settled
            if (!active) break
            withFrameNanos { now ->
                val dt = if (lastNs == 0L) 1f / 60f else (now - lastNs) / 1_000_000_000f
                lastNs = now
                if (!isDragging) {
                    posSpring.step(dt)
                    overSpring.step(dt)
                }
                handleWSpring.step(dt)
                frameTick = now
            }
        }
    }

    val touchHeight = if (compact) 30.dp else 44.dp
    val trackHeight = if (compact) 10.dp else 16.dp
    val pillHeight = if (compact) 24.dp else 44.dp
    val outerCorner = if (compact) 5.dp else 8.dp
    val innerCorner = 2.dp
    val gapWidth = if (compact) 5.dp else 8.dp

    val leftPath = remember { Path() }
    val rightPath = remember { Path() }

    Canvas(
        modifier = modifier
            .fillMaxWidth()
            .height(touchHeight)
            .pointerInput(enabled) {
                if (!enabled) return@pointerInput
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false)
                    down.consume()

                    val widthPx = size.width.toFloat().coerceAtLeast(1f)
                    val padPx = 4.dp.toPx()
                    val usableW = (widthPx - padPx * 2f).coerceAtLeast(1f)

                    fun fracForX(px: Float): Float = (px - padPx) / usableW

                    isDragging = true
                    handleWSpring.target = 2f
                    animWake++

                    var lastHapticFrac = posSpring.x
                    var lastHapticMs = 0L
                    var hitEdgeSign = 0

                    val downRaw = fracForX(down.position.x)
                    val downClamped = downRaw.coerceIn(0f, 1f)
                    // Smooth spring zip if tapped far from thumb
                    val jumped = abs(downClamped - posSpring.x) > 0.06f
                    if (jumped) {
                        posSpring.target = downClamped
                    } else {
                        posSpring.snap(downClamped)
                    }
                    val initSpan = (currentRange.endInclusive - currentRange.start).takeIf { it > 0f } ?: 1f
                    currentOnChange(currentRange.start + downClamped * initSpan)
                    currentOnHaptic("slider")
                    lastHapticFrac = downClamped
                    lastHapticMs = System.currentTimeMillis()

                    var pointerUp = false
                    var moved = false
                    while (!pointerUp) {
                        val event = awaitPointerEvent()
                        val change = event.changes.firstOrNull { it.id == down.id } ?: event.changes.firstOrNull()
                        if (change == null || !change.pressed) {
                            pointerUp = true
                            break
                        }
                        val delta = change.positionChange()
                        if (abs(delta.x) > 0.5f) {
                            moved = true
                            change.consume()
                        }
                        if (moved) {
                            val raw = fracForX(change.position.x)
                            val clamped = raw.coerceIn(0f, 1f)
                            posSpring.snap(clamped)

                            val overDp = when {
                                raw < 0f -> springRubber(raw * 40f, 8f)
                                raw > 1f -> springRubber((raw - 1f) * 40f, 8f)
                                else -> 0f
                            }
                            overSpring.snap(overDp)

                            val rSpan = (currentRange.endInclusive - currentRange.start).takeIf { it > 0f } ?: 1f
                            currentOnChange(currentRange.start + clamped * rSpan)

                            val nowMs = System.currentTimeMillis()
                            val edgeSign = if (clamped <= 0.001f) -1 else if (clamped >= 0.999f) 1 else 0
                            if (edgeSign != 0 && edgeSign != hitEdgeSign) {
                                hitEdgeSign = edgeSign
                                currentOnHaptic("tick")
                                lastHapticFrac = clamped
                                lastHapticMs = nowMs
                            } else if (edgeSign == 0) {
                                hitEdgeSign = 0
                                if (abs(clamped - lastHapticFrac) >= 0.025f && (nowMs - lastHapticMs) >= 28L) {
                                    currentOnHaptic("slider")
                                    lastHapticFrac = clamped
                                    lastHapticMs = nowMs
                                }
                            }
                            frameTick = System.nanoTime()
                        }
                    }

                    isDragging = false
                    handleWSpring.target = 4f
                    overSpring.target = 0f
                    animWake++
                    currentOnFinished?.invoke()
                }
            }
    ) {
        @Suppress("UNUSED_VARIABLE")
        val tick = frameTick

        val w = size.width
        val h = size.height
        val cy = h / 2f
        val padPx = 4.dp.toPx()
        val usableW = (w - padPx * 2f).coerceAtLeast(1f)
        val frac = posSpring.x.coerceIn(0f, 1f)
        val overPx = overSpring.x.dp.toPx()
        val alphaFactor = if (enabled) 1f else 0.42f

        val pillWPx = handleWSpring.x.coerceIn(1.8f, 5f).dp.toPx()
        val pillHPx = min(h, pillHeight.toPx())
        val trackHPx = trackHeight.toPx()
        val gapPx = gapWidth.toPx()
        val rOut = outerCorner.toPx()
        val rIn = innerCorner.toPx()

        val handleCx = (padPx + frac * usableW + overPx * 0.45f)
            .coerceIn(pillWPx / 2f, w - pillWPx / 2f)

        val trackTop = cy - trackHPx / 2f
        val trackBottom = cy + trackHPx / 2f

        // Left active track (accentColor)
        val leftStart = (0f + (if (overPx < 0f) overPx * 0.25f else 0f)).coerceAtLeast(0f)
        val leftEnd = handleCx - pillWPx / 2f - gapPx
        if (leftEnd - leftStart > 1.5f) {
            leftPath.reset()
            leftPath.addRoundRect(
                RoundRect(
                    left = leftStart,
                    top = trackTop,
                    right = leftEnd,
                    bottom = trackBottom,
                    topLeftCornerRadius = CornerRadius(rOut, rOut),
                    topRightCornerRadius = CornerRadius(rIn, rIn),
                    bottomRightCornerRadius = CornerRadius(rIn, rIn),
                    bottomLeftCornerRadius = CornerRadius(rOut, rOut)
                )
            )
            drawPath(leftPath, color = accentColor.copy(alpha = alphaFactor))
        }

        // Right inactive track
        val rightStart = handleCx + pillWPx / 2f + gapPx
        val rightEnd = (w + (if (overPx > 0f) overPx * 0.25f else 0f)).coerceAtMost(w)
        if (rightEnd - rightStart > 1.5f) {
            rightPath.reset()
            rightPath.addRoundRect(
                RoundRect(
                    left = rightStart,
                    top = trackTop,
                    right = rightEnd,
                    bottom = trackBottom,
                    topLeftCornerRadius = CornerRadius(rIn, rIn),
                    topRightCornerRadius = CornerRadius(rOut, rOut),
                    bottomRightCornerRadius = CornerRadius(rOut, rOut),
                    bottomLeftCornerRadius = CornerRadius(rIn, rIn)
                )
            )
            val tintedInactive = lerp(inactiveTrackColor, accentColor, 0.12f)
            drawPath(rightPath, color = tintedInactive.copy(alpha = alphaFactor))

            // M3 Expressive end stop dot
            val dotRadius = if (compact) 1.8.dp.toPx() else 2.2.dp.toPx()
            val dotCx = rightEnd - rOut
            if (dotCx - rightStart > dotRadius * 2.5f) {
                drawCircle(
                    color = accentColor.copy(alpha = 0.72f * alphaFactor),
                    radius = dotRadius,
                    center = Offset(dotCx, cy)
                )
            }
        }

        // Vertical pill handle (accentColor)
        drawRoundRect(
            color = accentColor.copy(alpha = alphaFactor),
            topLeft = Offset(handleCx - pillWPx / 2f, cy - pillHPx / 2f),
            size = Size(pillWPx, pillHPx),
            cornerRadius = CornerRadius(pillWPx / 2f, pillWPx / 2f)
        )
    }
}

/**
 * Native Compose Material 3 Expressive morphing `+` badge:
 * Smoothly morphs with damped spring physics between 4 clean, softly rounded shapes
 * (no spiky multi-pointed stars, no continuous spinning):
 *   0 = Rounded Square (квадрат)
 *   1 = Rounded Triangle (треугольник)
 *   2 = Rounded Rhombus (ромб)
 *   3 = Soft 4-point Gemini Star (звезда Gemini)
 */
@Composable
fun ExpressiveMorphPlusBadge(
    containerColor: Color,
    contentColor: Color,
    paused: Boolean = false,
    tapTrigger: Int = 0,
    modifier: Modifier = Modifier.size(62.dp)
) {
    val morphSpring = remember { Spring1D(0f, force = 150f, soft = 0.74f) }
    val scaleSpring = remember { Spring1D(1f, force = 420f, soft = 0.58f) }
    var shapeIndex by remember { mutableIntStateOf(0) }
    var frameTick by remember { mutableLongStateOf(0L) }

    LaunchedEffect(tapTrigger) {
        if (tapTrigger > 0) {
            shapeIndex++
            morphSpring.target = shapeIndex.toFloat()
            scaleSpring.v -= 2.8f
        }
    }

    LaunchedEffect(paused) {
        if (paused) return@LaunchedEffect
        var lastNs = 0L
        var elapsedSec = 0f
        while (true) {
            withFrameNanos { now ->
                val dt = if (lastNs == 0L) 1f / 60f else ((now - lastNs) / 1_000_000_000f).coerceIn(0.001f, 0.05f)
                lastNs = now
                elapsedSec += dt
                if (elapsedSec >= 2.8f) {
                    elapsedSec = 0f
                    shapeIndex++
                    morphSpring.target = shapeIndex.toFloat()
                }
                val active = !morphSpring.settled || !scaleSpring.settled
                if (active) {
                    morphSpring.step(dt)
                    scaleSpring.step(dt)
                    frameTick = now
                }
            }
        }
    }

    val morphPath = remember { Path() }

    Canvas(modifier = modifier) {
        @Suppress("UNUSED_VARIABLE")
        val tick = frameTick

        val cx = size.width / 2f
        val cy = size.height / 2f
        val baseR = (min(size.width, size.height) * 0.43f) * scaleSpring.x.coerceIn(0.84f, 1.16f)

        val m = morphSpring.x
        val idxA = ((kotlin.math.floor(m).toInt() % 4) + 4) % 4
        val idxB = (idxA + 1) % 4
        val frac = (m - kotlin.math.floor(m)).coerceIn(0f, 1f)

        fun superellipse(theta: Double, rot: Double, p: Double): Double {
            val a = theta - rot
            val c = abs(cos(a))
            val s = abs(sin(a))
            return (c.pow(p) + s.pow(p)).pow(-1.0 / p)
        }

        fun radiusFor(shape: Int, theta: Double): Float = when (shape) {
            0 -> { // Rounded Square (squircle)
                (baseR * superellipse(theta, 0.0, 4.0) * 0.86).toFloat()
            }
            1 -> { // Rounded Triangle (upright, soft corners)
                val a = theta - PI / 2.0
                val sector = 2.0 * PI / 3.0
                val shifted = ((a + sector / 2.0) % sector + sector) % sector - sector / 2.0
                val edgeCos = cos(shifted)
                val floorVal = 0.65
                val k = 0.16
                val softCos = 0.5 * (edgeCos + floorVal + sqrt((edgeCos - floorVal) * (edgeCos - floorVal) + k * k))
                (baseR * (0.50 / softCos) * 1.44).toFloat()
            }
            2 -> { // Rounded Rhombus / Diamond
                val r = superellipse(theta, PI / 4.0, 4.0) * 0.88
                val rx = r * cos(theta) * 0.92
                val ry = r * sin(theta) * 1.06
                (baseR * sqrt(rx * rx + ry * ry)).toFloat()
            }
            else -> { // Soft 4-point Gemini Star
                val c = cos(theta)
                val s = sin(theta)
                val eps = 0.095
                val ac = sqrt(c * c + eps * eps)
                val asVal = sqrt(s * s + eps * eps)
                val p = 0.55
                val r = (ac.pow(p) + asVal.pow(p)).pow(-1.0 / p)
                val tip = (sqrt(1.0 + eps * eps).pow(p) + eps.pow(p)).pow(-1.0 / p)
                (baseR * (r / tip) * 1.12).toFloat()
            }
        }

        val steps = 96
        val twoPi = 2.0 * PI
        morphPath.reset()
        for (i in 0 until steps) {
            val t = (i.toDouble() / steps) * twoPi
            val rA = radiusFor(idxA, t)
            val rB = radiusFor(idxB, t)
            val r = rA + (rB - rA) * frac
            val x = cx + r * cos(t).toFloat()
            val y = cy + r * sin(t).toFloat()
            if (i == 0) morphPath.moveTo(x, y) else morphPath.lineTo(x, y)
        }
        morphPath.close()

        drawPath(morphPath, color = containerColor)

        // Crisp stationary M3 '+' glyph centered inside the morphing shape
        val arm = min(size.width, size.height) * 0.165f
        val stroke = 2.6.dp.toPx()
        drawLine(
            color = contentColor,
            start = Offset(cx - arm, cy),
            end = Offset(cx + arm, cy),
            strokeWidth = stroke,
            cap = StrokeCap.Round
        )
        drawLine(
            color = contentColor,
            start = Offset(cx, cy - arm),
            end = Offset(cx, cy + arm),
            strokeWidth = stroke,
            cap = StrokeCap.Round
        )
    }
}

@Composable
fun rememberSpringScale(pressed: Boolean, pressedScale: Float = 0.96f): Float {
    val scale by animateFloatAsState(
        targetValue = if (pressed) pressedScale else 1f,
        animationSpec = spring(dampingRatio = 0.62f, stiffness = 620f),
        label = "springScale"
    )
    return scale
}
