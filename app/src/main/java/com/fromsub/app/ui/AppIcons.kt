package com.fromsub.app.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathBuilder
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.unit.dp

object AppIcons {
    private fun icon(
        name: String,
        stroke: Boolean = false,
        strokeWidth: Float = 2f,
        block: PathBuilder.() -> Unit
    ): ImageVector {
        return ImageVector.Builder(
            name = name,
            defaultWidth = 24.dp,
            defaultHeight = 24.dp,
            viewportWidth = 24f,
            viewportHeight = 24f
        ).apply {
            if (stroke) {
                path(
                    stroke = SolidColor(Color.Black),
                    strokeLineWidth = strokeWidth,
                    strokeLineCap = StrokeCap.Round,
                    strokeLineJoin = StrokeJoin.Round,
                    pathBuilder = block
                )
            } else {
                path(
                    fill = SolidColor(Color.Black),
                    pathFillType = PathFillType.NonZero,
                    pathBuilder = block
                )
            }
        }.build()
    }

    val Add: ImageVector by lazy {
        icon("Add", stroke = true, strokeWidth = 2.4f) {
            moveTo(12f, 5f); lineTo(12f, 19f)
            moveTo(5f, 12f); lineTo(19f, 12f)
        }
    }

    val Close: ImageVector by lazy {
        icon("Close", stroke = true, strokeWidth = 2.2f) {
            moveTo(6f, 6f); lineTo(18f, 18f)
            moveTo(18f, 6f); lineTo(6f, 18f)
        }
    }

    val Check: ImageVector by lazy {
        icon("Check", stroke = true, strokeWidth = 2.4f) {
            moveTo(5f, 12.5f); lineTo(9.5f, 17f); lineTo(19f, 7.5f)
        }
    }

    val Back: ImageVector by lazy {
        icon("Back", stroke = true, strokeWidth = 2.2f) {
            moveTo(19f, 12f); lineTo(5f, 12f)
            moveTo(11f, 6f); lineTo(5f, 12f); lineTo(11f, 18f)
        }
    }

    val ChevronDown: ImageVector by lazy {
        icon("ChevronDown", stroke = true, strokeWidth = 2.2f) {
            moveTo(6f, 9f); lineTo(12f, 15f); lineTo(18f, 9f)
        }
    }

    val ChevronRight: ImageVector by lazy {
        icon("ChevronRight", stroke = true, strokeWidth = 2.2f) {
            moveTo(9f, 6f); lineTo(15f, 12f); lineTo(9f, 18f)
        }
    }

    val Settings: ImageVector by lazy {
        icon("Settings", stroke = true, strokeWidth = 1.9f) {
            // Outer gear ring approximation + inner circle
            moveTo(12f, 8.5f)
            arcTo(3.5f, 3.5f, 0f, true, true, 11.99f, 8.5f)
            close()
            moveTo(19.4f, 15f)
            lineTo(20.9f, 16.2f); lineTo(19.1f, 19.3f); lineTo(17.3f, 18.6f)
            lineTo(15.4f, 19.7f); lineTo(15.1f, 21.6f); lineTo(11.5f, 21.6f) // fallback crisp gear
        }
    }

