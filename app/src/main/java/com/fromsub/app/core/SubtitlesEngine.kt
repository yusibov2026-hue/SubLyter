package com.fromsub.app.core

import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.roundToLong

object SubtitlesEngine {

    private val HALLUCINATION_REGEX = Regex(
        """(субтитры\s+(сделал|создал|добавил|подготовил|писал)|редактор\s+субтитров|корректор\s+|dimatorzok|продолжение\s+следует|amara\.org|подписывайтесь\s+на\s+канал|ставь(те)?\s+лайк)""",
        RegexOption.IGNORE_CASE
    )
    private val WORD_CORE_REGEX = Regex("""[^\p{L}\p{N}]""")
    private val HAS_3_ALNUM_REGEX = Regex("""[\p{L}\p{N}]{3}""")
    private val STRONG_PUNCT_REGEX = Regex("""[.!?…]$""")
    private val SOFT_PUNCT_REGEX = Regex("""[,;:—–-]$""")
    private val HTML_TAG_REGEX = Regex("""<[^>]+>""")
    private val MULTI_SPACE_REGEX = Regex("""\s+""")
    private val XML_CAPTION_REGEX = Regex("""<(text|p)\b([^>]*)>([\s\S]*?)</\1>""", RegexOption.IGNORE_CASE)
    private val ATTR_START_REGEX = Regex("""\bstart=["']([0-9.]+)["']""", RegexOption.IGNORE_CASE)
    private val ATTR_T_REGEX = Regex("""\bt=["']([0-9.]+)["']""", RegexOption.IGNORE_CASE)
    private val ATTR_DUR_REGEX = Regex("""\bdur=["']([0-9.]+)["']""", RegexOption.IGNORE_CASE)
    private val ATTR_D_REGEX = Regex("""\bd=["']([0-9.]+)["']""", RegexOption.IGNORE_CASE)
    private val HTML_NUM_ENTITY_REGEX = Regex("""&#(\d+);""")

    private data class TimeSpan(var start: Double, var end: Double)

    fun isWhisperHallucination(seg: RawSegment, enabled: Boolean = true): Boolean {
        val text = seg.text.trim()
        if (text.isEmpty()) return true
        if (!enabled) return false
        if (HALLUCINATION_REGEX.containsMatchIn(text)) return true
        val nsp = seg.noSpeechProb
        val alp = seg.avgLogprob
        val cr = seg.compressionRatio
        if (nsp != null) {
            if (nsp > 0.92 && alp != null && alp < -1.0) return true
            if (nsp > 0.95 && text.length < 6 && !HAS_3_ALNUM_REGEX.containsMatchIn(text)) return true
        }
        if (cr != null) {
            if (cr > 3.5) return true
            if (cr > 2.6 && alp != null && alp < -0.8) return true
        }
        return false
    }

    fun parseTimeCode(raw: String): Double {
        val parts = raw.trim().replace(',', '.').split(':')
        return try {
            when (parts.size) {
                3 -> parts[0].toDouble() * 3600.0 + parts[1].toDouble() * 60.0 + parts[2].toDouble()
                2 -> parts[0].toDouble() * 60.0 + parts[1].toDouble()
                else -> 0.0
            }
        } catch (_: Exception) {
            0.0
        }
    }

    private fun extractSpeechSpans(
        sourceWords: List<SubWord>?,
        fallbackStart: Double,
        fallbackEnd: Double,
        pauseThreshold: Double = 0.15
    ): List<TimeSpan> {
        val valid = (sourceWords ?: emptyList())
            .filter { it.start.isFinite() && it.end.isFinite() && it.end > it.start }
            .sortedBy { it.start }
        if (valid.isEmpty()) {
            val safeStart = max(0.0, fallbackStart)
            return listOf(TimeSpan(safeStart, max(safeStart + 0.1, fallbackEnd)))
        }
        val spans = mutableListOf(TimeSpan(valid[0].start, valid[0].end))
        for (i in 1 until valid.size) {
            val cur = spans.last()
            val w = valid[i]
            if (w.start - cur.end < pauseThreshold) {
                if (w.end > cur.end) cur.end = w.end
            } else {
                spans.add(TimeSpan(w.start, w.end))
            }
        }
        return spans
    }

