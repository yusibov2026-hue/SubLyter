package com.fromsub.app.tests

import com.fromsub.app.core.*
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.sqrt

// Pure-Kotlin mirror of Spring1D & springRubber from ui/SpringControls.kt
private class TestSpring1D(var x: Float, var force: Float = 800f, var soft: Float = 0.6f) {
    var v: Float = 0f
    var target: Float = x
    val settled: Boolean get() = abs(target - x) < 0.0005f && abs(v) < 0.0005f
    fun step(dtSeconds: Float) {
        val sub = min(dtSeconds.coerceAtLeast(0.0001f), 0.05f) / 4f
        val brake = 2f * soft * sqrt(force)
        repeat(4) {
            val a = (target - x) * force - v * brake
            v += a * sub
            x += v * sub
        }
        if (abs(target - x) < 0.0005f && abs(v) < 0.0005f) { x = target; v = 0f }
    }
}

private fun testRubber(d: Float, max: Float): Float =
    if (d == 0f || max <= 0f) 0f else max * d / (abs(d) + max * 1.4f)

private var passed = 0
private var failed = 0

private fun assertTrue(name: String, cond: Boolean, detail: String = "") {
    if (cond) {
        passed++
        println("  [OK] $name")
    } else {
        failed++
        System.err.println("  [FAIL] $name ${if (detail.isNotEmpty()) "-> $detail" else ""}")
    }
}

