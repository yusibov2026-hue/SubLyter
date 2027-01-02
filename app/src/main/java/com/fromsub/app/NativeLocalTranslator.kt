package com.fromsub.app

import android.util.Log
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.common.model.DownloadConditions
import com.google.mlkit.nl.translate.TranslateLanguage
import com.google.mlkit.nl.translate.Translation
import com.google.mlkit.nl.translate.Translator
import com.google.mlkit.nl.translate.TranslatorOptions
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

class NativeLocalTranslator(
    private val postJs: (String) -> Unit
) {
    companion object {
        private const val TAG = "NativeLocalTranslator"

        private val NAME_TO_TAG = mapOf(
            "afrikaans" to "af",
            "albanian" to "sq",
            "arabic" to "ar",
            "belarusian" to "be",
            "bengali" to "bn",
            "bulgarian" to "bg",
            "catalan" to "ca",
            "chinese" to "zh",
            "chinese (simplified)" to "zh",
            "chinese (traditional)" to "zh",
            "croatian" to "hr",
            "czech" to "cs",
            "danish" to "da",
            "dutch" to "nl",
            "english" to "en",
            "esperanto" to "eo",
            "estonian" to "et",
            "filipino" to "tl",
            "tagalog" to "tl",
            "finnish" to "fi",
            "french" to "fr",
            "galician" to "gl",
            "georgian" to "ka",
            "german" to "de",
            "greek" to "el",
            "gujarati" to "gu",
            "haitian" to "ht",
            "hebrew" to "he",
            "hindi" to "hi",
            "hungarian" to "hu",
            "icelandic" to "is",
            "indonesian" to "id",
            "irish" to "ga",
            "italian" to "it",
            "japanese" to "ja",
            "kannada" to "kn",
            "korean" to "ko",
            "latvian" to "lv",
            "lithuanian" to "lt",
            "macedonian" to "mk",
            "malay" to "ms",
            "maltese" to "mt",
            "marathi" to "mr",
            "norwegian" to "no",
            "persian" to "fa",
            "polish" to "pl",
            "portuguese" to "pt",
            "romanian" to "ro",
            "russian" to "ru",
            "slovak" to "sk",
            "slovenian" to "sl",
            "spanish" to "es",
            "swahili" to "sw",
            "swedish" to "sv",
            "tamil" to "ta",
            "telugu" to "te",
            "thai" to "th",
            "turkish" to "tr",
            "ukrainian" to "uk",
            "urdu" to "ur",
            "vietnamese" to "vi",
            "welsh" to "cy"
        )
    }

    private val executor: ExecutorService = Executors.newSingleThreadExecutor { r ->
        Thread(r, "SubLyter-LocalTranslate").apply { isDaemon = true }
    }
    private val clients = ConcurrentHashMap<String, Translator>()
    private val cancelSeq = AtomicLong(0L)

    fun resolveMlKitTag(rawLang: String?): String? {
        val raw = rawLang?.trim()?.lowercase(Locale.ROOT) ?: return null
        if (raw.isEmpty() || raw == "auto" || raw == "original") return null
        val mapped = NAME_TO_TAG[raw] ?: raw.substringBefore('-').substringBefore('_')
        val normalized = when (mapped) {
            "iw" -> "he"
            "in" -> "id"
            "fil" -> "tl"
            else -> mapped
        }
        return TranslateLanguage.fromLanguageTag(normalized)
    }

    private fun detectSourceTagFromSample(texts: List<String>): String {
        val sample = texts.take(12).joinToString(" ")
        var cyrillic = 0
        var arabic = 0
        var hebrew = 0
        var hangul = 0
        var kana = 0
        var cjk = 0
        var devanagari = 0
        var greek = 0
        var thai = 0
        var turkish = 0
        for (ch in sample) {
            when (ch.code) {
                in 0x0400..0x04FF -> cyrillic++
                in 0x0600..0x06FF -> arabic++
                in 0x0590..0x05FF -> hebrew++
                in 0xAC00..0xD7AF -> hangul++
                in 0x3040..0x30FF -> kana++
                in 0x4E00..0x9FFF -> cjk++
                in 0x0900..0x097F -> devanagari++
                in 0x0370..0x03FF -> greek++
                in 0x0E00..0x0E7F -> thai++
            }
            if (ch in "ğĞşŞıİçÇöÖüÜ") turkish++
        }
        return when {
            cyrillic >= 6 -> TranslateLanguage.RUSSIAN
            kana >= 3 -> TranslateLanguage.JAPANESE
            hangul >= 3 -> TranslateLanguage.KOREAN
            cjk >= 4 -> TranslateLanguage.CHINESE
            arabic >= 6 -> TranslateLanguage.ARABIC
            hebrew >= 6 -> TranslateLanguage.HEBREW
            devanagari >= 6 -> TranslateLanguage.HINDI
            greek >= 6 -> TranslateLanguage.GREEK
            thai >= 6 -> TranslateLanguage.THAI
            turkish >= 4 -> TranslateLanguage.TURKISH
            else -> TranslateLanguage.ENGLISH
        }
    }

    fun isLanguageSupported(langOrCode: String?): Boolean {
        return resolveMlKitTag(langOrCode) != null
    }

    fun cancelActive() {
        cancelSeq.incrementAndGet()
    }

    private fun getOrCreateTranslator(srcTag: String, tgtTag: String): Translator {
        val key = "$srcTag->$tgtTag"
        return clients.computeIfAbsent(key) {
            val opts = TranslatorOptions.Builder()
                .setSourceLanguage(srcTag)
                .setTargetLanguage(tgtTag)
                .build()
            Translation.getClient(opts)
        }
    }

    private fun emitProgress(done: Int, total: Int, phase: String) {
        val phaseQ = JSONObject.quote(phase)
        postJs("if (window.__onNativeLocalTranslateProgress) { window.__onNativeLocalTranslateProgress($done, $total, $phaseQ); }")
    }

    fun translateBatchAsync(reqId: Int, sourceLang: String?, targetLang: String?, itemsJson: String?) {
        val mySeq = cancelSeq.get()
        executor.execute {
            val resultJson = try {
                val arr = JSONArray(itemsJson ?: "[]")
                val inputs = ArrayList<String>(arr.length())
                for (i in 0 until arr.length()) {
                    inputs.add(arr.optString(i, ""))
                }
                val tgtTag = resolveMlKitTag(targetLang)
                if (tgtTag == null) {
                    JSONObject().apply {
                        put("ok", false)
                        put("error", "Local offline translator does not support language: ${targetLang ?: ""}")
                    }.toString()
                } else {
                    val srcTag = resolveMlKitTag(sourceLang) ?: detectSourceTagFromSample(inputs)
                    if (srcTag == tgtTag) {
                        JSONObject().apply {
                            put("ok", true)
                            put("sourceLang", srcTag)
                            put("targetLang", tgtTag)
                            put("items", arr)
                        }.toString()
                    } else {
                        val translator = getOrCreateTranslator(srcTag, tgtTag)
                        emitProgress(0, inputs.size, "downloading")
                        val conditions = DownloadConditions.Builder().build()
                        Tasks.await(translator.downloadModelIfNeeded(conditions), 180, TimeUnit.SECONDS)

                        if (cancelSeq.get() != mySeq) {
                            JSONObject().apply {
                                put("ok", false)
                                put("cancelled", true)
                                put("error", "Cancelled by user.")
                            }.toString()
                        } else {
                            val outArr = JSONArray()
                            val total = inputs.size
                            emitProgress(0, total, "translating")
                            for (i in 0 until total) {
                                if (cancelSeq.get() != mySeq) {
                                    throw InterruptedException("Cancelled by user.")
                                }
                                val line = inputs[i].trim()
                                if (line.isEmpty()) {
                                    outArr.put("")
                                } else {
                                    val translated = try {
                                        Tasks.await(translator.translate(line), 15, TimeUnit.SECONDS)
                                    } catch (lineErr: Exception) {
                                        Log.w(TAG, "Line $i translate fallback: ${lineErr.message}")
                                        line
                                    }
                                    outArr.put(translated.trim().ifEmpty { line })
                                }
                                if ((i + 1) % 25 == 0 || i + 1 == total) {
                                    emitProgress(i + 1, total, "translating")
                                }
                            }
                            JSONObject().apply {
                                put("ok", true)
                                put("sourceLang", srcTag)
                                put("targetLang", tgtTag)
                                put("items", outArr)
                            }.toString()
                        }
                    }
                }
            } catch (e: InterruptedException) {
                JSONObject().apply {
                    put("ok", false)
                    put("cancelled", true)
                    put("error", "Cancelled by user.")
                }.toString()
            } catch (e: Throwable) {
                Log.w(TAG, "translateBatchAsync failed: ${e.message}")
                JSONObject().apply {
                    put("ok", false)
                    put("error", e.message ?: "Local translation error")
                }.toString()
            }
            postJs("if (window.__onNativeAsyncResult) window.__onNativeAsyncResult($reqId, true, ${JSONObject.quote(resultJson)});")
        }
    }

    fun release() {
        cancelSeq.incrementAndGet()
        clients.values.forEach {
            try { it.close() } catch (_: Exception) {}
        }
        clients.clear()
        try { executor.shutdownNow() } catch (_: Exception) {}
    }
}
