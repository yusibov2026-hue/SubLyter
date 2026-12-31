package com.fromsub.app

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.os.Build
import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.zip.GZIPInputStream
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.min

class NativeTinyAsr(
    private val context: Context,
    private val postJs: (String) -> Unit
) {
    companion object {
        private const val TAG = "SubLyterTinyASR"
        private const val PRIMARY_BASE_URL = "https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/"
        private const val MIRROR_BASE_URL = "https://dkaraush.github.io/tinyasr/models/"
        private const val VAD_FILE = "silero_vad.onnx"
        private const val LID_FILE = "tinylid.bin"
        private const val PARA_FILE = "tinypar.tpar"
        private const val MAX_CACHED_MODELS = 2
        private const val TARGET_SAMPLE_RATE = 16000
        private val SAFE_FILE_RE = Regex("^[a-zA-Z0-9._-]+$")

        @Volatile
        private var libraryLoaded = false

        init {
            try {
                System.loadLibrary("tinyasr_jni")
                libraryLoaded = true
                Log.i(TAG, "Loaded libtinyasr_jni.so (version=${safeNativeVersion()})")
            } catch (t: Throwable) {
                libraryLoaded = false
                Log.i(TAG, "libtinyasr_jni.so not available, will use WASM fallback: ${t.message}")
            }
        }

        private fun safeNativeVersion(): Int {
            return try {
                nativeVersion()
            } catch (_: Throwable) {
                0
            }
        }

        @JvmStatic
        private external fun nativeVersion(): Int

        @JvmStatic
        private external fun nativePinToBigCores(): Int

        @JvmStatic
        private external fun nativeLoadModel(
            asrPath: String,
            vadPath: String,
            paraPath: String?,
            threads: Int
        ): Long

        @JvmStatic
        private external fun nativeFreeModel(handle: Long)

        @JvmStatic
        private external fun nativeLoadLid(
            lidPath: String,
            vadPath: String?,
            threads: Int
        ): Long

        @JvmStatic
        private external fun nativeFreeLid(handle: Long)

        @JvmStatic
        private external fun nativeDetectLanguage(
            lidHandle: Long,
            pcm: FloatArray,
            candidatesCsv: String?
        ): String?

        @JvmStatic
        private external fun nativeRequestCancel()

        @JvmStatic
        private external fun nativeTranscribeFile(
            handle: Long,
            pcm: FloatArray,
            lang: String,
            glossary: String?,
            beam: Int
        ): String?
    }

    private val modelDir = File(context.filesDir, "tinyasr").apply { mkdirs() }
    private val released = AtomicBoolean(false)
    private val cancelRequested = AtomicBoolean(false)
    private val bigCoreCount = AtomicInteger(0)
    private val modelLock = Any()

    private val modelCache = object : LinkedHashMap<String, Long>(4, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Long>?): Boolean {
            if (size > MAX_CACHED_MODELS && eldest != null) {
                val h = eldest.value
                if (h != 0L && libraryLoaded) {
                    try {
                        nativeFreeModel(h)
                    } catch (_: Throwable) {
                    }
                }
                return true
            }
            return false
        }
    }

    private var lidHandle: Long = 0L

    private val engineExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "SubLyter-TinyASR").apply {
            isDaemon = true
            priority = Thread.NORM_PRIORITY + 1
        }
    }

    private val downloadExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "SubLyter-TinyASR-DL").apply {
            isDaemon = true
        }
    }

    @Volatile
    private var pinnedOnEngineThread = false

    private fun ensurePinnedOnEngineThread(): Int {
        if (!libraryLoaded) return 0
        if (!pinnedOnEngineThread) {
            pinnedOnEngineThread = true
            val big = try {
                nativePinToBigCores()
            } catch (t: Throwable) {
                Log.w(TAG, "pin_to_big_cores failed: ${t.message}")
                0
            }
            bigCoreCount.set(big)
            Log.i(TAG, "Pinned TinyASR worker thread; big cores=$big")
        }
        val b = bigCoreCount.get()
        return if (b > 0) b else min(2, Runtime.getRuntime().availableProcessors().coerceAtLeast(1))
    }

    private fun resolveSafeFile(name: String): File? {
        if (name.isBlank() || !SAFE_FILE_RE.matches(name) || name.contains("..")) return null
        val f = File(modelDir, name)
        return if (f.parentFile?.canonicalPath == modelDir.canonicalPath) f else null
    }

    private fun isNativeReady(): Boolean = libraryLoaded && safeNativeVersion() > 0

    fun getStatusJson(): String {
        val downloaded = JSONArray()
        val files = modelDir.listFiles() ?: emptyArray()
        var totalBytes = 0L
        for (f in files) {
            if (f.isFile && !f.name.endsWith(".tmp") && f.length() > 0) {
                downloaded.put(
                    JSONObject()
                        .put("name", f.name)
                        .put("bytes", f.length())
                )
                totalBytes += f.length()
            }
        }
        val big = bigCoreCount.get()
        val fallbackThreads = min(2, Runtime.getRuntime().availableProcessors().coerceAtLeast(1))
        val obj = JSONObject()
            .put("nativeAvailable", isNativeReady())
            .put("version", if (libraryLoaded) safeNativeVersion() else 0)
            .put("threads", if (big > 0) big else fallbackThreads)
            .put("bigCores", big)
            .put("totalBytes", totalBytes)
            .put("files", downloaded)
        return obj.toString()
    }

    private fun emitDownloadProgress(
        reqId: Int,
        file: String,
        loaded: Long,
        total: Long,
        index: Int,
        count: Int
    ) {
        if (released.get()) return
        val payload = JSONObject()
            .put("reqId", reqId)
            .put("file", file)
            .put("loaded", loaded)
            .put("total", total)
            .put("index", index)
            .put("count", count)
        postJs("if (window.__onTinyAsrDownloadProgress) window.__onTinyAsrDownloadProgress($payload);")
    }

    private fun finishAsync(reqId: Int, ok: Boolean, payload: String) {
        if (released.get()) return
        postJs("if (window.__onNativeAsyncResult) window.__onNativeAsyncResult($reqId, $ok, ${JSONObject.quote(payload)});")
    }

    fun downloadFilesAsync(reqId: Int, filesJson: String) {
        if (released.get()) {
            finishAsync(reqId, false, "TinyASR released")
            return
        }
        downloadExecutor.execute {
            try {
                val arr = JSONArray(filesJson)
                val targets = ArrayList<String>(arr.length())
                for (i in 0 until arr.length()) {
                    val name = arr.optString(i, "").trim()
                    if (name.isNotEmpty() && SAFE_FILE_RE.matches(name) && !name.contains("..")) {
                        targets.add(name)
                    }
                }
                if (targets.isEmpty()) {
                    finishAsync(reqId, true, JSONObject().put("ok", true).put("downloaded", JSONArray()).toString())
                    return@execute
                }
                val done = JSONArray()
                for ((idx, name) in targets.withIndex()) {
                    val dest = resolveSafeFile(name) ?: throw IllegalArgumentException("Invalid file name: $name")
                    if (dest.exists() && dest.length() > 0) {
                        emitDownloadProgress(reqId, name, dest.length(), dest.length(), idx, targets.size)
                        done.put(name)
                        continue
                    }
                    if (name == PARA_FILE) {
                        try {
                            downloadSingleFile(reqId, name, dest, idx, targets.size)
                            done.put(name)
                        } catch (t: Throwable) {
                            Log.w(TAG, "Optional file $name skipped: ${t.message}")
                        }
                    } else {
                        downloadSingleFile(reqId, name, dest, idx, targets.size)
                        done.put(name)
                    }
                }
                finishAsync(
                    reqId,
                    true,
                    JSONObject().put("ok", true).put("downloaded", done).toString()
                )
            } catch (t: Throwable) {
                Log.w(TAG, "downloadFilesAsync failed: ${t.message}")
                finishAsync(reqId, false, t.message ?: "Download failed")
            }
        }
    }

    private fun downloadSingleFile(
        reqId: Int,
        fileName: String,
        dest: File,
        index: Int,
        count: Int
    ) {
        val candidates = listOf(
            "$PRIMARY_BASE_URL$fileName.gz",
            "$PRIMARY_BASE_URL$fileName",
            "$MIRROR_BASE_URL$fileName.gz",
            "$MIRROR_BASE_URL$fileName"
        )
        var lastError: Throwable? = null
        val tmp = File(modelDir, "$fileName.tmp")
        for (urlStr in candidates) {
            var conn: HttpURLConnection? = null
            try {
                if (tmp.exists()) tmp.delete()
                conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 20_000
                    readTimeout = 60_000
                    instanceFollowRedirects = true
                    setRequestProperty("Accept-Encoding", "identity")
                    setRequestProperty("User-Agent", "SubLyter-Android")
                }
                val code = conn.responseCode
                if (code !in 200..299) {
                    lastError = RuntimeException("HTTP $code for $urlStr")
                    continue
                }
                val contentLength = conn.contentLengthLong.coerceAtLeast(0L)
                val rawIn = BufferedInputStream(conn.inputStream, 64 * 1024)
                val countingIn = CountingInputStream(rawIn) { read ->
                    emitDownloadProgress(reqId, fileName, read, contentLength, index, count)
                }
                val buffered = BufferedInputStream(countingIn, 64 * 1024)
                buffered.mark(2)
                val b0 = buffered.read()
                val b1 = buffered.read()
                buffered.reset()
                val isGzip = (b0 == 0x1f && b1 == 0x8b)
                val stream: InputStream = if (isGzip) GZIPInputStream(buffered, 64 * 1024) else buffered
                stream.use { inp ->
                    FileOutputStream(tmp).use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            if (released.get()) throw RuntimeException("Cancelled")
                            val r = inp.read(buf)
                            if (r <= 0) break
                            out.write(buf, 0, r)
                        }
                        out.fd.sync()
                    }
                }
                if (tmp.length() <= 0L) throw RuntimeException("Empty file from $urlStr")
                if (dest.exists()) dest.delete()
                if (!tmp.renameTo(dest)) {
                    tmp.copyTo(dest, overwrite = true)
                    tmp.delete()
                }
                val finalLen = if (contentLength > 0) contentLength else dest.length()
                emitDownloadProgress(reqId, fileName, finalLen, finalLen, index, count)
                return
            } catch (t: Throwable) {
                lastError = t
                if (tmp.exists()) tmp.delete()
            } finally {
                try {
                    conn?.disconnect()
                } catch (_: Throwable) {
                }
            }
        }
        throw lastError ?: RuntimeException("Could not download $fileName")
    }

    private class CountingInputStream(
        private val inner: InputStream,
        private val onProgress: (Long) -> Unit
    ) : InputStream() {
        private var total = 0L
        private var lastEmit = 0L
        private var lastEmitMs = 0L

        private fun report(added: Int) {
            if (added <= 0) return
            total += added
            val now = System.currentTimeMillis()
            if (total - lastEmit >= 128 * 1024 || now - lastEmitMs >= 160) {
                lastEmit = total
                lastEmitMs = now
                onProgress(total)
            }
        }

        override fun read(): Int {
            val v = inner.read()
            if (v >= 0) report(1)
            return v
        }

        override fun read(b: ByteArray, off: Int, len: Int): Int {
            val r = inner.read(b, off, len)
            if (r > 0) report(r)
            return r
        }

        override fun close() = inner.close()
    }

    fun deleteFiles(filesJson: String): Boolean {
        return try {
            val arr = JSONArray(filesJson)
            val targets = ArrayList<String>(arr.length())
            for (i in 0 until arr.length()) {
                val name = arr.optString(i, "").trim()
                if (name.isNotEmpty() && SAFE_FILE_RE.matches(name) && !name.contains("..")) {
                    targets.add(name)
                }
            }
            synchronized(modelLock) {
                for (name in targets) {
                    val h = modelCache.remove(name)
                    if (h != null && h != 0L && libraryLoaded) {
                        try {
                            nativeFreeModel(h)
                        } catch (_: Throwable) {
                        }
                    }
                    if (name == LID_FILE && lidHandle != 0L && libraryLoaded) {
                        try {
                            nativeFreeLid(lidHandle)
                        } catch (_: Throwable) {
                        }
                        lidHandle = 0L
                    }
                    resolveSafeFile(name)?.let { if (it.exists()) it.delete() }
                    File(modelDir, "$name.tmp").let { if (it.exists()) it.delete() }
                }
            }
            true
        } catch (t: Throwable) {
            Log.w(TAG, "deleteFiles failed: ${t.message}")
            false
        }
    }

    private fun emitTranscribeProgress(reqId: Int, pct: Int) {
        if (released.get() || cancelRequested.get()) return
        val safePct = pct.coerceIn(0, 100)
        postJs("if (window.__onTinyAsrTranscribeProgress) window.__onTinyAsrTranscribeProgress($reqId, $safePct);")
    }

    private fun isWavFile(file: File): Boolean {
        return try {
            FileInputStream(file).use { fis ->
                val header = ByteArray(12)
                var read = 0
                while (read < 12) {
                    val r = fis.read(header, read, 12 - read)
                    if (r <= 0) return false
                    read += r
                }
                header[0] == 'R'.code.toByte() && header[1] == 'I'.code.toByte() &&
                    header[2] == 'F'.code.toByte() && header[3] == 'F'.code.toByte() &&
                    header[8] == 'W'.code.toByte() && header[9] == 'A'.code.toByte() &&
                    header[10] == 'V'.code.toByte() && header[11] == 'E'.code.toByte()
            }
        } catch (_: Throwable) {
            false
        }
    }

    fun transcribeChunkPathAsync(
        reqId: Int,
        chunkPath: String,
        packFilesJson: String,
        langOrAuto: String,
        candidatesCsv: String,
        glossary: String
    ) {
        if (!isNativeReady()) {
            finishAsync(reqId, false, "Native TinyASR library not loaded")
            return
        }
        cancelRequested.set(false)
        engineExecutor.execute {
            try {
                val chunkFile = ChunkCachePaths.resolveSafeChunkFile(context, chunkPath)
                    ?: throw IllegalArgumentException("Invalid chunk path")
                if (!chunkFile.exists() || !chunkFile.canRead()) {
                    throw IllegalStateException("Chunk file missing")
                }
                val result = if (isWavFile(chunkFile) && chunkFile.length() <= 4_500_000L) {
                    val wavBytes = chunkFile.readBytes()
                    val pcm = decodeWavTo16kMonoFloat(wavBytes)
                    runTranscription(pcm, packFilesJson, langOrAuto, candidatesCsv, glossary)
                } else {
                    transcribeFileWindowed(reqId, chunkFile, packFilesJson, langOrAuto, candidatesCsv, glossary)
                }
                finishAsync(reqId, true, result)
            } catch (t: Throwable) {
                Log.w(TAG, "transcribeChunkPathAsync failed: ${t.message}")
                finishAsync(reqId, false, t.message ?: "Native transcription failed")
            }
        }
    }

    private fun transcribeFileWindowed(
        reqId: Int,
        chunkFile: File,
        packFilesJson: String,
        langOrAuto: String,
        candidatesCsv: String,
        glossary: String
    ): String {
        val threads = ensurePinnedOnEngineThread()
        val packs = parsePackEntries(packFilesJson)
        if (packs.isEmpty()) throw IllegalStateException("No TinyASR language packs provided")

        val softWindowSamples = 75 * TARGET_SAMPLE_RATE
        val hardWindowSamples = 95 * TARGET_SAMPLE_RATE
        val silenceRunNeeded = (0.14 * TARGET_SAMPLE_RATE).toInt()
        val windowBuf = FloatArray(hardWindowSamples)

        val requested = langOrAuto.trim()
        var chosenLang = ""
        var chosenPack: PackEntry? = null
        var modelHandle = 0L

        val allWords = JSONArray()
        var windowStartSample = 0L
        var bufUsed = 0
        var silenceRun = 0
        var lastEmitPct = -1
        var totalExpectedSec = 0.0

        fun ensurePackAndModel(firstWindowPcm: FloatArray) {
            if (modelHandle != 0L) return
            if (requested.isEmpty() || requested.equals("auto", ignoreCase = true)) {
                val lidLen = min(firstWindowPcm.size, 30 * TARGET_SAMPLE_RATE)
                val lidSample = if (lidLen < firstWindowPcm.size) firstWindowPcm.copyOf(lidLen) else firstWindowPcm
                val detected = tryDetectLanguage(lidSample, candidatesCsv, threads)
                if (detected != null) {
                    chosenLang = detected
                    chosenPack = findPackForLang(packs, detected)
                }
                if (chosenPack == null) {
                    chosenPack = packs.first()
                    chosenLang = chosenPack!!.langs.firstOrNull() ?: "en"
                }
            } else {
                chosenPack = findPackForLang(packs, requested) ?: packs.first()
                chosenLang = resolveExactLangInPack(chosenPack!!, requested)
            }
            modelHandle = ensureModelLoaded(chosenPack!!.file, threads)
        }

        fun flushWindow() {
            if (bufUsed <= 0) return
            if (cancelRequested.get()) throw RuntimeException("Cancelled")
            val winSamples = bufUsed
            val pcm = if (winSamples == windowBuf.size) windowBuf else windowBuf.copyOf(winSamples)
            ensurePackAndModel(pcm)
            val wordsJson = nativeTranscribeFile(
                modelHandle,
                pcm,
                chosenLang,
                glossary.ifBlank { null },
                1
            ) ?: if (cancelRequested.get()) {
                throw RuntimeException("Cancelled")
            } else {
                "[]"
            }
            if (cancelRequested.get()) throw RuntimeException("Cancelled")

            val winOffsetSec = windowStartSample.toDouble() / TARGET_SAMPLE_RATE.toDouble()
            try {
                val arr = JSONArray(wordsJson)
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    if (obj.has("start")) obj.put("start", obj.optDouble("start", 0.0) + winOffsetSec)
                    if (obj.has("end")) obj.put("end", obj.optDouble("end", 0.0) + winOffsetSec)
                    allWords.put(obj)
                }
            } catch (t: Throwable) {
                Log.w(TAG, "Failed to parse windowed TinyASR words: ${t.message}")
            }

            windowStartSample += winSamples.toLong()
            bufUsed = 0
            silenceRun = 0
            if (totalExpectedSec > 0.0) {
                val doneSec = windowStartSample.toDouble() / TARGET_SAMPLE_RATE.toDouble()
                val pct = ((doneSec / totalExpectedSec) * 100.0).toInt().coerceIn(1, 99)
                if (pct != lastEmitPct) {
                    lastEmitPct = pct
                    emitTranscribeProgress(reqId, pct)
                }
            }
        }

        fun pushFloatSample(sample: Float) {
            val clamped = sample.coerceIn(-1.0f, 1.0f)
            windowBuf[bufUsed++] = clamped
            if (abs(clamped) < 0.014f) {
                silenceRun++
            } else {
                silenceRun = 0
            }
            if (bufUsed >= hardWindowSamples || (bufUsed >= softWindowSamples && silenceRun >= silenceRunNeeded)) {
                flushWindow()
            }
        }

        if (isWavFile(chunkFile)) {
            FileInputStream(chunkFile).use { fis ->
                val header = ByteArray(4096)
                val hdrRead = fis.read(header)
                if (hdrRead < 44) return@use
                val bb = ByteBuffer.wrap(header, 0, hdrRead).order(ByteOrder.LITTLE_ENDIAN)
                var audioFormat = 1
                var numChannels = 1
                var sampleRate = TARGET_SAMPLE_RATE
                var bitsPerSample = 16
                var dataStart = -1
                var dataSize = 0L
                var pos = 12
                while (pos + 8 <= hdrRead) {
                    val id = String(header, pos, 4, Charsets.US_ASCII)
                    val chunkSize = bb.getInt(pos + 4).toLong() and 0xFFFFFFFFL
                    if (id == "fmt " && pos + 24 <= hdrRead) {
                        audioFormat = bb.getShort(pos + 8).toInt() and 0xFFFF
                        numChannels = (bb.getShort(pos + 10).toInt() and 0xFFFF).coerceAtLeast(1)
                        sampleRate = bb.getInt(pos + 12).coerceAtLeast(1)
                        bitsPerSample = bb.getShort(pos + 22).toInt() and 0xFFFF
                    } else if (id == "data") {
                        dataStart = pos + 8
                        dataSize = min(chunkSize, (chunkFile.length() - dataStart).coerceAtLeast(0L))
                        break
                    }
                    pos += (8 + chunkSize + (chunkSize and 1L)).toInt()
                }
                if (dataStart < 0 || dataSize <= 0L) return@use
                val bytesPerSample = (bitsPerSample / 8).coerceAtLeast(1)
                val frameBytes = bytesPerSample * numChannels
                val totalFrames = dataSize / frameBytes.toLong()
                totalExpectedSec = totalFrames.toDouble() / sampleRate.toDouble()
                val invCh = 1.0f / numChannels.toFloat()
                val resampleStep = sampleRate.toDouble() / TARGET_SAMPLE_RATE.toDouble()
                var resampleAcc = 0.0
                var frameSum = 0.0f
                var frameCount = 0

                val processBytes: (ByteArray, Int, Int) -> Unit = { buf, off, len ->
                    var p = off
                    val end = off + len
                    while (p + frameBytes <= end && !cancelRequested.get()) {
                        var sum = 0.0f
                        for (c in 0 until numChannels) {
                            val s = when {
                                audioFormat == 3 && bitsPerSample == 32 -> {
                                    ByteBuffer.wrap(buf, p, 4).order(ByteOrder.LITTLE_ENDIAN).float
                                }
                                bitsPerSample == 16 -> {
                                    val lo = buf[p].toInt() and 0xFF
                                    val hi = buf[p + 1].toInt()
                                    ((hi shl 8) or lo).toShort().toFloat() / 32768.0f
                                }
                                bitsPerSample == 24 -> {
                                    val b0 = buf[p].toInt() and 0xFF
                                    val b1 = buf[p + 1].toInt() and 0xFF
                                    val b2 = buf[p + 2].toInt()
                                    ((b2 shl 16) or (b1 shl 8) or b0).toFloat() / 8388608.0f
                                }
                                bitsPerSample == 8 -> ((buf[p].toInt() and 0xFF) - 128) / 128.0f
                                else -> 0.0f
                            }
                            sum += s
                            p += bytesPerSample
                        }
                        val mono = sum * invCh
                        if (sampleRate == TARGET_SAMPLE_RATE) {
                            pushFloatSample(mono)
                        } else {
                            frameSum += mono
                            frameCount++
                            resampleAcc += 1.0
                            if (resampleAcc >= resampleStep) {
                                resampleAcc -= resampleStep
                                pushFloatSample(frameSum / frameCount.coerceAtLeast(1))
                                frameSum = 0.0f
                                frameCount = 0
                            }
                        }
                    }
                }

                var remaining = dataSize
                val initialAvail = min(remaining.toInt(), (hdrRead - dataStart).coerceAtLeast(0))
                if (initialAvail > 0) {
                    val aligned = (initialAvail / frameBytes) * frameBytes
                    processBytes(header, dataStart, aligned)
                    remaining -= aligned.toLong()
                    val leftover = initialAvail - aligned
                    val ioBuf = ByteArray(65536)
                    if (leftover > 0) {
                        System.arraycopy(header, dataStart + aligned, ioBuf, 0, leftover)
                    }
                    var carry = leftover
                    while (remaining > 0L && !cancelRequested.get()) {
                        val toRead = min(remaining, (ioBuf.size - carry).toLong()).toInt()
                        if (toRead <= 0) break
                        val r = fis.read(ioBuf, carry, toRead)
                        if (r <= 0) break
                        val avail = carry + r
                        val align = (avail / frameBytes) * frameBytes
                        if (align > 0) processBytes(ioBuf, 0, align)
                        carry = avail - align
                        if (carry > 0 && align > 0) {
                            System.arraycopy(ioBuf, align, ioBuf, 0, carry)
                        }
                        remaining -= r.toLong()
                    }
                }
            }
        } else {
            val extractor = MediaExtractor()
            var codec: MediaCodec? = null
            try {
                extractor.setDataSource(chunkFile.absolutePath)
                var trackIdx = -1
                var audioFormat: MediaFormat? = null
                var mimeType = ""
                for (i in 0 until extractor.trackCount) {
                    val fmt = extractor.getTrackFormat(i)
                    val mime = fmt.getString(MediaFormat.KEY_MIME) ?: continue
                    if (mime.startsWith("audio/")) {
                        trackIdx = i
                        audioFormat = fmt
                        mimeType = mime
                        break
                    }
                }
                val safeAudioFormat = audioFormat
                if (trackIdx < 0 || safeAudioFormat == null) {
                    throw IllegalStateException("No audio track found in file")
                }
                if (safeAudioFormat.containsKey(MediaFormat.KEY_DURATION)) {
                    val durUs = safeAudioFormat.getLong(MediaFormat.KEY_DURATION)
                    if (durUs > 0L) totalExpectedSec = durUs.toDouble() / 1_000_000.0
                }
                extractor.selectTrack(trackIdx)

                val localCodec = MediaCodec.createDecoderByType(mimeType)
                codec = localCodec
                localCodec.configure(safeAudioFormat, null, null, 0)
                localCodec.start()

                var srcSampleRate = if (safeAudioFormat.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                    safeAudioFormat.getInteger(MediaFormat.KEY_SAMPLE_RATE).coerceAtLeast(8000)
                } else 44100
                var srcChannels = if (safeAudioFormat.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                    safeAudioFormat.getInteger(MediaFormat.KEY_CHANNEL_COUNT).coerceAtLeast(1)
                } else 1
                var channelWeights = FloatArray(srcChannels) { ch -> WavChunkWriter.channelWeight(ch, srcChannels) }
                var pcmEncoding = AudioFormat.ENCODING_PCM_16BIT
                var resamplePos = 0.0
                var resampleStep = srcSampleRate.toDouble() / TARGET_SAMPLE_RATE.toDouble()

                val bufferInfo = MediaCodec.BufferInfo()
                var inputDone = false
                var outputDone = false

                while (!outputDone && !cancelRequested.get()) {
                    if (!inputDone) {
                        val inIndex = localCodec.dequeueInputBuffer(4000L)
                        if (inIndex >= 0) {
                            val inBuf = localCodec.getInputBuffer(inIndex)
                            if (inBuf != null) {
                                val sampleSize = extractor.readSampleData(inBuf, 0)
                                if (sampleSize < 0) {
                                    localCodec.queueInputBuffer(inIndex, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                                    inputDone = true
                                } else {
                                    localCodec.queueInputBuffer(inIndex, 0, sampleSize, extractor.sampleTime, 0)
                                    extractor.advance()
                                }
                            }
                        }
                    }

                    var outIndex = localCodec.dequeueOutputBuffer(bufferInfo, 4000L)
                    while (outIndex >= 0 || outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                        if (outIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                            val newFmt = localCodec.outputFormat
                            if (newFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                                srcSampleRate = newFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE).coerceAtLeast(8000)
                            }
                            if (newFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                                val nextCh = newFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT).coerceAtLeast(1)
                                if (nextCh != srcChannels) {
                                    srcChannels = nextCh
                                    channelWeights = FloatArray(srcChannels) { ch -> WavChunkWriter.channelWeight(ch, srcChannels) }
                                }
                            }
                            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && newFmt.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                                pcmEncoding = newFmt.getInteger(MediaFormat.KEY_PCM_ENCODING)
                            }
                            resampleStep = srcSampleRate.toDouble() / TARGET_SAMPLE_RATE.toDouble()
                        } else if (outIndex >= 0) {
                            val outBuf = localCodec.getOutputBuffer(outIndex)
                            if (outBuf != null && bufferInfo.size > 0) {
                                outBuf.position(bufferInfo.offset)
                                outBuf.limit(bufferInfo.offset + bufferInfo.size)
                                outBuf.order(ByteOrder.LITTLE_ENDIAN)
                                val isFloat = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && pcmEncoding == AudioFormat.ENCODING_PCM_FLOAT
                                val is8Bit = pcmEncoding == AudioFormat.ENCODING_PCM_8BIT
                                val bytesPerSample = when {
                                    isFloat -> 4
                                    is8Bit -> 1
                                    else -> 2
                                }
                                val totalBytes = outBuf.remaining()
                                val totalFrames = totalBytes / (bytesPerSample * srcChannels)
                                if (totalFrames > 0) {
                                    val basePos = outBuf.position()
                                    val frameStride = bytesPerSample * srcChannels
                                    while (resamplePos < totalFrames && !cancelRequested.get()) {
                                        val frameIdx = resamplePos.toInt()
                                        val frameOff = basePos + frameIdx * frameStride
                                        var mono = 0.0f
                                        for (ch in 0 until srcChannels) {
                                            val sampleOff = frameOff + ch * bytesPerSample
                                            val s = when {
                                                isFloat -> outBuf.getFloat(sampleOff)
                                                is8Bit -> ((outBuf.get(sampleOff).toInt() and 0xFF) - 128) / 128.0f
                                                else -> outBuf.getShort(sampleOff).toFloat() / 32768.0f
                                            }
                                            mono += s * channelWeights[ch]
                                        }
                                        pushFloatSample(mono)
                                        resamplePos += resampleStep
                                    }
                                    resamplePos -= totalFrames.toDouble()
                                    if (resamplePos < 0.0) resamplePos = 0.0
                                }
                            }
                            localCodec.releaseOutputBuffer(outIndex, false)
                            if ((bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                                outputDone = true
                                break
                            }
                        }
                        if (cancelRequested.get()) break
                        outIndex = localCodec.dequeueOutputBuffer(bufferInfo, 0L)
                    }
                }
            } finally {
                try { codec?.stop() } catch (_: Throwable) {}
                try { codec?.release() } catch (_: Throwable) {}
                try { extractor.release() } catch (_: Throwable) {}
            }
        }

        if (cancelRequested.get()) throw RuntimeException("Cancelled")
        flushWindow()
        emitTranscribeProgress(reqId, 100)

        return JSONObject()
            .put("ok", true)
            .put("lang", chosenLang)
            .put("pack", chosenPack?.file ?: "")
            .put("threads", threads)
            .put("words", allWords)
            .toString()
    }

    fun transcribeWavBase64Async(
        reqId: Int,
        wavBase64: String,
        packFilesJson: String,
        langOrAuto: String,
        candidatesCsv: String,
        glossary: String
    ) {
        if (!isNativeReady()) {
            finishAsync(reqId, false, "Native TinyASR library not loaded")
            return
        }
        cancelRequested.set(false)
        engineExecutor.execute {
            try {
                val wavBytes = Base64.decode(wavBase64, Base64.DEFAULT)
                val pcm = decodeWavTo16kMonoFloat(wavBytes)
                val result = runTranscription(pcm, packFilesJson, langOrAuto, candidatesCsv, glossary)
                finishAsync(reqId, true, result)
            } catch (t: Throwable) {
                Log.w(TAG, "transcribeWavBase64Async failed: ${t.message}")
                finishAsync(reqId, false, t.message ?: "Native transcription failed")
            }
        }
    }

    private fun runTranscription(
        pcm: FloatArray,
        packFilesJson: String,
        langOrAuto: String,
        candidatesCsv: String,
        glossary: String
    ): String {
        val threads = ensurePinnedOnEngineThread()
        val packs = parsePackEntries(packFilesJson)
        if (packs.isEmpty()) throw IllegalStateException("No TinyASR language packs provided")

        val requested = langOrAuto.trim()
        var chosenLang = ""
        var chosenPack: PackEntry? = null

        if (requested.isEmpty() || requested.equals("auto", ignoreCase = true)) {
            val detected = tryDetectLanguage(pcm, candidatesCsv, threads)
            if (detected != null) {
                chosenLang = detected
                chosenPack = findPackForLang(packs, detected)
            }
            if (chosenPack == null) {
                chosenPack = packs.first()
                chosenLang = chosenPack.langs.firstOrNull() ?: "en"
            }
        } else {
            chosenPack = findPackForLang(packs, requested) ?: packs.first()
            chosenLang = resolveExactLangInPack(chosenPack, requested)
        }

        if (cancelRequested.get()) throw RuntimeException("Cancelled")

        val handle = ensureModelLoaded(chosenPack.file, threads)
        val wordsJson = nativeTranscribeFile(
            handle,
            pcm,
            chosenLang,
            glossary.ifBlank { null },
            1
        ) ?: if (cancelRequested.get()) {
            throw RuntimeException("Cancelled")
        } else {
            "[]"
        }

        return JSONObject()
            .put("ok", true)
            .put("lang", chosenLang)
            .put("pack", chosenPack.file)
            .put("threads", threads)
            .put("words", JSONArray(wordsJson))
            .toString()
    }

    private fun tryDetectLanguage(pcm: FloatArray, candidatesCsv: String, threads: Int): String? {
        if (pcm.isEmpty()) return null
        val lidFile = resolveSafeFile(LID_FILE) ?: return null
        if (!lidFile.exists() || lidFile.length() <= 0L) return null
        val vadFile = resolveSafeFile(VAD_FILE)?.takeIf { it.exists() && it.length() > 0L }
        val handle = synchronized(modelLock) {
            if (lidHandle == 0L) {
                lidHandle = nativeLoadLid(lidFile.absolutePath, vadFile?.absolutePath, threads)
            }
            lidHandle
        }
        if (handle == 0L) return null
        val raw = try {
            nativeDetectLanguage(handle, pcm, candidatesCsv.ifBlank { null })
        } catch (t: Throwable) {
            Log.w(TAG, "nativeDetectLanguage failed: ${t.message}")
            null
        } ?: return null
        return try {
            val obj = JSONObject(raw)
            obj.optString("lang", "").ifBlank { null }
        } catch (_: Throwable) {
            null
        }
    }

    private fun ensureModelLoaded(fileName: String, threads: Int): Long {
        synchronized(modelLock) {
            modelCache[fileName]?.let { if (it != 0L) return it }
            val asrFile = resolveSafeFile(fileName)
                ?: throw IllegalArgumentException("Invalid model filename: $fileName")
            if (!asrFile.exists() || asrFile.length() <= 0L) {
                throw IllegalStateException("Model not downloaded: $fileName")
            }
            val vadFile = resolveSafeFile(VAD_FILE)
                ?: throw IllegalStateException("Invalid VAD path")
            if (!vadFile.exists() || vadFile.length() <= 0L) {
                throw IllegalStateException("Silero VAD not downloaded")
            }
            val paraFile = resolveSafeFile(PARA_FILE)?.takeIf { it.exists() && it.length() > 0L }
            val handle = nativeLoadModel(
                asrFile.absolutePath,
                vadFile.absolutePath,
                paraFile?.absolutePath,
                threads
            )
            if (handle == 0L) throw IllegalStateException("Failed to load $fileName")
            modelCache[fileName] = handle
            return handle
        }
    }

    private data class PackEntry(val file: String, val langs: List<String>)

    private fun parsePackEntries(json: String): List<PackEntry> {
        val out = ArrayList<PackEntry>()
        val arr = JSONArray(json)
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val file = obj.optString("file", "").trim()
            if (file.isEmpty() || !SAFE_FILE_RE.matches(file)) continue
            val langsArr = obj.optJSONArray("langs")
            val langs = ArrayList<String>()
            if (langsArr != null) {
                for (j in 0 until langsArr.length()) {
                    val l = langsArr.optString(j, "").trim()
                    if (l.isNotEmpty()) langs.add(l)
                }
            }
            out.add(PackEntry(file, langs))
        }
        return out
    }

    private fun findPackForLang(packs: List<PackEntry>, lang: String): PackEntry? {
        val lower = lang.lowercase(Locale.ROOT)
        val base = lower.substringBefore('-')
        for (p in packs) {
            if (p.langs.any { it.lowercase(Locale.ROOT) == lower }) return p
        }
        for (p in packs) {
            if (p.langs.any { it.lowercase(Locale.ROOT).substringBefore('-') == base }) return p
        }
        return null
    }

    private fun resolveExactLangInPack(pack: PackEntry, requested: String): String {
        val lower = requested.lowercase(Locale.ROOT)
        val base = lower.substringBefore('-')
        pack.langs.firstOrNull { it.lowercase(Locale.ROOT) == lower }?.let { return it }
        pack.langs.firstOrNull { it.lowercase(Locale.ROOT).substringBefore('-') == base }?.let { return it }
        return pack.langs.firstOrNull() ?: requested
    }

    fun cancelActive() {
        cancelRequested.set(true)
        if (libraryLoaded) {
            try {
                nativeRequestCancel()
            } catch (_: Throwable) {
            }
        }
    }

    fun releaseModels() {
        synchronized(modelLock) {
            if (libraryLoaded) {
                for (h in modelCache.values) {
                    if (h != 0L) {
                        try {
                            nativeFreeModel(h)
                        } catch (_: Throwable) {
                        }
                    }
                }
                if (lidHandle != 0L) {
                    try {
                        nativeFreeLid(lidHandle)
                    } catch (_: Throwable) {
                    }
                }
            }
            modelCache.clear()
            lidHandle = 0L
        }
    }

    fun release() {
        released.set(true)
        cancelActive()
        releaseModels()
        downloadExecutor.shutdownNow()
        engineExecutor.shutdownNow()
    }

    private fun decodeWavTo16kMonoFloat(bytes: ByteArray): FloatArray {
        if (bytes.size < 44) return FloatArray(0)
        val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        if (bytes[0] != 'R'.code.toByte() || bytes[1] != 'I'.code.toByte() ||
            bytes[2] != 'F'.code.toByte() || bytes[3] != 'F'.code.toByte()
        ) {
            throw IllegalArgumentException("Not a RIFF/WAV file")
        }
        if (bytes[8] != 'W'.code.toByte() || bytes[9] != 'A'.code.toByte() ||
            bytes[10] != 'V'.code.toByte() || bytes[11] != 'E'.code.toByte()
        ) {
            throw IllegalArgumentException("Not a WAVE file")
        }

        var audioFormat = 1
        var numChannels = 1
        var sampleRate = TARGET_SAMPLE_RATE
        var bitsPerSample = 16
        var dataOffset = -1
        var dataSize = 0

        var pos = 12
        while (pos + 8 <= bytes.size) {
            val id = String(bytes, pos, 4, Charsets.US_ASCII)
            val chunkSize = bb.getInt(pos + 4)
            if (chunkSize < 0) break
            val next = pos + 8 + chunkSize
            if (id == "fmt " && pos + 24 <= bytes.size) {
                audioFormat = bb.getShort(pos + 8).toInt() and 0xFFFF
                numChannels = (bb.getShort(pos + 10).toInt() and 0xFFFF).coerceAtLeast(1)
                sampleRate = bb.getInt(pos + 12).coerceAtLeast(1)
                bitsPerSample = bb.getShort(pos + 22).toInt() and 0xFFFF
            } else if (id == "data") {
                dataOffset = pos + 8
                dataSize = min(chunkSize, bytes.size - dataOffset)
                break
            }
            pos = next + (chunkSize and 1)
        }
        if (dataOffset < 0 || dataSize <= 0) return FloatArray(0)

        val bytesPerSample = (bitsPerSample / 8).coerceAtLeast(1)
        val frameBytes = bytesPerSample * numChannels
        val frames = dataSize / frameBytes
        if (frames <= 0) return FloatArray(0)

        val mono = FloatArray(frames)
        val invCh = 1.0f / numChannels.toFloat()
        var off = dataOffset
        for (i in 0 until frames) {
            var sum = 0.0f
            for (c in 0 until numChannels) {
                val s = when {
                    audioFormat == 3 && bitsPerSample == 32 -> bb.getFloat(off).coerceIn(-1f, 1f)
                    bitsPerSample == 16 -> bb.getShort(off).toFloat() / 32768.0f
                    bitsPerSample == 24 -> {
                        val b0 = bytes[off].toInt() and 0xFF
                        val b1 = bytes[off + 1].toInt() and 0xFF
                        val b2 = bytes[off + 2].toInt()
                        val v = (b2 shl 16) or (b1 shl 8) or b0
                        v.toFloat() / 8388608.0f
                    }
                    bitsPerSample == 32 -> bb.getInt(off).toFloat() / 2147483648.0f
                    bitsPerSample == 8 -> ((bytes[off].toInt() and 0xFF) - 128) / 128.0f
                    else -> 0.0f
                }
                sum += s
                off += bytesPerSample
            }
            mono[i] = sum * invCh
        }

        if (sampleRate == TARGET_SAMPLE_RATE || frames < 2) return mono

        val ratio = sampleRate.toDouble() / TARGET_SAMPLE_RATE.toDouble()
        val src = if (ratio >= 2.0) {
            FloatArray(frames) { i ->
                val a = if (i > 0) mono[i - 1] else mono[0]
                val b = mono[i]
                val d = if (i + 1 < frames) mono[i + 1] else mono[frames - 1]
                (a + b + d) / 3.0f
            }
        } else {
            mono
        }
        val outLen = ((frames / ratio).toInt()).coerceAtLeast(1)
        val out = FloatArray(outLen)
        for (i in 0 until outLen) {
            val t = i * ratio
            val k = floor(t).toInt().coerceIn(0, frames - 1)
            val k2 = (k + 1).coerceAtMost(frames - 1)
            val frac = (t - k).toFloat()
            out[i] = src[k] + (src[k2] - src[k]) * frac
        }
        return out
    }
}