fun main() {
    println("=== SubLyter Native Core JVM Tests ===")

    // 1. Whisper hallucination filter (EN + RU + Whisper acoustic thresholds)
    assertTrue("Hallucination: Amara.org spam", SubtitlesEngine.isWhisperHallucination(RawSegment(0.0, 2.0, "Subtitles by amara.org community")))
    assertTrue("Hallucination: YouTube RU outro", SubtitlesEngine.isWhisperHallucination(RawSegment(0.0, 2.0, "Подписывайтесь на канал!")))
    assertTrue("Hallucination: High noSpeechProb + low logprob", SubtitlesEngine.isWhisperHallucination(RawSegment(0.0, 2.0, "...", noSpeechProb = 0.96, avgLogprob = -1.4)))
    assertTrue("Hallucination: Normal RU speech kept", !SubtitlesEngine.isWhisperHallucination(RawSegment(0.0, 3.0, "Сегодня мы переписали приложение на Compose.")))
    assertTrue("Hallucination: Normal EN speech kept", !SubtitlesEngine.isWhisperHallucination(RawSegment(0.0, 3.0, "Material You springs feel super responsive.")))

    // 2. SRT & VTT parsing + export round-trip (Cyrillic + Latin)
    val sampleSrt = """
        1
        00:00:01,000 --> 00:00:03,500
        Привет, мир! Это тест субтитров.

        2
        00:00:04,000 --> 00:00:06,250
        Second line with <i>HTML</i> tags.
    """.trimIndent()
    val parsed = SubtitlesEngine.parseSubtitleText(sampleSrt)
    assertTrue("Parse SRT cue count", parsed.size == 2, "got ${parsed.size}")
    assertTrue("Parse SRT Cyrillic text", parsed[0].text == "Привет, мир! Это тест субтитров.", parsed[0].text)
    assertTrue("Parse SRT strips HTML", parsed[1].text == "Second line with HTML tags.", parsed[1].text)
    assertTrue("Parse SRT timing", abs(parsed[0].start - 1.0) < 0.01 && abs(parsed[0].end - 3.5) < 0.01)

    val vttOut = SubtitlesEngine.generateVTT(parsed)
    val reparsedVtt = SubtitlesEngine.parseSubtitleText(vttOut)
    assertTrue("VTT round-trip count", reparsedVtt.size == 2)
    assertTrue("VTT round-trip Cyrillic", reparsedVtt[0].text == parsed[0].text)

    val srtOut = SubtitlesEngine.generateSRT(parsed)
    assertTrue("SRT output has comma timestamp", srtOut.contains("00:00:01,000 --> 00:00:03,500"))

    val assOut = SubtitlesEngine.generateASS(parsed, SubtitleStyleConfig(speakerSep = true), "#1b8ef2")
    assertTrue("ASS output has karaoke events", assOut.contains("[Events]") && assOut.contains("Dialogue:"))

    val txtOut = SubtitlesEngine.generateTXT(parsed)
    assertTrue("TXT output has both lines", txtOut.contains("Привет, мир!") && txtOut.contains("Second line"))

    // 3. YouTube XML caption parser
    val ytXml = """<transcript><text start="1.2" dur="2.3">Hello &amp; welcome &quot;friend&quot;</text><text start="4.0" dur="1.5">Привет&#33;</text></transcript>"""
    val ytSegs = SubtitlesEngine.parseYouTubeXmlCaptions(ytXml)
    assertTrue("YouTube XML count", ytSegs.size == 2)
    assertTrue("YouTube XML entity decode", ytSegs[0].text == "Hello & welcome \"friend\"", ytSegs[0].text)
    assertTrue("YouTube XML numeric entity", ytSegs[1].text == "Привет!", ytSegs[1].text)

    // 4. Binary search findActiveCueIndex & findBestDualCue
    val normCues = SubtitlesEngine.normalizeCueSequence(parsed)
    assertTrue("Active cue at 2.0s is 0", SubtitlesEngine.findActiveCueIndex(normCues, 2.0, 0.0, 0.15) == 0)
    assertTrue("Active cue at 5.0s is 1", SubtitlesEngine.findActiveCueIndex(normCues, 5.0, 0.0, 0.15) == 1)
    assertTrue("Active cue at 10.0s is -1", SubtitlesEngine.findActiveCueIndex(normCues, 10.0, 0.0, 0.15) == -1)
    val dual = SubtitlesEngine.findBestDualCue(normCues, normCues[1], 5.0, 0.0, 0.15)
    assertTrue("Dual cue matches overlapping cue 1", dual?.text == normCues[1].text)

    // 5. Chunk overlap merge seam deduplication
    val c0 = ChunkResult(
        index = 0, pos = 0.0, cutoff = 0.0, nextCutoff = 30.0,
        segments = listOf(
            RawSegment(1.0, 5.0, "First sentence"),
            RawSegment(28.5, 31.5, "Boundary sentence")
        ),
        words = listOf(
            SubWord("First", 1.0, 2.0), SubWord("sentence", 2.0, 5.0),
            SubWord("Boundary", 28.5, 29.8), SubWord("sentence", 29.8, 31.5)
        )
    )
    val c1 = ChunkResult(
        index = 1, pos = 27.0, cutoff = 30.0, nextCutoff = 60.0,
        segments = listOf(
            RawSegment(1.5, 4.5, "Boundary sentence"),
            RawSegment(6.0, 9.0, "Next chunk speech")
        ),
        words = listOf(
            SubWord("Boundary", 1.5, 2.8), SubWord("sentence", 2.8, 4.5),
            SubWord("Next", 6.0, 7.0), SubWord("chunk", 7.0, 8.0), SubWord("speech", 8.0, 9.0)
        )
    )
    val (mergedSegs, _) = SubtitlesEngine.mergeChunkResults(listOf(c0, c1))
    val builtMerged = SubtitlesEngine.buildCues(mergedSegs, emptyList(), smartSplitEnabled = true)
    assertTrue("Merged chunks preserve boundary without dropping", builtMerged.size >= 3, "got ${builtMerged.size}: ${builtMerged.map { it.text }}")
    assertTrue("Merged chunks contain next chunk speech", builtMerged.any { it.text.contains("Next chunk speech") })

    // 6. Clean tapped word & time formatting
    assertTrue("Clean tapped word RU punctuation", SubtitlesEngine.cleanTappedWord("«слово»," ) == "слово")
    assertTrue("Format time MM:SS", SubtitlesEngine.formatTimeDisplay(125.0) == "02:05")
    assertTrue("Format time H:MM:SS", SubtitlesEngine.formatTimeDisplay(3665.0) == "1:01:05")

    // 7. KeyPool round-robin, 429 cooldown & 401 eviction
    var keysRaw = "gsk_alpha111, gsk_beta222\ngsk_gamma333"
    val parsedKeys = KeyPool.parseMultiKeys(keysRaw)
    assertTrue("KeyPool parses comma & newline keys", parsedKeys.size == 3)
    val pool = KeyPool { KeyPool.parseMultiKeys(keysRaw) }
    val p1 = pool.pickKey()
    val p2 = pool.pickKey()
    assertTrue("KeyPool rotates round-robin", p1.key != p2.key)
    pool.markInvalid(p1.key)
    pool.markRateLimited(p2.key, 60)
    val p3 = pool.pickKey()
    assertTrue("KeyPool picks remaining live key after dead + 429", p3.key == "gsk_gamma333" && p3.waitMs == 0L, p3.toString())

    // 8. DiagnosticsLog secret redaction
    DiagnosticsLog.clear()
    DiagnosticsLog.logError("test", "Failed with gsk_supersecretkey1234567890 and AIzaSyD1234567890abcdef123456789012345 and Bearer tok_1234567890")
    val logDump = DiagnosticsLog.formatLogsText()
    assertTrue("DiagnosticsLog redacts Groq key", !logDump.contains("gsk_supersecret") && logDump.contains("[REDACTED_GROQ_KEY]"))
    assertTrue("DiagnosticsLog redacts Gemini key", !logDump.contains("AIzaSyD") && logDump.contains("[REDACTED_GEMINI_KEY]"))
    assertTrue("DiagnosticsLog redacts Bearer token", !logDump.contains("tok_1234567890") && logDump.contains("Bearer [REDACTED]"))

    // 9. Spring1D & rubber-band physics convergence (user's .google switch/slider spec)
    val sw = TestSpring1D(x = 0f, force = 800f, soft = 0.6f)
    sw.target = 1f
    var maxOvershoot = 0f
    repeat(120) {
        sw.step(1f / 60f)
        if (sw.x > maxOvershoot) maxOvershoot = sw.x
    }
    assertTrue("Spring1D (force=800, soft=0.6) has expressive underdamped overshoot", maxOvershoot > 1.03f && maxOvershoot < 1.20f, "max=$maxOvershoot")
    assertTrue("Spring1D settles cleanly to target=1", sw.settled && abs(sw.x - 1f) < 0.001f, "x=${sw.x}")

    val rubSmall = testRubber(2f, 5f)
    val rubHuge = testRubber(500f, 5f)
    assertTrue("Rubber overscroll monotonic & bounded by max", rubSmall > 0f && rubSmall < rubHuge && rubHuge < 5f, "small=$rubSmall huge=$rubHuge")

    println("\nResult: $passed passed, $failed failed")
    if (failed > 0) kotlin.system.exitProcess(1)
}
