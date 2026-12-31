(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.SubLyter = root.SubLyter || {};
  root.SubLyter.subtitles = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  const LANG_CODES = {
    Russian: 'ru',
    English: 'en',
    Turkish: 'tr',
    Azerbaijani: 'az',
    Arabic: 'ar',
    Armenian: 'hy',
    Belarusian: 'be',
    Bengali: 'bn',
    Bulgarian: 'bg',
    Catalan: 'ca',
    'Chinese (Simplified)': 'zh',
    'Chinese (Traditional)': 'zh-TW',
    Croatian: 'hr',
    Czech: 'cs',
    Danish: 'da',
    Dutch: 'nl',
    Estonian: 'et',
    Filipino: 'tl',
    Finnish: 'fi',
    French: 'fr',
    Georgian: 'ka',
    German: 'de',
    Greek: 'el',
    Hebrew: 'he',
    Hindi: 'hi',
    Hungarian: 'hu',
    Indonesian: 'id',
    Italian: 'it',
    Japanese: 'ja',
    Kazakh: 'kk',
    Korean: 'ko',
    Kyrgyz: 'ky',
    Latvian: 'lv',
    Lithuanian: 'lt',
    Malay: 'ms',
    Norwegian: 'no',
    Persian: 'fa',
    Polish: 'pl',
    Portuguese: 'pt',
    Romanian: 'ro',
    Serbian: 'sr',
    Slovak: 'sk',
    Slovenian: 'sl',
    Spanish: 'es',
    Swahili: 'sw',
    Swedish: 'sv',
    Tajik: 'tg',
    Tamil: 'ta',
    Thai: 'th',
    Ukrainian: 'uk',
    Urdu: 'ur',
    Uzbek: 'uz',
    Vietnamese: 'vi'
  };

  const HALLUCINATION_REGEX = /(субтитры\s+(сделал|создал|добавил|подготовил|писал)|редактор\s+субтитров|корректор\s+|dimatorzok|продолжение\s+следует|amara\.org|подписывайтесь\s+на\s+канал|ставь(те)?\s+лайк)/i;

  function isWhisperHallucination(seg, enabled = true) {
    const text = String((seg && seg.text) || '').trim();
    if (!text) return true;
    if (!enabled) return false;
    if (HALLUCINATION_REGEX.test(text)) return true;
    if (typeof seg.no_speech_prob === 'number') {
      if (seg.no_speech_prob > 0.92 && typeof seg.avg_logprob === 'number' && seg.avg_logprob < -1.0) {
        return true;
      }
      if (seg.no_speech_prob > 0.95 && text.length < 6 && !/[\p{L}\p{N}]{3}/u.test(text)) {
        return true;
      }
    }
    if (typeof seg.compression_ratio === 'number') {
      if (seg.compression_ratio > 3.5) return true;
      if (seg.compression_ratio > 2.6 && typeof seg.avg_logprob === 'number' && seg.avg_logprob < -0.8) {
        return true;
      }
    }
    return false;
  }

  function parseTimeCode(str) {
    const p = String(str || '').trim().replace(',', '.').split(':');
    if (p.length === 3) return (+p[0]) * 3600 + (+p[1]) * 60 + (+p[2]);
    if (p.length === 2) return (+p[0]) * 60 + (+p[1]);
    return 0;
  }

  function extractSpeechSpans(sourceWords, fallbackStart, fallbackEnd, pauseThreshold = 0.15) {
    const valid = [];
    for (let i = 0; i < (sourceWords || []).length; i++) {
      const w = sourceWords[i];
      if (!w) continue;
      const ws = Number(w.start);
      const we = Number(w.end);
      if (isFinite(ws) && isFinite(we) && we > ws) {
        valid.push({ start: ws, end: we });
      }
    }
    if (!valid.length) {
      const safeStart = Math.max(0, Number(fallbackStart) || 0);
      return [{ start: safeStart, end: Math.max(safeStart + 0.1, Number(fallbackEnd) || safeStart + 0.1) }];
    }
    valid.sort((a, b) => a.start - b.start);
    const spans = [{ start: valid[0].start, end: valid[0].end }];
    for (let i = 1; i < valid.length; i++) {
      const cur = spans[spans.length - 1];
      if (valid[i].start - cur.end < pauseThreshold) {
        if (valid[i].end > cur.end) cur.end = valid[i].end;
      } else {
        spans.push({ start: valid[i].start, end: valid[i].end });
      }
    }
    return spans;
  }

  function mapSpanOffset(spans, targetOffset, isEnd = false) {
    let acc = 0;
    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      const len = Math.max(0.02, sp.end - sp.start);
      const inside = isEnd
        ? targetOffset <= acc + len + 1e-6
        : targetOffset < acc + len - 1e-6;
      if (inside || i === spans.length - 1) {
        const local = Math.min(len, Math.max(0, targetOffset - acc));
        return sp.start + local;
      }
      acc += len;
    }
    return spans[spans.length - 1].end;
  }

  function distributeWords(cue, sourceWords = null) {
    const words = String(cue.text || '').split(/\s+/).filter(Boolean);
    cue.words = [];
    if (!words.length) return;

    const start = Math.max(0, Number(cue.start) || 0);
    const end = Math.max(start + 0.1, Number(cue.end) || 0);

    const weights = words.map((w) => {
      const core = w.replace(/[^\p{L}\p{N}]/gu, '');
      const pauseBoost = /[.!?…]$/.test(w) ? 3.5 : (/[,;:—–-]$/.test(w) ? 1.8 : 0);
      return Math.max(2, core.length) + pauseBoost;
    });
    const total = weights.reduce((a, b) => a + b, 0) || 1;

    if (Array.isArray(sourceWords) && sourceWords.length) {
      const spans = extractSpeechSpans(sourceWords, start, end, 0.15);
      const totalActive = spans.reduce((s, sp) => s + Math.max(0.02, sp.end - sp.start), 0);
      if (totalActive >= 0.15) {
        let acc = 0;
        cue.words = words.map((w, i) => {
          const off0 = (acc / total) * totalActive;
          acc += weights[i];
          const off1 = (acc / total) * totalActive;
          const ws = mapSpanOffset(spans, off0, false);
          const we = Math.max(ws + 0.04, mapSpanOffset(spans, off1, true));
          return { word: w, start: ws, end: we };
        });
        return;
      }
    }

    const dur = end - start;
    let acc = 0;
    cue.words = words.map((w, i) => {
      const ws = start + (acc / total) * dur;
      acc += weights[i];
      const we = start + (acc / total) * dur;
      return { word: w, start: ws, end: we };
    });
  }

  function parseSubtitleText(text) {
    const blocks = String(text || '').replace(/\r\n?/g, '\n').split(/\n\n+/);
    const parsedCues = [];
    for (const b of blocks) {
      const lines = b.trim().split('\n');
      const arrowIdx = lines.findIndex((l) => l.includes('-->'));
      if (arrowIdx === -1) continue;
      const [sStr, eStr] = lines[arrowIdx].split('-->');
      const start = parseTimeCode(sStr);
      const end = parseTimeCode((eStr || '').trim().split(/\s+/)[0]);
      const cueText = lines.slice(arrowIdx + 1).join(' ').replace(/<[^>]+>/g, '').trim();
      if (cueText && end > start) {
        const cue = { start, end, text: cueText, words: [] };
        distributeWords(cue);
        parsedCues.push(cue);
      }
    }
    return parsedCues;
  }

  function smartSplitLongCues(cueList, maxWords = 14, enabled = true) {
    if (!enabled) return cueList;
    const out = [];

    for (const cue of cueList) {
      const words = cue.words || [];
      if (!words.length) {
        out.push(cue);
        continue;
      }
      let hasPause = false;
      for (let idx = 0; idx < words.length - 1; idx++) {
        const spChange = typeof words[idx].speaker === 'number' && typeof words[idx + 1].speaker === 'number' && words[idx].speaker !== words[idx + 1].speaker;
        if (spChange || (words[idx + 1].start - words[idx].end) >= 0.75) {
          hasPause = true;
          break;
        }
      }
      if (words.length <= maxWords && !hasPause) {
        out.push(cue);
        continue;
      }

      let currentWords = [];
      for (let i = 0; i < words.length; i++) {
        const w = words[i];
        currentWords.push(w);

        const isLast = i === words.length - 1;
        const nextW = !isLast ? words[i + 1] : null;
        const gap = nextW ? (nextW.start - w.end) : 0;
        const speakerChange = Boolean(nextW && typeof w.speaker === 'number' && typeof nextW.speaker === 'number' && w.speaker !== nextW.speaker);
        const remaining = words.length - 1 - i;
        const hasStrongPunct = /[.!?…]$/.test(w.word);
        const hasSoftPunct = /[,;:—–-]$/.test(w.word);

        const shouldSplit = !isLast && (
          speakerChange ||
          (gap >= 1.2 && currentWords.length >= 1 && remaining >= 1) ||
          (gap >= 0.75 && currentWords.length >= 2 && remaining >= 2) ||
          (words.length > maxWords && (
            (currentWords.length >= 6 && hasStrongPunct) ||
            (currentWords.length >= 9 && (hasSoftPunct || gap >= 0.35)) ||
            currentWords.length >= maxWords
          ))
        );

        if (shouldSplit || isLast) {
          const spWord = currentWords.find((x) => typeof x.speaker === 'number');
          const sp = spWord ? spWord.speaker : cue.speaker;
          const nextCue = {
            start: currentWords[0].start,
            end: Math.max(currentWords[currentWords.length - 1].end, currentWords[0].start + 0.05),
            text: currentWords.map((x) => x.word).join(' '),
            words: currentWords
          };
          if (typeof sp === 'number') nextCue.speaker = sp;
          out.push(nextCue);
          currentWords = [];
        }
      }
    }
    return out;
  }

  /** Выравнивание слов по сегментам за O(W + S) двумя указателями вместо O(W * S). */
  function buildCues(rawSegments, rawWords, smartSplitEnabled = true) {
    const normalizeWordEntry = (w) => {
      const start = Number(w && w.start);
      let end = Number(w && w.end);
      const text = String((w && (w.word || w.punctuated_word)) || '').trim();
      if (!text || !isFinite(start) || !isFinite(end)) return null;
      if (!(end > start)) end = start + 0.08;
      const item = { word: text, start, end };
      if (typeof w.speaker === 'number' && isFinite(w.speaker)) item.speaker = w.speaker;
      return item;
    };

    const segs = (rawSegments || [])
      .map((s) => {
        const rawStart = Number(s && s.start);
        const rawEnd = Number(s && s.end);
        const text = String((s && s.text) || '').trim();
        if (!text || !isFinite(rawStart)) return null;
        const start = Math.max(0, rawStart);
        const end = (isFinite(rawEnd) && rawEnd > start) ? rawEnd : (start + 0.1);
        const inlineWords = Array.isArray(s.words) && s.words.length
          ? s.words.map(normalizeWordEntry).filter(Boolean)
          : [];
        const item = {
          start,
          end,
          text,
          words: inlineWords,
          hasInlineWords: inlineWords.length > 0
        };
        if (typeof s.speaker === 'number' && isFinite(s.speaker)) item.speaker = s.speaker;
        return item;
      })
      .filter(Boolean)
      .sort((a, b) => a.start - b.start);

    if (!segs.length) return [];

    const words = (rawWords || [])
      .map(normalizeWordEntry)
      .filter(Boolean)
      .sort((a, b) => a.start - b.start);

    const flatSegs = segs.filter((s) => !s.hasInlineWords);
    if (words.length && flatSegs.length) {
      const distToSeg = (mid, seg) => (mid < seg.start ? seg.start - mid : (mid > seg.end ? mid - seg.end : 0));
      let segIdx = 0;
      for (const w of words) {
        const mid = (w.start + w.end) / 2;
        while (segIdx + 1 < flatSegs.length && flatSegs[segIdx].end < mid && distToSeg(mid, flatSegs[segIdx + 1]) <= distToSeg(mid, flatSegs[segIdx])) {
          segIdx++;
        }
        let bestIdx = segIdx;
        let bestDist = distToSeg(mid, flatSegs[segIdx]);
        // Проверяем соседний сегмент слева на случай граничных слов
        if (segIdx > 0) {
          const prevDist = distToSeg(mid, flatSegs[segIdx - 1]);
          if (prevDist < bestDist) {
            bestDist = prevDist;
            bestIdx = segIdx - 1;
          }
        }
        if (bestDist <= 2.5) {
          flatSegs[bestIdx].words.push(w);
        }
      }
    }

    let result = segs.map((c) => {
      if (c.words.length) {
        c.words.sort((a, b) => a.start - b.start);
        for (let wi = 1; wi < c.words.length; wi++) {
          if (c.words[wi].start < c.words[wi - 1].start) {
            c.words[wi].start = c.words[wi - 1].start;
          }
          if (c.words[wi].end <= c.words[wi].start) {
            c.words[wi].end = c.words[wi].start + 0.05;
          }
        }
        const wordStart = c.words[0].start;
        const wordEnd = Math.max(c.words[c.words.length - 1].end, wordStart + 0.05);
        if (!c.hasInlineWords) {
          const segTokens = c.text.split(/\s+/).filter(Boolean);
          const segDur = Math.max(0.05, c.end - c.start);
          const wordSpan = wordEnd - wordStart;
          const tokenRatio = segTokens.length > 0 ? (c.words.length / segTokens.length) : 1;
          const badCount = segTokens.length >= 2 && (tokenRatio < 0.6 || tokenRatio > 1.8);
          const collapsedTiming = segDur >= 0.8 && wordSpan < Math.min(0.4, segDur * 0.28);
          const overlapWithSeg = Math.min(wordEnd, c.end) - Math.max(wordStart, c.start);
          const strayOnly = overlapWithSeg <= 0 && segDur >= 0.3;
          if (badCount || collapsedTiming || strayOnly) {
            const fallbackCue = { start: c.start, end: c.end, text: c.text, words: [] };
            if (typeof c.speaker === 'number') fallbackCue.speaker = c.speaker;
            distributeWords(fallbackCue);
            return fallbackCue;
          }
        }
        const spWord = c.words.find((w) => typeof w.speaker === 'number');
        const cueEnd = (!c.hasInlineWords && c.end > wordEnd && (c.end - wordEnd) <= 2.0) ? c.end : wordEnd;
        const cueObj = {
          start: wordStart,
          end: cueEnd,
          text: c.words.map((w) => w.word).join(' '),
          words: c.words
        };
        if (typeof c.speaker === 'number') cueObj.speaker = c.speaker;
        else if (spWord) cueObj.speaker = spWord.speaker;
        return cueObj;
      }
      const cue = { start: c.start, end: c.end, text: c.text, words: [] };
      if (typeof c.speaker === 'number') cue.speaker = c.speaker;
      distributeWords(cue);
      return cue;
    });

    result = smartSplitLongCues(result, 14, smartSplitEnabled);
    return normalizeCueSequence(result);
  }

  function normalizeCueSequence(cueList) {
    if (!Array.isArray(cueList) || !cueList.length) return [];
    const list = [];
    for (let i = 0; i < cueList.length; i++) {
      const c = cueList[i];
      if (!c) continue;
      const text = String(c.text || '').trim();
      if (!text) continue;
      const start = Math.max(0, Number(c.start) || 0);
      const end = Math.max(start + 0.03, Number(c.end) || start + 0.1);
      c.start = start;
      c.end = end;
      c.text = text;
      if (!Array.isArray(c.words) || !c.words.length) {
        distributeWords(c);
      }
      if (Array.isArray(c.words) && c.words.length) {
        list.push(c);
      }
    }
    list.sort((a, b) => a.start - b.start);

    for (let i = 0; i < list.length - 1; i++) {
      if (list[i + 1].start < list[i].start + 0.04 && list[i + 1].end > list[i].start + 0.08) {
        list[i + 1].start = list[i].start + 0.04;
        const nextWs = list[i + 1].words;
        if (nextWs && nextWs.length) {
          for (let wi = 0; wi < nextWs.length; wi++) {
            if (nextWs[wi].start < list[i + 1].start) nextWs[wi].start = list[i + 1].start;
            if (nextWs[wi].end <= nextWs[wi].start) {
              nextWs[wi].end = Math.min(list[i + 1].end, nextWs[wi].start + 0.03);
            }
          }
        }
      }
      if (list[i].end > list[i + 1].start) {
        list[i].end = Math.max(list[i].start + 0.03, list[i + 1].start - 0.001);
        const ws = list[i].words;
        if (ws && ws.length) {
          for (let wi = 0; wi < ws.length; wi++) {
            if (ws[wi].start > list[i].end) ws[wi].start = Math.max(list[i].start, list[i].end - 0.02);
            if (ws[wi].end > list[i].end) ws[wi].end = list[i].end;
            if (ws[wi].end <= ws[wi].start) {
              ws[wi].end = Math.min(list[i].end, ws[wi].start + 0.02);
            }
          }
        }
      }
    }

    return list;
  }

  function getCueWindow(cues, i, offsetSec, holdSec) {
    const startTime = Math.max(0, cues[i].start + offsetSec);
    let endTime = cues[i].end + offsetSec;
    if (i === cues.length - 1) {
      endTime += Math.max(0.6, holdSec);
    } else {
      const nextStart = Math.max(0, cues[i + 1].start + offsetSec);
      endTime = Math.min(endTime + holdSec, nextStart);
    }
    return { startTime, endTime };
  }

  /** Быстрый поиск активной реплики: O(1) по курсору hintIdx + O(log N) бинарный поиск. */
  function findActiveCueIndex(cues, t, offsetSec = 0, holdSec = 0, hintIdx = -1) {
    const len = cues ? cues.length : 0;
    if (!len) return -1;

    if (hintIdx >= 0 && hintIdx < len) {
      const cur = getCueWindow(cues, hintIdx, offsetSec, holdSec);
      if (t >= cur.startTime && t < cur.endTime) return hintIdx;
      if (hintIdx + 1 < len) {
        const nxt = getCueWindow(cues, hintIdx + 1, offsetSec, holdSec);
        if (t >= nxt.startTime && t < nxt.endTime) return hintIdx + 1;
      }
    }

    let lo = 0;
    let hi = len - 1;
    let candidate = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const startTime = Math.max(0, cues[mid].start + offsetSec);
      if (startTime <= t) {
        candidate = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (candidate < 0) return -1;
    const win = getCueWindow(cues, candidate, offsetSec, holdSec);
    return (t >= win.startTime && t < win.endTime) ? candidate : -1;
  }

  /** Подбор парной реплики второго трека строго по перекрытию времени с основным титром (fallback по текущему t). */
  function findBestDualCue(origCues, mainCue, t, offsetSec = 0, holdSec = 0, mainIdx = -1) {
    if (!Array.isArray(origCues) || !origCues.length) return null;
    if (mainCue && isFinite(mainCue.start) && isFinite(mainCue.end)) {
      if (mainIdx >= 0 && mainIdx < origCues.length) {
        const same = origCues[mainIdx];
        if (same && Math.abs((Number(same.start) || 0) - mainCue.start) <= 0.35 && Math.abs((Number(same.end) || 0) - mainCue.end) <= 0.45) {
          return same;
        }
      }
      let lo = 0;
      let hi = origCues.length - 1;
      let center = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        if ((Number(origCues[mid].start) || 0) <= mainCue.start) {
          center = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      const scanFrom = Math.max(0, center - 3);
      const scanTo = Math.min(origCues.length - 1, center + 4);
      let best = null;
      let bestOverlap = 0;
      for (let i = scanFrom; i <= scanTo; i++) {
        const c = origCues[i];
        if (!c) continue;
        const overlap = Math.min(mainCue.end, Number(c.end) || 0) - Math.max(mainCue.start, Number(c.start) || 0);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          best = c;
        }
      }
      if (best && bestOverlap > 0) return best;
    }
    const activeIdx = findActiveCueIndex(origCues, t, offsetSec, holdSec, -1);
    return activeIdx >= 0 ? origCues[activeIdx] : null;
  }

  function mergeChunkResults(orderedItems) {
    const allSegments = [];
    const allWords = [];
    const boundaryCandidates = [];
    for (let idx = 0; idx < orderedItems.length; idx++) {
      const item = orderedItems[idx];
      if (!item) continue;
      const cPos = Number(item.pos) || 0;
      const cCutoff = Number(item.cutoff);
      const cNextCutoff = Number(item.nextCutoff);

      (item.segments || []).forEach((seg) => {
        const segStart = seg.start + cPos;
        const segEnd = seg.end + cPos;
        const absMid = (seg.start + seg.end) / 2 + cPos;
        const hasInline = Array.isArray(seg.words) && seg.words.length > 0;
        if (hasInline) {
          const shiftedWords = [];
          seg.words.forEach((w) => {
            const wMid = (w.start + w.end) / 2 + cPos;
            if (wMid < cCutoff || wMid >= cNextCutoff) return;
            const wObj = { word: w.word, start: w.start + cPos, end: w.end + cPos };
            if (typeof w.speaker === 'number') wObj.speaker = w.speaker;
            shiftedWords.push(wObj);
          });
          if (shiftedWords.length) {
            const outSeg = {
              start: shiftedWords[0].start,
              end: Math.max(shiftedWords[shiftedWords.length - 1].end, shiftedWords[0].start + 0.05),
              text: shiftedWords.map((x) => x.word).join(' ').trim(),
              words: shiftedWords
            };
            if (typeof seg.speaker === 'number') outSeg.speaker = seg.speaker;
            allSegments.push(outSeg);
          }
          return;
        }
        if (absMid < cCutoff || absMid >= cNextCutoff) {
          const isRightSeam = idx < orderedItems.length - 1 &&
            isFinite(cNextCutoff) &&
            absMid >= cNextCutoff &&
            segStart < cNextCutoff + 1.5 &&
            segEnd > cNextCutoff - 1.5;
          const isLeftSeam = idx > 0 &&
            isFinite(cCutoff) &&
            absMid < cCutoff &&
            segStart < cCutoff &&
            segEnd > cCutoff;
          if ((isRightSeam || isLeftSeam) && String(seg.text || '').trim()) {
            const cand = { start: segStart, end: Math.max(segEnd, segStart + 0.1), text: seg.text };
            if (typeof seg.speaker === 'number') cand.speaker = seg.speaker;
            boundaryCandidates.push(cand);
          }
          return;
        }
        const outSeg = {
          start: segStart,
          end: segEnd,
          text: seg.text
        };
        if (typeof seg.speaker === 'number') outSeg.speaker = seg.speaker;
        allSegments.push(outSeg);
      });

      (item.words || []).forEach((w) => {
        const absMid = (w.start + w.end) / 2 + cPos;
        if (absMid < cCutoff || absMid >= cNextCutoff) return;
        const outWord = {
          word: w.word,
          start: w.start + cPos,
          end: w.end + cPos
        };
        if (typeof w.speaker === 'number') outWord.speaker = w.speaker;
        allWords.push(outWord);
      });
    }

    if (boundaryCandidates.length) {
      let rescuedAny = false;
      for (const cand of boundaryCandidates) {
        const minOverlap = Math.min(0.15, (cand.end - cand.start) * 0.3);
        const covered = allSegments.some((kept) => {
          const ov = Math.min(cand.end, kept.end) - Math.max(cand.start, kept.start);
          return ov > minOverlap;
        });
        if (!covered) {
          allSegments.push(cand);
          rescuedAny = true;
        }
      }
      if (rescuedAny) {
        allSegments.sort((a, b) => a.start - b.start);
      }
    }

    return { allSegments, allWords };
  }

  function cloneCues(cueList) {
    return (cueList || []).map((c) => {
      const cloned = {
        start: c.start,
        end: c.end,
        text: c.text,
        words: (c.words || []).map((w) => {
          const cw = { word: w.word, start: w.start, end: w.end };
          if (typeof w.speaker === 'number') cw.speaker = w.speaker;
          return cw;
        })
      };
      if (typeof c.speaker === 'number') cloned.speaker = c.speaker;
      return cloned;
    });
  }

  const timeVTT = (sec) => {
    const ms = Math.max(0, Math.round(sec * 1000));
    return `${String(Math.floor(ms / 3600000)).padStart(2, '0')}:${String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0')}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
  };
  const timeSRT = (sec) => timeVTT(sec).replace('.', ',');
  const timeASS = (sec) => {
    const cs = Math.max(0, Math.round(sec * 100));
    return `${Math.floor(cs / 360000)}:${String(Math.floor((cs % 360000) / 6000)).padStart(2, '0')}:${String(Math.floor((cs % 6000) / 100)).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
  };

  function hexToASS(hex, alphaHex = '00') {
    const clean = String(hex || '#ffffff').replace('#', '');
    if (clean.length !== 6) return `&H${alphaHex}FFFFFF`;
    const r = clean.substring(0, 2).toUpperCase();
    const g = clean.substring(2, 4).toUpperCase();
    const b = clean.substring(4, 6).toUpperCase();
    return `&H${alphaHex}${b}${g}${r}`;
  }

  function formatCueExportText(cue, opts) {
    const baseText = String((cue && cue.text) || '').replace(/-->/g, '—>');
    if (!opts || !opts.showSpeakers || typeof (cue && cue.speaker) !== 'number') return baseText;
    const spNum = Math.max(0, Math.floor(cue.speaker)) + 1;
    const label = typeof opts.formatSpeaker === 'function' ? opts.formatSpeaker(spNum) : `Speaker ${spNum}`;
    return `[${label}] ${baseText}`;
  }

  function generateVTT(cueArr, opts = {}) {
    return 'WEBVTT\n\n' + cueArr.map((c) => `${timeVTT(c.start)} --> ${timeVTT(c.end)}\n${formatCueExportText(c, opts)}\n`).join('\n');
  }

  function generateSRT(cueArr, opts = {}) {
    return cueArr.map((c, i) => `${i + 1}\n${timeSRT(c.start)} --> ${timeSRT(c.end)}\n${formatCueExportText(c, opts)}\n`).join('\n');
  }

  function generateASS(cueArr, styleOpts = {}) {
    const cleanFont = 'Inter';
    const fontSize = Math.round((parseInt(styleOpts.size, 10) || 18) * 3.2);
    const marginV = Math.round((parseInt(styleOpts.bottom, 10) || 12) * 10.8);
    const primaryCol = hexToASS(styleOpts.textColor || '#ffffff', '00');
    const secondaryCol = hexToASS(styleOpts.accentColor || '#1b8ef2', '55');
    const opacityVal = styleOpts.bgOpacity !== undefined ? (parseInt(styleOpts.bgOpacity, 10) || 62) : 62;
    const bgEnabled = styleOpts.bgEnabled !== false;
    const backAlpha = bgEnabled
      ? Math.round(((100 - opacityVal) / 100) * 255).toString(16).padStart(2, '0').toUpperCase()
      : 'FF';
    const backCol = `&H${backAlpha}000000`;
    const speakerPalette = ['&H00F8BD38&', '&H0024BFFB&', '&H0099D334&', '&H00B672F4&', '&H00FA8BA7&', '&H003C92FB&'];

    let out = `[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,${cleanFont},${fontSize},${primaryCol},${secondaryCol},&H00000000,${backCol},-1,0,0,0,100,100,0,0,1,3,0,2,40,40,${marginV},1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n`;
    cueArr.forEach((c) => {
      let prevEnd = c.start;
      let prefix = '';
      if (styleOpts.showSpeakers && typeof c.speaker === 'number') {
        const spIdx = Math.max(0, Math.floor(c.speaker));
        const label = typeof styleOpts.formatSpeaker === 'function' ? styleOpts.formatSpeaker(spIdx + 1) : `Speaker ${spIdx + 1}`;
        const spCol = speakerPalette[spIdx % speakerPalette.length];
        prefix = `{\\c${spCol}}[${label}]{\\r} `;
      }
      const txt = (c.words || []).map((w) => {
        const gapCs = Math.max(0, Math.round((w.start - prevEnd) * 100));
        const durCs = Math.max(1, Math.round((w.end - w.start) * 100));
        prevEnd = Math.max(prevEnd, w.end);
        const gapTag = gapCs > 0 ? `{\\k${gapCs}}` : '';
        const cleanWord = String(w.word).replace(/\r?\n/g, '\\N');
        return `${gapTag}{\\kf${durCs}}${cleanWord} `;
      }).join('');
      out += `Dialogue: 0,${timeASS(c.start)},${timeASS(c.end)},Default,,0,0,0,,${prefix}${txt.trim()}\n`;
    });
    return out;
  }

  function generateTXT(cueArr, opts = {}) {
    return cueArr.map((c) => {
      if (opts && opts.showSpeakers && typeof c.speaker === 'number') {
        const spNum = Math.max(0, Math.floor(c.speaker)) + 1;
        const label = typeof opts.formatSpeaker === 'function' ? opts.formatSpeaker(spNum) : `Speaker ${spNum}`;
        return `[${label}] ${c.text}`;
      }
      return c.text;
    }).join('\n');
  }

  function normalizeAlignToken(raw) {
    let s = String(raw || '').toLowerCase().replace(/ё/g, 'е');
    try {
      s = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    } catch (_) {}
    s = s.replace(/[^\p{L}\p{N}]+/gu, '');
    return s;
  }

  function boundedEditDistance(a, b, maxDist) {
    const la = a.length;
    const lb = b.length;
    if (Math.abs(la - lb) > maxDist) return maxDist + 1;
    if (a === b) return 0;
    const prev = new Int32Array(lb + 1);
    const curr = new Int32Array(lb + 1);
    for (let j = 0; j <= lb; j++) prev[j] = j;
    for (let i = 1; i <= la; i++) {
      curr[0] = i;
      let rowMin = curr[0];
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= lb; j++) {
        const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
        const del = prev[j] + 1;
        const ins = curr[j - 1] + 1;
        const sub = prev[j - 1] + cost;
        const val = del < ins ? (del < sub ? del : sub) : (ins < sub ? ins : sub);
        curr[j] = val;
        if (val < rowMin) rowMin = val;
      }
      if (rowMin > maxDist) return maxDist + 1;
      for (let j = 0; j <= lb; j++) prev[j] = curr[j];
    }
    return prev[lb];
  }

  function scoreAlignPair(a, b) {
    if (!a || !b) return -1.5;
    if (a === b) return 3.0;
    const minLen = Math.min(a.length, b.length);
    const maxLen = Math.max(a.length, b.length);
    if (minLen >= 4) {
      const allowed = maxLen >= 7 ? 2 : 1;
      const dist = boundedEditDistance(a, b, allowed);
      if (dist <= allowed) return 1.8;
    }
    if (minLen >= 4 && (a.startsWith(b) || b.startsWith(a)) && maxLen - minLen <= 3) {
      return 1.5;
    }
    return -1.5;
  }

  function alignGroqWithTinyAsr(groqResult, tinyWords, opts = {}) {
    if (!groqResult || !Array.isArray(groqResult.segments) || !groqResult.segments.length) {
      return {
        segments: groqResult && Array.isArray(groqResult.segments) ? groqResult.segments : [],
        words: groqResult && Array.isArray(groqResult.words) ? groqResult.words : [],
        aligned: false,
        matchRatio: 0
      };
    }
    const cleanTiny = (Array.isArray(tinyWords) ? tinyWords : [])
      .map((w) => {
        const text = String((w && (w.word ?? w.text)) || '').trim();
        const start = Number(w && w.start);
        const end = Number(w && w.end);
        if (!text || !Number.isFinite(start)) return null;
        const safeStart = Math.max(0, start);
        const safeEnd = Number.isFinite(end) ? Math.max(safeStart + 0.03, end) : safeStart + 0.12;
        return { word: text, norm: normalizeAlignToken(text), start: safeStart, end: safeEnd };
      })
      .filter((w) => w && w.norm.length > 0);

    if (!cleanTiny.length) {
      return {
        segments: groqResult.segments,
        words: groqResult.words || [],
        aligned: false,
        matchRatio: 0
      };
    }

    // Build flat Groq word list (prefer existing words, otherwise split segments)
    const rawGroqWords = Array.isArray(groqResult.words) && groqResult.words.length
      ? groqResult.words
      : groqResult.segments.flatMap((s) => {
          const tokens = String(s.text || '').trim().split(/\s+/).filter(Boolean);
          if (!tokens.length) return [];
          return distributeWords(tokens.join(' '), Number(s.start) || 0, Math.max((Number(s.end) || 0), (Number(s.start) || 0) + 0.05));
        });

    const groqItems = rawGroqWords
      .map((w, idx) => {
        const text = String((w && w.word) || '').trim();
        if (!text) return null;
        const start = Number(w.start);
        const end = Number(w.end);
        const safeStart = Number.isFinite(start) ? Math.max(0, start) : 0;
        const safeEnd = Number.isFinite(end) ? Math.max(safeStart + 0.03, end) : safeStart + 0.1;
        return {
          idx,
          word: text,
          norm: normalizeAlignToken(text),
          start: safeStart,
          end: safeEnd,
          speaker: typeof w.speaker === 'number' ? w.speaker : undefined
        };
      })
      .filter(Boolean);

    if (!groqItems.length) {
      return {
        segments: groqResult.segments,
        words: groqResult.words || [],
        aligned: false,
        matchRatio: 0
      };
    }

    const n = groqItems.length;
    const m = cleanTiny.length;
    const maxTimeDrift = typeof opts.maxTimeDriftSec === 'number' ? opts.maxTimeDriftSec : 5.0;
    const minMatchRatio = typeof opts.minMatchRatio === 'number' ? opts.minMatchRatio : 0.35;
    const gapPenalty = -1.0;

    // Banded Needleman-Wunsch DP if very large, full DP for normal chunks (n*m <= 250000)
    const cols = m + 1;
    const dp = new Float32Array((n + 1) * cols);
    const bt = new Uint8Array((n + 1) * cols); // 1=diag, 2=up(skip groq), 3=left(skip tiny)

    for (let i = 1; i <= n; i++) {
      dp[i * cols] = i * gapPenalty;
      bt[i * cols] = 2;
    }
    for (let j = 1; j <= m; j++) {
      dp[j] = j * gapPenalty;
      bt[j] = 3;
    }

    for (let i = 1; i <= n; i++) {
      const gi = groqItems[i - 1];
      const rowOff = i * cols;
      const prevOff = (i - 1) * cols;
      for (let j = 1; j <= m; j++) {
        const tj = cleanTiny[j - 1];
        let matchScore = scoreAlignPair(gi.norm, tj.norm);
        if (matchScore > 0 && maxTimeDrift > 0 && Math.abs(gi.start - tj.start) > maxTimeDrift) {
          matchScore = -1.5;
        }
        const diag = dp[prevOff + j - 1] + matchScore;
        const up = dp[prevOff + j] + gapPenalty;
        const left = dp[rowOff + j - 1] + gapPenalty;
        if (diag >= up && diag >= left) {
          dp[rowOff + j] = diag;
          bt[rowOff + j] = 1;
        } else if (up >= left) {
          dp[rowOff + j] = up;
          bt[rowOff + j] = 2;
        } else {
          dp[rowOff + j] = left;
          bt[rowOff + j] = 3;
        }
      }
    }

    // Backtrack to find confident anchors
    const matchedTinyIdx = new Int32Array(n);
    matchedTinyIdx.fill(-1);
    let i = n;
    let j = m;
    let matchedCount = 0;
    while (i > 0 || j > 0) {
      const dir = bt[i * cols + j];
      if (i > 0 && j > 0 && dir === 1) {
        const gi = groqItems[i - 1];
        const tj = cleanTiny[j - 1];
        const sc = scoreAlignPair(gi.norm, tj.norm);
        if (sc > 0 && (maxTimeDrift <= 0 || Math.abs(gi.start - tj.start) <= maxTimeDrift)) {
          matchedTinyIdx[i - 1] = j - 1;
          matchedCount++;
        }
        i--;
        j--;
      } else if (i > 0 && (j === 0 || dir === 2)) {
        i--;
      } else {
        j--;
      }
    }

    const alignableCount = groqItems.filter((g) => g.norm.length > 0).length || n;
    const matchRatio = matchedCount / alignableCount;
    if (matchedCount === 0 || matchRatio < minMatchRatio) {
      return {
        segments: groqResult.segments,
        words: groqResult.words || [],
        aligned: false,
        matchRatio
      };
    }

    const alignedWords = groqItems.map((g) => {
      const out = { word: g.word, start: g.start, end: g.end };
      if (typeof g.speaker === 'number') out.speaker = g.speaker;
      return out;
    });

    // Apply matched anchor timestamps directly
    const anchors = [];
    for (let k = 0; k < n; k++) {
      const tjIdx = matchedTinyIdx[k];
      if (tjIdx >= 0) {
        alignedWords[k].start = cleanTiny[tjIdx].start;
        alignedWords[k].end = cleanTiny[tjIdx].end;
        anchors.push({ gIdx: k, tIdx: tjIdx });
      }
    }

    // Interpolate unmatched spans between consecutive anchors
    const fillSpan = (gFrom, gTo, winStart, winEnd) => {
      const count = gTo - gFrom + 1;
      if (count <= 0) return;
      const safeStart = Math.max(0, winStart);
      const safeEnd = Math.max(safeStart + count * 0.04, winEnd);
      const spanDur = safeEnd - safeStart;
      const weights = [];
      let totalW = 0;
      for (let k = gFrom; k <= gTo; k++) {
        const w = Math.max(1, groqItems[k].norm.length || groqItems[k].word.length);
        weights.push(w);
        totalW += w;
      }
      let cursor = safeStart;
      for (let idx = 0; idx < count; idx++) {
        const k = gFrom + idx;
        const dur = (weights[idx] / totalW) * spanDur;
        alignedWords[k].start = cursor;
        alignedWords[k].end = Math.max(cursor + 0.03, cursor + dur);
        cursor = alignedWords[k].end;
      }
    };

    for (let a = 0; a < anchors.length - 1; a++) {
      const cur = anchors[a];
      const nxt = anchors[a + 1];
      if (nxt.gIdx - cur.gIdx <= 1) continue;
      let winStart = cleanTiny[cur.tIdx].end;
      let winEnd = cleanTiny[nxt.tIdx].start;
      if (nxt.tIdx - cur.tIdx > 1) {
        winStart = cleanTiny[cur.tIdx + 1].start;
        winEnd = cleanTiny[nxt.tIdx - 1].end;
      }
      fillSpan(cur.gIdx + 1, nxt.gIdx - 1, winStart, winEnd);
    }

    // Leading unmatched words before first anchor
    const first = anchors[0];
    if (first.gIdx > 0) {
      if (first.tIdx > 0) {
        fillSpan(0, first.gIdx - 1, cleanTiny[0].start, cleanTiny[first.tIdx - 1].end);
      } else {
        const shift = cleanTiny[first.tIdx].start - groqItems[first.gIdx].start;
        for (let k = 0; k < first.gIdx; k++) {
          const s = Math.max(0, Math.min(cleanTiny[first.tIdx].start - 0.03, groqItems[k].start + shift));
          const e = Math.max(s + 0.03, Math.min(cleanTiny[first.tIdx].start, groqItems[k].end + shift));
          alignedWords[k].start = s;
          alignedWords[k].end = e;
        }
      }
    }

    // Trailing unmatched words after last anchor
    const last = anchors[anchors.length - 1];
    if (last.gIdx < n - 1) {
      if (last.tIdx < m - 1) {
        fillSpan(last.gIdx + 1, n - 1, cleanTiny[last.tIdx + 1].start, cleanTiny[m - 1].end);
      } else {
        const shift = cleanTiny[last.tIdx].end - groqItems[last.gIdx].end;
        for (let k = last.gIdx + 1; k < n; k++) {
          const s = Math.max(cleanTiny[last.tIdx].end, groqItems[k].start + shift);
          const e = Math.max(s + 0.03, groqItems[k].end + shift);
          alignedWords[k].start = s;
          alignedWords[k].end = e;
        }
      }
    }

    // Enforce monotonic timestamps across alignedWords
    for (let k = 0; k < alignedWords.length; k++) {
      const w = alignedWords[k];
      if (k > 0 && w.start < alignedWords[k - 1].start) {
        w.start = alignedWords[k - 1].start;
      }
      if (w.end < w.start + 0.03) {
        w.end = w.start + 0.03;
      }
    }

    // Update segment boundaries using their matched words (by original Groq time range)
    let wCursor = 0;
    const alignedSegments = groqResult.segments.map((seg) => {
      const origStart = Number(seg.start) || 0;
      const origEnd = Math.max(Number(seg.end) || origStart + 0.05, origStart + 0.05);
      const segWords = [];
      const segWordCount = String(seg.text || '').trim().split(/\s+/).filter(Boolean).length;
      while (wCursor < alignedWords.length) {
        const origW = groqItems[wCursor];
        const mid = (origW.start + origW.end) * 0.5;
        if (mid < origStart - 0.25 && segWords.length === 0) {
          wCursor++;
          continue;
        }
        if (mid <= origEnd + 0.25 || (segWords.length < segWordCount && origW.start <= origEnd + 0.15)) {
          segWords.push(alignedWords[wCursor]);
          wCursor++;
          if (segWords.length >= segWordCount && wCursor < alignedWords.length && groqItems[wCursor].start > origEnd + 0.05) {
            break;
          }
        } else {
          break;
        }
      }
      const nextSeg = Object.assign({}, seg);
      if (segWords.length) {
        nextSeg.start = segWords[0].start;
        nextSeg.end = Math.max(segWords[segWords.length - 1].end, nextSeg.start + 0.05);
        nextSeg.words = segWords;
      }
      return nextSeg;
    });

    return {
      segments: alignedSegments,
      words: alignedWords,
      aligned: true,
      matchRatio
    };
  }

  return {
    LANG_CODES,
    isWhisperHallucination,
    parseTimeCode,
    parseSubtitleText,
    extractSpeechSpans,
    distributeWords,
    smartSplitLongCues,
    buildCues,
    normalizeCueSequence,
    findActiveCueIndex,
    findBestDualCue,
    mergeChunkResults,
    alignGroqWithTinyAsr,
    cloneCues,
    timeVTT,
    timeSRT,
    timeASS,
    hexToASS,
    generateVTT,
    generateSRT,
    generateASS,
    generateTXT
  };
});