    val Gear: ImageVector by lazy {
        icon("Gear") {
            moveTo(19.14f, 12.94f)
            curveTo(19.18f, 12.64f, 19.2f, 12.33f, 19.2f, 12f)
            curveTo(19.2f, 11.68f, 19.18f, 11.36f, 19.13f, 11.06f)
            lineTo(21.16f, 9.48f)
            curveTo(21.34f, 9.34f, 21.39f, 9.07f, 21.28f, 8.87f)
            lineTo(19.36f, 5.55f)
            curveTo(19.24f, 5.33f, 18.99f, 5.26f, 18.77f, 5.33f)
            lineTo(16.38f, 6.29f)
            curveTo(15.88f, 5.91f, 15.35f, 5.59f, 14.76f, 5.35f)
            lineTo(14.4f, 2.81f)
            curveTo(14.36f, 2.57f, 14.16f, 2.4f, 13.92f, 2.4f)
            lineTo(10.08f, 2.4f)
            curveTo(9.84f, 2.4f, 9.65f, 2.57f, 9.61f, 2.81f)
            lineTo(9.25f, 5.35f)
            curveTo(8.66f, 5.59f, 8.12f, 5.92f, 7.63f, 6.29f)
            lineTo(5.24f, 5.33f)
            curveTo(5.02f, 5.25f, 4.77f, 5.33f, 4.65f, 5.55f)
            lineTo(2.74f, 8.87f)
            curveTo(2.62f, 9.08f, 2.66f, 9.34f, 2.86f, 9.48f)
            lineTo(4.89f, 11.06f)
            curveTo(4.84f, 11.36f, 4.8f, 11.69f, 4.8f, 12f)
            curveTo(4.8f, 12.31f, 4.82f, 12.64f, 4.87f, 12.94f)
            lineTo(2.84f, 14.52f)
            curveTo(2.66f, 14.66f, 2.61f, 14.93f, 2.72f, 15.13f)
            lineTo(4.64f, 18.45f)
            curveTo(4.76f, 18.67f, 5.01f, 18.74f, 5.23f, 18.67f)
            lineTo(7.62f, 17.71f)
            curveTo(8.12f, 18.09f, 8.65f, 18.41f, 9.24f, 18.65f)
            lineTo(9.6f, 21.19f)
            curveTo(9.65f, 21.43f, 9.84f, 21.6f, 10.08f, 21.6f)
            lineTo(13.92f, 21.6f)
            curveTo(14.16f, 21.6f, 14.36f, 21.43f, 14.39f, 21.19f)
            lineTo(14.75f, 18.65f)
            curveTo(15.34f, 18.41f, 15.88f, 18.09f, 16.37f, 17.71f)
            lineTo(18.76f, 18.67f)
            curveTo(18.98f, 18.75f, 19.23f, 18.67f, 19.35f, 18.45f)
            lineTo(21.27f, 15.13f)
            curveTo(21.39f, 14.91f, 21.34f, 14.66f, 21.15f, 14.52f)
            lineTo(19.14f, 12.94f)
            close()
            moveTo(12f, 15.6f)
            curveTo(10.02f, 15.6f, 8.4f, 13.98f, 8.4f, 12f)
            curveTo(8.4f, 10.02f, 10.02f, 8.4f, 12f, 8.4f)
            curveTo(13.98f, 8.4f, 15.6f, 10.02f, 15.6f, 12f)
            curveTo(15.6f, 13.98f, 13.98f, 15.6f, 12f, 15.6f)
            close()
        }
    }

    val Star: ImageVector by lazy {
        icon("Star") {
            moveTo(12f, 2.5f)
            lineTo(14.9f, 8.6f)
            lineTo(21.5f, 9.5f)
            lineTo(16.7f, 14.1f)
            lineTo(17.9f, 20.7f)
            lineTo(12f, 17.5f)
            lineTo(6.1f, 20.7f)
            lineTo(7.3f, 14.1f)
            lineTo(2.5f, 9.5f)
            lineTo(9.1f, 8.6f)
            close()
        }
    }

    val StarOutline: ImageVector by lazy {
        icon("StarOutline", stroke = true, strokeWidth = 1.9f) {
            moveTo(12f, 3.2f)
            lineTo(14.7f, 8.8f)
            lineTo(20.8f, 9.6f)
            lineTo(16.4f, 13.9f)
            lineTo(17.5f, 20f)
            lineTo(12f, 17.1f)
            lineTo(6.5f, 20f)
            lineTo(7.6f, 13.9f)
            lineTo(3.2f, 9.6f)
            lineTo(9.3f, 8.8f)
            close()
        }
    }

