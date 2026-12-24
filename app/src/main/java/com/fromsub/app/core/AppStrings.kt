package com.fromsub.app.core

import android.content.Context
import org.json.JSONObject
import java.util.Locale

class AppStrings(context: Context) {
    private val enMap: Map<String, String>
    private val ruMap: Map<String, String>

    init {
        enMap = loadAssetMap(context, "i18n/en.json")
        ruMap = loadAssetMap(context, "i18n/ru.json")
    }

    private fun loadAssetMap(context: Context, assetPath: String): Map<String, String> {
        return try {
            val raw = context.assets.open(assetPath).bufferedReader(Charsets.UTF_8).use { it.readText() }
            val json = JSONObject(raw)
            val map = HashMap<String, String>(json.length())
            val keys = json.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                map[k] = json.optString(k, k)
            }
            map
        } catch (e: Exception) {
            DiagnosticsLog.logWarn("i18n.load", e)
            emptyMap()
        }
    }

    fun detectSystemLang(): String {
        val tag = try {
            Locale.getDefault().toLanguageTag()
        } catch (_: Exception) {
            "en"
        }
        val base = tag.replace('_', '-').lowercase(Locale.US).substringBefore('-')
        return if (base == "ru") "ru" else "en"
    }

    fun resolveLang(pref: String): String {
        return when (pref.lowercase(Locale.US)) {
            "ru" -> "ru"
            "en" -> "en"
            else -> detectSystemLang()
        }
    }

    fun getAiOutputLanguageName(pref: String, explicitTarget: String = ""): String {
        if (explicitTarget.isNotBlank()) return explicitTarget
        return if (resolveLang(pref) == "ru") "Russian" else "English"
    }

    fun t(langPref: String, key: String, vars: Map<String, Any> = emptyMap()): String {
        val code = resolveLang(langPref)
        var text = (if (code == "ru") ruMap[key] else enMap[key])
            ?: enMap[key]
            ?: key
        if (vars.isNotEmpty()) {
            for ((k, v) in vars) {
                text = text.replace("{$k}", v.toString())
            }
        }
        return text
    }
}