    private fun mapSpanOffset(spans: List<TimeSpan>, targetOffset: Double, isEnd: Boolean = false): Double {
        var acc = 0.0
        for (i in spans.indices) {
            val sp = spans[i]
            val len = max(0.02, sp.end - sp.start)
            val inside = if (isEnd) targetOffset <= acc + len + 1e-6 else targetOffset < acc + len - 1e-6
            if (inside || i == spans.lastIndex) {
                val local = min(len, max(0.0, targetOffset - acc))
                return sp.start + local
            }
            acc += len
        }
        return spans.last().end
    }

    fun distributeWords(cue: SubCue, sourceWords: List<SubWord>? = null): SubCue {
        val words = cue.text.trim().split(MULTI_SPACE_REGEX).filter { it.isNotEmpty() }
        if (words.isEmpty()) return cue.copy(words = emptyList())

        val start = max(0.0, cue.start)
        val end = max(start + 0.1, cue.end)

        val weights = words.map { w ->
            val core = w.replace(WORD_CORE_REGEX, "")
            val pauseBoost = when {
                STRONG_PUNCT_REGEX.containsMatchIn(w) -> 3.5
                SOFT_PUNCT_REGEX.containsMatchIn(w) -> 1.8
                else -> 0.0
            }
            max(2, core.length).toDouble() + pauseBoost
        }
        val total = weights.sum().let { if (it > 0.0) it else 1.0 }

        if (!sourceWords.isNullOrEmpty()) {
            val spans = extractSpeechSpans(sourceWords, start, end, 0.15)
            val totalActive = spans.sumOf { max(0.02, it.end - it.start) }
            if (totalActive >= 0.15) {
                var acc = 0.0
                val mapped = words.mapIndexed { i, w ->
                    val off0 = (acc / total) * totalActive
                    acc += weights[i]
                    val off1 = (acc / total) * totalActive
                    val ws = mapSpanOffset(spans, off0, false)
                    val we = max(ws + 0.04, mapSpanOffset(spans, off1, true))
                    SubWord(w, ws, we, cue.speaker)
                }
                return cue.copy(start = start, end = end, words = mapped)
            }
        }

        val dur = end - start
        var acc = 0.0
        val distributed = words.mapIndexed { i, w ->
            val ws = start + (acc / total) * dur
            acc += weights[i]
            val we = start + (acc / total) * dur
            SubWord(w, ws, max(ws + 0.03, we), cue.speaker)
        }
        return cue.copy(start = start, end = end, words = distributed)
    }

    fun parseSubtitleText(text: String): List<SubCue> {
        val blocks = text.replace("\r\n", "\n").replace('\r', '\n').split(Regex("""\n\n+"""))
        val parsed = mutableListOf<SubCue>()
        for (b in blocks) {
            val lines = b.trim().split('\n')
            val arrowIdx = lines.indexOfFirst { it.contains("-->") }
            if (arrowIdx == -1) continue
            val parts = lines[arrowIdx].split("-->")
            if (parts.size < 2) continue
            val start = parseTimeCode(parts[0])
            val end = parseTimeCode(parts[1].trim().split(MULTI_SPACE_REGEX).firstOrNull() ?: "")
            val cueText = lines.drop(arrowIdx + 1)
                .joinToString(" ")
                .replace(HTML_TAG_REGEX, "")
                .trim()
            if (cueText.isNotEmpty() && end > start) {
                parsed.add(distributeWords(SubCue(start, end, cueText)))
            }
        }
        return normalizeCueSequence(parsed)
    }

    private fun decodeHtmlEntities(str: String): String {
        return str
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&apos;", "'")
            .replace("&nbsp;", " ")
            .replace(HTML_NUM_ENTITY_REGEX) { m ->
                val code = m.groupValues[1].toIntOrNull() ?: 0
                if (code > 0) code.toChar().toString() else ""
            }
    }