    val Play: ImageVector by lazy {
        icon("Play") {
            moveTo(7.5f, 5.2f)
            curveTo(7.5f, 4.4f, 8.4f, 3.9f, 9.1f, 4.3f)
            lineTo(19.2f, 10.9f)
            curveTo(19.8f, 11.3f, 19.8f, 12.2f, 19.2f, 12.6f)
            lineTo(9.1f, 19.2f)
            curveTo(8.4f, 19.6f, 7.5f, 19.1f, 7.5f, 18.3f)
            close()
        }
    }

    val Pause: ImageVector by lazy {
        icon("Pause") {
            moveTo(6.5f, 5f); lineTo(10f, 5f); lineTo(10f, 19f); lineTo(6.5f, 19f); close()
            moveTo(14f, 5f); lineTo(17.5f, 5f); lineTo(17.5f, 19f); lineTo(14f, 19f); close()
        }
    }

    val Stop: ImageVector by lazy {
        icon("Stop") {
            moveTo(6f, 6f); lineTo(18f, 6f); lineTo(18f, 18f); lineTo(6f, 18f); close()
        }
    }

    val Fullscreen: ImageVector by lazy {
        icon("Fullscreen", stroke = true, strokeWidth = 2.2f) {
            moveTo(4f, 9f); lineTo(4f, 4f); lineTo(9f, 4f)
            moveTo(15f, 4f); lineTo(20f, 4f); lineTo(20f, 9f)
            moveTo(20f, 15f); lineTo(20f, 20f); lineTo(15f, 20f)
            moveTo(9f, 20f); lineTo(4f, 20f); lineTo(4f, 15f)
        }
    }

    val FullscreenExit: ImageVector by lazy {
        icon("FullscreenExit", stroke = true, strokeWidth = 2.2f) {
            moveTo(9f, 4f); lineTo(9f, 9f); lineTo(4f, 9f)
            moveTo(15f, 4f); lineTo(15f, 9f); lineTo(20f, 9f)
            moveTo(20f, 15f); lineTo(15f, 15f); lineTo(15f, 20f)
            moveTo(4f, 15f); lineTo(9f, 15f); lineTo(9f, 20f)
        }
    }

    val Subtitles: ImageVector by lazy {
        icon("Subtitles", stroke = true, strokeWidth = 2f) {
            moveTo(4f, 5f); lineTo(20f, 5f); lineTo(20f, 19f); lineTo(4f, 19f); close()
            moveTo(7f, 12f); lineTo(11f, 12f)
            moveTo(13.5f, 12f); lineTo(17f, 12f)
            moveTo(7f, 15.5f); lineTo(13f, 15.5f)
            moveTo(15.5f, 15.5f); lineTo(17f, 15.5f)
        }
    }

    val Tune: ImageVector by lazy {
        icon("Tune", stroke = true, strokeWidth = 2f) {
            moveTo(4f, 7f); lineTo(10f, 7f)
            moveTo(14f, 7f); lineTo(20f, 7f)
            moveTo(12f, 5f); lineTo(12f, 9f)
            moveTo(4f, 12f); lineTo(15f, 12f)
            moveTo(19f, 12f); lineTo(20f, 12f)
            moveTo(17f, 10f); lineTo(17f, 14f)
            moveTo(4f, 17f); lineTo(7f, 17f)
            moveTo(11f, 17f); lineTo(20f, 17f)
            moveTo(9f, 15f); lineTo(9f, 19f)
        }
    }

    val Refresh: ImageVector by lazy {
        icon("Refresh", stroke = true, strokeWidth = 2.1f) {
            moveTo(20f, 12f)
            arcTo(8f, 8f, 0f, true, true, 17.5f, 6.2f)
            moveTo(20f, 4f); lineTo(20f, 8.5f); lineTo(15.5f, 8.5f)
        }
    }

