package com.fromsub.app.core

import android.content.Context
import android.content.SharedPreferences
import com.fromsub.app.SecureKeyVault

class SettingsStore(context: Context, private val keyVault: SecureKeyVault) {
    private val prefs: SharedPreferences = context.getSharedPreferences("sublyter_native_prefs", Context.MODE_PRIVATE)

    fun loadSettings(): AppSettings {
        return AppSettings(
            uiLang = prefs.getString("ui_lang", "auto") ?: "auto",
            themeMode = prefs.getString("theme_mode", "system") ?: "system",
            dynamicColors = prefs.getBoolean("dynamic_colors", false),
            accentHex = prefs.getString("accent_hex", "#1b8ef2") ?: "#1b8ef2",
            bgTheme = prefs.getString("bg_theme", "dark-gray") ?: "dark-gray",
            wallpaperMode = prefs.getString("wallpaper_mode", "snow") ?: "snow",
            wallpaperFollowAccent = prefs.getBoolean("wallpaper_follow_accent", true),
            wallpaperColorHex = prefs.getString("wallpaper_color_hex", "#1b8ef2") ?: "#1b8ef2",
            wallpaperOpacity = prefs.getInt("wallpaper_opacity", 45),
            titleFontId = prefs.getString("title_font_id", "outfit") ?: "outfit",
            titleSizeSp = prefs.getInt("title_size_sp", 34),
            speechModel = prefs.getString("speech_model", "auto") ?: "auto",
            translateLang = prefs.getString("translate_lang", "") ?: "",
            translateModel = prefs.getString("translate_model", "openai/gpt-oss-120b") ?: "openai/gpt-oss-120b",
            geminiModel = prefs.getString("gemini_model", "gemini-4-hydrogen") ?: "gemini-4-hydrogen",
            genMode = prefs.getString("gen_mode", "progressive") ?: "progressive",
            hallucinationFilter = prefs.getBoolean("hallucination_filter", true),
            smartSplit = prefs.getBoolean("smart_split", true),
            fastAudioCompress = prefs.getBoolean("fast_audio_compress", true),
            autoPlay = prefs.getBoolean("auto_play", true),
            glossaryPrompt = prefs.getString("glossary_prompt", "") ?: "",
            dualSubEnabled = prefs.getBoolean("dual_sub_enabled", false),
            dualSubLang = prefs.getString("dual_sub_lang", "original") ?: "original",
            voiceTranslateLang = prefs.getString("voice_translate_lang", "") ?: "",
            fitMode = prefs.getString("fit_mode", "contain") ?: "contain",
            volumePercent = prefs.getInt("volume_percent", 100),
            boostPercent = prefs.getInt("boost_percent", 100),
            playbackSpeed = prefs.getFloat("playback_speed", 1f),
            welcomeSeen = prefs.getBoolean("welcome_seen", false),
            reviewDone = prefs.getBoolean("review_done", false),
            lastReviewPromptDay = prefs.getString("last_review_prompt_day", "") ?: ""
        )
    }

    fun saveSettings(s: AppSettings) {
        prefs.edit()
            .putString("ui_lang", s.uiLang)
            .putString("theme_mode", s.themeMode)
            .putBoolean("dynamic_colors", s.dynamicColors)
            .putString("accent_hex", s.accentHex)
            .putString("bg_theme", s.bgTheme)
            .putString("wallpaper_mode", s.wallpaperMode)
            .putBoolean("wallpaper_follow_accent", s.wallpaperFollowAccent)
            .putString("wallpaper_color_hex", s.wallpaperColorHex)
            .putInt("wallpaper_opacity", s.wallpaperOpacity)
            .putString("title_font_id", s.titleFontId)
            .putInt("title_size_sp", s.titleSizeSp)
            .putString("speech_model", s.speechModel)
            .putString("translate_lang", s.translateLang)
            .putString("translate_model", s.translateModel)
            .putString("gemini_model", s.geminiModel)
            .putString("gen_mode", s.genMode)
            .putBoolean("hallucination_filter", s.hallucinationFilter)
            .putBoolean("smart_split", s.smartSplit)
            .putBoolean("fast_audio_compress", s.fastAudioCompress)
            .putBoolean("auto_play", s.autoPlay)
            .putString("glossary_prompt", s.glossaryPrompt)
            .putBoolean("dual_sub_enabled", s.dualSubEnabled)
            .putString("dual_sub_lang", s.dualSubLang)
            .putString("voice_translate_lang", s.voiceTranslateLang)
            .putString("fit_mode", s.fitMode)
            .putInt("volume_percent", s.volumePercent)
            .putInt("boost_percent", s.boostPercent)
            .putFloat("playback_speed", s.playbackSpeed)
            .putBoolean("welcome_seen", s.welcomeSeen)
            .putBoolean("review_done", s.reviewDone)
            .putString("last_review_prompt_day", s.lastReviewPromptDay)
            .apply()
    }