    fun parseYouTubeXmlCaptions(xmlText: String): List<RawSegment> {
        val segments = mutableListOf<RawSegment>()
        for (m in XML_CAPTION_REGEX.findAll(xmlText)) {
            val attrs = m.groupValues[2]
            val body = decodeHtmlEntities(m.groupValues[3].replace(HTML_TAG_REGEX, " "))
                .replace(MULTI_SPACE_REGEX, " ")
                .trim()
            if (body.isEmpty()) continue
            val start = ATTR_START_REGEX.find(attrs)?.groupValues?.get(1)?.toDoubleOrNull()
                ?: ATTR_T_REGEX.find(attrs)?.groupValues?.get(1)?.toDoubleOrNull()?.div(1000.0)
                ?: continue
            val dur = ATTR_DUR_REGEX.find(attrs)?.groupValues?.get(1)?.toDoubleOrNull()
                ?: ATTR_D_REGEX.find(attrs)?.groupValues?.get(1)?.toDoubleOrNull()?.div(1000.0)
                ?: 2.0
            segments.add(RawSegment(start = max(0.0, start), end = max(0.0, start) + max(0.1, dur), text = body))
        }
        return segments
    }

    fun smartSplitLongCues(cueList: List<SubCue>, maxWords: Int = 14, enabled: Boolean = true): List<SubCue> {
        if (!enabled) return cueList
        val out = mutableListOf<SubCue>()

        for (cue in cueList) {
            val words = cue.words
            if (words.isEmpty()) {
                out.add(cue)
                continue
            }
            var hasPause = false
            for (idx in 0 until words.lastIndex) {
                val spChange = words[idx].speaker != null && words[idx + 1].speaker != null &&
                    words[idx].speaker != words[idx + 1].speaker
                if (spChange || (words[idx + 1].start - words[idx].end) >= 0.75) {
                    hasPause = true
                    break
                }
            }
            if (words.size <= maxWords && !hasPause) {
                out.add(cue)
                continue
            }

            val currentWords = mutableListOf<SubWord>()
            for (i in words.indices) {
                val w = words[i]
                currentWords.add(w)
                val isLast = i == words.lastIndex
                val nextW = if (!isLast) words[i + 1] else null
                val gap = if (nextW != null) nextW.start - w.end else 0.0
                val speakerChange = nextW != null && w.speaker != null && nextW.speaker != null && w.speaker != nextW.speaker
                val remaining = words.lastIndex - i
                val hasStrongPunct = STRONG_PUNCT_REGEX.containsMatchIn(w.word)
                val hasSoftPunct = SOFT_PUNCT_REGEX.containsMatchIn(w.word)

                val shouldSplit = !isLast && (
                    speakerChange ||
                        (gap >= 1.2 && currentWords.size >= 1 && remaining >= 1) ||
                        (gap >= 0.75 && currentWords.size >= 2 && remaining >= 2) ||
                        (words.size > maxWords && (
                            (currentWords.size >= 6 && hasStrongPunct) ||
                                (currentWords.size >= 9 && (hasSoftPunct || gap >= 0.35)) ||
                                currentWords.size >= maxWords
                            ))
                    )

                if (shouldSplit || isLast) {
                    val sp = currentWords.firstNotNullOfOrNull { it.speaker } ?: cue.speaker
                    val slice = currentWords.toList()
                    out.add(
                        SubCue(
                            start = slice.first().start,
                            end = max(slice.last().end, slice.first().start + 0.05),
                            text = slice.joinToString(" ") { it.word },
                            words = slice,
                            speaker = sp
                        )
                    )
                    currentWords.clear()
                }
            }
        }
        return out
    }