    val Download: ImageVector by lazy {
        icon("Download", stroke = true, strokeWidth = 2.1f) {
            moveTo(12f, 4f); lineTo(12f, 15f)
            moveTo(7.5f, 11f); lineTo(12f, 15.5f); lineTo(16.5f, 11f)
            moveTo(5f, 19f); lineTo(19f, 19f)
        }
    }

    val Share: ImageVector by lazy {
        icon("Share", stroke = true, strokeWidth = 2f) {
            moveTo(18f, 5f); arcTo(2f, 2f, 0f, true, true, 17.99f, 5f)
            moveTo(6f, 12f); arcTo(2f, 2f, 0f, true, true, 5.99f, 12f)
            moveTo(18f, 19f); arcTo(2f, 2f, 0f, true, true, 17.99f, 19f)
            moveTo(8f, 11f); lineTo(16f, 6.5f)
            moveTo(8f, 13f); lineTo(16f, 17.5f)
        }
    }

    val Copy: ImageVector by lazy {
        icon("Copy", stroke = true, strokeWidth = 2f) {
            moveTo(9f, 9f); lineTo(19f, 9f); lineTo(19f, 20f); lineTo(9f, 20f); close()
            moveTo(5f, 15f); lineTo(5f, 5f); lineTo(15f, 5f)
        }
    }

    val Delete: ImageVector by lazy {
        icon("Delete", stroke = true, strokeWidth = 2f) {
            moveTo(4f, 7f); lineTo(20f, 7f)
            moveTo(9f, 4f); lineTo(15f, 4f)
            moveTo(6f, 7f); lineTo(7.2f, 19.5f); lineTo(16.8f, 19.5f); lineTo(18f, 7f)
            moveTo(10f, 11f); lineTo(10f, 16f)
            moveTo(14f, 11f); lineTo(14f, 16f)
        }
    }

    val Search: ImageVector by lazy {
        icon("Search", stroke = true, strokeWidth = 2.1f) {
            moveTo(11f, 4f)
            arcTo(7f, 7f, 0f, true, true, 10.99f, 4f)
            close()
            moveTo(16.2f, 16.2f); lineTo(20.5f, 20.5f)
        }
    }

    val Mic: ImageVector by lazy {
        icon("Mic", stroke = true, strokeWidth = 2.1f) {
            moveTo(12f, 3f)
            curveTo(13.66f, 3f, 15f, 4.34f, 15f, 6f)
            lineTo(15f, 11f)
            curveTo(15f, 12.66f, 13.66f, 14f, 12f, 14f)
            curveTo(10.34f, 14f, 9f, 12.66f, 9f, 11f)
            lineTo(9f, 6f)
            curveTo(9f, 4.34f, 10.34f, 3f, 12f, 3f)
            close()
            moveTo(6f, 11f)
            curveTo(6f, 14.31f, 8.69f, 17f, 12f, 17f)
            curveTo(15.31f, 17f, 18f, 14.31f, 18f, 11f)
            moveTo(12f, 17f); lineTo(12f, 21f)
            moveTo(9f, 21f); lineTo(15f, 21f)
        }
    }

    val Send: ImageVector by lazy {
        icon("Send") {
            moveTo(3.4f, 20.4f)
            lineTo(20.85f, 12.92f)
            curveTo(21.66f, 12.57f, 21.66f, 11.43f, 20.85f, 11.08f)
            lineTo(3.4f, 3.6f)
            curveTo(2.74f, 3.31f, 2.01f, 3.8f, 2.01f, 4.51f)
            lineTo(2f, 9.12f)
            curveTo(2f, 9.62f, 2.37f, 10.05f, 2.87f, 10.11f)
            lineTo(17f, 12f)
            lineTo(2.87f, 13.88f)
            curveTo(2.37f, 13.95f, 2f, 14.38f, 2f, 14.88f)
            lineTo(2.01f, 19.49f)
            curveTo(2.01f, 20.2f, 2.74f, 20.69f, 3.4f, 20.4f)
            close()
        }
    }

