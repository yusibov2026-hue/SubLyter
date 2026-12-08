package com.fromsub.app

import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

object LinkMediaResolver {

    private const val BROWSER_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
    private const val DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

    private val DIRECT_EXT_MIME = mapOf(
        "mp4" to "video/mp4",
        "m4v" to "video/mp4",
        "mkv" to "video/x-matroska",
        "webm" to "video/webm",
        "mov" to "video/quicktime",
        "avi" to "video/x-msvideo",
        "ts" to "video/mp2t",
        "m2ts" to "video/mp2t",
        "m3u8" to "application/x-mpegURL",
        "mpd" to "application/dash+xml",
        "mp3" to "audio/mpeg",
        "m4a" to "audio/mp4",
        "flac" to "audio/flac",
        "wav" to "audio/wav",
        "ogg" to "audio/ogg",
        "opus" to "audio/ogg",
        "aac" to "audio/aac"
    )

    fun extractFirstUrl(raw: String): String {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return ""
        val absMatch = Regex("""https?://[^\s<>"'\])]+""", RegexOption.IGNORE_CASE).find(trimmed)
        if (absMatch != null) {
            return absMatch.value.trimEnd('.', ',', ';', ')', ']')
        }
        val bareMatch = Regex(
            """(?:(?:www\.|m\.|vm\.|vt\.)?(?:youtube\.com|youtu\.be|vimeo\.com|player\.vimeo\.com|tiktok\.com|instagram\.com)/[^\s<>"']+)""",
            RegexOption.IGNORE_CASE
        ).find(trimmed)
        if (bareMatch != null) {
            return "https://" + bareMatch.value.trimEnd('.', ',', ';', ')', ']')
        }
        return ""
    }

    fun extractYouTubeVideoId(rawUrl: String): String? {
        val url = extractFirstUrl(rawUrl)
        if (url.isEmpty()) return null
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return null
        val host = uri.host?.lowercase()?.removePrefix("www.")?.removePrefix("m.") ?: return null
        val segments = uri.pathSegments ?: emptyList()

        if (host == "youtu.be") {
            val cand = segments.firstOrNull() ?: return null
            return cand.takeIf { it.matches(Regex("[A-Za-z0-9_-]{11}")) }
        }
        if (host == "youtube.com" || host == "music.youtube.com" || host == "youtube-nocookie.com") {
            val vParam = uri.getQueryParameter("v")
            if (!vParam.isNullOrBlank() && vParam.matches(Regex("[A-Za-z0-9_-]{11}"))) {
                return vParam
            }
            if (segments.size >= 2 && segments[0] in setOf("shorts", "embed", "live", "v")) {
                val cand = segments[1]
                if (cand.matches(Regex("[A-Za-z0-9_-]{11}"))) return cand
            }
        }
        return null
    }

    fun extractVimeoVideoId(rawUrl: String): String? {
        val url = extractFirstUrl(rawUrl)
        if (url.isEmpty()) return null
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return null
        val host = uri.host?.lowercase()?.removePrefix("www.") ?: return null
        if (host != "vimeo.com" && host != "player.vimeo.com") return null
        val segs = uri.pathSegments ?: return null
        for (i in segs.indices.reversed()) {
            if (segs[i].matches(Regex("""\d{5,12}"""))) return segs[i]
        }
        return null
    }

    private fun guessMimeFromUrl(url: String): String {
        val clean = url.substringBefore('?').substringBefore('#')
        val ext = clean.substringAfterLast('.', "").lowercase()
        return DIRECT_EXT_MIME[ext] ?: ""
    }

    private fun isDirectMediaContentType(contentType: String?): Boolean {
        val ct = (contentType ?: "").lowercase().substringBefore(';').trim()
        if (ct.startsWith("video/") || ct.startsWith("audio/")) return true
        return ct == "application/vnd.apple.mpegurl" ||
            ct == "application/x-mpegurl" ||
            ct == "application/dash+xml"
    }

    private data class HttpFetchResult(
        val finalUrl: String,
        val statusCode: Int,
        val contentType: String,
        val cookies: String,
        val body: String
    )