    fun buildCues(rawSegments: List<RawSegment>, rawWords: List<SubWord>, smartSplitEnabled: Boolean = true): List<SubCue> {
        fun normalizeWord(w: SubWord): SubWord? {
            val t = w.word.trim()
            if (t.isEmpty() || !w.start.isFinite() || !w.end.isFinite()) return null
            val e = if (w.end > w.start) w.end else w.start + 0.08
            return SubWord(t, max(0.0, w.start), e, w.speaker)
        }

        class WorkSeg(
            val start: Double,
            val end: Double,
            val text: String,
            val words: MutableList<SubWord>,
            val hasInlineWords: Boolean,
            val speaker: Int?
        )

        val segs = rawSegments.mapNotNull { s ->
            val t = s.text.trim()
            if (t.isEmpty() || !s.start.isFinite()) return@mapNotNull null
            val st = max(0.0, s.start)
            val en = if (s.end.isFinite() && s.end > st) s.end else st + 0.1
            val inline = s.words.mapNotNull(::normalizeWord).toMutableList()
            WorkSeg(st, en, t, inline, inline.isNotEmpty(), s.speaker)
        }.sortedBy { it.start }

        if (segs.isEmpty()) return emptyList()

        val words = rawWords.mapNotNull(::normalizeWord).sortedBy { it.start }
        val flatSegs = segs.filter { !it.hasInlineWords }

        if (words.isNotEmpty() && flatSegs.isNotEmpty()) {
            fun distToSeg(mid: Double, seg: WorkSeg): Double = when {
                mid < seg.start -> seg.start - mid
                mid > seg.end -> mid - seg.end
                else -> 0.0
            }
            var segIdx = 0
            for (w in words) {
                val mid = (w.start + w.end) * 0.5
                while (segIdx + 1 < flatSegs.size &&
                    flatSegs[segIdx].end < mid &&
                    distToSeg(mid, flatSegs[segIdx + 1]) <= distToSeg(mid, flatSegs[segIdx])
                ) {
                    segIdx++
                }
                var bestIdx = segIdx
                var bestDist = distToSeg(mid, flatSegs[segIdx])
                if (segIdx > 0) {
                    val prevDist = distToSeg(mid, flatSegs[segIdx - 1])
                    if (prevDist < bestDist) {
                        bestDist = prevDist
                        bestIdx = segIdx - 1
                    }
                }
                if (bestDist <= 2.5) {
                    flatSegs[bestIdx].words.add(w)
                }
            }
        }

        var result = segs.map { c ->
            if (c.words.isNotEmpty()) {
                val sortedWords = c.words.sortedBy { it.start }.toMutableList()
                for (wi in 1 until sortedWords.size) {
                    var ws = sortedWords[wi].start
                    var we = sortedWords[wi].end
                    if (ws < sortedWords[wi - 1].start) ws = sortedWords[wi - 1].start
                    if (we <= ws) we = ws + 0.05
                    sortedWords[wi] = sortedWords[wi].copy(start = ws, end = we)
                }
                val wordStart = sortedWords.first().start
                val wordEnd = max(sortedWords.last().end, wordStart + 0.05)
                if (!c.hasInlineWords) {
                    val segTokens = c.text.split(MULTI_SPACE_REGEX).filter { it.isNotEmpty() }
                    val segDur = max(0.05, c.end - c.start)
                    val wordSpan = wordEnd - wordStart
                    val tokenRatio = if (segTokens.isNotEmpty()) sortedWords.size.toDouble() / segTokens.size else 1.0
                    val badCount = segTokens.size >= 2 && (tokenRatio < 0.6 || tokenRatio > 1.8)
                    val collapsedTiming = segDur >= 0.8 && wordSpan < min(0.4, segDur * 0.28)
                    val overlapWithSeg = min(wordEnd, c.end) - max(wordStart, c.start)
                    val strayOnly = overlapWithSeg <= 0.0 && segDur >= 0.3
                    if (badCount || collapsedTiming || strayOnly) {
                        return@map distributeWords(SubCue(c.start, c.end, c.text, speaker = c.speaker))
                    }
                }
                val sp = c.speaker ?: sortedWords.firstNotNullOfOrNull { it.speaker }
                val cueEnd = if (!c.hasInlineWords && c.end > wordEnd && (c.end - wordEnd) <= 2.0) c.end else wordEnd
                SubCue(
                    start = wordStart,
                    end = cueEnd,
                    text = sortedWords.joinToString(" ") { it.word },
                    words = sortedWords,
                    speaker = sp
                )
            } else {
                distributeWords(SubCue(c.start, c.end, c.text, speaker = c.speaker))
            }
        }

        result = smartSplitLongCues(result, 14, smartSplitEnabled)
        return normalizeCueSequence(result)
    }