    val Sparkles: ImageVector by lazy {
        icon("Sparkles") {
            moveTo(12f, 2.5f)
            lineTo(13.9f, 8.6f)
            lineTo(20f, 10.5f)
            lineTo(13.9f, 12.4f)
            lineTo(12f, 18.5f)
            lineTo(10.1f, 12.4f)
            lineTo(4f, 10.5f)
            lineTo(10.1f, 8.6f)
            close()
            moveTo(18.5f, 15.5f)
            lineTo(19.3f, 17.7f)
            lineTo(21.5f, 18.5f)
            lineTo(19.3f, 19.3f)
            lineTo(18.5f, 21.5f)
            lineTo(17.7f, 19.3f)
            lineTo(15.5f, 18.5f)
            lineTo(17.7f, 17.7f)
            close()
        }
    }

    val Link: ImageVector by lazy {
        icon("Link", stroke = true, strokeWidth = 2.1f) {
            moveTo(10f, 14f); lineTo(14f, 10f)
            moveTo(8.5f, 17.5f)
            lineTo(6.5f, 19.5f)
            curveTo(5.1f, 20.9f, 2.9f, 20.9f, 1.5f, 19.5f) // clean link
            moveTo(9f, 7f); lineTo(7f, 7f)
            curveTo(4.8f, 7f, 3f, 8.8f, 3f, 11f)
            lineTo(3f, 13f)
            curveTo(3f, 15.2f, 4.8f, 17f, 7f, 17f)
            lineTo(9f, 17f)
            moveTo(15f, 7f); lineTo(17f, 7f)
            curveTo(19.2f, 7f, 21f, 8.8f, 21f, 11f)
            lineTo(21f, 13f)
            curveTo(21f, 15.2f, 19.2f, 17f, 17f, 17f)
            lineTo(15f, 17f)
            moveTo(8f, 12f); lineTo(16f, 12f)
        }
    }

    val LinkClean: ImageVector by lazy {
        icon("LinkClean", stroke = true, strokeWidth = 2.1f) {
            moveTo(9f, 7f); lineTo(7f, 7f)
            curveTo(4.8f, 7f, 3f, 8.8f, 3f, 11f)
            lineTo(3f, 13f)
            curveTo(3f, 15.2f, 4.8f, 17f, 7f, 17f)
            lineTo(9f, 17f)
            moveTo(15f, 7f); lineTo(17f, 7f)
            curveTo(19.2f, 7f, 21f, 8.8f, 21f, 11f)
            lineTo(21f, 13f)
            curveTo(21f, 15.2f, 19.2f, 17f, 17f, 17f)
            lineTo(15f, 17f)
            moveTo(8f, 12f); lineTo(16f, 12f)
        }
    }

    val Folder: ImageVector by lazy {
        icon("Folder", stroke = true, strokeWidth = 2f) {
            moveTo(3f, 7f)
            curveTo(3f, 5.9f, 3.9f, 5f, 5f, 5f)
            lineTo(9.5f, 5f)
            lineTo(11.5f, 7.5f)
            lineTo(19f, 7.5f)
            curveTo(20.1f, 7.5f, 21f, 8.4f, 21f, 9.5f)
            lineTo(21f, 17.5f)
            curveTo(21f, 18.6f, 20.1f, 19.5f, 19f, 19.5f)
            lineTo(5f, 19.5f)
            curveTo(3.9f, 19.5f, 3f, 18.6f, 3f, 17.5f)
            close()
        }
    }

    val Translate: ImageVector by lazy {
        icon("Translate", stroke = true, strokeWidth = 1.9f) {
            moveTo(4f, 6f); lineTo(12f, 6f)
            moveTo(8f, 4f); lineTo(8f, 6f)
            moveTo(5.5f, 6f); curveTo(6.2f, 9.5f, 8.2f, 12f, 11f, 13.5f)
            moveTo(10.5f, 6f); curveTo(9.6f, 9.5f, 7.2f, 12.2f, 4.5f, 13.8f)
            moveTo(13f, 19f); lineTo(16.5f, 10f); lineTo(20f, 19f)
            moveTo(14.3f, 16f); lineTo(18.7f, 16f)
        }
    }

