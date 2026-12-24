package com.fromsub.app.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.coroutines.coroutineContext
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.random.Random

data class TranscriptionResult(
    val segments: List<RawSegment>,
    val words: List<SubWord>,
    val detectedLanguage: String = ""
)

data class VoiceSummaryResult(
    val title: String,
    val summary: String,
    val actionItems: List<String>,
    val keyDates: List<String>,
    val tags: List<String>,
    val translatedTranscript: String = ""
)

object AiClients {

    val httpClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(90, TimeUnit.SECONDS)
            .writeTimeout(90, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }

    private val longUploadClient: OkHttpClient by lazy {
        httpClient.newBuilder()
            .readTimeout(300, TimeUnit.SECONDS)
            .writeTimeout(300, TimeUnit.SECONDS)
            .build()
    }

    private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
    private val WAV_MEDIA = "audio/wav".toMediaType()
    private val FALLBACK_GEMINI_MODELS = listOf(
        "gemini-4-hydrogen",
        "gemini-4-argon",
        "gemini-3.8-flash",
        "gemini-2.5-flash",
        "gemini-2.0-flash"
    )
    private val VISUAL_QUESTION_RE = Regex(
        """\b(frame|screen|see|look|show|color|wear|wearing|written|read|scene|image|picture|photo|appear|happening|on\s+screen)\b|(?:кадр|экран|видиш|видно|показ|цвет|одет|написан|картинк|изображ|сцен|сейчас\s+в)""",
        RegexOption.IGNORE_CASE
    )
    private val JSON_FENCE_START = Regex("""^```(?:json)?\s*""", RegexOption.IGNORE_CASE)
    private val JSON_FENCE_END = Regex("""\s*```$""")

    fun shouldAttachVideoFrame(questionText: String, forceVisual: Boolean = false): Boolean {
        return forceVisual || VISUAL_QUESTION_RE.containsMatchIn(questionText)
    }