    fun normalizeCueSequence(cueList: List<SubCue>): List<SubCue> {
        if (cueList.isEmpty()) return emptyList()
        val list = cueList.mapNotNull { c ->
            val text = c.text.trim()
            if (text.isEmpty()) return@mapNotNull null
            val st = max(0.0, if (c.start.isFinite()) c.start else 0.0)
            val en = max(st + 0.03, if (c.end.isFinite()) c.end else st + 0.1)
            val fixed = if (c.words.isEmpty()) distributeWords(c.copy(start = st, end = en, text = text))
            else c.copy(start = st, end = en, text = text)
            if (fixed.words.isEmpty()) null else fixed
        }.sortedBy { it.start }.toMutableList()

        for (i in 0 until list.lastIndex) {
            var cur = list[i]
            var next = list[i + 1]
            if (next.start < cur.start + 0.04 && next.end > cur.start + 0.08) {
                val nudgedStart = cur.start + 0.04
                val nextWords = next.words.map { w ->
                    val ws = max(w.start, nudgedStart)
                    val we = if (w.end <= ws) min(next.end, ws + 0.03) else w.end
                    w.copy(start = ws, end = we)
                }
                next = next.copy(start = nudgedStart, words = nextWords)
                list[i + 1] = next
            }
            if (cur.end > next.start) {
                val clampedEnd = max(cur.start + 0.03, next.start - 0.001)
                val clampedWords = cur.words.map { w ->
                    val ws = if (w.start > clampedEnd) max(cur.start, clampedEnd - 0.02) else w.start
                    var we = min(w.end, clampedEnd)
                    if (we <= ws) we = min(clampedEnd, ws + 0.02)
                    w.copy(start = ws, end = we)
                }
                cur = cur.copy(end = clampedEnd, words = clampedWords)
                list[i] = cur
            }
        }
        return list
    }

    private fun cueWindow(cues: List<SubCue>, i: Int, offsetSec: Double, holdSec: Double): Pair<Double, Double> {
        val startTime = max(0.0, cues[i].start + offsetSec)
        var endTime = cues[i].end + offsetSec
        endTime = if (i == cues.lastIndex) {
            endTime + max(0.6, holdSec)
        } else {
            val nextStart = max(0.0, cues[i + 1].start + offsetSec)
            min(endTime + holdSec, nextStart)
        }
        return startTime to endTime
    }

    fun findActiveCueIndex(
        cues: List<SubCue>,
        t: Double,
        offsetSec: Double = 0.0,
        holdSec: Double = 0.0,
        hintIdx: Int = -1
    ): Int {
        val len = cues.size
        if (len == 0) return -1

        if (hintIdx in 0 until len) {
            val (cs, ce) = cueWindow(cues, hintIdx, offsetSec, holdSec)
            if (t >= cs && t < ce) return hintIdx
            if (hintIdx + 1 < len) {
                val (ns, ne) = cueWindow(cues, hintIdx + 1, offsetSec, holdSec)
                if (t >= ns && t < ne) return hintIdx + 1
            }
        }

        var lo = 0
        var hi = len - 1
        var candidate = -1
        while (lo <= hi) {
            val mid = (lo + hi) ushr 1
            val st = max(0.0, cues[mid].start + offsetSec)
            if (st <= t) {
                candidate = mid
                lo = mid + 1
            } else {
                hi = mid - 1
            }
        }
        if (candidate < 0) return -1
        val (ws, we) = cueWindow(cues, candidate, offsetSec, holdSec)
        return if (t >= ws && t < we) candidate else -1
    }

