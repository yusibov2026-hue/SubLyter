import test from 'node:test';
import assert from 'node:assert/strict';

import review from '../app/src/main/assets/js/review.js';

const {
  getLocalDateKey,
  shouldShowDailyPrompt,
  formatReviewMarkdown,
  buildReviewIssueUrl
} = review;

test('getLocalDateKey formats local YYYY-MM-DD cleanly', () => {
  const d = new Date(2026, 10, 5, 14, 30, 0);
  assert.equal(getLocalDateKey(d), '2026-11-05');
  assert.equal(getLocalDateKey('invalid-date'), '');
});

test('shouldShowDailyPrompt shows once per day only after welcome flow', () => {
  assert.equal(
    shouldShowDailyPrompt({
      lastShownDay: '',
      todayKey: '2026-11-30',
      welcomeSeen: false,
      isWelcomeOpen: false
    }),
    false
  );

  assert.equal(
    shouldShowDailyPrompt({
      lastShownDay: '',
      todayKey: '2026-11-30',
      welcomeSeen: true,
      isWelcomeOpen: true
    }),
    false
  );

  assert.equal(
    shouldShowDailyPrompt({
      lastShownDay: '',
      todayKey: '2026-11-30',
      welcomeSeen: true,
      isWelcomeOpen: false
    }),
    true
  );

  assert.equal(
    shouldShowDailyPrompt({
      lastShownDay: '2026-11-30',
      todayKey: '2026-11-30',
      welcomeSeen: true,
      isWelcomeOpen: false
    }),
    false
  );

  assert.equal(
    shouldShowDailyPrompt({
      lastShownDay: '2026-11-29',
      todayKey: '2026-11-30',
      welcomeSeen: true,
      isWelcomeOpen: false
    }),
    true
  );
});

test('formatReviewMarkdown and buildReviewIssueUrl format Pros, Cons, and What to add cleanly', () => {
  const md = formatReviewMarkdown({
    rating: 4,
    pros: 'Fast subtitle generation',
    cons: 'Minor UI lag',
    ideas: 'Add ASS font shadow option',
    lang: 'ru',
    appVersion: '1.0.92'
  });

  assert.ok(md.includes('★★★★☆ (4/5)'));
  assert.ok(md.includes('+ Pros:\nFast subtitle generation'));
  assert.ok(md.includes('- Cons:\nMinor UI lag'));
  assert.ok(md.includes('* What to add:\nAdd ASS font shadow option'));
  assert.ok(md.includes('SubLyter 1.0.92 | lang=ru'));

  const url = buildReviewIssueUrl({
    rating: 5,
    pros: 'Great app',
    cons: '',
    ideas: 'More fonts',
    lang: 'en',
    appVersion: '1.0.92'
  });
  assert.ok(url.startsWith('https://github.com/yusibov2026-hue/SubLyter/issues/new?title='));
  assert.ok(decodeURIComponent(url).includes('Review (5/5 stars)'));
  assert.ok(decodeURIComponent(url).includes('Great app'));
});