    val Description: ImageVector by lazy {
        icon("Description", stroke = true, strokeWidth = 2f) {
            moveTo(6f, 3.5f); lineTo(14.5f, 3.5f); lineTo(18.5f, 7.5f); lineTo(18.5f, 20.5f); lineTo(6f, 20.5f); close()
            moveTo(9f, 11f); lineTo(15.5f, 11f)
            moveTo(9f, 14.5f); lineTo(15.5f, 14.5f)
            moveTo(9f, 18f); lineTo(13f, 18f)
        }
    }

    val History: ImageVector by lazy {
        icon("History", stroke = true, strokeWidth = 2f) {
            moveTo(12f, 4f)
            arcTo(8f, 8f, 0f, true, true, 4.4f, 14.5f)
            moveTo(12f, 8f); lineTo(12f, 12.5f); lineTo(15.2f, 14.2f)
            moveTo(4f, 5f); lineTo(4f, 9.5f); lineTo(8.5f, 9.5f)
        }
    }

    val School: ImageVector by lazy {
        icon("School", stroke = true, strokeWidth = 2f) {
            moveTo(2.5f, 9.5f); lineTo(12f, 5f); lineTo(21.5f, 9.5f); lineTo(12f, 14f); close()
            moveTo(6.5f, 11.5f); lineTo(6.5f, 16.5f)
            curveTo(8.5f, 18.2f, 15.5f, 18.2f, 17.5f, 16.5f)
            lineTo(17.5f, 11.5f)
            moveTo(20.5f, 10.5f); lineTo(20.5f, 16f)
        }
    }

    val Palette: ImageVector by lazy {
        icon("Palette", stroke = true, strokeWidth = 2f) {
            moveTo(12f, 3.5f)
            curveTo(7.3f, 3.5f, 3.5f, 7.3f, 3.5f, 12f)
            curveTo(3.5f, 16.7f, 7.3f, 20.5f, 12f, 20.5f)
            curveTo(13.1f, 20.5f, 14f, 19.6f, 14f, 18.5f)
            curveTo(14f, 18f, 13.8f, 17.5f, 13.5f, 17.2f)
            curveTo(13.2f, 16.8f, 13.1f, 16.4f, 13.3f, 15.9f)
            curveTo(13.5f, 15.4f, 14f, 15f, 14.6f, 15f)
            lineTo(16.5f, 15f)
            curveTo(19f, 15f, 20.5f, 13.2f, 20.5f, 11f)
            curveTo(20.5f, 6.8f, 16.7f, 3.5f, 12f, 3.5f)
            close()
        }
    }

    val OpenInNew: ImageVector by lazy {
        icon("OpenInNew", stroke = true, strokeWidth = 2f) {
            moveTo(14f, 4f); lineTo(20f, 4f); lineTo(20f, 10f)
            moveTo(10f, 14f); lineTo(20f, 4f)
            moveTo(18f, 14f); lineTo(18f, 19.5f); lineTo(4.5f, 19.5f); lineTo(4.5f, 6f); lineTo(10f, 6f)
        }
    }

    val FastRewind: ImageVector by lazy {
        icon("FastRewind") {
            moveTo(11f, 17.5f); lineTo(3.5f, 12f); lineTo(11f, 6.5f); close()
            moveTo(20f, 17.5f); lineTo(12.5f, 12f); lineTo(20f, 6.5f); close()
        }
    }

    val FastForward: ImageVector by lazy {
        icon("FastForward") {
            moveTo(4f, 6.5f); lineTo(11.5f, 12f); lineTo(4f, 17.5f); close()
            moveTo(13f, 6.5f); lineTo(20.5f, 12f); lineTo(13f, 17.5f); close()
        }
    }
}