    fun findBestDualCue(
        origCues: List<SubCue>,
        mainCue: SubCue?,
        t: Double,
        offsetSec: Double = 0.0,
        holdSec: Double = 0.0,
        mainIdx: Int = -1
    ): SubCue? {
        if (origCues.isEmpty()) return null
        if (mainCue != null && mainCue.start.isFinite() && mainCue.end.isFinite()) {
            if (mainIdx in origCues.indices) {
                val same = origCues[mainIdx]
                if (abs(same.start - mainCue.start) <= 0.35 && abs(same.end - mainCue.end) <= 0.45) {
                    return same
                }
            }
            var lo = 0
            var hi = origCues.lastIndex
            var center = 0
            while (lo <= hi) {
                val mid = (lo + hi) ushr 1
                if (origCues[mid].start <= mainCue.start) {
                    center = mid
                    lo = mid + 1
                } else {
                    hi = mid - 1
                }
            }
            val scanFrom = max(0, center - 3)
            val scanTo = min(origCues.lastIndex, center + 4)
            var best: SubCue? = null
            var bestOverlap = 0.0
            for (i in scanFrom..scanTo) {
                val c = origCues[i]
                val overlap = min(mainCue.end, c.end) - max(mainCue.start, c.start)
                if (overlap > bestOverlap) {
                    bestOverlap = overlap
                    best = c
                }
            }
            if (best != null && bestOverlap > 0.0) return best
        }
        val activeIdx = findActiveCueIndex(origCues, t, offsetSec, holdSec, -1)
        return if (activeIdx >= 0) origCues[activeIdx] else null
    }

    fun sliceChunkToCues(chunk: ChunkResult, smartSplitEnabled: Boolean = true): List<SubCue> {
        val cSegs = mutableListOf<RawSegment>()
        val cWords = mutableListOf<SubWord>()
        val flatIntervals = mutableListOf<TimeSpan>()

        for (seg in chunk.segments) {
            val absMid = (seg.start + seg.end) * 0.5 + chunk.pos
            if (seg.words.isNotEmpty()) {
                val shifted = seg.words.mapNotNull { w ->
                    val wMid = (w.start + w.end) * 0.5 + chunk.pos
                    if (wMid < chunk.cutoff || wMid >= chunk.nextCutoff) return@mapNotNull null
                    SubWord(w.word, w.start + chunk.pos, w.end + chunk.pos, w.speaker)
                }
                if (shifted.isNotEmpty()) {
                    cSegs.add(
                        RawSegment(
                            start = shifted.first().start,
                            end = max(shifted.last().end, shifted.first().start + 0.05),
                            text = shifted.joinToString(" ") { it.word }.trim(),
                            words = shifted,
                            speaker = seg.speaker
                        )
                    )
                }
                continue
            }
            if (absMid < chunk.cutoff || absMid >= chunk.nextCutoff) continue
            val sStart = seg.start + chunk.pos
            val sEnd = seg.end + chunk.pos
            flatIntervals.add(TimeSpan(sStart - 0.1, sEnd + 0.1))
            cSegs.add(RawSegment(sStart, sEnd, seg.text, speaker = seg.speaker))
        }

        for (w in chunk.words) {
            val absMid = (w.start + w.end) * 0.5 + chunk.pos
            val inCut = absMid >= chunk.cutoff && absMid < chunk.nextCutoff
            val inKeptSeg = !inCut && flatIntervals.any { absMid >= it.start && absMid <= it.end }
            if (!inCut && !inKeptSeg) continue
            cWords.add(SubWord(w.word, w.start + chunk.pos, w.end + chunk.pos, w.speaker))
        }
        return if (cSegs.isNotEmpty()) buildCues(cSegs, cWords, smartSplitEnabled) else emptyList()
    }

