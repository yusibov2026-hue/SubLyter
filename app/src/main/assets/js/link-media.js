(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.SubLyter = root.SubLyter || {};
  root.SubLyter.linkMedia = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
  'use strict';

  const DIRECT_EXT_MIME = {
    mp4: 'video/mp4',
    m4v: 'video/mp4',
    mkv: 'video/x-matroska',
    webm: 'video/webm',
    mov: 'video/quicktime',
    avi: 'video/x-msvideo',
    ts: 'video/mp2t',
    m2ts: 'video/mp2t',
    m3u8: 'application/x-mpegURL',
    mpd: 'application/dash+xml',
    mp3: 'audio/mpeg',
    m4a: 'audio/mp4',
    flac: 'audio/flac',
    wav: 'audio/wav',
    ogg: 'audio/ogg',
    opus: 'audio/ogg',
    aac: 'audio/aac'
  };

  let ytApiPromise = null;

  function extractUrlFromText(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    const abs = text.match(/https?:\/\/[^\s<>"'\])]+/i);
    if (abs) {
      return abs[0].replace(/[.,;)\]]+$/, '');
    }
    const bare = text.match(
      /(?:(?:www\.|m\.|vm\.|vt\.)?(?:youtube\.com|youtu\.be|vimeo\.com|player\.vimeo\.com|tiktok\.com|instagram\.com)\/[^\s<>"']+)/i
    );
    if (bare) {
      return 'https://' + bare[0].replace(/[.,;)\]]+$/, '');
    }
    return '';
  }

  function extractYouTubeId(rawUrl) {
    const url = extractUrlFromText(rawUrl);
    if (!url) return null;
    try {
      const u = new URL(url);
      const host = u.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, '');
      const segs = u.pathname.split('/').filter(Boolean);
      if (host === 'youtu.be') {
        const cand = segs[0] || '';
        return /^[A-Za-z0-9_-]{11}$/.test(cand) ? cand : null;
      }
      if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtube-nocookie.com') {
        const vParam = u.searchParams.get('v') || '';
        if (/^[A-Za-z0-9_-]{11}$/.test(vParam)) return vParam;
        if (segs.length >= 2 && ['shorts', 'embed', 'live', 'v'].includes(segs[0])) {
          const cand = segs[1];
          if (/^[A-Za-z0-9_-]{11}$/.test(cand)) return cand;
        }
      }
    } catch (_) {}
    return null;
  }

  function extractVimeoId(rawUrl) {
    const url = extractUrlFromText(rawUrl);
    if (!url) return null;
    try {
      const u = new URL(url);
      const host = u.hostname.toLowerCase().replace(/^www\./, '');
      if (host !== 'vimeo.com' && host !== 'player.vimeo.com') return null;
      const segs = u.pathname.split('/').filter(Boolean);
      for (let i = segs.length - 1; i >= 0; i--) {
        if (/^\d{5,12}$/.test(segs[i])) return segs[i];
      }
    } catch (_) {}
    return null;
  }

  function guessMimeFromUrl(rawUrl) {
    const clean = String(rawUrl || '').split('?')[0].split('#')[0];
    const dot = clean.lastIndexOf('.');
    if (dot < 0) return '';
    const ext = clean.slice(dot + 1).toLowerCase();
    return DIRECT_EXT_MIME[ext] || '';
  }

  function isDirectMediaUrl(rawUrl) {
    return Boolean(guessMimeFromUrl(rawUrl));
  }

  function classifyMediaUrl(rawInput) {
    const url = extractUrlFromText(rawInput);
    if (!url) return { ok: false, error: 'invalid_url' };

    const ytId = extractYouTubeId(url);
    if (ytId) {
      const isPortrait = /\/shorts\//i.test(url);
      return {
        ok: true,
        kind: 'youtube',
        youtubeId: ytId,
        originalUrl: url,
        title: 'YouTube Video',
        width: isPortrait ? 720 : 1280,
        height: isPortrait ? 1280 : 720,
        isPortrait
      };
    }

    const vimeoId = extractVimeoId(url);
    if (vimeoId) {
      return {
        ok: true,
        kind: 'vimeo',
        vimeoId,
        originalUrl: url,
        embedUrl: `https://player.vimeo.com/video/${vimeoId}?api=1&playsinline=1`,
        title: 'Vimeo Video',
        width: 1280,
        height: 720,
        isPortrait: false
      };
    }

    const directMime = guessMimeFromUrl(url);
    if (directMime) {
      let name = 'Stream';
      try {
        const u = new URL(url);
        const seg = u.pathname.split('/').filter(Boolean).pop();
        if (seg) name = decodeURIComponent(seg);
      } catch (_) {}
      return {
        ok: true,
        kind: 'direct',
        originalUrl: url,
        resolvedUrl: url,
        mime: directMime,
        title: name,
        isPortrait: false
      };
    }

    try {
      const u = new URL(url);
      const host = u.hostname.toLowerCase().replace(/^www\./, '');
      if (host.endsWith('tiktok.com')) {
        const m = u.pathname.match(/\/video\/(\d+)/);
        return {
          ok: true,
          kind: 'embed',
          originalUrl: url,
          embedUrl: m ? `https://www.tiktok.com/embed/v2/${m[1]}` : url,
          title: 'TikTok Video',
          width: 720,
          height: 1280,
          isPortrait: true
        };
      }
      if (host.endsWith('instagram.com')) {
        const m = u.pathname.match(/\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i);
        const type = m ? (m[1].toLowerCase() === 'reels' ? 'reel' : m[1].toLowerCase()) : '';
        return {
          ok: true,
          kind: 'embed',
          originalUrl: url,
          embedUrl: m ? `https://www.instagram.com/${type}/${m[2]}/embed/` : url,
          title: 'Instagram Video',
          width: 720,
          height: 1280,
          isPortrait: true
        };
      }
      return {
        ok: true,
        kind: 'embed',
        originalUrl: url,
        embedUrl: url,
        title: host || 'Video',
        width: 1280,
        height: 720,
        isPortrait: false
      };
    } catch (_) {
      return { ok: false, error: 'invalid_url' };
    }
  }

  function decodeHtmlEntities(str) {
    return String(str || '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ')
      .replace(/&#(\d+);/g, (_m, n) => {
        const code = parseInt(n, 10);
        return Number.isFinite(code) && code > 0 ? String.fromCharCode(code) : '';
      });
  }

  function parseYouTubeJson3Captions(data) {
    const events = (data && Array.isArray(data.events)) ? data.events : [];
    const segments = [];
    const words = [];

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev || typeof ev.tStartMs !== 'number' || ev.tStartMs < 0 || !Array.isArray(ev.segs)) continue;
      const evDurMs = Math.max(350, Number(ev.dDurationMs) || 0);
      const startSec = ev.tStartMs / 1000;
      const endSec = Math.max(startSec + 0.1, (ev.tStartMs + evDurMs) / 1000);

      const parts = [];
      let rawText = '';
      for (let j = 0; j < ev.segs.length; j++) {
        const seg = ev.segs[j];
        if (!seg || typeof seg.utf8 !== 'string') continue;
        const piece = seg.utf8.replace(/\n/g, ' ');
        rawText += piece;
        const tok = piece.trim();
        if (tok) {
          const offMs = Math.max(0, Number(seg.tOffsetMs) || 0);
          parts.push({ word: tok, start: (ev.tStartMs + offMs) / 1000 });
        }
      }
      const lineText = rawText.replace(/\s+/g, ' ').trim();
      if (!lineText) continue;

      const inlineWords = [];
      for (let k = 0; k < parts.length; k++) {
        const ws = parts[k].start;
        const we = k + 1 < parts.length
          ? Math.max(ws + 0.04, parts[k + 1].start - 0.01)
          : Math.max(ws + 0.08, endSec);
        const wObj = { word: parts[k].word, start: ws, end: we };
        inlineWords.push(wObj);
        words.push(wObj);
      }

      segments.push({
        start: startSec,
        end: endSec,
        text: lineText,
        ...(inlineWords.length ? { words: inlineWords } : {})
      });
    }

    return { segments, words };
  }

  function parseYouTubeXmlCaptions(xmlText) {
    const segments = [];
    const regex = /<(text|p)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let m;
    while ((m = regex.exec(String(xmlText || ''))) !== null) {
      const attrs = m[2] || '';
      const body = decodeHtmlEntities((m[3] || '').replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      if (!body) continue;

      const sMatch = attrs.match(/\bstart=["']([0-9.]+)["']/i);
      const tMatch = attrs.match(/\bt=["']([0-9.]+)["']/i);
      const start = sMatch ? parseFloat(sMatch[1]) : (tMatch ? parseFloat(tMatch[1]) / 1000 : NaN);
      if (!Number.isFinite(start)) continue;

      const dMatch = attrs.match(/\bdur=["']([0-9.]+)["']/i);
      const dmMatch = attrs.match(/\bd=["']([0-9.]+)["']/i);
      const dur = dMatch ? parseFloat(dMatch[1]) : (dmMatch ? parseFloat(dmMatch[1]) / 1000 : 2.0);
      segments.push({
        start,
        end: start + Math.max(0.1, Number.isFinite(dur) ? dur : 2.0),
        text: body
      });
    }
    return { segments, words: [] };
  }

  function loadYouTubeIframeApi(timeoutMs = 12000) {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return Promise.reject(new Error('No DOM environment'));
    }
    if (window.YT && typeof window.YT.Player === 'function') {
      return Promise.resolve(window.YT);
    }
    if (ytApiPromise) return ytApiPromise;

    ytApiPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        ytApiPromise = null;
        reject(new Error('YouTube IFrame API load timeout'));
      }, timeoutMs);

      const prevReady = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        clearTimeout(timer);
        if (typeof prevReady === 'function') {
          try { prevReady(); } catch (_) {}
        }
        resolve(window.YT);
      };

      const existing = document.querySelector('script[src*="youtube.com/iframe_api"]');
      if (!existing) {
        const s = document.createElement('script');
        s.src = 'https://www.youtube.com/iframe_api';
        s.async = true;
        s.onerror = () => {
          clearTimeout(timer);
          ytApiPromise = null;
          reject(new Error('Failed to load YouTube IFrame API'));
        };
        document.head.appendChild(s);
      }
    });
    return ytApiPromise;
  }

  return {
    extractUrlFromText,
    extractYouTubeId,
    extractVimeoId,
    guessMimeFromUrl,
    isDirectMediaUrl,
    classifyMediaUrl,
    parseYouTubeJson3Captions,
    parseYouTubeXmlCaptions,
    loadYouTubeIframeApi
  };
});
