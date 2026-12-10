<div align="center">

<p><strong>English</strong> · <a href="README.ru.md">Русский</a></p>

<img src="icon.png" alt="SubLyter icon" width="96" height="96" />

<h1>SubLyter</h1>

<p>AI subtitles for any video on Android — and a way to learn languages from the videos you already watch.</p>

<p>
  <a href="https://github.com/yusibov2026-hue/SubLyter/releases/latest"><img src="https://img.shields.io/github/v/release/yusibov2026-hue/SubLyter?label=release" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/Android-7.0%2B-2ea043" alt="Android 7.0+" />
  <img src="https://img.shields.io/badge/tests-68%20passing-22c55e" alt="68 tests passing" />
</p>

<p><a href="https://github.com/yusibov2026-hue/SubLyter/releases/latest"><strong>Download the latest APK</strong></a></p>

</div>

---

## What it does

SubLyter generates word-timed subtitles for local videos and network streams, translates them, and turns them into language practice.

- **Learn from video.** Show two subtitle tracks at once, tap any word to pause and get an explanation in context, and save it as a flashcard for spaced repetition.
- **Subtitles for any video.** Local files (MP4, MKV), HLS/DASH streams, video links, and streams opened from apps like Stremio or Nuvio. If the file already has an embedded subtitle track, SubLyter uses it instead of spending API calls.
- **Cloud or offline transcription.** Use Whisper on [Groq](https://groq.com) with your own API key, or download Whisper Base (~76 MB) or Small (~245 MB) and transcribe on the device without internet.
- **Translation** into 53 languages, with an in-player menu for the second subtitle track.
- **History.** Every generated subtitle is saved locally; search it, restore it into the player, or export it.
- **Voice notes.** Record audio or import voice messages (`.ogg`, `.opus`, `.m4a`, `.mp3`, `.wav`) and get a transcript, translation, summary and action items.
- **Ask about the video** (optional, needs a Gemini API key). The model sees the transcript and, when needed, the current frame, and answers with clickable timestamps.

The interface is available in 54 languages, follows the system language by default, and supports right-to-left layouts.

## Screenshots

<div align="center">
<table>
  <tr>
    <td align="center"><img src="screenshots/1.jpg" alt="Screenshot 1" width="250" /></td>
    <td align="center"><img src="screenshots/player.jpg" alt="Player" width="360" /></td>
  </tr>
  <tr>
    <td align="center"><img src="screenshots/2.jpg" alt="Screenshot 2" width="250" /></td>
    <td align="center"><img src="screenshots/3.jpg" alt="Screenshot 3" width="250" /></td>
  </tr>
  <tr>
    <td align="center"><img src="screenshots/4.jpg" alt="Screenshot 4" width="250" /></td>
    <td align="center"><img src="screenshots/5.jpg" alt="Screenshot 5" width="250" /></td>
  </tr>
  <tr>
    <td align="center" colspan="2"><img src="screenshots/6.jpg" alt="Screenshot 6" width="250" /></td>
  </tr>
</table>
</div>

## Getting started

1. Install the APK from [Releases](https://github.com/yusibov2026-hue/SubLyter/releases/latest).
2. Open **Settings** and add a Groq API key ([console.groq.com/keys](https://console.groq.com/keys)), or download an offline Whisper model in the model picker.
3. Optionally add a Gemini API key ([aistudio.google.com/apikey](https://aistudio.google.com/apikey)) to ask questions about a video.
4. Open a video, paste a link, or share a stream to SubLyter.

API keys are stored on the device, encrypted with Android Keystore.

## How it works

The app is a native Kotlin shell (Media3 ExoPlayer, audio extraction, key storage, foreground service) hosting a web UI in a WebView. The two layers talk through a typed `@JavascriptInterface` bridge.

To keep transcription fast, the app does not upload the video. It extracts mono audio locally, splits it into chunks with a small overlap, and sends up to four chunks in parallel. With several Groq keys, requests rotate between them and switch automatically on rate limits (HTTP 429) or invalid keys (HTTP 401). There are two modes:

- **Progressive** — subtitles appear in the player while the rest of the video is still being processed.
- **All at once** — the whole file is processed in larger chunks; best for full movies.

For network streams, audio is captured faster than real time instead of waiting for playback.

### Project layout

```text
app/src/main/
├── java/com/fromsub/app/   # Kotlin: activity, bridge, player, audio extraction,
│                           # voice recorder, subtitle export, key vault, service
└── assets/
    ├── index.html
    ├── js/                 # pipeline, Groq/Gemini/Deepgram clients, offline Whisper,
    │                       # subtitles, studio, player, i18n, theme
    ├── styles/
    ├── i18n/               # 54 locale files
    └── fonts/
tests/                      # Node test suites for the web layer
```

## Building

Requirements: JDK 17, Android SDK (compileSdk 34, minSdk 24), Gradle 8.7.

```bash
gradle assembleDebug     # debug APK
gradle assembleRelease   # release APK with R8 shrinking
```

Run the tests (Node 18+):

```bash
node --test --test-concurrency=1 tests/*.test.mjs
```

## Troubleshooting

If something fails during generation or playback, open **Settings → Copy log**. The log has API keys and tokens redacted and can be attached to an issue.