    fun mergeChunkResults(orderedItems: List<ChunkResult>): Pair<List<RawSegment>, List<SubWord>> {
        val allSegments = mutableListOf<RawSegment>()
        val allWords = mutableListOf<SubWord>()
        val boundaryCandidates = mutableListOf<RawSegment>()

        for (idx in orderedItems.indices) {
            val item = orderedItems[idx]
            val cPos = item.pos
            val cCutoff = item.cutoff
            val cNextCutoff = item.nextCutoff

            for (seg in item.segments) {
                val segStart = seg.start + cPos
                val segEnd = seg.end + cPos
                val absMid = (seg.start + seg.end) * 0.5 + cPos
                if (seg.words.isNotEmpty()) {
                    val shifted = seg.words.mapNotNull { w ->
                        val wMid = (w.start + w.end) * 0.5 + cPos
                        if (wMid < cCutoff || wMid >= cNextCutoff) return@mapNotNull null
                        SubWord(w.word, w.start + cPos, w.end + cPos, w.speaker)
                    }
                    if (shifted.isNotEmpty()) {
                        allSegments.add(
                            RawSegment(
                                start = shifted.first().start,
                                end = max(shifted.last().end, shifted.first().start + 0.05),
                                text = shifted.joinToString(" ") { it.word }.trim(),
                                words = shifted,
                                speaker = seg.speaker
                            )
                        )
                    }
                    continue
                }
                if (absMid < cCutoff || absMid >= cNextCutoff) {
                    val isRightSeam = idx < orderedItems.lastIndex &&
                        cNextCutoff.isFinite() &&
                        absMid >= cNextCutoff &&
                        segStart < cNextCutoff + 1.5 &&
                        segEnd > cNextCutoff - 1.5
                    val isLeftSeam = idx > 0 &&
                        cCutoff.isFinite() &&
                        absMid < cCutoff &&
                        segStart < cCutoff &&
                        segEnd > cCutoff
                    if ((isRightSeam || isLeftSeam) && seg.text.trim().isNotEmpty()) {
                        boundaryCandidates.add(
                            RawSegment(segStart, max(segEnd, segStart + 0.1), seg.text, speaker = seg.speaker)
                        )
                    }
                    continue
                }
                allSegments.add(RawSegment(segStart, segEnd, seg.text, speaker = seg.speaker))
            }

            for (w in item.words) {
                val absMid = (w.start + w.end) * 0.5 + cPos
                if (absMid < cCutoff || absMid >= cNextCutoff) continue
                allWords.add(SubWord(w.word, w.start + cPos, w.end + cPos, w.speaker))
            }
        }

        if (boundaryCandidates.isNotEmpty()) {
            var rescuedAny = false
            for (cand in boundaryCandidates) {
                val minOverlap = min(0.15, (cand.end - cand.start) * 0.3)
                val covered = allSegments.any { kept ->
                    (min(cand.end, kept.end) - max(cand.start, kept.start)) > minOverlap
                }
                if (!covered) {
                    allSegments.add(cand)
                    rescuedAny = true
                }
            }
            if (rescuedAny) allSegments.sortBy { it.start }
        }

        return allSegments to allWords
    }

    fun formatTimeDisplay(sec: Double): String {
        val total = max(0, floor(if (sec.isFinite()) sec else 0.0).toInt())
        val h = total / 3600
        val m = (total % 3600) / 60
        val s = total % 60
        return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%02d:%02d".format(m, s)
    }

    fun timeVTT(sec: Double): String {
        val ms = max(0L, (sec * 1000.0).roundToLong())
        val h = ms / 3_600_000L
        val m = (ms % 3_600_000L) / 60_000L
        val s = (ms % 60_000L) / 1000L
        val rem = ms % 1000L
        return "%02d:%02d:%02d.%03d".format(h, m, s, rem)
    }

    fun timeSRT(sec: Double): String = timeVTT(sec).replace('.', ',')

    fun timeASS(sec: Double): String {
        val cs = max(0L, (sec * 100.0).roundToLong())
        val h = cs / 360_000L
        val m = (cs % 360_000L) / 6_000L
        val s = (cs % 6_000L) / 100L
        val rem = cs % 100L
        return "%d:%02d:%02d.%02d".format(h, m, s, rem)
    }

    fun hexToASS(hex: String, alphaHex: String = "00"): String {
        val clean = hex.removePrefix("#").trim()
        if (clean.length != 6) return "&H${alphaHex}FFFFFF"
        val r = clean.substring(0, 2).uppercase()
        val g = clean.substring(2, 4).uppercase()
        val b = clean.substring(4, 6).uppercase()
        return "&H$alphaHex$b$g$r"
    }

