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

    const preserveSpokenWordOrder = (wordList) => {
      if (!wordList || wordList.length < 2) return wordList || [];
      // Only split into separate sortable runs on true chronological jumps (> 1.5s backwards),
      // never reorder adjacent words whose Whisper DTW timestamps merely jitter slightly.
      const runs = [];
      let cur = [wordList[0]];
      for (let i = 1; i < wordList.length; i++) {
        const prev = cur[cur.length - 1];
        const w = wordList[i];
        if (w.start < prev.start - 1.5) {
          runs.push(cur);
          cur = [w];
        } else {
          cur.push(w);
        }
      }
      runs.push(cur);
      if (runs.length === 1) return runs[0];
      runs.sort((a, b) => a[0].start - b[0].start);
      const flat = [];
      for (let r = 0; r < runs.length; r++) flat.push(...runs[r]);
      return flat;
    };

    const words = preserveSpokenWordOrder(
      (rawWords || [])
        .map(normalizeWordEntry)
        .filter(Boolean)
    );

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
        c.words = preserveSpokenWordOrder(c.words);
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
    // Merge ultra-short flashing micro-cues (<0.22s, <=12 chars) into adjacent cue to prevent unreadable flashes
    if (result.length > 1) {
      const mergedMicro = [];
      for (let i = 0; i < result.length; i++) {
        const cur = result[i];
        const dur = (cur.end || 0) - (cur.start || 0);
        const txt = String(cur.text || '').trim();
        const prev = mergedMicro.length ? mergedMicro[mergedMicro.length - 1] : null;
        if (
          prev &&
          dur < 0.22 &&
          txt.length <= 12 &&
          (cur.start - prev.end) <= 0.35 &&
          (prev.speaker === cur.speaker) &&
          (String(prev.text || '').length + txt.length + 1) <= 95
        ) {
          prev.text = (String(prev.text || '').trim() + ' ' + txt).trim();
          prev.end = Math.max(prev.end, cur.end);
          if (Array.isArray(prev.words) && Array.isArray(cur.words)) {
            prev.words = prev.words.concat(cur.words);
          }
          continue;
        }
        mergedMicro.push(cur);
      }
      result = mergedMicro;
    }
    return normalizeCueSequence(result);
  }

  const SENTENCE_ABBR_SET = new Set([
    'mr.', 'mrs.', 'ms.', 'dr.', 'prof.', 'sr.', 'jr.', 'st.', 'vs.', 'etc.',
    'e.g.', 'i.e.', 'fig.', 'no.', 'т.д.', 'т.п.', 'т.е.', 'г.', 'ул.', 'стр.',
    'рис.', 'др.', 'пр.', 'см.', 'тыс.', 'млн.', 'млрд.'
  ]);

  function isSentenceEndToken(word, nextWord) {
    const raw = String(word || '').trim();
    if (!raw) return false;
    const core = raw.replace(/["'»”’)\]]+$/g, '');
    if (!/[.!?…。！？؟]$/.test(core)) return false;
    if (core.endsWith('...') || core.endsWith('…')) return true;
    if (!core.endsWith('.')) return true;
    const lower = core.toLowerCase();
    if (SENTENCE_ABBR_SET.has(lower)) return false;
    if (/^\p{L}\.$/u.test(core)) return false;
    if (/^\d+\.$/.test(core) && nextWord && /^\d/.test(String(nextWord).trim())) return false;
    return true;
  }

  function groupCuesIntoSentences(cueList, opts = {}) {
    if (!Array.isArray(cueList) || !cueList.length) return [];
    const maxWords = Number(opts.maxWords) > 0 ? Number(opts.maxWords) : 26;
    const maxChars = Number(opts.maxChars) > 0 ? Number(opts.maxChars) : 165;
    const maxGapSec = Number(opts.maxGapSec) > 0 ? Number(opts.maxGapSec) : 1.6;
    const maxDurationSec = Number(opts.maxDurationSec) > 0 ? Number(opts.maxDurationSec) : 12;

    const tokens = [];
    for (let i = 0; i < cueList.length; i++) {
      const cue = cueList[i];
      if (!cue) continue;
      const cueSpk = typeof cue.speaker === 'number' && isFinite(cue.speaker) ? cue.speaker : undefined;
      if (Array.isArray(cue.words) && cue.words.length) {
        for (let j = 0; j < cue.words.length; j++) {
          const w = cue.words[j];
          const text = String((w && w.word) || '').trim();
          if (!text) continue;
          const ws = Number(w.start);
          const we = Number(w.end);
          const tok = {
            word: text,
            start: isFinite(ws) ? ws : (Number(cue.start) || 0),
            end: isFinite(we) && we > (isFinite(ws) ? ws : 0) ? we : ((isFinite(ws) ? ws : (Number(cue.start) || 0)) + 0.05)
          };
          const spk = (typeof w.speaker === 'number' && isFinite(w.speaker)) ? w.speaker : cueSpk;
          if (spk !== undefined) tok.speaker = spk;
          tokens.push(tok);
        }
      } else {
        const text = String(cue.text || '').trim();
        if (!text) continue;
        const tmp = { start: Number(cue.start) || 0, end: Number(cue.end) || (Number(cue.start) || 0) + 0.1, text, words: [] };
        distributeWords(tmp);
        for (let j = 0; j < tmp.words.length; j++) {
          const w = tmp.words[j];
          const tok = { word: w.word, start: w.start, end: w.end };
          if (cueSpk !== undefined) tok.speaker = cueSpk;
          tokens.push(tok);
        }
      }
    }
    if (!tokens.length) return [];

    const out = [];
    let buf = [];
    let bufChars = 0;

    const flush = () => {
      if (!buf.length) return;
      const start = buf[0].start;
      const end = Math.max(buf[buf.length - 1].end, start + 0.05);
      const text = buf.map((w) => w.word).join(' ');
      const spWord = buf.find((w) => typeof w.speaker === 'number');
      const item = { start, end, text, words: buf };
      if (spWord) item.speaker = spWord.speaker;
      out.push(item);
      buf = [];
      bufChars = 0;
    };

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (buf.length > 0) {
        const prev = buf[buf.length - 1];
        const spkChanged = prev.speaker !== undefined && tok.speaker !== undefined && prev.speaker !== tok.speaker;
        const longGap = (tok.start - prev.end) >= maxGapSec;
        const tooLongDur = buf.length >= 4 && (tok.end - buf[0].start) > maxDurationSec;
        if (spkChanged || longGap || tooLongDur) {
          flush();
        }
      }
      buf.push(tok);
      bufChars += (buf.length > 1 ? 1 : 0) + tok.word.length;

      const nextTok = i + 1 < tokens.length ? tokens[i + 1] : null;
      const endSent = isSentenceEndToken(tok.word, nextTok ? nextTok.word : '');
      const clauseBreak = (buf.length >= 16 || bufChars >= 110) && /[,;:—–-]$/.test(tok.word);
      const hardCap = buf.length >= maxWords || bufChars >= maxChars;
      if (endSent || clauseBreak || hardCap) {
        flush();
      }
    }
    flush();
    return normalizeCueSequence(out);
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

  /** Подбор парной реплики второго трека строго по перекрытию времени с основным титром (объединяя все исходные реплики, попавшие в окно mainCue). */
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
      const matched = [];
      let best = null;
      let bestOverlap = 0;
      for (let i = scanFrom; i < origCues.length; i++) {
        const c = origCues[i];
        if (!c) continue;
        const cStart = Number(c.start) || 0;
        const cEnd = Math.max(Number(c.end) || cStart + 0.05, cStart + 0.05);
        if (cStart > mainCue.end + 0.25 && i > center + 4) break;
        const overlap = Math.min(mainCue.end, cEnd) - Math.max(mainCue.start, cStart);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          best = c;
        }
        if (overlap > 0) {
          const cDur = cEnd - cStart;
          const cMid = (cStart + cEnd) * 0.5;
          const mostlyInside = (overlap / cDur) >= 0.45 || (cMid >= mainCue.start - 0.12 && cMid <= mainCue.end + 0.12);
          if (mostlyInside) {
            matched.push(c);
          }
        }
      }
      if (matched.length === 1) return matched[0];
      if (matched.length > 1) {
        const mergedWords = [];
        const parts = [];
        for (let i = 0; i < matched.length; i++) {
          const m = matched[i];
          const txt = String(m.text || '').trim();
          if (txt) parts.push(txt);
          if (Array.isArray(m.words) && m.words.length) {
            for (let j = 0; j < m.words.length; j++) mergedWords.push(m.words[j]);
          } else if (txt) {
            mergedWords.push({ word: txt, start: Number(m.start) || mainCue.start, end: Number(m.end) || mainCue.end });
          }
        }
        const mStart = Number(matched[0].start) || mainCue.start;
        const mEnd = Math.max(Number(matched[matched.length - 1].end) || mainCue.end, mStart + 0.05);
        return {
          start: mStart,
          end: mEnd,
          text: parts.join(' ').trim(),
          words: mergedWords
        };
      }
      if (best && bestOverlap > 0) return best;
    }
    const activeIdx = findActiveCueIndex(origCues, t, offsetSec, holdSec, -1);
    return activeIdx >= 0 ? origCues[activeIdx] : null;
  }

  function endsWithSentencePunct(text) {
    const tokens = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) return false;
    return isSentenceEndToken(tokens[tokens.length - 1], null);
  }

  function mergeCueGroupList(list) {
    if (!list.length) return null;
    if (list.length === 1) return list[0];
    const parts = [];
    const words = [];
    let speaker;
    let minStart = Infinity;
    let maxEnd = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (!c) continue;
      const cs = Number(c.start);
      const ce = Number(c.end);
      if (isFinite(cs) && cs < minStart) minStart = cs;
      if (isFinite(ce) && ce > maxEnd) maxEnd = ce;
      const txt = String(c.text || '').trim();
      if (txt) parts.push(txt);
      if (speaker === undefined && typeof c.speaker === 'number' && isFinite(c.speaker)) {
        speaker = c.speaker;
      }
      if (Array.isArray(c.words) && c.words.length) {
        for (let j = 0; j < c.words.length; j++) words.push(c.words[j]);
      } else if (txt) {
        const tmp = { start: isFinite(cs) ? cs : 0, end: Math.max((isFinite(ce) ? ce : 0), (isFinite(cs) ? cs : 0) + 0.05), text: txt, words: [] };
        distributeWords(tmp);
        for (let j = 0; j < tmp.words.length; j++) words.push(tmp.words[j]);
      }
    }
    const start = isFinite(minStart) ? minStart : 0;
    const end = Math.max(maxEnd, start + 0.05);
    const out = { start, end, text: parts.join(' ').trim(), words };
    if (speaker !== undefined) out.speaker = speaker;
    return out;
  }

  /**
   * 1-to-1 lockstep pairing & whole-cue sentence grouping for Dual Subtitles.
   * Guarantees groupedMain[k] and groupedOrig[k] cover the EXACT same cue indices
   * and sentence boundaries — never splitting mid-cue, never more, never less.
   */
  function groupDualCuePairs(mainCues, origCues, opts = {}) {
    if (!Array.isArray(mainCues) || !mainCues.length) return { main: [], orig: [] };
    if (!Array.isArray(origCues) || !origCues.length) {
      const m = opts.noMerge ? mainCues : groupCuesIntoSentences(mainCues, opts);
      return { main: m, orig: m.map(() => null) };
    }

    // Step 1: Assign every origCue to at most ONE mainCue (1-to-1 exact index if aligned, else max-overlap owner)
    const exactAligned = mainCues.length === origCues.length && mainCues.every((mc, i) => {
      const oc = origCues[i];
      if (!mc || !oc) return false;
      return Math.abs((Number(mc.start) || 0) - (Number(oc.start) || 0)) <= 0.5 &&
        Math.abs((Number(mc.end) || 0) - (Number(oc.end) || 0)) <= 0.6;
    });

    const pairedOrigByMain = mainCues.map(() => []);
    if (exactAligned) {
      for (let i = 0; i < mainCues.length; i++) {
        pairedOrigByMain[i].push(origCues[i]);
      }
    } else {
      // Assign each origCue to the single mainCue with greatest time overlap (prevents duplicating same orig sentence)
      let mCursor = 0;
      for (let oi = 0; oi < origCues.length; oi++) {
        const oc = origCues[oi];
        if (!oc) continue;
        const oStart = Number(oc.start) || 0;
        const oEnd = Math.max(Number(oc.end) || oStart + 0.05, oStart + 0.05);
        while (mCursor < mainCues.length - 1 && (Number(mainCues[mCursor].end) || 0) < oStart - 0.5) {
          mCursor++;
        }
        let bestIdx = -1;
        let bestOv = 0;
        const scanFrom = Math.max(0, mCursor - 2);
        for (let mi = scanFrom; mi < mainCues.length; mi++) {
          const mc = mainCues[mi];
          if (!mc) continue;
          const mStart = Number(mc.start) || 0;
          const mEnd = Math.max(Number(mc.end) || mStart + 0.05, mStart + 0.05);
          if (mStart > oEnd + 0.5 && mi > mCursor + 2) break;
          const ov = Math.min(mEnd, oEnd) - Math.max(mStart, oStart);
          if (ov > bestOv) {
            bestOv = ov;
            bestIdx = mi;
          }
        }
        if (bestIdx >= 0 && bestOv > 0) {
          pairedOrigByMain[bestIdx].push(oc);
        }
      }
      // Zero-gap fallback pass: ensure no mainCue within origCues' timeline is left with an empty secondary slot
      let oCursor = 0;
      for (let mi = 0; mi < mainCues.length; mi++) {
        if (pairedOrigByMain[mi].length > 0) continue;
        const mc = mainCues[mi];
        if (!mc) continue;
        const mStart = Number(mc.start) || 0;
        const mEnd = Math.max(Number(mc.end) || mStart + 0.05, mStart + 0.05);
        const mMid = (mStart + mEnd) * 0.5;
        while (oCursor < origCues.length - 1 && (Number(origCues[oCursor].end) || 0) < mStart - 0.8) {
          oCursor++;
        }
        let bestOc = null;
        let bestOv = 0;
        let nearestOc = null;
        let nearestDist = Infinity;
        for (let oi = Math.max(0, oCursor - 2); oi < origCues.length; oi++) {
          const oc = origCues[oi];
          if (!oc) continue;
          const oStart = Number(oc.start) || 0;
          const oEnd = Math.max(Number(oc.end) || oStart + 0.05, oStart + 0.05);
          if (oStart > mEnd + 0.8 && oi > oCursor + 2) break;
          const ov = Math.min(mEnd, oEnd) - Math.max(mStart, oStart);
          if (ov > bestOv) {
            bestOv = ov;
            bestOc = oc;
          }
          const oMid = (oStart + oEnd) * 0.5;
          const dist = Math.abs(oMid - mMid);
          if (dist < nearestDist) {
            nearestDist = dist;
            nearestOc = oc;
          }
        }
        if (bestOc && bestOv > 0) {
          pairedOrigByMain[mi].push(bestOc);
        } else if (nearestOc && nearestDist <= 0.45) {
          pairedOrigByMain[mi].push(nearestOc);
        }
      }
    }

    const basePairs = mainCues.map((mc, i) => ({
      main: mc,
      orig: mergeCueGroupList(pairedOrigByMain[i])
    }));

    if (opts.noMerge) {
      return {
        main: basePairs.map((p) => p.main),
        orig: basePairs.map((p) => {
          if (!p.orig || !p.main) return p.orig;
          const locked = Object.assign({}, p.orig, {
            start: p.main.start,
            end: p.main.end
          });
          const ws = Array.isArray(p.orig.words) ? p.orig.words : [];
          if (!ws.length || ws[0].start > p.main.end || ws[ws.length - 1].end < p.main.start) {
            distributeWords(locked, p.main.words || null);
          }
          return locked;
        })
      };
    }

    // Step 2: Group pairs strictly at whole-cue boundaries so top & bottom stay 100% identical in scope
    const maxWords = Number(opts.maxWords) > 0 ? Number(opts.maxWords) : 24;
    const maxChars = Number(opts.maxChars) > 0 ? Number(opts.maxChars) : 150;
    const maxGapSec = Number(opts.maxGapSec) > 0 ? Number(opts.maxGapSec) : 1.2;
    const maxDurationSec = Number(opts.maxDurationSec) > 0 ? Number(opts.maxDurationSec) : 11;

    const outMain = [];
    const outOrig = [];
    let grpMain = [];
    let grpOrig = [];
    let grpMainWords = 0;
    let grpMainChars = 0;
    let grpOrigWords = 0;
    let grpOrigChars = 0;

    const flushGroup = () => {
      if (!grpMain.length) return;
      const m = mergeCueGroupList(grpMain);
      const o = mergeCueGroupList(grpOrig);
      if (m) {
        if (o) {
          // Lock start/end of paired original cue cleanly to main cue so they appear & disappear together
          o.start = m.start;
          o.end = m.end;
        }
        outMain.push(m);
        outOrig.push(o);
      }
      grpMain = [];
      grpOrig = [];
      grpMainWords = 0;
      grpMainChars = 0;
      grpOrigWords = 0;
      grpOrigChars = 0;
    };

    for (let i = 0; i < basePairs.length; i++) {
      const p = basePairs[i];
      if (!p || !p.main) continue;
      const mText = String(p.main.text || '').trim();
      const oText = p.orig ? String(p.orig.text || '').trim() : '';
      const mWords = mText ? mText.split(/\s+/).length : 0;
      const oWords = oText ? oText.split(/\s+/).length : 0;

      if (grpMain.length > 0) {
        const prevMain = grpMain[grpMain.length - 1];
        const gap = (Number(p.main.start) || 0) - (Number(prevMain.end) || 0);
        const dur = (Number(p.main.end) || 0) - (Number(grpMain[0].start) || 0);
        const prevSpk = typeof prevMain.speaker === 'number' ? prevMain.speaker : undefined;
        const curSpk = typeof p.main.speaker === 'number' ? p.main.speaker : undefined;
        const spkChanged = prevSpk !== undefined && curSpk !== undefined && prevSpk !== curSpk;
        const exceedsLimits =
          (grpMainWords + mWords > maxWords) ||
          (grpOrigWords + oWords > maxWords) ||
          (grpMainChars + mText.length > maxChars) ||
          (grpOrigChars + oText.length > maxChars) ||
          (dur > maxDurationSec);
        if (spkChanged || gap >= maxGapSec || exceedsLimits) {
          flushGroup();
        }
      }

      grpMain.push(p.main);
      if (p.orig) grpOrig.push(p.orig);
      grpMainWords += mWords;
      grpMainChars += mText.length + 1;
      grpOrigWords += oWords;
      grpOrigChars += oText.length + 1;

      if (endsWithSentencePunct(mText) || (oText && endsWithSentencePunct(oText))) {
        flushGroup();
      }
    }
    flushGroup();

    return { main: outMain, orig: outOrig };
  }

  function mergeChunkResults(orderedItems) {
    const allSegments = [];
    const allWords = [];
    const boundaryCandidates = [];

    const tokenizeSeam = (text) => (
      String(text || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .match(/[\p{L}\p{N}]+/gu) || []
    );

    const isTextDuplicateAtSeam = (a, b) => {
      if (!a || !b) return false;
      const gap = Math.max(a.start - b.end, b.start - a.end);
      if (gap > 2.5) return false;
      const ta = tokenizeSeam(a.text);
      const tb = tokenizeSeam(b.text);
      if (!ta.length || !tb.length) return false;
      const setB = new Set(tb);
      let shared = 0;
      for (let i = 0; i < ta.length; i++) {
        if (setB.has(ta[i])) shared++;
      }
      const minLen = Math.min(ta.length, tb.length);
      const ratio = shared / minLen;
      return minLen >= 2 ? ratio >= 0.6 : (shared === 1 && ta.length === tb.length && gap <= 1.2);
    };

    for (let idx = 0; idx < orderedItems.length; idx++) {
      const item = orderedItems[idx];
      if (!item) continue;
      const cPos = Number(item.pos) || 0;
      const cCutoff = Number(item.cutoff);
      const cNextCutoff = Number(item.nextCutoff);
      const keptFlatIntervals = [];
      const itemBoundaryCands = [];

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
              words: shiftedWords,
              _chunkIdx: idx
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
            segStart < cNextCutoff + 3.0 &&
            segEnd > cNextCutoff - 3.0;
          const isLeftSeam = idx > 0 &&
            isFinite(cCutoff) &&
            absMid < cCutoff &&
            segEnd > cCutoff - 3.0 &&
            segStart < cCutoff + 3.0;
          if ((isRightSeam || isLeftSeam) && String(seg.text || '').trim()) {
            const cand = {
              start: segStart,
              end: Math.max(segEnd, segStart + 0.1),
              text: seg.text,
              _chunkIdx: idx,
              _candWords: []
            };
            if (typeof seg.speaker === 'number') cand.speaker = seg.speaker;
            boundaryCandidates.push(cand);
            itemBoundaryCands.push(cand);
          }
          return;
        }
        const outSeg = {
          start: segStart,
          end: segEnd,
          text: seg.text,
          _chunkIdx: idx
        };
        if (typeof seg.speaker === 'number') outSeg.speaker = seg.speaker;
        keptFlatIntervals.push({ start: segStart - 0.12, end: segEnd + 0.12 });
        allSegments.push(outSeg);
      });

      (item.words || []).forEach((w) => {
        const wStart = w.start + cPos;
        const wEnd = w.end + cPos;
        const absMid = (wStart + wEnd) / 2;
        const inCut = absMid >= cCutoff && absMid < cNextCutoff;
        const inKeptSeg = !inCut && keptFlatIntervals.some((iv) => absMid >= iv.start && absMid <= iv.end);
        const outWord = {
          word: w.word,
          start: wStart,
          end: wEnd
        };
        if (typeof w.speaker === 'number') outWord.speaker = w.speaker;
        if (inCut || inKeptSeg) {
          allWords.push(outWord);
        } else if (itemBoundaryCands.length) {
          for (let ci = 0; ci < itemBoundaryCands.length; ci++) {
            const cand = itemBoundaryCands[ci];
            if (absMid >= cand.start - 0.15 && absMid <= cand.end + 0.15) {
              cand._candWords.push(outWord);
              break;
            }
          }
        }
      });
    }

    // Deduplicate cross-chunk seam duplicates caused by Whisper timestamp drift across cutoff
    if (allSegments.length > 1) {
      allSegments.sort((a, b) => a.start - b.start);
      const deduped = [];
      for (let i = 0; i < allSegments.length; i++) {
        const cur = allSegments[i];
        const prev = deduped.length ? deduped[deduped.length - 1] : null;
        if (prev && prev._chunkIdx !== cur._chunkIdx && isTextDuplicateAtSeam(prev, cur)) {
          if (String(cur.text || '').length > String(prev.text || '').length) {
            deduped[deduped.length - 1] = cur;
          }
          continue;
        }
        deduped.push(cur);
      }
      allSegments.length = 0;
      allSegments.push(...deduped);
    }

    if (boundaryCandidates.length) {
      let rescuedAny = false;
      for (const cand of boundaryCandidates) {
        const minOverlap = Math.min(0.15, (cand.end - cand.start) * 0.3);
        const covered = allSegments.some((kept) => {
          const ov = Math.min(cand.end, kept.end) - Math.max(cand.start, kept.start);
          if (ov > minOverlap) return true;
          return isTextDuplicateAtSeam(cand, kept);
        });
        if (!covered) {
          const rescuedWords = cand._candWords || [];
          delete cand._candWords;
          allSegments.push(cand);
          if (rescuedWords.length) allWords.push(...rescuedWords);
          rescuedAny = true;
        }
      }
      if (rescuedAny) {
        allSegments.sort((a, b) => a.start - b.start);
        allWords.sort((a, b) => a.start - b.start);
      }
    }

    for (let i = 0; i < allSegments.length; i++) {
      delete allSegments[i]._chunkIdx;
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
    if (a === b) {
      const len = a.length;
      if (len <= 1) return 1.6;
      if (len === 2) return 2.1;
      if (len === 3) return 2.7;
      return Math.min(3.6, 3.0 + (len - 4) * 0.15);
    }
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

  function scoreAlignWithTime(giNorm, giStart, tjNorm, tjStart, maxTimeDrift) {
    const base = scoreAlignPair(giNorm, tjNorm);
    const isShort = giNorm.length <= 2 || tjNorm.length <= 2;
    if (base <= 0) return { score: base, isShort, isFuzzy: false };
    const pairMaxDrift = maxTimeDrift > 0
      ? (isShort ? Math.min(maxTimeDrift, 2.0) : maxTimeDrift)
      : 0;
    const drift = Math.abs(giStart - tjStart);
    if (pairMaxDrift > 0 && drift > pairMaxDrift) {
      return { score: -1.5, isShort, isFuzzy: false };
    }
    const penaltyDrift = pairMaxDrift > 0 ? Math.min(drift, pairMaxDrift) : Math.min(drift, 5.0);
    const score = Math.max(0.25, base - 0.22 * penaltyDrift);
    return { score, isShort, isFuzzy: giNorm !== tjNorm };
  }

  function scoreCompoundPair(combinedA, combinedB, drift, maxTimeDrift) {
    if (combinedA.length < 4 || combinedB.length < 4) return -Infinity;
    if (maxTimeDrift > 0 && drift > maxTimeDrift) return -Infinity;
    const base = scoreAlignPair(combinedA, combinedB);
    if (base <= 0) return -Infinity;
    const penaltyDrift = maxTimeDrift > 0 ? Math.min(drift, maxTimeDrift) : Math.min(drift, 5.0);
    return Math.max(0.5, base + 0.4 - 0.22 * penaltyDrift);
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

    // Build flat Groq word list (prefer existing words, otherwise split segments and track segIdx)
    const hasExplicitWords = Array.isArray(groqResult.words) && groqResult.words.length > 0;
    const rawGroqWords = hasExplicitWords
      ? groqResult.words
      : groqResult.segments.flatMap((s, segIdx) => {
          const tokens = String(s.text || '').trim().split(/\s+/).filter(Boolean);
          if (!tokens.length) return [];
          const expanded = distributeWords(
            tokens.join(' '),
            Number(s.start) || 0,
            Math.max((Number(s.end) || 0), (Number(s.start) || 0) + 0.05)
          );
          return expanded.map((w) => Object.assign({}, w, { _segIdx: segIdx }));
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
          segIdx: typeof w._segIdx === 'number' ? w._segIdx : -1,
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

    // Backtrack codes: 1=diag(1:1), 2=up(skip groq), 3=left(skip tiny), 4=1-groq:2-tiny, 5=2-groq:1-tiny
    // Full Needleman-Wunsch DP for normal chunks (n*m <= 250000); banded DP with compact rows for very large chunks.
    const useBanded = n * m > 250000;
    const band = useBanded ? Math.max(64, Math.abs(n - m) + 96) : 0;
    const width = useBanded ? (2 * band + 1) : (m + 1);
    const centers = useBanded ? new Int32Array(n + 1) : null;
    if (useBanded) {
      for (let r = 0; r <= n; r++) centers[r] = Math.round((r * m) / n);
    }

    const dp = new Float32Array((n + 1) * width);
    const bt = new Uint8Array((n + 1) * width);
    if (useBanded) dp.fill(-Infinity);

    const getIdx = (r, c) => {
      if (!useBanded) return r * width + c;
      const off = c - centers[r] + band;
      if (off < 0 || off >= width) return -1;
      return r * width + off;
    };
    const getDp = (r, c) => {
      if (r < 0 || c < 0 || r > n || c > m) return -Infinity;
      const pos = getIdx(r, c);
      return pos >= 0 ? dp[pos] : -Infinity;
    };

    dp[getIdx(0, 0)] = 0;
    const jInitEnd = useBanded ? Math.min(m, band) : m;
    for (let j = 1; j <= jInitEnd; j++) {
      const pos = getIdx(0, j);
      if (pos >= 0) {
        dp[pos] = j * gapPenalty;
        bt[pos] = 3;
      }
    }

    for (let i = 1; i <= n; i++) {
      const gi = groqItems[i - 1];
      const giPrev = i >= 2 ? groqItems[i - 2] : null;
      const jStart = useBanded ? Math.max(0, centers[i] - band) : 0;
      const jEnd = useBanded ? Math.min(m, centers[i] + band) : m;

      if (jStart === 0) {
        const zeroPos = getIdx(i, 0);
        if (zeroPos >= 0) {
          dp[zeroPos] = i * gapPenalty;
          bt[zeroPos] = 2;
        }
      }

      const loopJStart = Math.max(1, jStart);
      for (let j = loopJStart; j <= jEnd; j++) {
        const tj = cleanTiny[j - 1];
        const tjPrev = j >= 2 ? cleanTiny[j - 2] : null;

        const match = scoreAlignWithTime(gi.norm, gi.start, tj.norm, tj.start, maxTimeDrift);
        let best = getDp(i - 1, j - 1) + match.score;
        let bestDir = 1;

        const up = getDp(i - 1, j) + gapPenalty;
        if (up > best) {
          best = up;
          bestDir = 2;
        }

        const left = getDp(i, j - 1) + gapPenalty;
        if (left > best) {
          best = left;
          bestDir = 3;
        }

        if (tjPrev && gi.norm && tjPrev.norm && tj.norm) {
          const prevCell = getDp(i - 1, j - 2);
          if (prevCell > -Infinity) {
            const cScore = scoreCompoundPair(gi.norm, tjPrev.norm + tj.norm, Math.abs(gi.start - tjPrev.start), maxTimeDrift);
            if (cScore > -Infinity) {
              const cand = prevCell + cScore;
              if (cand > best) {
                best = cand;
                bestDir = 4;
              }
            }
          }
        }

        if (giPrev && giPrev.norm && gi.norm && tj.norm) {
          const prevCell = getDp(i - 2, j - 1);
          if (prevCell > -Infinity) {
            const cScore = scoreCompoundPair(giPrev.norm + gi.norm, tj.norm, Math.abs(giPrev.start - tj.start), maxTimeDrift);
            if (cScore > -Infinity) {
              const cand = prevCell + cScore;
              if (cand > best) {
                best = cand;
                bestDir = 5;
              }
            }
          }
        }

        const pos = getIdx(i, j);
        dp[pos] = best;
        bt[pos] = bestDir;
      }
    }

    // Backtrack to find confident anchors (supports 1:1, 1:2, and 2:1 compound matches)
    const rawAnchors = [];
    let i = n;
    let j = m;
    while (i > 0 || j > 0) {
      const pos = getIdx(i, j);
      const dir = pos >= 0 ? bt[pos] : (i >= j ? 2 : 3);
      if (i > 0 && j >= 2 && dir === 4) {
        const gi = groqItems[i - 1];
        const tjPrev = cleanTiny[j - 2];
        const tj = cleanTiny[j - 1];
        rawAnchors.push({
          gIdx: i - 1,
          tStartIdx: j - 2,
          tEndIdx: j - 1,
          start: tjPrev.start,
          end: Math.max(tjPrev.start + 0.03, tj.end),
          isShort: false,
          isFuzzy: gi.norm !== (tjPrev.norm + tj.norm)
        });
        i -= 1;
        j -= 2;
      } else if (i >= 2 && j > 0 && dir === 5) {
        const giPrev = groqItems[i - 2];
        const gi = groqItems[i - 1];
        const tj = cleanTiny[j - 1];
        const w1 = Math.max(1, giPrev.norm.length);
        const w2 = Math.max(1, gi.norm.length);
        const span = Math.max(0.02, tj.end - tj.start);
        let split = tj.start + span * (w1 / (w1 + w2));
        if (span >= 0.06) {
          split = Math.max(tj.start + 0.03, Math.min(tj.end - 0.03, split));
        }
        const isFuzzy = (giPrev.norm + gi.norm) !== tj.norm;
        rawAnchors.push({
          gIdx: i - 1,
          tStartIdx: j - 1,
          tEndIdx: j - 1,
          start: split,
          end: Math.max(split + 0.01, tj.end),
          isShort: false,
          isFuzzy
        });
        rawAnchors.push({
          gIdx: i - 2,
          tStartIdx: j - 1,
          tEndIdx: j - 1,
          start: tj.start,
          end: Math.max(tj.start + 0.01, split),
          isShort: false,
          isFuzzy
        });
        i -= 2;
        j -= 1;
      } else if (i > 0 && j > 0 && dir === 1) {
        const gi = groqItems[i - 1];
        const tj = cleanTiny[j - 1];
        const match = scoreAlignWithTime(gi.norm, gi.start, tj.norm, tj.start, maxTimeDrift);
        if (match.score > 0) {
          rawAnchors.push({
            gIdx: i - 1,
            tStartIdx: j - 1,
            tEndIdx: j - 1,
            start: tj.start,
            end: tj.end,
            isShort: match.isShort,
            isFuzzy: match.isFuzzy
          });
        }
        i--;
        j--;
      } else if (i > 0 && (j === 0 || dir === 2)) {
        i--;
      } else {
        j--;
      }
    }
    rawAnchors.reverse();

    // Outlier anchor rejection when surrounding anchors agree on drift
    let anchors = rawAnchors;
    if (rawAnchors.length >= 3) {
      const drifts = rawAnchors.map((a) => a.start - groqItems[a.gIdx].start);
      anchors = [];
      for (let idx = 0; idx < rawAnchors.length; idx++) {
        const a = rawAnchors[idx];
        if (idx > 0 && idx < rawAnchors.length - 1) {
          const prev = rawAnchors[idx - 1];
          const next = rawAnchors[idx + 1];
          const prevDrift = drifts[idx - 1];
          const nextDrift = drifts[idx + 1];
          if (Math.abs(prevDrift - nextDrift) <= 0.7) {
            const gSpan = Math.max(1, next.gIdx - prev.gIdx);
            const frac = (a.gIdx - prev.gIdx) / gSpan;
            const expectedStart = groqItems[a.gIdx].start + prevDrift + frac * (nextDrift - prevDrift);
            const deviation = Math.abs(a.start - expectedStart);
            if (((a.isShort || a.isFuzzy) && deviation > 1.0) || deviation > 1.8) {
              continue;
            }
          }
        }
        anchors.push(a);
      }
    }

    // Silence-tail duration guard on surviving anchors
    for (let idx = 0; idx < anchors.length; idx++) {
      const a = anchors[idx];
      const tinyDur = a.end - a.start;
      const groqDur = groqItems[a.gIdx].end - groqItems[a.gIdx].start;
      if (tinyDur > 2.2 && groqDur >= 0.05 && groqDur <= 1.2 && tinyDur > groqDur * 3.0) {
        a.end = a.start + Math.min(tinyDur, Math.max(groqDur * 1.8, 0.8));
      }
    }

    const alignableCount = groqItems.filter((g) => g.norm.length > 0).length || n;
    const matchRatio = anchors.length / alignableCount;
    if (anchors.length === 0 || matchRatio < minMatchRatio) {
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

    // Apply surviving anchor timestamps directly
    for (let k = 0; k < anchors.length; k++) {
      const a = anchors[k];
      alignedWords[a.gIdx].start = a.start;
      alignedWords[a.gIdx].end = a.end;
    }

    // Zero-overflow span filler with affine pause preservation
    const fillSpan = (gFrom, gTo, winStart, winEnd, hardEnd) => {
      const count = gTo - gFrom + 1;
      if (count <= 0) return;
      let safeStart = Math.max(0, winStart);
      let safeEnd;
      if (Number.isFinite(hardEnd)) {
        const limitEnd = Math.max(0, hardEnd);
        if (limitEnd <= safeStart) {
          safeStart = limitEnd;
          safeEnd = limitEnd;
        } else {
          safeEnd = Math.min(Math.max(safeStart + count * 0.01, winEnd), limitEnd);
        }
      } else {
        safeEnd = Math.max(safeStart + count * 0.04, winEnd);
      }

      const spanDur = Math.max(0, safeEnd - safeStart);
      if (count >= 2 && spanDur > 0) {
        const origStart = groqItems[gFrom].start;
        const origEnd = groqItems[gTo].end;
        const origSpan = origEnd - origStart;
        let canAffine = origSpan >= 0.08;
        if (canAffine) {
          for (let k = gFrom; k <= gTo; k++) {
            const g = groqItems[k];
            if (!(g.start >= origStart - 0.01 && g.end <= origEnd + 0.01 && g.end > g.start)) {
              canAffine = false;
              break;
            }
          }
        }
        if (canAffine) {
          const scale = spanDur / origSpan;
          for (let k = gFrom; k <= gTo; k++) {
            const g = groqItems[k];
            const relS = Math.max(0, Math.min(origSpan, g.start - origStart));
            const relE = Math.max(relS, Math.min(origSpan, g.end - origStart));
            alignedWords[k].start = safeStart + relS * scale;
            alignedWords[k].end = safeStart + relE * scale;
          }
          return;
        }
      }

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
        const dur = spanDur > 0 ? (weights[idx] / totalW) * spanDur : 0;
        const end = Number.isFinite(hardEnd)
          ? Math.min(safeEnd, cursor + dur)
          : Math.max(cursor + 0.03, cursor + dur);
        alignedWords[k].start = cursor;
        alignedWords[k].end = end;
        cursor = end;
      }
    };

    // Interpolate unmatched spans between consecutive anchors without overflowing into neighbors
    for (let a = 0; a < anchors.length - 1; a++) {
      const cur = anchors[a];
      const nxt = anchors[a + 1];
      const count = nxt.gIdx - cur.gIdx - 1;
      if (count <= 0) continue;

      let curEnd = alignedWords[cur.gIdx].end;
      let nxtStart = alignedWords[nxt.gIdx].start;
      let winStart = curEnd;
      let winEnd = nxtStart;

      if (nxt.tStartIdx - cur.tEndIdx > 1) {
        const rawStart = cleanTiny[cur.tEndIdx + 1].start;
        const rawEnd = cleanTiny[nxt.tStartIdx - 1].end;
        if (curEnd < nxtStart) {
          const clampedStart = Math.max(curEnd, Math.min(nxtStart, rawStart));
          const clampedEnd = Math.max(curEnd, Math.min(nxtStart, rawEnd));
          if (clampedEnd > clampedStart) {
            winStart = clampedStart;
            winEnd = clampedEnd;
          }
        }
      }

      if (winEnd - winStart < 0.02 * count) {
        const curDur = alignedWords[cur.gIdx].end - alignedWords[cur.gIdx].start;
        const nxtDur = alignedWords[nxt.gIdx].end - alignedWords[nxt.gIdx].start;
        const borrowLeft = Math.max(0, Math.min(0.05, curDur * 0.2, curDur - 0.03));
        const borrowRight = Math.max(0, Math.min(0.05, nxtDur * 0.2, nxtDur - 0.03));
        if (borrowLeft > 0) {
          alignedWords[cur.gIdx].end -= borrowLeft;
          curEnd = alignedWords[cur.gIdx].end;
        }
        if (borrowRight > 0) {
          alignedWords[nxt.gIdx].start += borrowRight;
          nxtStart = alignedWords[nxt.gIdx].start;
        }
        winStart = curEnd;
        winEnd = nxtStart;
      }

      fillSpan(cur.gIdx + 1, nxt.gIdx - 1, winStart, winEnd, alignedWords[nxt.gIdx].start);
    }

    // Leading unmatched words before first anchor
    const first = anchors[0];
    if (first.gIdx > 0) {
      const hardEnd = alignedWords[first.gIdx].start;
      if (first.tStartIdx > 0) {
        let ws = Math.min(hardEnd, cleanTiny[0].start);
        let we = Math.min(hardEnd, cleanTiny[first.tStartIdx - 1].end);
        if (we <= ws) {
          ws = Math.max(0, hardEnd - 0.1 * first.gIdx);
          we = hardEnd;
        }
        fillSpan(0, first.gIdx - 1, ws, we, hardEnd);
      } else {
        const shift = hardEnd - groqItems[first.gIdx].start;
        for (let k = 0; k < first.gIdx; k++) {
          const s = Math.max(0, Math.min(hardEnd, groqItems[k].start + shift));
          const e = Math.max(s, Math.min(hardEnd, groqItems[k].end + shift));
          alignedWords[k].start = s;
          alignedWords[k].end = e;
        }
      }
    }

    // Trailing unmatched words after last anchor
    const last = anchors[anchors.length - 1];
    if (last.gIdx < n - 1) {
      const lastEnd = alignedWords[last.gIdx].end;
      if (last.tEndIdx < m - 1) {
        const ws = Math.max(lastEnd, cleanTiny[last.tEndIdx + 1].start);
        const we = Math.max(ws + 0.04 * (n - 1 - last.gIdx), cleanTiny[m - 1].end);
        fillSpan(last.gIdx + 1, n - 1, ws, we, Infinity);
      } else {
        const shift = lastEnd - groqItems[last.gIdx].end;
        for (let k = last.gIdx + 1; k < n; k++) {
          const s = Math.max(lastEnd, groqItems[k].start + shift);
          const e = Math.max(s + 0.03, groqItems[k].end + shift);
          alignedWords[k].start = s;
          alignedWords[k].end = e;
        }
      }
    }

    // Enforce strict non-overlapping monotonic timestamps across alignedWords
    for (let k = 0; k < alignedWords.length; k++) {
      const w = alignedWords[k];
      if (w.start < 0) w.start = 0;
      if (k > 0) {
        const prev = alignedWords[k - 1];
        if (w.start < prev.start) {
          w.start = prev.start;
        }
        if (prev.end > w.start) {
          prev.end = Math.max(prev.start + 0.01, w.start);
          if (w.start < prev.end) {
            w.start = prev.end;
          }
        }
      }
      if (w.end < w.start + 0.01) {
        w.end = w.start + 0.01;
      }
    }

    // Deterministic segment-to-word mapping preserving every word
    const segMeta = groqResult.segments.map((seg) => ({
      origStart: Number(seg.start) || 0,
      origEnd: Math.max(Number(seg.end) || (Number(seg.start) || 0) + 0.05, (Number(seg.start) || 0) + 0.05),
      tokens: String(seg.text || '').trim().split(/\s+/).filter(Boolean).map(normalizeAlignToken),
      nextTokIdx: 0,
      words: []
    }));

    if (!hasExplicitWords) {
      for (let k = 0; k < alignedWords.length; k++) {
        const sIdx = groqItems[k].segIdx;
        if (sIdx >= 0 && sIdx < segMeta.length) {
          segMeta[sIdx].words.push(alignedWords[k]);
        }
      }
    } else if (segMeta.length > 0) {
      let curSeg = 0;
      const distToRange = (t, s, e) => (t < s ? s - t : (t > e ? t - e : 0));
      for (let k = 0; k < alignedWords.length; k++) {
        const gi = groqItems[k];
        const mid = (gi.start + gi.end) * 0.5;
        let chosen = -1;
        const scanEnd = Math.min(segMeta.length - 1, curSeg + 2);

        if (gi.norm) {
          for (let s = curSeg; s <= scanEnd; s++) {
            const sm = segMeta[s];
            const rem = sm.tokens.length - sm.nextTokIdx;
            if (rem <= 0) continue;
            const d = distToRange(mid, sm.origStart, sm.origEnd);
            if (sm.tokens[sm.nextTokIdx] === gi.norm && (d <= 1.5 || s === curSeg)) {
              chosen = s;
              sm.nextTokIdx++;
              break;
            }
          }
          if (chosen < 0) {
            // Check 1-token lookahead in curSeg / next segment for split punctuation differences
            for (let s = curSeg; s <= scanEnd; s++) {
              const sm = segMeta[s];
              if (sm.nextTokIdx + 1 < sm.tokens.length && sm.tokens[sm.nextTokIdx + 1] === gi.norm) {
                const d = distToRange(mid, sm.origStart, sm.origEnd);
                if (d <= 1.5) {
                  chosen = s;
                  sm.nextTokIdx += 2;
                  break;
                }
              }
            }
          }
        }

        if (chosen < 0) {
          let bestS = curSeg;
          let bestDist = Infinity;
          for (let s = curSeg; s < segMeta.length; s++) {
            const sm = segMeta[s];
            const d = distToRange(mid, sm.origStart, sm.origEnd);
            if (d < bestDist) {
              bestDist = d;
              bestS = s;
            }
            if (d === 0) break;
          }
          chosen = bestS;
          if (segMeta[chosen].nextTokIdx < segMeta[chosen].tokens.length) {
            segMeta[chosen].nextTokIdx++;
          }
        }

        segMeta[chosen].words.push(alignedWords[k]);
        curSeg = chosen;
      }
    }

    const alignedSegments = groqResult.segments.map((seg, sIdx) => {
      const nextSeg = Object.assign({}, seg);
      const segWords = segMeta[sIdx] ? segMeta[sIdx].words : [];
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
    groupCuesIntoSentences,
    buildCues,
    normalizeCueSequence,
    findActiveCueIndex,
    findBestDualCue,
    groupDualCuePairs,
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
