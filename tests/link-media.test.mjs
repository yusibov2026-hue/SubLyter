import test from 'node:test';
import assert from 'node:assert/strict';
import linkMedia from '../app/src/main/assets/js/link-media.js';

const {
  extractUrlFromText,
  extractYouTubeId,
  extractVimeoId,
  extractInstagramShortcode,
  isDirectMediaUrl,
  guessMimeFromUrl,
  classifyMediaUrl,
  parseYouTubeJson3Captions,
  parseYouTubeXmlCaptions
} = linkMedia;

test('extractUrlFromText extracts http/https and bare media links cleanly', () => {
  assert.equal(
    extractUrlFromText('Смотри классное видео https://youtu.be/dQw4w9WgXcQ?t=12!'),
    'https://youtu.be/dQw4w9WgXcQ?t=12!'
  );
  assert.equal(
    extractUrlFromText('Check this: https://www.youtube.com/watch?v=dQw4w9WgXcQ.'),
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
  );
  assert.equal(
    extractUrlFromText('youtube.com/shorts/abcdefghijk'),
    'https://youtube.com/shorts/abcdefghijk'
  );
  assert.equal(
    extractUrlFromText('magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Sample'),
    'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Sample'
  );
  assert.equal(
    extractUrlFromText('Video on x.com/SpaceX/status/1845442658397049011'),
    'https://x.com/SpaceX/status/1845442658397049011'
  );
  assert.equal(
    extractUrlFromText('Watch dailymotion.com/video/x84sh87 now'),
    'https://dailymotion.com/video/x84sh87'
  );
  assert.equal(
    extractUrlFromText('Clip: streamable.com/abc123'),
    'https://streamable.com/abc123'
  );
  assert.equal(
    extractUrlFromText('torrentio.strem.fun/stream/movie/tt0111161.json'),
    'https://torrentio.strem.fun/stream/movie/tt0111161.json'
  );
  assert.equal(extractUrlFromText('просто текст без ссылки'), '');
});

test('extractYouTubeId parses watch, youtu.be, shorts, embed, live, and music URLs', () => {
  assert.equal(extractYouTubeId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5s'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://youtu.be/dQw4w9WgXcQ?si=abc'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://youtube.com/shorts/dQw4w9WgXcQ?feature=share'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://www.youtube.com/live/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://music.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeId('https://vimeo.com/123456789'), null);
});

test('extractVimeoId, isDirectMediaUrl, and classifyMediaUrl classify diverse sources', () => {
  assert.equal(extractVimeoId('https://vimeo.com/channels/staffpicks/987654321'), '987654321');
  assert.equal(extractVimeoId('https://player.vimeo.com/video/123456789'), '123456789');

  assert.equal(isDirectMediaUrl('https://cdn.example.com/movie.mp4?token=123'), true);
  assert.equal(guessMimeFromUrl('https://cdn.example.com/live/master.m3u8'), 'application/x-mpegURL');
  assert.equal(isDirectMediaUrl('https://www.tiktok.com/@user/video/7123456789'), false);

  const ytShort = classifyMediaUrl('https://youtube.com/shorts/dQw4w9WgXcQ');
  assert.equal(ytShort.ok, true);
  assert.equal(ytShort.kind, 'youtube');
  assert.equal(ytShort.isPortrait, true);
  assert.equal(ytShort.youtubeId, 'dQw4w9WgXcQ');

  const ytWatch = classifyMediaUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(ytWatch.ok, true);
  assert.equal(ytWatch.kind, 'youtube');
  assert.equal(ytWatch.isPortrait, false);
  assert.equal(ytWatch.youtubeId, 'dQw4w9WgXcQ');

  const vimeo = classifyMediaUrl('https://vimeo.com/123456789');
  assert.equal(vimeo.ok, false);
  assert.equal(vimeo.error, 'no_direct_video');

  const direct = classifyMediaUrl('https://files.example.org/clip.mp4');
  assert.equal(direct.ok, true);
  assert.equal(direct.kind, 'direct');
  assert.equal(direct.mime, 'video/mp4');

  const ig = classifyMediaUrl('https://www.instagram.com/reel/CxYz123AbC/');
  assert.equal(ig.ok, false);
  assert.equal(ig.error, 'no_direct_video');

  const tt = classifyMediaUrl('https://www.tiktok.com/@user/video/7200000000000000000');
  assert.equal(tt.ok, false);
  assert.equal(tt.error, 'no_direct_video');

  const page = classifyMediaUrl('https://example.com/watch/123');
  assert.equal(page.ok, false);
  assert.equal(page.error, 'no_direct_video');
});

test('extractInstagramShortcode parses reel, reels, p, tv, profile reels, instagr.am, and login next URLs', () => {
  assert.equal(extractInstagramShortcode('https://www.instagram.com/reel/CxYz123AbC/'), 'CxYz123AbC');
  assert.equal(extractInstagramShortcode('https://www.instagram.com/reels/Cop84x6u7CP/'), 'Cop84x6u7CP');
  assert.equal(extractInstagramShortcode('https://instagram.com/p/-Cmh1cukG2/?igsh=abc'), '-Cmh1cukG2');
  assert.equal(extractInstagramShortcode('https://www.instagram.com/tv/BkfuX9UB-eK/'), 'BkfuX9UB-eK');
  assert.equal(extractInstagramShortcode('https://www.instagram.com/creator.name/reel/CWqAgUZgCku/'), 'CWqAgUZgCku');
  assert.equal(extractInstagramShortcode('https://instagr.am/reel/AbCdEf12345/'), 'AbCdEf12345');
  assert.equal(
    extractInstagramShortcode('https://www.instagram.com/accounts/login/?next=%2Freel%2FDDFx987AbCd%2F'),
    'DDFx987AbCd'
  );
  assert.equal(extractInstagramShortcode('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), null);
});

test('parseYouTubeJson3Captions and parseYouTubeXmlCaptions build timed segments and words', () => {
  const json3 = {
    events: [
      {
        tStartMs: 1200,
        dDurationMs: 2400,
        segs: [
          { utf8: 'Hello ', tOffsetMs: 0 },
          { utf8: 'YouTube', tOffsetMs: 600 },
          { utf8: ' world!', tOffsetMs: 1200 }
        ]
      },
      { tStartMs: 4000, dDurationMs: 1000, segs: [{ utf8: '\n' }] },
      { tStartMs: 5000, dDurationMs: 1500, segs: [{ utf8: 'Next line' }] }
    ]
  };
  const parsed = parseYouTubeJson3Captions(json3);
  assert.equal(parsed.segments.length, 2);
  assert.equal(parsed.segments[0].text, 'Hello YouTube world!');
  assert.ok(Math.abs(parsed.segments[0].start - 1.2) < 1e-6);
  assert.ok(Math.abs(parsed.segments[0].end - 3.6) < 1e-6);
  assert.equal(parsed.segments[0].words.length, 3);
  assert.ok(Math.abs(parsed.segments[0].words[1].start - 1.8) < 1e-6);

  const xml = '<transcript><text start="1.5" dur="2.0">Line &amp; &#39;one&#39;</text><p t="4000" d="1500">Line <b>two</b></p></transcript>';
  const xmlRes = parseYouTubeXmlCaptions(xml);
  assert.equal(xmlRes.segments.length, 2);
  assert.equal(xmlRes.segments[0].text, "Line & 'one'");
  assert.equal(xmlRes.segments[1].text, 'Line two');
  assert.ok(Math.abs(xmlRes.segments[1].start - 4.0) < 1e-6);
  assert.ok(Math.abs(xmlRes.segments[1].end - 5.5) < 1e-6);
});