    private fun formatCueText(cue: SubCue, showSpeakers: Boolean, speakerPrefix: String = "Speaker"): String {
        val base = cue.text.replace("-->", "—>")
        if (!showSpeakers || cue.speaker == null) return base
        return "[$speakerPrefix ${max(0, cue.speaker) + 1}] $base"
    }

    fun generateVTT(cues: List<SubCue>, showSpeakers: Boolean = false, speakerPrefix: String = "Speaker"): String {
        return "WEBVTT\n\n" + cues.joinToString("\n") { c ->
            "${timeVTT(c.start)} --> ${timeVTT(c.end)}\n${formatCueText(c, showSpeakers, speakerPrefix)}\n"
        }
    }

    fun generateSRT(cues: List<SubCue>, showSpeakers: Boolean = false, speakerPrefix: String = "Speaker"): String {
        return cues.mapIndexed { i, c ->
            "${i + 1}\n${timeSRT(c.start)} --> ${timeSRT(c.end)}\n${formatCueText(c, showSpeakers, speakerPrefix)}\n"
        }.joinToString("\n")
    }

    fun generateASS(
        cues: List<SubCue>,
        style: SubtitleStyleConfig,
        accentHex: String = "#1b8ef2",
        speakerPrefix: String = "Speaker"
    ): String {
        val fontSize = (style.sizeSp * 3.2).roundToInt()
        val marginV = (style.bottomPercent * 10.8).roundToInt()
        val primaryCol = hexToASS(style.textColorHex, "00")
        val secondaryCol = hexToASS(accentHex, "55")
        val backAlpha = if (style.bgEnabled) {
            (((100 - style.bgOpacity.coerceIn(0, 100)) / 100.0) * 255.0).roundToInt()
                .toString(16).padStart(2, '0').uppercase()
        } else "FF"
        val backCol = "&H${backAlpha}000000"
        val speakerPalette = listOf("&H00F8BD38&", "&H0024BFFB&", "&H0099D334&", "&H00B672F4&", "&H00FA8BA7&", "&H003C92FB&")

        val sb = StringBuilder()
        sb.append("[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n")
        sb.append("[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\n")
        sb.append("Style: Default,Inter,$fontSize,$primaryCol,$secondaryCol,&H00000000,$backCol,-1,0,0,0,100,100,0,0,1,3,0,2,40,40,$marginV,1\n\n")
        sb.append("[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")

        for (c in cues) {
            var prevEnd = c.start
            val prefix = if (style.speakerSep && c.speaker != null) {
                val spIdx = max(0, c.speaker)
                val spCol = speakerPalette[spIdx % speakerPalette.size]
                "{\\c$spCol}[$speakerPrefix ${spIdx + 1}]{\\r} "
            } else ""
            val txt = c.words.joinToString("") { w ->
                val gapCs = max(0, ((w.start - prevEnd) * 100.0).roundToInt())
                val durCs = max(1, ((w.end - w.start) * 100.0).roundToInt())
                prevEnd = max(prevEnd, w.end)
                val gapTag = if (gapCs > 0) "{\\k$gapCs}" else ""
                val cleanWord = w.word.replace("\r\n", "\\N").replace("\n", "\\N")
                "$gapTag{\\kf$durCs}$cleanWord "
            }.trim().ifEmpty { c.text }
            sb.append("Dialogue: 0,${timeASS(c.start)},${timeASS(c.end)},Default,,0,0,0,,$prefix$txt\n")
        }
        return sb.toString()
    }

    fun generateTXT(cues: List<SubCue>, showSpeakers: Boolean = false, speakerPrefix: String = "Speaker"): String {
        return cues.joinToString("\n") { c ->
            if (showSpeakers && c.speaker != null) "[$speakerPrefix ${max(0, c.speaker) + 1}] ${c.text}" else c.text
        }
    }

    fun cleanTappedWord(raw: String): String {
        return raw.trim()
            .replace(Regex("""^[\p{P}\p{S}]+|[\p{P}\p{S}]+$"""), "")
            .trim()
    }
}