    fun normalizeWavBytes(raw: ByteArray, knownPeak: Int? = null): ByteArray {
        if (knownPeak != null && (knownPeak >= 3500 || (knownPeak in 1..7))) return raw
        if (raw.size < 44) return raw
        return try {
            val bb = ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN)
            if (raw[0] != 'R'.code.toByte() || raw[1] != 'I'.code.toByte() ||
                raw[2] != 'F'.code.toByte() || raw[3] != 'F'.code.toByte()
            ) return raw

            var bits = 0
            var dataOff = -1
            var dataLen = 0
            var offset = 12
            while (offset + 8 <= raw.size) {
                val id = String(raw, offset, 4, Charsets.US_ASCII)
                val size = bb.getInt(offset + 4)
                val body = offset + 8
                if (id == "fmt " && body + 16 <= raw.size) {
                    bits = bb.getShort(body + 14).toInt() and 0xFFFF
                } else if (id == "data") {
                    dataOff = body
                    dataLen = min(size.coerceAtLeast(0), raw.size - body)
                    break
                }
                offset = body + size + (size and 1)
            }
            if (bits != 16 || dataOff < 0) return raw
            val sampleCount = dataLen / 2
            if (sampleCount < 160) return raw

            var peak = 0
            var i = 0
            while (i < sampleCount) {
                val s = abs(bb.getShort(dataOff + i * 2).toInt())
                if (s > peak) {
                    peak = s
                    if (peak >= 3500) return raw
                }
                i += 8
            }
            if (peak < 8 || peak >= 3500) return raw
            val gain = min(8.0, (0.9 * 32767.0) / peak.toDouble())
            if (gain <= 1.05) return raw

            val out = raw.copyOf()
            val outBb = ByteBuffer.wrap(out).order(ByteOrder.LITTLE_ENDIAN)
            for (idx in 0 until sampleCount) {
                val pos = dataOff + idx * 2
                val v = (outBb.getShort(pos).toInt() * gain).roundToInt().coerceIn(-32768, 32767)
                outBb.putShort(pos, v.toShort())
            }
            out
        } catch (e: Exception) {
            DiagnosticsLog.logWarn("wav.normalize", e)
            raw
        }
    }

    private fun jitterMs(baseMs: Long): Long = (baseMs * (0.8 + Random.nextDouble() * 0.4)).toLong().coerceAtLeast(250L)

    private suspend fun executeCancellable(client: OkHttpClient, request: Request): Response = withContext(Dispatchers.IO) {
        coroutineContext.ensureActive()
        val call = client.newCall(request)
        try {
            call.execute()
        } catch (e: IOException) {
            if (call.isCanceled()) throw CancellationException("Cancelled by user.")
            throw e
        }
    }

    private suspend fun fetchGroqWithRotation(
        keyPool: KeyPool,
        retries: Int = 5,
        onStatus: (String) -> Unit = {},
        buildRequest: (String) -> Request
    ): Pair<Int, String> {
        var lastErr: Throwable? = null
        val totalKeys = max(1, keyPool.getKeys().size)
        var rotatedCount = 0
        var invalidSwitches = 0

        var attempt = 0
        while (attempt <= retries) {
            coroutineContext.ensureActive()
            var picked = keyPool.pickKey()
            if (picked.allInvalid || picked.key.isBlank()) {
                throw IOException("All configured Groq API keys are invalid or rejected (401).")
            }
            if (picked.allLimited && picked.waitMs > 0L) {
                val waitSec = max(1, ceil(picked.waitMs / 1000.0).toInt())
                onStatus("⏳ Rate limit on all keys. Waiting ${waitSec}s...")
                delay(picked.waitMs)
                picked = keyPool.pickKey()
                if (picked.allInvalid || picked.key.isBlank()) {
                    throw IOException("All configured Groq API keys are invalid or rejected (401).")
                }
            }
            val currentKey = picked.key
            try {
                val (code, bodyStr, retryAfter) = executeCancellable(httpClient, buildRequest(currentKey)).use { res ->
                    Triple(
                        res.code,
                        res.body?.string().orEmpty(),
                        res.header("retry-after")?.toIntOrNull() ?: 0
                    )
                }
                if (code == 401) {
                    keyPool.markInvalid(currentKey)
                    DiagnosticsLog.logWarn("groq.auth", "Key rejected with HTTP 401")
                    if (keyPool.hasValidKeys() && invalidSwitches < totalKeys) {
                        invalidSwitches++
                        onStatus("🔑 Key rejected (401). Switching key...")
                        continue
                    }
                    return code to bodyStr
                }
                if (code == 429) {
                    val cooldownSec = if (retryAfter > 0) retryAfter else ceil(1200.0 * 2.0.pow(attempt) / 1000.0).toInt()
                    keyPool.markRateLimited(currentKey, cooldownSec)
                    if (rotatedCount < totalKeys - 1) {
                        rotatedCount++
                        onStatus("🔄 Key rate-limited. Trying another key...")
                        continue
                    }
                    if (attempt < retries) {
                        rotatedCount = 0
                        val waitSec = max(1, cooldownSec)
                        onStatus("⏳ Rate limit. Waiting ${waitSec}s (${attempt + 1}/$retries)...")
                        delay(jitterMs(waitSec * 1000L))
                        attempt++
                        continue
                    }
                }
                if ((code == 502 || code == 503) && attempt < retries) {
                    rotatedCount = 0
                    val waitSec = max(1, ceil(1200.0 * 2.0.pow(attempt) / 1000.0).toInt())
                    onStatus("⏳ Server busy ($code). Retrying in ${waitSec}s...")
                    delay(jitterMs(waitSec * 1000L))
                    attempt++
                    continue
                }
                return code to bodyStr
            } catch (ce: CancellationException) {
                throw ce
            } catch (e: Exception) {
                DiagnosticsLog.logWarn("groq.fetch", e)
                lastErr = e
                if (attempt < retries) {
                    onStatus("🌐 Network error. Retrying...")
                    delay(jitterMs(2000L))
                }
            }
            attempt++
        }
        throw lastErr ?: IOException("Network unavailable")
    }

    suspend fun sendToGroq(
        wavBytes: ByteArray,
        filename: String,
        model: String,
        promptHint: String,
        keyPool: KeyPool,
        hallucinationFilter: Boolean = true,
        chunkPeak: Int? = null,
        onStatus: (String) -> Unit = {}
    ): TranscriptionResult {
        val normalized = normalizeWavBytes(wavBytes, chunkPeak)
        val effectiveModel = if (model == "auto" || model.isBlank()) "whisper-large-v3-turbo" else model
        val (code, bodyStr) = fetchGroqWithRotation(keyPool, retries = 5, onStatus = onStatus) { key ->
            val mb = MultipartBody.Builder().setType(MultipartBody.FORM)
                .addFormDataPart("file", filename, normalized.toRequestBody(WAV_MEDIA))
                .addFormDataPart("model", effectiveModel)
                .addFormDataPart("temperature", "0")
                .addFormDataPart("response_format", "verbose_json")
                .addFormDataPart("timestamp_granularities[]", "word")
                .addFormDataPart("timestamp_granularities[]", "segment")
            if (promptHint.isNotBlank()) {
                mb.addFormDataPart("prompt", promptHint.takeLast(220))
            }
            Request.Builder()
                .url("https://api.groq.com/openai/v1/audio/transcriptions")
                .header("Authorization", "Bearer $key")
                .post(mb.build())
                .build()
        }

        if (code !in 200..299) {
            when (code) {
                401 -> throw IOException("Invalid Groq API key.")
                413 -> throw IOException("File too large to upload.")
                429 -> throw IOException("Rate limit reached. Wait a moment or add another Groq key.")
                else -> throw IOException("Groq server error (HTTP $code).")
            }
        }

        val data = JSONObject(bodyStr)
        val rawSegsArr = data.optJSONArray("segments") ?: JSONArray()
        val rawWordsArr = data.optJSONArray("words") ?: JSONArray()

        val rawSegs = mutableListOf<RawSegment>()
        for (i in 0 until rawSegsArr.length()) {
            val o = rawSegsArr.optJSONObject(i) ?: continue
            rawSegs.add(
                RawSegment(
                    start = o.optDouble("start", 0.0),
                    end = o.optDouble("end", 0.0),
                    text = o.optString("text", ""),
                    noSpeechProb = if (o.has("no_speech_prob")) o.optDouble("no_speech_prob") else null,
                    avgLogprob = if (o.has("avg_logprob")) o.optDouble("avg_logprob") else null,
                    compressionRatio = if (o.has("compression_ratio")) o.optDouble("compression_ratio") else null
                )
            )
        }
        val rawWords = mutableListOf<SubWord>()
        for (i in 0 until rawWordsArr.length()) {
            val o = rawWordsArr.optJSONObject(i) ?: continue
            val w = o.optString("word", "").trim()
            val s = o.optDouble("start", Double.NaN)
            val e = o.optDouble("end", Double.NaN)
            if (w.isNotEmpty() && s.isFinite() && e.isFinite()) {
                rawWords.add(SubWord(w, s, max(e, s + 0.04)))
            }
        }

        val validSegments = mutableListOf<RawSegment>()
        val rejectedSegments = mutableListOf<RawSegment>()
        for (s in rawSegs) {
            if (SubtitlesEngine.isWhisperHallucination(s, hallucinationFilter)) rejectedSegments.add(s)
            else validSegments.add(s)
        }

        fun inRange(mid: Double, seg: RawSegment, margin: Double): Boolean =
            seg.start.isFinite() && seg.end.isFinite() && mid >= seg.start - margin && mid <= seg.end + margin

        val filteredWords = if (rejectedSegments.isNotEmpty()) {
            rawWords.filter { w ->
                val mid = (w.start + w.end) * 0.5
                validSegments.any { inRange(mid, it, 0.02) } || !rejectedSegments.any { inRange(mid, it, 0.02) }
            }
        } else rawWords

        fun groupWords(list: List<SubWord>): List<RawSegment> {
            val grouped = mutableListOf<RawSegment>()
            val cur = mutableListOf<SubWord>()
            fun flush() {
                if (cur.isEmpty()) return
                val st = cur.first().start
                val en = max(cur.last().end, st + 0.05)
                val txt = cur.joinToString(" ") { it.word }.trim()
                if (txt.isNotEmpty()) {
                    val seg = RawSegment(st, en, txt)
                    if (!SubtitlesEngine.isWhisperHallucination(seg, hallucinationFilter)) grouped.add(seg)
                }
                cur.clear()
            }
            for (i in list.indices) {
                val w = list[i]
                cur.add(w)
                if (i == list.lastIndex) {
                    flush()
                    break
                }
                val pause = list[i + 1].start - w.end
                val strong = Regex("""[.!?…]$""").containsMatchIn(w.word) && cur.size >= 5
                if (pause >= 0.8 || strong || cur.size >= 14) flush()
            }
            return grouped
        }

        if (rawSegs.isEmpty()) {
            if (filteredWords.isNotEmpty()) {
                validSegments.addAll(groupWords(filteredWords))
            } else {
                val fallback = data.optString("text", "").trim()
                val dur = max(0.5, data.optDouble("duration", 5.0))
                val seg = RawSegment(0.0, dur, fallback)
                if (fallback.isNotEmpty() && !SubtitlesEngine.isWhisperHallucination(seg, hallucinationFilter)) {
                    validSegments.add(seg)
                }
            }
        } else if (filteredWords.isNotEmpty()) {
            val uncovered = filteredWords.filter { w ->
                val mid = (w.start + w.end) * 0.5
                !validSegments.any { inRange(mid, it, 0.15) } && !rejectedSegments.any { inRange(mid, it, 0.15) }
            }
            if (uncovered.isNotEmpty()) {
                val recovered = groupWords(uncovered)
                if (recovered.isNotEmpty()) {
                    validSegments.addAll(recovered)
                    validSegments.sortBy { it.start }
                }
            }
        }

        return TranscriptionResult(validSegments, filteredWords, data.optString("language", ""))
    }

    private fun stripJsonFence(raw: String): String {
        return raw.trim()
            .replace(JSON_FENCE_START, "")
            .replace(JSON_FENCE_END, "")
            .trim()
    }

    private suspend fun requestGroqTranslationBatch(
        payload: JSONArray,
        prevContext: List<String>,
        targetLang: String,
        modelName: String,
        keyPool: KeyPool,
        onStatus: (String) -> Unit
    ): Pair<Int, String> {
        val ctxHint = if (prevContext.isNotEmpty()) {
            "\nPrevious lines for context only (DO NOT include in output): ${JSONArray(prevContext)}"
        } else ""
        val sysPrompt = "You are a professional subtitle translator. Translate the \"text\" field of each item into $targetLang. " +
            "Keep the exact same \"id\" numbers, preserve natural flow and gender agreement using context, and return ONLY valid JSON: " +
            "{\"items\":[{\"id\":0,\"text\":\"...\"}]}. Do not merge, skip, or split items.$ctxHint"

        val bodyObj = JSONObject().apply {
            put("model", modelName)
            if (modelName.startsWith("openai/gpt-oss")) put("reasoning_effort", "low")
            put("temperature", 0.1)
            put("response_format", JSONObject().put("type", "json_object"))
            put("messages", JSONArray().apply {
                put(JSONObject().put("role", "system").put("content", sysPrompt))
                put(JSONObject().put("role", "user").put("content", JSONObject().put("items", payload).toString()))
            })
        }
        val bodyText = bodyObj.toString()
        return fetchGroqWithRotation(keyPool, retries = 3, onStatus = onStatus) { key ->
            Request.Builder()
                .url("https://api.groq.com/openai/v1/chat/completions")
                .header("Authorization", "Bearer $key")
                .post(bodyText.toRequestBody(JSON_MEDIA))
                .build()
        }
    }

    private suspend fun requestGeminiTranslationBatch(
        payload: JSONArray,
        prevContext: List<String>,
        targetLang: String,
        geminiKey: String,
        geminiModel: String
    ): Pair<Int, String> {
        val ctxHint = if (prevContext.isNotEmpty()) {
            "\nPrevious lines for context only (DO NOT include in output): ${JSONArray(prevContext)}"
        } else ""
        val sysPrompt = "You are a professional subtitle translator. Translate the \"text\" field of each item into $targetLang. " +
            "Keep the exact same \"id\" numbers, preserve natural flow and gender agreement using context, and return ONLY valid JSON: " +
            "{\"items\":[{\"id\":0,\"text\":\"...\"}]}. Do not merge, skip, or split items.$ctxHint"
        val model = geminiModel.ifBlank { "gemini-2.5-flash" }
        val genCfg = JSONObject().apply {
            put("responseMimeType", "application/json")
            put("temperature", 0.1)
            if (model.startsWith("gemini-4")) {
                put("thinkingConfig", JSONObject().put("thinkingLevel", "LOW").put("includeThoughts", false))
            }
        }
        val bodyObj = JSONObject().apply {
            put("systemInstruction", JSONObject().put("parts", JSONArray().put(JSONObject().put("text", sysPrompt))))
            put("contents", JSONArray().put(
                JSONObject().put("role", "user").put("parts", JSONArray().put(
                    JSONObject().put("text", JSONObject().put("items", payload).toString())
                ))
            ))
            put("generationConfig", genCfg)
        }
        val url = "https://generativelanguage.googleapis.com/v1beta/models/${URLEncoder.encode(model, "UTF-8")}:generateContent"
        val req = Request.Builder()
            .url(url)
            .header("x-goog-api-key", geminiKey)
            .post(bodyObj.toString().toRequestBody(JSON_MEDIA))
            .build()
        executeCancellable(httpClient, req).use { res ->
            return res.code to (res.body?.string().orEmpty())
        }
    }

    suspend fun translateCuesBatch(
        batch: List<SubCue>,
        prevContext: List<String>,
        targetLang: String,
        primaryModel: String,
        keyPool: KeyPool,
        geminiKey: String = "",
        geminiModel: String = "gemini-2.5-flash",
        onStatus: (String) -> Unit = {}
    ): Pair<List<SubCue>, Int> {
        if (batch.isEmpty()) return emptyList<SubCue>() to 0
        if (batch.size > 60) {
            val out = ArrayList<SubCue>(batch.size)
            var totalFailed = 0
            var i = 0
            while (i < batch.size) {
                val end = min(i + 50, batch.size)
                val slice = batch.subList(i, end)
                val subPrev = if (i >= 2) batch.subList(i - 2, i).map { it.text } else prevContext
                val (resSlice, f) = translateCuesBatch(slice, subPrev, targetLang, primaryModel, keyPool, geminiKey, geminiModel, onStatus)
                out.addAll(resSlice)
                totalFailed += f
                i = end
            }
            return out to totalFailed
        }

        val payload = JSONArray()
        batch.forEachIndexed { idx, cue ->
            payload.put(JSONObject().put("id", idx).put("text", cue.text))
        }
        val hasGroq = keyPool.getKeys().isNotEmpty()
        val fallbackModel = "openai/gpt-oss-20b"
        val out = batch.toMutableList()
        var failed = batch.size

        try {
            val parsed: JSONObject? = if (!hasGroq && geminiKey.isNotBlank()) {
                val (code, raw) = requestGeminiTranslationBatch(payload, prevContext, targetLang, geminiKey, geminiModel)
                if (code in 200..299) {
                    val txt = extractGeminiCandidateText(JSONObject(raw))
                    JSONObject(stripJsonFence(txt).ifEmpty { "{}" })
                } else null
            } else {
                var (code, raw) = requestGroqTranslationBatch(payload, prevContext, targetLang, primaryModel, keyPool, onStatus)
                if (code !in 200..299 && primaryModel != fallbackModel) {
                    val fb = requestGroqTranslationBatch(payload, prevContext, targetLang, fallbackModel, keyPool, onStatus)
                    code = fb.first; raw = fb.second
                }
                if (code in 200..299) {
                    val content = JSONObject(raw)
                        .optJSONArray("choices")?.optJSONObject(0)
                        ?.optJSONObject("message")?.optString("content", "")
                        .orEmpty()
                    JSONObject(stripJsonFence(content).ifEmpty { "{}" })
                } else null
            }

            if (parsed != null) {
                val items = parsed.optJSONArray("items")
                val received = HashSet<Int>()
                if (items != null) {
                    for (i in 0 until items.length()) {
                        val item = items.optJSONObject(i) ?: continue
                        val id = item.optInt("id", -1)
                        val txt = item.optString("text", "").trim()
                        if (id in out.indices && txt.isNotEmpty()) {
                            received.add(id)
                            val orig = out[id]
                            if (txt != orig.text) {
                                out[id] = SubtitlesEngine.distributeWords(orig.copy(text = txt), orig.words)
                            }
                        }
                    }
                }
                failed = batch.size - received.size
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (e: Exception) {
            DiagnosticsLog.logWarn("groq.translate", e)
            failed = batch.size
        }

        return out to failed
    }

    suspend fun translateAllParallel(
        cues: List<SubCue>,
        targetLang: String,
        primaryModel: String,
        keyPool: KeyPool,
        geminiKey: String = "",
        geminiModel: String = "gemini-2.5-flash",
        concurrency: Int = 6,
        onProgress: (doneBatches: Int, totalBatches: Int, fromLine: Int, toLine: Int) -> Unit = { _, _, _, _ -> },
        onStatus: (String) -> Unit = {}
    ): Pair<List<SubCue>, Int> = coroutineScope {
        if (cues.isEmpty()) return@coroutineScope emptyList<SubCue>() to 0
        val batchSize = 50
        data class BatchJob(val idx: Int, val start: Int, val slice: List<SubCue>, val prev: List<String>)
        val jobs = mutableListOf<BatchJob>()
        var idx = 0
        var pos = 0
        while (pos < cues.size) {
            val end = min(pos + batchSize, cues.size)
            val prev = if (pos >= 2) cues.subList(pos - 2, pos).map { it.text } else emptyList()
            jobs.add(BatchJob(idx++, pos, cues.subList(pos, end), prev))
            pos = end
        }
        val sem = Semaphore(concurrency.coerceAtLeast(1))
        val doneCounter = AtomicInteger(0)
        val totalFailed = AtomicInteger(0)
        val results = jobs.map { job ->
            async(Dispatchers.IO) {
                sem.withPermit {
                    coroutineContext.ensureActive()
                    val (translated, failed) = translateCuesBatch(
                        job.slice, job.prev, targetLang, primaryModel, keyPool, geminiKey, geminiModel, onStatus
                    )
                    totalFailed.addAndGet(failed)
                    val done = doneCounter.incrementAndGet()
                    onProgress(done, jobs.size, job.start + 1, min(job.start + batchSize, cues.size))
                    job.idx to translated
                }
            }
        }.awaitAll().sortedBy { it.first }

        val merged = ArrayList<SubCue>(cues.size)
        for ((_, part) in results) merged.addAll(part)
        merged to totalFailed.get()
    }

    private suspend fun callGroqJson(
        systemPrompt: String,
        userContent: String,
        keyPool: KeyPool,
        primaryModel: String = "openai/gpt-oss-20b",
        fallbackModel: String = "openai/gpt-oss-120b"
    ): JSONObject {
        suspend fun run(modelName: String): Pair<Int, String> {
            val bodyObj = JSONObject().apply {
                put("model", modelName)
                if (modelName.startsWith("openai/gpt-oss")) put("reasoning_effort", "low")
                put("temperature", 0.2)
                put("response_format", JSONObject().put("type", "json_object"))
                put("messages", JSONArray().apply {
                    put(JSONObject().put("role", "system").put("content", systemPrompt))
                    put(JSONObject().put("role", "user").put("content", userContent))
                })
            }
            val bodyStr = bodyObj.toString()
            return fetchGroqWithRotation(keyPool, retries = 3) { key ->
                Request.Builder()
                    .url("https://api.groq.com/openai/v1/chat/completions")
                    .header("Authorization", "Bearer $key")
                    .post(bodyStr.toRequestBody(JSON_MEDIA))
                    .build()
            }
        }
        var (code, raw) = run(primaryModel)
        if (code !in 200..299 && primaryModel != fallbackModel) {
            val fb = run(fallbackModel)
            code = fb.first; raw = fb.second
        }
        if (code !in 200..299) {
            when (code) {
                401 -> throw IOException("Invalid Groq API key.")
                429 -> throw IOException("Rate limit reached. Try again in a moment.")
                else -> throw IOException("Groq AI error (HTTP $code).")
            }
        }
        val content = JSONObject(raw)
            .optJSONArray("choices")?.optJSONObject(0)
            ?.optJSONObject("message")?.optString("content", "")
            .orEmpty()
        return JSONObject(stripJsonFence(content).ifEmpty { "{}" })
    }

    suspend fun explainWordInContext(
        word: String,
        sentence: String,
        originalSentence: String,
        targetLang: String,
        keyPool: KeyPool
    ): WordLookupResult {
        val explainLang = targetLang.ifBlank { "English" }
        val sysPrompt = "You are a concise, brilliant language tutor inside a video player. " +
            "Explain the requested word strictly in $explainLang using the exact scene sentence as context. " +
            "Return ONLY valid JSON with keys: {\"word\":\"...\",\"translation\":\"...\",\"partOfSpeech\":\"...\",\"meaning\":\"...\",\"nuance\":\"...\",\"example\":\"...\"}. " +
            "Keep each field crisp (1 short sentence max)."
        val userJson = JSONObject().apply {
            put("word", word)
            put("sentence", sentence)
            put("originalSentence", originalSentence)
            put("explainIn", explainLang)
        }.toString()
        val p = callGroqJson(sysPrompt, userJson, keyPool)
        return WordLookupResult(
            word = p.optString("word", word).ifBlank { word },
            translation = p.optString("translation", ""),
            partOfSpeech = p.optString("partOfSpeech", ""),
            meaning = p.optString("meaning", ""),
            nuance = p.optString("nuance", ""),
            example = p.optString("example", "")
        )
    }

    suspend fun summarizeVoiceTranscript(
        transcriptText: String,
        targetLang: String,
        forceTranslate: Boolean,
        keyPool: KeyPool
    ): VoiceSummaryResult {
        val outLang = targetLang.ifBlank { "English" }
        val sysPrompt = if (forceTranslate) {
            "You translate and organize a spoken voice memo into an actionable note strictly in $outLang. " +
                "Translate title, summary, actionItems, keyDates, and the full spoken transcript into $outLang. " +
                "Return ONLY valid JSON: {\"title\":\"...\",\"summary\":\"...\",\"actionItems\":[\"...\"],\"keyDates\":[\"...\"],\"tags\":[\"tag1\",\"tag2\"],\"translatedTranscript\":\"...\"}."
        } else {
            "You organize a spoken voice memo or lecture into an actionable note. " +
                "Preserve the speaker's language unless translation is clearly needed; if uncertain write summary in $outLang. " +
                "Return ONLY valid JSON: {\"title\":\"...\",\"summary\":\"...\",\"actionItems\":[\"...\"],\"keyDates\":[\"...\"],\"tags\":[\"tag1\",\"tag2\"]}."
        }
        val p = callGroqJson(sysPrompt, transcriptText.take(14000), keyPool)
        fun strList(key: String): List<String> {
            val arr = p.optJSONArray(key) ?: return emptyList()
            return (0 until arr.length()).mapNotNull { arr.optString(it, "").trim().takeIf { s -> s.isNotEmpty() } }
        }
        return VoiceSummaryResult(
            title = p.optString("title", "Voice Note").ifBlank { "Voice Note" },
            summary = p.optString("summary", ""),
            actionItems = strList("actionItems"),
            keyDates = strList("keyDates"),
            tags = strList("tags").map { it.removePrefix("#").trim() }.filter { it.isNotEmpty() },
            translatedTranscript = p.optString("translatedTranscript", "").trim()
        )
    }

    // ---- Deepgram Prerecorded + Live WebSocket ----

    fun isDeepgramModel(modelId: String): Boolean = modelId == "deepgram-nova-3" || modelId == "deepgram-nova-2"

    fun getDeepgramApiModel(modelId: String): String = when (modelId) {
        "deepgram-nova-2" -> "nova-2"
        else -> "nova-3"
    }

    suspend fun sendToDeepgram(
        audioBytes: ByteArray,
        mimeType: String,
        modelId: String,
        keyPool: KeyPool,
        chunkPeak: Int? = null,
        onStatus: (String) -> Unit = {}
    ): TranscriptionResult {
        val bytes = if (mimeType.contains("wav", ignoreCase = true)) {
            normalizeWavBytes(audioBytes, chunkPeak)
        } else audioBytes
        val apiModel = getDeepgramApiModel(modelId)
        val url = "https://api.deepgram.com/v1/listen?model=$apiModel&smart_format=true&punctuate=true&utterances=true&utt_split=0.8&diarize=true&detect_language=true"
        val mediaType = (mimeType.ifBlank { "audio/wav" }).toMediaType()

        val retries = 3
        val totalKeys = max(1, keyPool.getKeys().size)
        var rotatedCount = 0
        var invalidSwitches = 0
        var lastCode = 0
        var lastBody = ""
        var lastErr: Throwable? = null

        var attempt = 0
        while (attempt <= retries) {
            coroutineContext.ensureActive()
            var picked = keyPool.pickKey()
            if (picked.allInvalid || picked.key.isBlank()) throw IOException("Invalid Deepgram API key.")
            if (picked.allLimited && picked.waitMs > 0L) {
                val waitSec = max(1, ceil(picked.waitMs / 1000.0).toInt())
                onStatus("⏳ Rate limit on all keys. Waiting ${waitSec}s...")
                delay(picked.waitMs)
                picked = keyPool.pickKey()
                if (picked.allInvalid || picked.key.isBlank()) throw IOException("Invalid Deepgram API key.")
            }
            val activeKey = picked.key
            try {
                val req = Request.Builder()
                    .url(url)
                    .header("Authorization", "Token $activeKey")
                    .post(bytes.toRequestBody(mediaType))
                    .build()
                val (resCode, resBody, retryAfter) = executeCancellable(longUploadClient, req).use { res ->
                    Triple(
                        res.code,
                        res.body?.string().orEmpty(),
                        res.header("retry-after")?.toIntOrNull() ?: 0
                    )
                }
                lastCode = resCode
                lastBody = resBody
                if ((lastCode == 401 || lastCode == 402)) {
                    keyPool.markInvalid(activeKey)
                    if (keyPool.hasValidKeys() && invalidSwitches < totalKeys) {
                        invalidSwitches++
                        onStatus("🔑 Key rejected ($lastCode). Switching key...")
                        continue
                    }
                    break
                }
                if (lastCode == 429) {
                    val waitSec = max(1, if (retryAfter > 0) retryAfter else ceil(2.0.pow(attempt + 1)).toInt())
                    keyPool.markRateLimited(activeKey, waitSec)
                    if (rotatedCount < totalKeys - 1) {
                        rotatedCount++
                        onStatus("🔄 Key rate-limited. Trying another key...")
                        continue
                    }
                    if (attempt < retries) {
                        rotatedCount = 0
                        onStatus("⏳ Rate limit. Waiting ${waitSec}s...")
                        delay(waitSec * 1000L)
                        attempt++
                        continue
                    }
                }
                if ((lastCode == 502 || lastCode == 503) && attempt < retries) {
                    rotatedCount = 0
                    val waitSec = max(1, ceil(2.0.pow(attempt + 1)).toInt())
                    onStatus("⏳ Server busy ($lastCode). Retrying in ${waitSec}s...")
                    delay(waitSec * 1000L)
                    attempt++
                    continue
                }
                break
            } catch (ce: CancellationException) {
                throw ce
            } catch (e: Exception) {
                DiagnosticsLog.logWarn("deepgram.fetch", e)
                lastErr = e
                if (attempt < retries) {
                    onStatus("🌐 Network error. Retrying...")
                    delay(2000L)
                }
            }
            attempt++
        }

        if (lastCode == 0) throw lastErr ?: IOException("Network unavailable")
        if (lastCode !in 200..299) {
            when (lastCode) {
                401 -> throw IOException("Invalid Deepgram API key.")
                402 -> throw IOException("Deepgram account balance exhausted.")
                413 -> throw IOException("File too large for Deepgram.")
                429 -> throw IOException("Deepgram rate limit reached.")
                else -> throw IOException("Deepgram server error (HTTP $lastCode).")
            }
        }
        return parseDeepgramPrerecordedResponse(JSONObject(lastBody))
    }

    fun parseDeepgramPrerecordedResponse(data: JSONObject): TranscriptionResult {
        val results = data.optJSONObject("results") ?: JSONObject()
        val channel = results.optJSONArray("channels")?.optJSONObject(0) ?: JSONObject()
        val alt = channel.optJSONArray("alternatives")?.optJSONObject(0) ?: JSONObject()

        fun expandWords(arr: JSONArray?): List<SubWord> {
            if (arr == null || arr.length() == 0) return emptyList()
            val out = mutableListOf<SubWord>()
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val txt = o.optString("punctuated_word", "").ifBlank { o.optString("word", "") }.trim()
                val st = o.optDouble("start", Double.NaN)
                val enRaw = o.optDouble("end", Double.NaN)
                if (txt.isEmpty() || !st.isFinite() || !enRaw.isFinite()) continue
                val en = if (enRaw > st) enRaw else st + 0.08
                val sp = if (o.has("speaker") && !o.isNull("speaker")) o.optInt("speaker") else null
                val parts = txt.split(Regex("""\s+""")).filter { it.isNotEmpty() }
                if (parts.size <= 1) {
                    out.add(SubWord(txt, st, en, sp))
                } else {
                    val weights = parts.map { p -> max(1, p.replace(Regex("""[^\p{L}\p{N}]"""), "").length) }
                    val totalW = weights.sum().coerceAtLeast(1).toDouble()
                    val dur = max(0.05 * parts.size, en - st)
                    var acc = 0.0
                    parts.forEachIndexed { pi, p ->
                        val ws = st + (acc / totalW) * dur
                        acc += weights[pi]
                        val we = max(ws + 0.03, st + (acc / totalW) * dur)
                        out.add(SubWord(p, ws, we, sp))
                    }
                }
            }
            out.sortBy { it.start }
            for (i in 1 until out.size) {
                var s = out[i].start
                var e = out[i].end
                if (s < out[i - 1].start) s = out[i - 1].start
                if (e <= s) e = s + 0.05
                out[i] = out[i].copy(start = s, end = e)
            }
            return out
        }

        fun groupWords(words: List<SubWord>): List<RawSegment> {
            val segs = mutableListOf<RawSegment>()
            val cur = mutableListOf<SubWord>()
            fun flush() {
                if (cur.isEmpty()) return
                val slice = cur.toList()
                val st = slice.first().start
                val en = max(slice.last().end, st + 0.05)
                val sp = slice.firstNotNullOfOrNull { it.speaker }
                segs.add(RawSegment(st, en, slice.joinToString(" ") { it.word }, slice, sp))
                cur.clear()
            }
            for (i in words.indices) {
                val w = words[i]
                cur.add(w)
                if (i == words.lastIndex) { flush(); break }
                val next = words[i + 1]
                val spChanged = w.speaker != null && next.speaker != null && w.speaker != next.speaker
                val pause = next.start - w.end
                val strong = Regex("""[.!?…]$""").containsMatchIn(w.word) && cur.size >= 5
                if (spChanged || pause >= 0.8 || strong || cur.size >= 14) flush()
            }
            return segs
        }

        val words = expandWords(alt.optJSONArray("words"))
        val utterances = results.optJSONArray("utterances")
        val segments = mutableListOf<RawSegment>()

        if (utterances != null && utterances.length() > 0) {
            val ranges = mutableListOf<Pair<Double, Double>>()
            for (i in 0 until utterances.length()) {
                val utt = utterances.optJSONObject(i) ?: continue
                val uWords = expandWords(utt.optJSONArray("words"))
                val uttSp = if (utt.has("speaker") && !utt.isNull("speaker")) utt.optInt("speaker") else null
                if (uWords.isNotEmpty()) {
                    val cur = mutableListOf<SubWord>()
                    var curSp = uWords.first().speaker
                    fun pushRun() {
                        if (cur.isEmpty()) return
                        val sl = cur.toList()
                        val st = sl.first().start
                        val en = max(sl.last().end, st + 0.05)
                        val txt = sl.joinToString(" ") { it.word }.trim()
                        if (txt.isNotEmpty()) {
                            segments.add(RawSegment(st, en, txt, sl, curSp ?: uttSp))
                            ranges.add((st - 0.05) to (en + 0.05))
                        }
                        cur.clear()
                    }
                    for (w in uWords) {
                        if (cur.isNotEmpty() && w.speaker != null && curSp != null && w.speaker != curSp) {
                            pushRun()
                            cur.add(w)
                            curSp = w.speaker
                        } else {
                            if (curSp == null && w.speaker != null) curSp = w.speaker
                            cur.add(w)
                        }
                    }
                    pushRun()
                } else {
                    val st = utt.optDouble("start", Double.NaN)
                    val en = utt.optDouble("end", Double.NaN)
                    val txt = utt.optString("transcript", "").trim()
                    if (txt.isNotEmpty() && st.isFinite() && en.isFinite()) {
                        val safeEn = if (en > st) en else st + 0.1
                        segments.add(RawSegment(st, safeEn, txt, speaker = uttSp))
                        ranges.add((st - 0.05) to (safeEn + 0.05))
                    }
                }
            }
            if (words.isNotEmpty()) {
                val uncovered = words.filter { w ->
                    val mid = (w.start + w.end) * 0.5
                    ranges.none { (s, e) -> mid >= s && mid <= e }
                }
                if (uncovered.isNotEmpty()) {
                    segments.addAll(groupWords(uncovered))
                    segments.sortBy { it.start }
                }
            }
        } else if (words.isNotEmpty()) {
            segments.addAll(groupWords(words))
        } else {
            val full = alt.optString("transcript", "").trim()
            if (full.isNotEmpty()) {
                val dur = max(0.5, data.optJSONObject("metadata")?.optDouble("duration", 5.0) ?: 5.0)
                segments.add(RawSegment(0.0, dur, full))
            }
        }

        val detected = channel.optString("detected_language", "").ifBlank {
            alt.optJSONArray("languages")?.optString(0, "").orEmpty()
        }
        return TranscriptionResult(segments, words, detected)
    }

    class DeepgramLiveSession(
        apiKey: String,
        modelId: String,
        private val onTranscript: (fullText: String, isFinal: Boolean) -> Unit,
        private val onOpen: () -> Unit = {},
        private val onError: (String) -> Unit = {}
    ) {
        private val finalParts = mutableListOf<String>()
        @Volatile private var interimText = ""
        @Volatile private var opened = false
        @Volatile private var closed = false
        private val lock = Any()
        private val pending = ArrayDeque<ByteArray>()
        private val ws: WebSocket

        init {
            val apiModel = getDeepgramApiModel(modelId)
            val url = "wss://api.deepgram.com/v1/listen?model=$apiModel&language=multi&smart_format=true&punctuate=true&interim_results=true&endpointing=300&utterance_end_ms=1200&diarize=true&encoding=linear16&sample_rate=16000&channels=1"
            val req = Request.Builder()
                .url(url)
                .header("Authorization", "Token $apiKey")
                .build()
            ws = httpClient.newWebSocket(req, object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    opened = true
                    synchronized(lock) {
                        while (pending.isNotEmpty()) {
                            val chunk = pending.removeFirst()
                            webSocket.send(chunk.toByteString(0, chunk.size))
                        }
                    }
                    onOpen()
                }

                override fun onMessage(webSocket: WebSocket, text: String) {
                    try {
                        val msg = JSONObject(text)
                        if (msg.optString("type") == "Results") {
                            val alt = msg.optJSONObject("channel")
                                ?.optJSONArray("alternatives")
                                ?.optJSONObject(0) ?: return
                            val piece = alt.optString("transcript", "").trim()
                            val isFinal = msg.optBoolean("is_final", false)
                            val combined = synchronized(lock) {
                                if (isFinal) {
                                    if (piece.isNotEmpty()) finalParts.add(piece)
                                    interimText = ""
                                } else {
                                    interimText = piece
                                }
                                buildFullTextLocked()
                            }
                            onTranscript(combined, isFinal)
                        }
                    } catch (e: Exception) {
                        DiagnosticsLog.logWarn("deepgram.wsMsg", e)
                    }
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                    closed = true
                    DiagnosticsLog.logWarn("deepgram.wsFailure", t)
                    onError(t.message ?: "WebSocket connection failed")
                }

                override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                    closed = true
                }
            })
        }

        private fun buildFullTextLocked(): String {
            val fin = finalParts.joinToString(" ").trim()
            return listOf(fin, interimText).filter { it.isNotBlank() }.joinToString(" ").trim()
        }

        fun sendPcm(bytes: ByteArray, len: Int) {
            if (closed || len <= 0) return
            val copy = bytes.copyOf(len)
            if (opened) {
                ws.send(copy.toByteString(0, copy.size))
            } else {
                synchronized(lock) {
                    if (pending.size >= 64) pending.removeFirst()
                    pending.addLast(copy)
                }
            }
        }

        suspend fun finish(): String {
            if (!closed && opened) {
                runCatching { ws.send("{\"type\":\"Finalize\"}") }
                runCatching { ws.send("{\"type\":\"CloseStream\"}") }
                delay(700L)
            }
            closed = true
            runCatching { ws.close(1000, "done") }
            return synchronized(lock) { buildFullTextLocked() }
        }

        fun abort() {
            closed = true
            synchronized(lock) { pending.clear() }
            runCatching { ws.cancel() }
        }
    }

    // ---- YouTube JSON3 Captions Parser ----

    fun parseYouTubeJson3Captions(data: JSONObject): TranscriptionResult {
        val events = data.optJSONArray("events") ?: return TranscriptionResult(emptyList(), emptyList())
        val segments = mutableListOf<RawSegment>()
        val allWords = mutableListOf<SubWord>()

        for (i in 0 until events.length()) {
            val ev = events.optJSONObject(i) ?: continue
            val tStartMs = ev.optLong("tStartMs", -1L)
            if (tStartMs < 0L) continue
            val segs = ev.optJSONArray("segs") ?: continue
            val evDurMs = max(350L, ev.optLong("dDurationMs", 0L))
            val startSec = tStartMs / 1000.0
            val endSec = max(startSec + 0.1, (tStartMs + evDurMs) / 1000.0)

            val parts = mutableListOf<Pair<String, Double>>()
            val rawText = StringBuilder()
            for (j in 0 until segs.length()) {
                val seg = segs.optJSONObject(j) ?: continue
                val utf8 = seg.optString("utf8", "")
                if (utf8.isEmpty()) continue
                val piece = utf8.replace('\n', ' ')
                rawText.append(piece)
                val tok = piece.trim()
                if (tok.isNotEmpty()) {
                    val offMs = max(0L, seg.optLong("tOffsetMs", 0L))
                    parts.add(tok to ((tStartMs + offMs) / 1000.0))
                }
            }
            val lineText = rawText.toString().replace(Regex("""\s+"""), " ").trim()
            if (lineText.isEmpty()) continue

            val inline = mutableListOf<SubWord>()
            for (k in parts.indices) {
                val (wText, ws) = parts[k]
                val we = if (k + 1 < parts.size) max(ws + 0.04, parts[k + 1].second - 0.01) else max(ws + 0.08, endSec)
                val sw = SubWord(wText, ws, we)
                inline.add(sw)
                allWords.add(sw)
            }
            segments.add(RawSegment(startSec, endSec, lineText, inline))
        }
        return TranscriptionResult(segments, allWords)
    }

    // ---- Gemini Video QA (SSE Streaming + Vision Frame) ----

    fun extractGeminiCandidateText(data: JSONObject): String {
        val parts = data.optJSONArray("candidates")
            ?.optJSONObject(0)
            ?.optJSONObject("content")
            ?.optJSONArray("parts") ?: return ""
        val nonThought = StringBuilder()
        val all = StringBuilder()
        for (i in 0 until parts.length()) {
            val p = parts.optJSONObject(i) ?: continue
            val t = p.optString("text", "")
            if (t.isNotEmpty()) {
                all.append(t)
                if (!p.optBoolean("thought", false)) nonThought.append(t)
            }
        }
        return if (nonThought.isNotEmpty()) nonThought.toString() else all.toString()
    }

    fun buildTranscriptContext(cues: List<SubCue>, maxChars: Int = 120_000): String {
        if (cues.isEmpty()) return "Subtitles have not been generated yet or the video has no subtitles."
        val lines = cues.map { "[${SubtitlesEngine.formatTimeDisplay(it.start)}] ${it.text.trim()}" }
        val full = lines.joinToString("\n")
        if (full.length <= maxChars) return full
        val avgLen = max(24, ceil(full.length.toDouble() / lines.size).toInt())
        val maxLines = max(40, maxChars / avgLen)
        val step = max(2, ceil(lines.size.toDouble() / maxLines).toInt())
        return lines.filterIndexed { idx, _ -> idx % step == 0 }.joinToString("\n").take(maxChars)
    }

    suspend fun streamGeminiVideoQA(
        question: String,
        history: List<AiChatMessage>,
        cues: List<SubCue>,
        currentTimeSec: Double,
        outLang: String,
        geminiKeys: List<String>,
        preferredModel: String,
        frameBase64: String?,
        onChunk: (String) -> Unit
    ): Pair<String, String> = withContext(Dispatchers.IO) {
        val transcript = buildTranscriptContext(cues)
        val curTimeStr = SubtitlesEngine.formatTimeDisplay(currentTimeSec)
        val systemPrompt = "You are a smart in-player video assistant (like YouTube \"Ask about this video\"). " +
            "Reply clearly, concisely, and helpfully in $outLang (matching the user question language if clearer). " +
            "When referencing moments from the video, ALWAYS include clickable timestamps in [MM:SS] format. " +
            "Current player timestamp: [$curTimeStr].\n\nVideo subtitles:\n$transcript"

        val contents = JSONArray()
        history.takeLast(8).forEach { turn ->
            contents.put(
                JSONObject()
                    .put("role", if (turn.isUser) "user" else "model")
                    .put("parts", JSONArray().put(JSONObject().put("text", turn.text)))
            )
        }
        val userParts = JSONArray().put(JSONObject().put("text", question))
        if (!frameBase64.isNullOrBlank()) {
            userParts.put(
                JSONObject().put(
                    "inlineData",
                    JSONObject().put("mimeType", "image/jpeg").put("data", frameBase64)
                )
            )
        }
        contents.put(JSONObject().put("role", "user").put("parts", userParts))

        val candidates = mutableListOf<String>()
        if (preferredModel.isNotBlank()) candidates.add(preferredModel)
        FALLBACK_GEMINI_MODELS.forEach { if (!candidates.contains(it)) candidates.add(it) }

        var lastErr = "Failed to get response from Gemini API."
        for (apiKey in geminiKeys) {
            for (modelId in candidates) {
                coroutineContext.ensureActive()
                val attempt = tryGeminiModel(apiKey, modelId, systemPrompt, contents, allowThinking = true, onChunk = onChunk)
                if (attempt.first != null) {
                    return@withContext attempt.first!! to modelId
                }
                lastErr = attempt.third
                val status = attempt.second
                val invalidKey = (status == 400 && Regex("API_KEY_INVALID|API key not valid", RegexOption.IGNORE_CASE).containsMatchIn(lastErr)) ||
                    status == 401 || status == 403
                if (invalidKey || (geminiKeys.size > 1 && status == 429)) break
            }
        }
        throw IOException(lastErr)
    }

    private suspend fun tryGeminiModel(
        apiKey: String,
        modelId: String,
        systemPrompt: String,
        contents: JSONArray,
        allowThinking: Boolean,
        onChunk: (String) -> Unit
    ): Triple<String?, Int, String> {
        val genCfg = JSONObject().put("temperature", 0.35)
        if (allowThinking && modelId.startsWith("gemini-4")) {
            genCfg.put("thinkingConfig", JSONObject().put("thinkingLevel", "LOW").put("includeThoughts", false))
        }
        val bodyStr = JSONObject()
            .put("systemInstruction", JSONObject().put("parts", JSONArray().put(JSONObject().put("text", systemPrompt))))
            .put("contents", contents)
            .put("generationConfig", genCfg)
            .toString()

        val encodedModel = URLEncoder.encode(modelId, "UTF-8")
        val sseUrl = "https://generativelanguage.googleapis.com/v1beta/models/$encodedModel:streamGenerateContent?alt=sse"
        val req = Request.Builder()
            .url(sseUrl)
            .header("x-goog-api-key", apiKey)
            .post(bodyStr.toRequestBody(JSON_MEDIA))
            .build()

        try {
            executeCancellable(httpClient, req).use { res ->
                if (res.isSuccessful) {
                    val reader = res.body?.charStream()?.buffered()
                    val full = StringBuilder()
                    if (reader != null) {
                        while (true) {
                            coroutineContext.ensureActive()
                            val line = reader.readLine() ?: break
                            val trimmed = line.trim()
                            if (!trimmed.startsWith("data:")) continue
                            val payload = trimmed.removePrefix("data:").trim()
                            if (payload.isEmpty() || payload == "[DONE]") continue
                            runCatching {
                                val piece = extractGeminiCandidateText(JSONObject(payload))
                                if (piece.isNotEmpty()) {
                                    full.append(piece)
                                    onChunk(full.toString())
                                }
                            }
                        }
                    }
                    val finalTxt = full.toString().trim()
                    if (finalTxt.isNotEmpty()) return Triple(finalTxt, 200, "")
                } else {
                    val errRaw = res.body?.string().orEmpty()
                    val errMsg = runCatching {
                        JSONObject(errRaw).optJSONObject("error")?.optString("message", "")
                    }.getOrNull().orEmpty().ifBlank { "HTTP ${res.code}" }
                    if (allowThinking && res.code == 400 &&
                        Regex("thinking|thinkingConfig|thinkingLevel|INVALID_ARGUMENT", RegexOption.IGNORE_CASE).containsMatchIn(errMsg)
                    ) {
                        return tryGeminiModel(apiKey, modelId, systemPrompt, contents, allowThinking = false, onChunk = onChunk)
                    }
                    return Triple(null, res.code, errMsg)
                }
            }
        } catch (ce: CancellationException) {
            throw ce
        } catch (e: Exception) {
            DiagnosticsLog.logWarn("gemini.sse", e)
        }

        // Fallback non-streaming generateContent
        val jsonUrl = "https://generativelanguage.googleapis.com/v1beta/models/$encodedModel:generateContent"
        val req2 = Request.Builder()
            .url(jsonUrl)
            .header("x-goog-api-key", apiKey)
            .post(bodyStr.toRequestBody(JSON_MEDIA))
            .build()
        return executeCancellable(httpClient, req2).use { res ->
            val raw = res.body?.string().orEmpty()
            if (res.isSuccessful) {
                val txt = extractGeminiCandidateText(JSONObject(raw)).trim()
                if (txt.isNotEmpty()) {
                    onChunk(txt)
                    Triple(txt, 200, "")
                } else Triple(null, 500, "Empty response from Gemini.")
            } else {
                val errMsg = runCatching {
                    JSONObject(raw).optJSONObject("error")?.optString("message", "")
                }.getOrNull().orEmpty().ifBlank { "HTTP ${res.code}" }
                if (allowThinking && res.code == 400 &&
                    Regex("thinking|thinkingConfig|thinkingLevel|INVALID_ARGUMENT", RegexOption.IGNORE_CASE).containsMatchIn(errMsg)
                ) {
                    tryGeminiModel(apiKey, modelId, systemPrompt, contents, allowThinking = false, onChunk = onChunk)
                } else {
                    Triple(null, res.code, errMsg)
                }
            }
        }
    }
}