    private fun fetchUrl(
        urlStr: String,
        userAgent: String = DESKTOP_UA,
        referer: String? = null,
        maxBytes: Int = 750_000,
        readBodyIfHtmlOrJson: Boolean = true
    ): HttpFetchResult {
        var currentUrl = urlStr
        val cookieMap = LinkedHashMap<String, String>()
        var redirects = 0

        while (true) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 10_000
                readTimeout = 12_000
                requestMethod = "GET"
                setRequestProperty("User-Agent", userAgent)
                setRequestProperty("Accept", "text/html,application/xhtml+xml,application/json,video/*,audio/*,*/*;q=0.8")
                setRequestProperty("Accept-Language", "en-US,en;q=0.9,ru;q=0.8")
                if (!referer.isNullOrBlank()) setRequestProperty("Referer", referer)
                if (cookieMap.isNotEmpty()) {
                    setRequestProperty("Cookie", cookieMap.entries.joinToString("; ") { "${it.key}=${it.value}" })
                }
            }
            try {
                conn.headerFields["Set-Cookie"]?.forEach { rawCookie ->
                    val pair = rawCookie.substringBefore(';').trim()
                    val eqIdx = pair.indexOf('=')
                    if (eqIdx > 0) {
                        cookieMap[pair.substring(0, eqIdx).trim()] = pair.substring(eqIdx + 1).trim()
                    }
                }
                val code = conn.responseCode
                val location = conn.getHeaderField("Location")
                if (code in 300..399 && !location.isNullOrBlank() && redirects < 6) {
                    currentUrl = URL(URL(currentUrl), location).toString()
                    redirects++
                    continue
                }
                val ct = conn.contentType ?: ""
                val cookieStr = cookieMap.entries.joinToString("; ") { "${it.key}=${it.value}" }
                if (!readBodyIfHtmlOrJson || isDirectMediaContentType(ct)) {
                    return HttpFetchResult(currentUrl, code, ct, cookieStr, "")
                }
                val stream = if (code >= 400) conn.errorStream else conn.inputStream
                val sb = StringBuilder()
                if (stream != null) {
                    BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { br ->
                        val buf = CharArray(4096)
                        var total = 0
                        while (total < maxBytes) {
                            val n = br.read(buf, 0, minOf(buf.size, maxBytes - total))
                            if (n <= 0) break
                            sb.append(buf, 0, n)
                            total += n
                        }
                    }
                }
                return HttpFetchResult(currentUrl, code, ct, cookieStr, sb.toString())
            } finally {
                conn.disconnect()
            }
        }
    }

    private fun postJson(urlStr: String, bodyJson: JSONObject, userAgent: String = BROWSER_UA): HttpFetchResult {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            connectTimeout = 10_000
            readTimeout = 12_000
            requestMethod = "POST"
            doOutput = true
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            setRequestProperty("User-Agent", userAgent)
        }
        return try {
            conn.outputStream.use { os ->
                os.write(bodyJson.toString().toByteArray(Charsets.UTF_8))
            }
            val code = conn.responseCode
            val stream = if (code >= 400) conn.errorStream else conn.inputStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            HttpFetchResult(urlStr, code, conn.contentType ?: "", "", text)
        } finally {
            conn.disconnect()
        }
    }

    fun resolveMediaUrl(rawInput: String): JSONObject {
        val url = extractFirstUrl(rawInput)
        if (url.isEmpty()) {
            return JSONObject().put("ok", false).put("error", "invalid_url")
        }

        // 1. YouTube (official IFrame Player API + YouTube captions / audio fallback)
        extractYouTubeVideoId(url)?.let { ytId ->
            return buildYouTubeResult(ytId, url)
        }

        // 2. Direct media extension right away without probing page HTML
        val extMime = guessMimeFromUrl(url)
        if (extMime.isNotEmpty()) {
            val fileName = runCatching { Uri.parse(url).lastPathSegment?.substringBefore('?') }.getOrNull()
                ?.takeIf { it.isNotBlank() } ?: "Stream"
            return JSONObject().apply {
                put("ok", true)
                put("kind", "direct")
                put("originalUrl", url)
                put("resolvedUrl", url)
                put("mime", extMime)
                put("title", Uri.decode(fileName))
                put("isPortrait", false)
            }
        }

        // 3. Vimeo
        extractVimeoVideoId(url)?.let { vimeoId ->
            return resolveVimeo(vimeoId, url)
        }

        // 4. Probe HTTP target (follows redirects for vm.tiktok.com, youtu.be, shorteners, direct CDNs)
        val probe = runCatching { fetchUrl(url, userAgent = DESKTOP_UA) }.getOrNull()
        val finalUrl = probe?.finalUrl ?: url

        extractYouTubeVideoId(finalUrl)?.let { ytId ->
            return buildYouTubeResult(ytId, finalUrl)
        }
        extractVimeoVideoId(finalUrl)?.let { vimeoId ->
            return resolveVimeo(vimeoId, finalUrl)
        }

        val finalMime = if (probe != null && isDirectMediaContentType(probe.contentType)) {
            probe.contentType.substringBefore(';').trim()
        } else {
            guessMimeFromUrl(finalUrl)
        }
        if (finalMime.isNotEmpty()) {
            val fileName = runCatching { Uri.parse(finalUrl).lastPathSegment?.substringBefore('?') }.getOrNull()
                ?.takeIf { it.isNotBlank() } ?: "Stream"
            return JSONObject().apply {
                put("ok", true)
                put("kind", "direct")
                put("originalUrl", url)
                put("resolvedUrl", finalUrl)
                put("mime", finalMime)
                put("title", Uri.decode(fileName))
                put("isPortrait", false)
            }
        }

        val host = runCatching { Uri.parse(finalUrl).host?.lowercase()?.removePrefix("www.") ?: "" }.getOrDefault("")
        val html = probe?.body ?: ""

        if (host.endsWith("tiktok.com")) {
            return resolveTikTok(url, finalUrl, html, probe?.cookies ?: "")
        }
        if (host.endsWith("instagram.com")) {
            return resolveInstagram(url, finalUrl, html)
        }

        // 5. Generic video web page extractor
        return resolveGenericPage(url, finalUrl, html)
    }

    private fun buildYouTubeResult(ytId: String, originalUrl: String): JSONObject {
        var title = "YouTube Video"
        var width = 1280
        var height = 720
        var isPortrait = originalUrl.contains("/shorts/", ignoreCase = true)

        runCatching {
            val oembedUrl = "https://www.youtube.com/oembed?url=" +
                Uri.encode("https://www.youtube.com/watch?v=$ytId") + "&format=json"
            val res = fetchUrl(oembedUrl, maxBytes = 64_000)
            if (res.statusCode in 200..299 && res.body.isNotBlank()) {
                val obj = JSONObject(res.body)
                val t = obj.optString("title", "").trim()
                if (t.isNotEmpty()) title = t
                val w = obj.optInt("width", 0)
                val h = obj.optInt("height", 0)
                if (w > 0 && h > 0) {
                    width = w
                    height = h
                    if (h > w) isPortrait = true
                }
            }
        }
        if (isPortrait && width > height) {
            width = 720
            height = 1280
        }

        return JSONObject().apply {
            put("ok", true)
            put("kind", "youtube")
            put("youtubeId", ytId)
            put("originalUrl", originalUrl)
            put("title", title)
            put("width", width)
            put("height", height)
            put("isPortrait", isPortrait)
        }
    }

    private fun resolveVimeo(vimeoId: String, originalUrl: String): JSONObject {
        runCatching {
            val cfgUrl = "https://player.vimeo.com/video/$vimeoId/config"
            val cfgRes = fetchUrl(cfgUrl, userAgent = DESKTOP_UA, referer = "https://vimeo.com/", maxBytes = 600_000)
            if (cfgRes.statusCode in 200..299 && cfgRes.body.startsWith("{")) {
                val cfg = JSONObject(cfgRes.body)
                val videoObj = cfg.optJSONObject("video")
                val title = videoObj?.optString("title", "")?.trim()?.takeIf { it.isNotEmpty() } ?: "Vimeo Video"
                val w = videoObj?.optInt("width", 1280) ?: 1280
                val h = videoObj?.optInt("height", 720) ?: 720
                val isPortrait = h > w

                val files = cfg.optJSONObject("request")?.optJSONObject("files")
                val prog = files?.optJSONArray("progressive")
                var chosenUrl = ""
                var chosenMime = "video/mp4"
                if (prog != null && prog.length() > 0) {
                    var bestScore = -1
                    for (i in 0 until prog.length()) {
                        val item = prog.optJSONObject(i) ?: continue
                        val u = item.optString("url", "")
                        if (u.isBlank()) continue
                        val q = item.optInt("height", item.optInt("width", 480))
                        val score = if (q <= 1080) q else (2000 - q / 10)
                        if (score > bestScore) {
                            bestScore = score
                            chosenUrl = u
                            chosenMime = item.optString("mime", "video/mp4").ifBlank { "video/mp4" }
                        }
                    }
                }
                if (chosenUrl.isBlank()) {
                    val hls = files?.optJSONObject("hls")
                    val defCdn = hls?.optString("default_cdn", "") ?: ""
                    val hlsUrl = hls?.optJSONObject("cdns")?.optJSONObject(defCdn)?.optString("url", "") ?: ""
                    if (hlsUrl.isNotBlank()) {
                        chosenUrl = hlsUrl
                        chosenMime = "application/x-mpegURL"
                    }
                }

                if (chosenUrl.isNotBlank()) {
                    return JSONObject().apply {
                        put("ok", true)
                        put("kind", "direct")
                        put("vimeoId", vimeoId)
                        put("originalUrl", originalUrl)
                        put("resolvedUrl", chosenUrl)
                        put("mime", chosenMime)
                        put("title", title)
                        put("width", w)
                        put("height", h)
                        put("isPortrait", isPortrait)
                        put("headers", JSONObject().put("Referer", "https://vimeo.com/"))
                    }
                }
            }
        }
        return JSONObject().apply {
            put("ok", true)
            put("kind", "vimeo")
            put("vimeoId", vimeoId)
            put("originalUrl", originalUrl)
            put("embedUrl", "https://player.vimeo.com/video/$vimeoId?api=1&playsinline=1")
            put("title", "Vimeo Video")
            put("width", 1280)
            put("height", 720)
            put("isPortrait", false)
        }
    }

    private fun unescapeJsonString(raw: String): String {
        return raw
            .replace("""\/""", "/")
            .replace("""\u0026""", "&")
            .replace("""\u002F""", "/")
            .replace("""\u003D""", "=")
            .replace("&amp;", "&")
            .trim()
    }

    private fun resolveTikTok(originalUrl: String, finalUrl: String, initialHtml: String, initialCookies: String): JSONObject {
        val html = if (initialHtml.isNotEmpty()) initialHtml else {
            runCatching { fetchUrl(finalUrl, userAgent = DESKTOP_UA, maxBytes = 850_000).body }.getOrDefault("")
        }
        var title = extractMetaContent(html, "og:title") ?: "TikTok Video"
        val videoId = Regex("""/video/(\d+)""").find(finalUrl)?.groupValues?.getOrNull(1)
            ?: Regex(""""id":"(\d{15,22})"""").find(html)?.groupValues?.getOrNull(1)

        val candidates = listOf(
            Regex(""""playAddr"\s*:\s*"([^"]+)""""),
            Regex(""""downloadAddr"\s*:\s*"([^"]+)""""),
            Regex(""""PlayAddr"\s*:\s*\{\s*"UrlList"\s*:\s*\[\s*"([^"]+)""""),
            Regex("""https?:\\u002F\\u002F[^"'\\]+tiktokcdn[^"']+""")
        )
        var directUrl = ""
        for (re in candidates) {
            val found = re.find(html)?.groupValues?.lastOrNull() ?: continue
            val clean = unescapeJsonString(found)
            if (clean.startsWith("http")) {
                directUrl = clean
                break
            }
        }

        val descMatch = Regex(""""desc"\s*:\s*"([^"]{2,140})"""").find(html)?.groupValues?.getOrNull(1)
        if (!descMatch.isNullOrBlank()) title = unescapeJsonString(descMatch)

        if (directUrl.isNotBlank()) {
            val headers = JSONObject().apply {
                put("Referer", "https://www.tiktok.com/")
                put("User-Agent", DESKTOP_UA)
                if (initialCookies.isNotBlank()) put("Cookie", initialCookies)
            }
            return JSONObject().apply {
                put("ok", true)
                put("kind", "direct")
                put("originalUrl", originalUrl)
                put("resolvedUrl", directUrl)
                put("mime", "video/mp4")
                put("title", title.take(120))
                put("width", 720)
                put("height", 1280)
                put("isPortrait", true)
                put("headers", headers)
            }
        }

        if (!videoId.isNullOrBlank()) {
            return JSONObject().apply {
                put("ok", true)
                put("kind", "embed")
                put("originalUrl", originalUrl)
                put("embedUrl", "https://www.tiktok.com/embed/v2/$videoId")
                put("title", title.take(120))
                put("width", 720)
                put("height", 1280)
                put("isPortrait", true)
            }
        }
        return JSONObject().apply {
            put("ok", true)
            put("kind", "embed")
            put("originalUrl", originalUrl)
            put("embedUrl", finalUrl)
            put("title", title.take(120))
            put("width", 720)
            put("height", 1280)
            put("isPortrait", true)
        }
    }

    private fun resolveInstagram(originalUrl: String, finalUrl: String, html: String): JSONObject {
        val title = extractMetaContent(html, "og:title") ?: "Instagram Video"
        val ogVideo = extractMetaContent(html, "og:video:secure_url")
            ?: extractMetaContent(html, "og:video")
            ?: Regex(""""video_url"\s*:\s*"([^"]+)"""").find(html)?.groupValues?.getOrNull(1)

        val directUrl = ogVideo?.let { unescapeJsonString(it) }?.takeIf { it.startsWith("http") }
        if (!directUrl.isNullOrBlank()) {
            return JSONObject().apply {
                put("ok", true)
                put("kind", "direct")
                put("originalUrl", originalUrl)
                put("resolvedUrl", directUrl)
                put("mime", "video/mp4")
                put("title", title.take(120))
                put("width", 720)
                put("height", 1280)
                put("isPortrait", true)
                put("headers", JSONObject().put("Referer", "https://www.instagram.com/"))
            }
        }

        val igMatch = Regex("""instagram\.com/(reel|reels|p|tv)/([A-Za-z0-9_-]+)""", RegexOption.IGNORE_CASE).find(finalUrl)
        val embedUrl = if (igMatch != null) {
            val type = igMatch.groupValues[1].lowercase().let { if (it == "reels") "reel" else it }
            val code = igMatch.groupValues[2]
            "https://www.instagram.com/$type/$code/embed/"
        } else {
            finalUrl
        }
        return JSONObject().apply {
            put("ok", true)
            put("kind", "embed")
            put("originalUrl", originalUrl)
            put("embedUrl", embedUrl)
            put("title", title.take(120))
            put("width", 720)
            put("height", 1280)
            put("isPortrait", true)
        }
    }

    private fun resolveGenericPage(originalUrl: String, finalUrl: String, html: String): JSONObject {
        val title = extractMetaContent(html, "og:title")
            ?: Regex("""<title[^>]*>(.*?)</title>""", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
                .find(html)?.groupValues?.getOrNull(1)?.replace(Regex("\\s+"), " ")?.trim()
            ?: runCatching { Uri.parse(finalUrl).host ?: "Video" }.getOrDefault("Video")

        val directCandidates = listOfNotNull(
            extractMetaContent(html, "og:video:secure_url"),
            extractMetaContent(html, "og:video:url"),
            extractMetaContent(html, "og:video"),
            extractMetaContent(html, "twitter:player:stream"),
            Regex(""""contentUrl"\s*:\s*"([^"]+)"""").find(html)?.groupValues?.getOrNull(1),
            Regex("""<(?:video|source)\b[^>]*\bsrc=["']([^"']+)["']""", RegexOption.IGNORE_CASE).find(html)?.groupValues?.getOrNull(1),
            Regex("""https?://[^"'\\\s<>]+\.(?:m3u8|mp4|webm|mpd)(?:\?[^"'\\\s<>]*)?""", RegexOption.IGNORE_CASE).find(html)?.value
        )

        for (cand in directCandidates) {
            val resolved = runCatching {
                val clean = unescapeJsonString(cand)
                if (clean.startsWith("http")) clean else URL(URL(finalUrl), clean).toString()
            }.getOrNull() ?: continue
            val mime = guessMimeFromUrl(resolved).ifBlank { "video/mp4" }
            if (resolved.startsWith("http") && !resolved.contains("youtube.com/embed", true)) {
                return JSONObject().apply {
                    put("ok", true)
                    put("kind", "direct")
                    put("originalUrl", originalUrl)
                    put("resolvedUrl", resolved)
                    put("mime", mime)
                    put("title", title.take(120))
                    put("headers", JSONObject().put("Referer", finalUrl))
                }
            }
        }

        val playerEmbed = extractMetaContent(html, "twitter:player")
        if (!playerEmbed.isNullOrBlank()) {
            val cleanEmbed = unescapeJsonString(playerEmbed)
            extractYouTubeVideoId(cleanEmbed)?.let { return buildYouTubeResult(it, cleanEmbed) }
            extractVimeoVideoId(cleanEmbed)?.let { return resolveVimeo(it, cleanEmbed) }
            return JSONObject().apply {
                put("ok", true)
                put("kind", "embed")
                put("originalUrl", originalUrl)
                put("embedUrl", cleanEmbed)
                put("title", title.take(120))
            }
        }

        // Fallback: load webpage directly in embed frame if any URL is valid so any link still opens
        if (html.isNotBlank()) {
            return JSONObject().apply {
                put("ok", true)
                put("kind", "embed")
                put("originalUrl", originalUrl)
                put("embedUrl", finalUrl)
                put("title", title.take(120))
            }
        }

        return JSONObject().put("ok", false).put("error", "no_video_found")
    }

    private fun extractMetaContent(html: String, key: String): String? {
        if (html.isEmpty()) return null
        val escaped = Regex.escape(key)
        val p1 = Regex(
            """<meta\b[^>]*?(?:property|name)=["']$escaped["'][^>]*?content=["']([^"']+)["']""",
            RegexOption.IGNORE_CASE
        ).find(html)?.groupValues?.getOrNull(1)
        if (!p1.isNullOrBlank()) return p1
        return Regex(
            """<meta\b[^>]*?content=["']([^"']+)["'][^>]*?(?:property|name)=["']$escaped["']""",
            RegexOption.IGNORE_CASE
        ).find(html)?.groupValues?.getOrNull(1)?.takeIf { it.isNotBlank() }
    }

    fun fetchYouTubeSubtitles(videoId: String): JSONObject {
        val cleanId = videoId.trim()
        if (!cleanId.matches(Regex("[A-Za-z0-9_-]{11}"))) {
            return JSONObject().put("ok", false).put("error", "invalid_video_id")
        }

        var playerJson: JSONObject? = null
        // Try Innertube Android client first (fast structured JSON with captionTracks + audio formats)
        runCatching {
            val req = JSONObject().apply {
                put("videoId", cleanId)
                put(
                    "context",
                    JSONObject().put(
                        "client",
                        JSONObject()
                            .put("clientName", "ANDROID")
                            .put("clientVersion", "19.09.37")
                            .put("androidSdkVersion", 30)
                    )
                )
            }
            val res = postJson(
                "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
                req,
                userAgent = "com.google.android.youtube/19.09.37 (Linux; U; Android 11) gzip"
            )
            if (res.statusCode in 200..299 && res.body.startsWith("{")) {
                playerJson = JSONObject(res.body)
            }
        }

        // Fallback to watch page ytInitialPlayerResponse
        val hasCaptions = playerJson?.optJSONObject("captions")
            ?.optJSONObject("playerCaptionsTracklistRenderer")
            ?.optJSONArray("captionTracks")
            ?.let { it.length() > 0 } == true
        if (!hasCaptions) {
            runCatching {
                val watchRes = fetchUrl("https://www.youtube.com/watch?v=$cleanId&hl=en", userAgent = DESKTOP_UA, maxBytes = 1_200_000)
                val extracted = extractJsonObjectAfter(watchRes.body, "ytInitialPlayerResponse = ")
                if (extracted != null) playerJson = extracted
            }
        }

        var audioStreamUrl = ""
        val formats = playerJson?.optJSONObject("streamingData")?.optJSONArray("adaptiveFormats")
        if (formats != null) {
            var bestAudioBitrate = -1
            for (i in 0 until formats.length()) {
                val f = formats.optJSONObject(i) ?: continue
                val mime = f.optString("mimeType", "").lowercase()
                val u = f.optString("url", "")
                if (mime.startsWith("audio/") && u.startsWith("http")) {
                    val br = f.optInt("bitrate", 0)
                    if (br > bestAudioBitrate) {
                        bestAudioBitrate = br
                        audioStreamUrl = u
                    }
                }
            }
        }

        val tracks = playerJson?.optJSONObject("captions")
            ?.optJSONObject("playerCaptionsTracklistRenderer")
            ?.optJSONArray("captionTracks")

        if (tracks != null && tracks.length() > 0) {
            // Prefer manually authored track over auto-generated (asr)
            var chosenTrack: JSONObject? = null
            for (i in 0 until tracks.length()) {
                val tr = tracks.optJSONObject(i) ?: continue
                if (tr.optString("kind", "") != "asr") {
                    chosenTrack = tr
                    break
                }
            }
            if (chosenTrack == null) chosenTrack = tracks.optJSONObject(0)

            val baseUrl = chosenTrack?.optString("baseUrl", "") ?: ""
            val langCode = chosenTrack?.optString("languageCode", "") ?: ""
            val isAsr = chosenTrack?.optString("kind", "") == "asr"

            if (baseUrl.isNotBlank()) {
                val json3Url = if (baseUrl.contains("fmt=")) {
                    baseUrl.replace(Regex("fmt=[^&]+"), "fmt=json3")
                } else {
                    "$baseUrl&fmt=json3"
                }
                val capRes = runCatching { fetchUrl(json3Url, userAgent = DESKTOP_UA, maxBytes = 1_500_000) }.getOrNull()
                val parsed = if (capRes != null && capRes.body.trimStart().startsWith("{")) {
                    parseJson3Captions(JSONObject(capRes.body))
                } else {
                    val xmlRes = runCatching { fetchUrl(baseUrl, userAgent = DESKTOP_UA, maxBytes = 1_500_000) }.getOrNull()
                    if (xmlRes != null && xmlRes.body.isNotBlank()) parseXmlCaptions(xmlRes.body) else null
                }

                if (parsed != null && parsed.first.length() > 0) {
                    return JSONObject().apply {
                        put("ok", true)
                        put("segments", parsed.first)
                        put("words", parsed.second)
                        put("lang", langCode)
                        put("isAsr", isAsr)
                        if (audioStreamUrl.isNotBlank()) put("audioStreamUrl", audioStreamUrl)
                    }
                }
            }
        }

        return JSONObject().apply {
            put("ok", false)
            put("error", "no_captions")
            if (audioStreamUrl.isNotBlank()) put("audioStreamUrl", audioStreamUrl)
        }
    }

    private fun extractJsonObjectAfter(source: String, marker: String): JSONObject? {
        val idx = source.indexOf(marker)
        if (idx < 0) return null
        val start = source.indexOf('{', idx + marker.length)
        if (start < 0) return null
        var depth = 0
        var inString = false
        var escape = false
        for (i in start until minOf(source.length, start + 600_000)) {
            val ch = source[i]
            if (inString) {
                if (escape) escape = false
                else if (ch == '\\') escape = true
                else if (ch == '"') inString = false
                continue
            }
            when (ch) {
                '"' -> inString = true
                '{' -> depth++
                '}' -> {
                    depth--
                    if (depth == 0) {
                        return runCatching { JSONObject(source.substring(start, i + 1)) }.getOrNull()
                    }
                }
            }
        }
        return null
    }

    private fun decodeXmlEntities(s: String): String {
        return s
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&apos;", "'")
            .replace("&nbsp;", " ")
            .replace(Regex("&#(\\d+);")) { m ->
                val cp = m.groupValues[1].toIntOrNull()
                if (cp != null && cp > 0) cp.toChar().toString() else ""
            }
    }

    private fun parseJson3Captions(root: JSONObject): Pair<JSONArray, JSONArray> {
        val events = root.optJSONArray("events") ?: return Pair(JSONArray(), JSONArray())
        val segsOut = JSONArray()
        val wordsOut = JSONArray()

        for (i in 0 until events.length()) {
            val ev = events.optJSONObject(i) ?: continue
            val tStartMs = ev.optLong("tStartMs", -1L)
            if (tStartMs < 0L) continue
            val segs = ev.optJSONArray("segs") ?: continue
            val evDurMs = ev.optLong("dDurationMs", 0L).coerceAtLeast(350L)

            val parts = mutableListOf<Pair<String, Double>>()
            val textBuf = StringBuilder()
            for (j in 0 until segs.length()) {
                val seg = segs.optJSONObject(j) ?: continue
                val rawUtf8 = seg.optString("utf8", "").replace('\n', ' ')
                textBuf.append(rawUtf8)
                val cleanToken = rawUtf8.trim()
                if (cleanToken.isNotEmpty()) {
                    val offMs = seg.optLong("tOffsetMs", 0L).coerceAtLeast(0L)
                    parts.add(Pair(cleanToken, (tStartMs + offMs).toDouble() / 1000.0))
                }
            }
            val lineText = textBuf.toString().replace(Regex("\\s+"), " ").trim()
            if (lineText.isEmpty()) continue

            val startSec = tStartMs.toDouble() / 1000.0
            val endSec = (tStartMs + evDurMs).toDouble() / 1000.0
            val inlineWords = JSONArray()
            for (k in parts.indices) {
                val wStart = parts[k].second
                val wEnd = if (k + 1 < parts.size) {
                    maxOf(wStart + 0.04, parts[k + 1].second - 0.01)
                } else {
                    maxOf(wStart + 0.08, endSec)
                }
                val wObj = JSONObject().apply {
                    put("word", parts[k].first)
                    put("start", wStart)
                    put("end", wEnd)
                }
                inlineWords.put(wObj)
                wordsOut.put(wObj)
            }
            segsOut.put(JSONObject().apply {
                put("start", startSec)
                put("end", maxOf(startSec + 0.1, endSec))
                put("text", lineText)
                if (inlineWords.length() > 0) put("words", inlineWords)
            })
        }
        return Pair(segsOut, wordsOut)
    }

    private fun parseXmlCaptions(xml: String): Pair<JSONArray, JSONArray> {
        val segsOut = JSONArray()
        val pattern = Regex("""<(?:text|p)\b([^>]*)>(.*?)</(?:text|p)>""", setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
        for (m in pattern.findAll(xml)) {
            val attrs = m.groupValues[1]
            val body = decodeXmlEntities(m.groupValues[2].replace(Regex("<[^>]+>"), " "))
                .replace(Regex("\\s+"), " ")
                .trim()
            if (body.isEmpty()) continue
            val startSec = Regex("""\bstart=["']([0-9.]+)["']""").find(attrs)?.groupValues?.getOrNull(1)?.toDoubleOrNull()
                ?: Regex("""\bt=["']([0-9.]+)["']""").find(attrs)?.groupValues?.getOrNull(1)?.toDoubleOrNull()?.div(1000.0)
                ?: continue
            val durSec = Regex("""\bdur=["']([0-9.]+)["']""").find(attrs)?.groupValues?.getOrNull(1)?.toDoubleOrNull()
                ?: Regex("""\bd=["']([0-9.]+)["']""").find(attrs)?.groupValues?.getOrNull(1)?.toDoubleOrNull()?.div(1000.0)
                ?: 2.0
            segsOut.put(JSONObject().apply {
                put("start", startSec)
                put("end", startSec + maxOf(0.1, durSec))
                put("text", body)
            })
        }
        return Pair(segsOut, JSONArray())
    }
}
