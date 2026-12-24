package com.fromsub.app.core

data class SubWord(
    val word: String,
    val start: Double,
    val end: Double,
    val speaker: Int? = null
)

data class SubCue(
    val start: Double,
    val end: Double,
    val text: String,
    val words: List<SubWord> = emptyList(),
    val speaker: Int? = null
)

data class RawSegment(
    val start: Double,
    val end: Double,
    val text: String,
    val words: List<SubWord> = emptyList(),
    val speaker: Int? = null,
    val noSpeechProb: Double? = null,
    val avgLogprob: Double? = null,
    val compressionRatio: Double? = null
)

data class ChunkResult(
    val index: Int,
    val pos: Double,
    val cutoff: Double,
    val nextCutoff: Double,
    val segments: List<RawSegment>,
    val words: List<SubWord>
)

data class MediaSource(
    val sig: String,
    val name: String,
    val uri: String,
    val isStream: Boolean = false,
    val mime: String = "",
    val linkKind: String = "", // "", "direct", "youtube"
    val youtubeId: String = "",
    val resolvedUrl: String = "",
    val audioUrl: String = "",
    val httpHeaders: Map<String, String> = emptyMap(),
    val size: Long = 0L,
    val width: Int = 0,
    val height: Int = 0,
    val isPortrait: Boolean = false
)

data class AudioTrackInfo(
    val index: Int,
    val title: String,
    val lang: String = "",
    val selected: Boolean = false
)

data class HistoryProject(
    val fileSig: String,
    val fileName: String,
    val fileSize: Long = 0L,
    val fileUri: String = "",
    val fileMime: String = "",
    val isStream: Boolean = false,
    val linkKind: String = "",
    val youtubeId: String = "",
    val resolvedUrl: String = "",
    val audioUrl: String = "",
    val isPortrait: Boolean = false,
    val width: Int = 0,
    val height: Int = 0,
    val httpHeaders: Map<String, String> = emptyMap(),
    val updatedAt: Long = System.currentTimeMillis(),
    val model: String = "",
    val isComplete: Boolean = true,
    val activeLang: String = "",
    val cues: List<SubCue> = emptyList(),
    val originalCues: List<SubCue> = emptyList(),
    val translations: Map<String, List<SubCue>> = emptyMap(),
    val preview: String = "",
    val durationSec: Int = 0,
    val lineCount: Int = 0,
    val languages: List<String> = emptyList()
)

data class Flashcard(
    val id: String,
    val word: String,
    val translation: String = "",
    val partOfSpeech: String = "",
    val meaning: String = "",
    val nuance: String = "",
    val example: String = "",
    val context: String = "",
    val sourceTitle: String = "",
    val reps: Int = 0,
    val dueAt: Long = System.currentTimeMillis(),
    val createdAt: Long = System.currentTimeMillis()
)

data class VoiceNote(
    val id: String,
    val title: String = "Voice Note",
    val durationSec: Int = 0,
    val summary: String = "",
    val actionItems: List<String> = emptyList(),
    val keyDates: List<String> = emptyList(),
    val tags: List<String> = emptyList(),
    val transcript: String = "",
    val createdAt: Long = System.currentTimeMillis()
)

data class WordLookupResult(
    val word: String,
    val translation: String = "",
    val partOfSpeech: String = "",
    val meaning: String = "",
    val nuance: String = "",
    val example: String = ""
)

data class AiChatMessage(
    val id: Long,
    val isUser: Boolean,
    val text: String,
    val isStreaming: Boolean = false,
    val isError: Boolean = false,
    val needsKeyAction: Boolean = false
)

data class SubtitleStyleConfig(
    val preset: String = "classic",
    val fontId: String = "inter",
    val sizeSp: Int = 18,
    val widthPercent: Int = 92,
    val bottomPercent: Int = 5,
    val align: String = "center", // left, center, right
    val verticalPos: String = "bottom", // bottom, middle, top
    val dualLayout: String = "trans-top", // trans-top, orig-top, split-orig-top, split-trans-top
    val bgEnabled: Boolean = true,
    val bgOpacity: Int = 62,
    val bgStyle: String = "dark", // dark, glass, accent
    val outlineEnabled: Boolean = true,
    val speakerSep: Boolean = false,
    val textColorHex: String = "#ffffff",
    val wordMode: String = "hidden", // hidden (by word), karaoke, full
    val offsetMs: Int = 100,
    val holdMs: Int = 150
)

data class AppSettings(
    val uiLang: String = "auto", // auto, en, ru
    val themeMode: String = "system", // dark, light, system
    val dynamicColors: Boolean = false,
    val accentHex: String = "#1b8ef2",
    val bgTheme: String = "dark-gray", // dark-gray, gray, light-slate, warm-gray
    val wallpaperMode: String = "snow", // snow, none
    val wallpaperFollowAccent: Boolean = true,
    val wallpaperColorHex: String = "#1b8ef2",
    val wallpaperOpacity: Int = 45,
    val titleFontId: String = "outfit",
    val titleSizeSp: Int = 34,
    val speechModel: String = "auto",
    val translateLang: String = "",
    val translateModel: String = "openai/gpt-oss-120b",
    val geminiModel: String = "gemini-4-hydrogen",
    val genMode: String = "progressive", // progressive, all
    val hallucinationFilter: Boolean = true,
    val smartSplit: Boolean = true,
    val fastAudioCompress: Boolean = true,
    val autoPlay: Boolean = true,
    val glossaryPrompt: String = "",
    val dualSubEnabled: Boolean = false,
    val dualSubLang: String = "original",
    val voiceTranslateLang: String = "",
    val fitMode: String = "contain", // contain, cover, fill
    val volumePercent: Int = 100,
    val boostPercent: Int = 100,
    val playbackSpeed: Float = 1f,
    val welcomeSeen: Boolean = false,
    val reviewDone: Boolean = false,
    val lastReviewPromptDay: String = ""
)