    fun loadStyle(): SubtitleStyleConfig {
        return SubtitleStyleConfig(
            preset = prefs.getString("style_preset", "classic") ?: "classic",
            fontId = prefs.getString("style_font_id", "inter") ?: "inter",
            sizeSp = prefs.getInt("style_size_sp", 18),
            widthPercent = prefs.getInt("style_width_pct", 92),
            bottomPercent = prefs.getInt("style_bottom_pct", 5),
            align = prefs.getString("style_align", "center") ?: "center",
            verticalPos = prefs.getString("style_vertical_pos", "bottom") ?: "bottom",
            dualLayout = prefs.getString("style_dual_layout", "trans-top") ?: "trans-top",
            bgEnabled = prefs.getBoolean("style_bg_enabled", true),
            bgOpacity = prefs.getInt("style_bg_opacity", 62),
            bgStyle = prefs.getString("style_bg_style", "dark") ?: "dark",
            outlineEnabled = prefs.getBoolean("style_outline_enabled", true),
            speakerSep = prefs.getBoolean("style_speaker_sep", false),
            textColorHex = prefs.getString("style_text_color", "#ffffff") ?: "#ffffff",
            wordMode = prefs.getString("style_word_mode", "hidden") ?: "hidden",
            offsetMs = prefs.getInt("style_offset_ms", 100),
            holdMs = prefs.getInt("style_hold_ms", 150)
        )
    }

    fun saveStyle(st: SubtitleStyleConfig) {
        prefs.edit()
            .putString("style_preset", st.preset)
            .putString("style_font_id", st.fontId)
            .putInt("style_size_sp", st.sizeSp)
            .putInt("style_width_pct", st.widthPercent)
            .putInt("style_bottom_pct", st.bottomPercent)
            .putString("style_align", st.align)
            .putString("style_vertical_pos", st.verticalPos)
            .putString("style_dual_layout", st.dualLayout)
            .putBoolean("style_bg_enabled", st.bgEnabled)
            .putInt("style_bg_opacity", st.bgOpacity)
            .putString("style_bg_style", st.bgStyle)
            .putBoolean("style_outline_enabled", st.outlineEnabled)
            .putBoolean("style_speaker_sep", st.speakerSep)
            .putString("style_text_color", st.textColorHex)
            .putString("style_word_mode", st.wordMode)
            .putInt("style_offset_ms", st.offsetMs)
            .putInt("style_hold_ms", st.holdMs)
            .apply()
    }

    fun getGroqKeysRaw(): String {
        val multi = keyVault.getSecureKey("groq_api_keys_multi")
        if (multi.isNotBlank()) return multi
        val legacy = buildList {
            val k0 = keyVault.getApiKey()
            if (k0.isNotBlank()) add(k0)
            for (i in 1..4) {
                val ki = keyVault.getSecureKey("groq_api_key_$i")
                if (ki.isNotBlank()) add(ki)
            }
        }
        return legacy.distinct().joinToString("\n")
    }

    fun saveGroqKeysRaw(raw: String) {
        val cleaned = KeyPool.parseMultiKeys(raw)
        keyVault.saveSecureKey("groq_api_keys_multi", cleaned.joinToString("\n"))
        keyVault.saveApiKey(cleaned.firstOrNull().orEmpty())
    }

    fun getDeepgramKeysRaw(): String = keyVault.getDeepgramApiKey()

    fun saveDeepgramKeysRaw(raw: String) {
        val cleaned = KeyPool.parseMultiKeys(raw)
        keyVault.saveDeepgramApiKey(cleaned.joinToString("\n"))
    }

    fun getGeminiKeysRaw(): String = keyVault.getGeminiApiKey()

    fun saveGeminiKeysRaw(raw: String) {
        val cleaned = KeyPool.parseMultiKeys(raw)
        keyVault.saveGeminiApiKey(cleaned.joinToString("\n"))
    }
}