data class SpeechModelSpec(
    val id: String,
    val titleKey: String,
    val badgeKey: String,
    val descKey: String,
    val isDeepgram: Boolean = false
)

object AppCatalog {
    val SPEECH_MODELS = listOf(
        SpeechModelSpec("auto", "model.auto.title", "model.auto.badge", "model.auto.desc", false),
        SpeechModelSpec("whisper-large-v3-turbo", "model.turbo.title", "model.turbo.badge", "model.turbo.desc", false),
        SpeechModelSpec("whisper-large-v3", "model.v3.title", "model.v3.badge", "model.v3.desc", false),
        SpeechModelSpec("deepgram-nova-3", "model.dgNova3.title", "model.dgNova3.badge", "model.dgNova3.desc", true),
        SpeechModelSpec("deepgram-nova-2", "model.dgNova2.title", "model.dgNova2.badge", "model.dgNova2.desc", true)
    )

    val TRANSLATE_MODELS = listOf(
        "openai/gpt-oss-120b" to "GPT-OSS 120B (Groq)",
        "openai/gpt-oss-20b" to "GPT-OSS 20B (Fast)",
        "qwen/qwen3.6-27b" to "Qwen 3.6 27B"
    )

    val GEMINI_MODELS = listOf(
        "gemini-4-hydrogen" to "Gemini 4 Hydrogen",
        "gemini-4-argon" to "Gemini 4 Argon",
        "gemini-3.8-flash" to "Gemini 3.8 Flash",
        "gemini-2.5-flash" to "Gemini 2.5 Flash",
        "gemini-2.5-pro" to "Gemini 2.5 Pro"
    )

    val TRANSLATE_LANGUAGES = listOf(
        "Russian", "English", "Turkish", "Azerbaijani", "Arabic", "Armenian",
        "Belarusian", "Bengali", "Bulgarian", "Catalan", "Chinese (Simplified)",
        "Chinese (Traditional)", "Croatian", "Czech", "Danish", "Dutch",
        "Estonian", "Filipino", "Finnish", "French", "Georgian", "German",
        "Greek", "Hebrew", "Hindi", "Hungarian", "Indonesian", "Italian",
        "Japanese", "Kazakh", "Korean", "Kyrgyz", "Latvian", "Lithuanian",
        "Malay", "Norwegian", "Persian", "Polish", "Portuguese", "Romanian",
        "Serbian", "Slovak", "Slovenian", "Spanish", "Swahili", "Swedish",
        "Tajik", "Tamil", "Thai", "Turkmen", "Ukrainian", "Urdu", "Uzbek",
        "Vietnamese"
    )

    val ACCENT_PRESETS = listOf(
        "#ffffff", "#1b8ef2", "#06b6d4", "#006a6a", "#22c55e", "#386a20",
        "#eab308", "#f97316", "#b3261e", "#ec4899", "#984061", "#6750a4"
    )

    val SUBTITLE_COLOR_SWATCHES = listOf(
        "#ffffff", "#fde047", "#38bdf8", "#34d399", "#f472b6", "#fb923c"
    )

    val SPEAKER_COLORS = listOf(
        0xFF38BDF8L, 0xFFFBBF24L, 0xFF34D399L, 0xFFF472B6L, 0xFFA78BFAL, 0xFFFB923CL
    )

    val TITLE_FONTS = listOf(
        "outfit" to "Outfit",
        "sans" to "Sans Serif",
        "serif" to "Playfair / Serif",
        "mono" to "JetBrains Mono",
        "cursive" to "Pacifico / Script",
        "condensed" to "Bebas / Bold"
    )

    val SUBTITLE_FONTS = listOf(
        "inter" to "Inter / Sans",
        "outfit" to "Outfit / Clean",
        "serif" to "Playfair / Serif",
        "mono" to "JetBrains Mono",
        "bold" to "Bebas / Bold"
    )

    fun stylePreset(id: String, current: SubtitleStyleConfig): SubtitleStyleConfig = when (id) {
        "cinema" -> current.copy(
            preset = "cinema", fontId = "serif", sizeSp = 20,
            textColorHex = "#fde047", bgEnabled = false, outlineEnabled = true, bgStyle = "dark"
        )
        "minimal" -> current.copy(
            preset = "minimal", fontId = "inter", sizeSp = 17,
            textColorHex = "#ffffff", bgEnabled = false, outlineEnabled = true, bgStyle = "dark"
        )
        "glass" -> current.copy(
            preset = "glass", fontId = "outfit", sizeSp = 18,
            textColorHex = "#ffffff", bgEnabled = true, bgOpacity = 42, bgStyle = "glass", outlineEnabled = false
        )
        "karaoke" -> current.copy(
            preset = "karaoke", fontId = "outfit", sizeSp = 20,
            textColorHex = "#ffffff", bgEnabled = true, bgOpacity = 68, bgStyle = "dark",
            outlineEnabled = true, wordMode = "karaoke"
        )
        "bold" -> current.copy(
            preset = "bold", fontId = "bold", sizeSp = 23,
            textColorHex = "#ffffff", bgEnabled = true, bgOpacity = 76, bgStyle = "accent", outlineEnabled = true
        )
        else -> current.copy(
            preset = "classic", fontId = "inter", sizeSp = 18,
            textColorHex = "#ffffff", bgEnabled = true, bgOpacity = 62, bgStyle = "dark", outlineEnabled = true
        )
    }
}
