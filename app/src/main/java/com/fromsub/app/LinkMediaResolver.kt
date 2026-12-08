package com.fromsub.app

import android.content.Context
import android.net.Uri
import android.webkit.CookieManager
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.InputStreamReader
import java.math.BigInteger
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

object LinkMediaResolver {

    private const val BROWSER_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36"
    private const val DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    private const val YT_VR_UA =
        "com.google.android.apps.youtube.vr.oculus/1.56.21 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip"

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
        val magMatch = Regex("""magnet:\?[^\s<>"']+""", RegexOption.IGNORE_CASE).find(trimmed)
        if (magMatch != null) {
            return magMatch.value.trimEnd('.', ',', ';', ')', ']')
        }
        val absMatch = Regex("""https?://[^\s<>"'\])]+""", RegexOption.IGNORE_CASE).find(trimmed)
        if (absMatch != null) {
            return absMatch.value.trimEnd('.', ',', ';', ')', ']')
        }
        val bareMatch = Regex(
            """(?:(?:www\.|m\.|vm\.|vt\.)?(?:youtube\.com|youtu\.be|vimeo\.com|player\.vimeo\.com|tiktok\.com|instagram\.com|instagr\.am|x\.com|twitter\.com|dailymotion\.com|dai\.ly|streamable\.com|coub\.com|reddit\.com|redd\.it|vk\.com|vkvideo\.ru|rutube\.ru|torrentio\.strem\.fun)/[^\s<>"']+)""",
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

    fun extractInstagramShortcode(rawUrl: String): String? {
        val url = extractFirstUrl(rawUrl)
        if (url.isEmpty()) return null
        val uri = runCatching { Uri.parse(url) }.getOrNull() ?: return null
        val host = uri.host?.lowercase()?.removePrefix("www.")?.removePrefix("m.") ?: return null
        if (!host.endsWith("instagram.com") && host != "instagr.am") return null

        val segs = uri.pathSegments ?: emptyList()
        if (segs.size >= 2 && segs[0] == "accounts" && segs[1] == "login") {
            val nextRaw = uri.getQueryParameter("next")
            if (!nextRaw.isNullOrBlank()) {
                val decoded = Uri.decode(nextRaw).trim()
                val nextUrl = if (decoded.startsWith("http", ignoreCase = true)) {
                    decoded
                } else {
                    "https://www.instagram.com/" + decoded.trimStart('/')
                }
                return extractInstagramShortcode(nextUrl)
            }
            return null
        }

        val types = setOf("reel", "reels", "p", "tv")
        if (segs.size >= 2 && segs[0].lowercase() in types) {
            return segs[1].takeIf { it.matches(Regex("""[A-Za-z0-9_-]{5,32}""")) }
        }
        if (segs.size >= 3 && segs[1].lowercase() in types) {
            return segs[2].takeIf { it.matches(Regex("""[A-Za-z0-9_-]{5,32}""")) }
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

    private fun detectMimeFromMagicBytes(bytes: ByteArray, len: Int): String {
        if (len < 4) return ""
        if (bytes[0] == 0x1A.toByte() && bytes[1] == 0x45.toByte() &&
            bytes[2] == 0xDF.toByte() && bytes[3] == 0xA3.toByte()
        ) {
            return "video/x-matroska"
        }
        if (len >= 8 && bytes[4] == 'f'.code.toByte() && bytes[5] == 't'.code.toByte() &&
            bytes[6] == 'y'.code.toByte() && bytes[7] == 'p'.code.toByte()
        ) {
            return "video/mp4"
        }
        if (len >= 12 && bytes[0] == 'R'.code.toByte() && bytes[1] == 'I'.code.toByte() &&
            bytes[2] == 'F'.code.toByte() && bytes[3] == 'F'.code.toByte() &&
            bytes[8] == 'A'.code.toByte() && bytes[9] == 'V'.code.toByte() &&
            bytes[10] == 'I'.code.toByte() && bytes[11] == ' '.code.toByte()
        ) {
            return "video/x-msvideo"
        }
        if (bytes[0] == 'O'.code.toByte() && bytes[1] == 'g'.code.toByte() &&
            bytes[2] == 'g'.code.toByte() && bytes[3] == 'S'.code.toByte()
        ) {
            return "audio/ogg"
        }
        if (bytes[0] == 'f'.code.toByte() && bytes[1] == 'L'.code.toByte() &&
            bytes[2] == 'a'.code.toByte() && bytes[3] == 'C'.code.toByte()
        ) {
            return "audio/flac"
        }
        if (bytes[0] == 'I'.code.toByte() && bytes[1] == 'D'.code.toByte() && bytes[2] == '3'.code.toByte()) {
            return "audio/mpeg"
        }
        if (bytes[0] == '#'.code.toByte() && bytes[1] == 'E'.code.toByte() &&
            bytes[2] == 'X'.code.toByte() && bytes[3] == 'T'.code.toByte()
        ) {
            val headText = String(bytes, 0, minOf(len, 128), StandardCharsets.UTF_8)
            if (headText.startsWith("#EXTM3U")) return "application/x-mpegURL"
        }
        if (bytes[0] == 0x47.toByte() && len >= 377 && bytes[188] == 0x47.toByte() && bytes[376] == 0x47.toByte()) {
            return "video/mp2t"
        }
        return ""
    }

    private fun extractFileNameFromDisposition(disposition: String?): String {
        val d = disposition ?: return ""
        val utf8Match = Regex("""filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)""").find(d)?.groupValues?.getOrNull(1)
        if (!utf8Match.isNullOrBlank()) {
            return Uri.decode(utf8Match.trim().trim('"', '\''))
        }
        val plainMatch = Regex("""filename\s*=\s*"?([^";\r\n]+)"?""", RegexOption.IGNORE_CASE).find(d)?.groupValues?.getOrNull(1)
        return plainMatch?.trim()?.trim('"', '\'') ?: ""
    }

    private fun looksLikeStreamOrLocalUrl(url: String): Boolean {
        val lower = url.lowercase()
        val host = runCatching { Uri.parse(url).host?.lowercase() ?: "" }.getOrDefault("")
        if (host == "127.0.0.1" || host == "localhost" || host.startsWith("192.168.") ||
            host.startsWith("10.") || host.startsWith("172.") || host.endsWith(".local")
        ) {
            return true
        }
        return lower.contains("/stream") || lower.contains("/play") ||
            lower.contains("torrserver") || lower.contains("real-debrid") ||
            lower.contains("alldebrid") || lower.contains("torbox") ||
            lower.contains("premiumize") || lower.contains("torrentio.strem.fun/resolve/")
    }

    private data class HttpFetchResult(
        val finalUrl: String,
        val statusCode: Int,
        val contentType: String,
        val cookies: String,
        val body: String,
        val dispositionName: String = "",
        val magicMime: String = "",
        val acceptRanges: String = "",
        val contentLength: Long = -1L
    )

    private fun fetchUrl(
        urlStr: String,
        userAgent: String = DESKTOP_UA,
        referer: String? = null,
        maxBytes: Int = 750_000,
        readBodyIfHtmlOrJson: Boolean = true,
        extraHeaders: Map<String, String> = emptyMap()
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
                extraHeaders.forEach { (k, v) -> setRequestProperty(k, v) }
                if (cookieMap.isNotEmpty() && !extraHeaders.keys.any { it.equals("Cookie", true) }) {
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
                val ctBase = ct.lowercase().substringBefore(';').trim()
                val dispositionName = extractFileNameFromDisposition(conn.getHeaderField("Content-Disposition"))
                val acceptRanges = conn.getHeaderField("Accept-Ranges") ?: ""
                val contentLength = conn.contentLengthLong
                val cookieStr = cookieMap.entries.joinToString("; ") { "${it.key}=${it.value}" }

                if (!readBodyIfHtmlOrJson || isDirectMediaContentType(ct)) {
                    return HttpFetchResult(currentUrl, code, ct, cookieStr, "", dispositionName, "", acceptRanges, contentLength)
                }

                val isBinaryLikely = ctBase == "application/octet-stream" ||
                    ctBase.isEmpty() ||
                    guessMimeFromUrl(dispositionName).isNotEmpty() ||
                    (contentLength > 8L * 1024L * 1024L && !ctBase.contains("json") && !ctBase.contains("html"))
                val byteLimit = if (isBinaryLikely) 16_384 else maxBytes

                val stream = if (code >= 400) conn.errorStream else conn.inputStream
                val baos = ByteArrayOutputStream()
                if (stream != null) {
                    stream.use { s ->
                        val buf = ByteArray(4096)
                        var total = 0
                        while (total < byteLimit) {
                            val n = s.read(buf, 0, minOf(buf.size, byteLimit - total))
                            if (n <= 0) break
                            baos.write(buf, 0, n)
                            total += n
                        }
                    }
                }
                val rawBytes = baos.toByteArray()
                val magicMime = detectMimeFromMagicBytes(rawBytes, rawBytes.size)
                val bodyText = if (magicMime.isEmpty() || magicMime == "application/x-mpegURL") {
                    String(rawBytes, StandardCharsets.UTF_8)
                } else {
                    ""
                }
                return HttpFetchResult(currentUrl, code, ct, cookieStr, bodyText, dispositionName, magicMime, acceptRanges, contentLength)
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

    private fun postForm(
        urlStr: String,
        formParams: Map<String, String>,
        extraHeaders: Map<String, String> = emptyMap(),
        userAgent: String = DESKTOP_UA
    ): HttpFetchResult {
        val encodedBody = formParams.entries.joinToString("&") { (k, v) ->
            URLEncoder.encode(k, "UTF-8") + "=" + URLEncoder.encode(v, "UTF-8")
        }
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            connectTimeout = 10_000
            readTimeout = 12_000
            requestMethod = "POST"
            doOutput = true
            setRequestProperty("Content-Type", "application/x-www-form-urlencoded; charset=utf-8")
            setRequestProperty("User-Agent", userAgent)
            setRequestProperty("Accept", "*/*")
            extraHeaders.forEach { (k, v) -> setRequestProperty(k, v) }
        }
        return try {
            conn.outputStream.use { os ->
                os.write(encodedBody.toByteArray(Charsets.UTF_8))
            }
            val code = conn.responseCode
            val stream = if (code >= 400) conn.errorStream else conn.inputStream
            val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
            HttpFetchResult(urlStr, code, conn.contentType ?: "", "", text)
        } finally {
            conn.disconnect()
        }
    }

    fun resolveMediaUrl(rawInput: String, context: Context? = null): JSONObject {
        val url = extractFirstUrl(rawInput)
        if (url.isEmpty()) {
            return JSONObject().put("ok", false).put("error", "invalid_url")
        }

        // 0. Magnet / .torrent link (delegates to local TorrServer if running on 127.0.0.1:8090)
        if (url.startsWith("magnet:", ignoreCase = true) ||
            url.substringBefore('?').endsWith(".torrent", ignoreCase = true)
        ) {
            return resolveMagnetLink(url)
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

        // 3.5 Popular social platforms with dedicated clean APIs
        val origHost = runCatching { Uri.parse(url).host?.lowercase()?.removePrefix("www.")?.removePrefix("m.") ?: "" }.getOrDefault("")
        if (origHost == "tiktok.com" || origHost.endsWith(".tiktok.com")) {
            return resolveTikTok(url, url, "", "")
        }
        if (origHost == "x.com" || origHost == "twitter.com") {
            resolveTwitterX(url)?.let { return it }
        }
        if (origHost.endsWith("dailymotion.com") || origHost == "dai.ly") {
            resolveDailymotion(url)?.let { return it }
        }
        if (origHost.endsWith("streamable.com")) {
            resolveStreamable(url)?.let { return it }
        }
        if (origHost.endsWith("coub.com")) {
            resolveCoub(url)?.let { return it }
        }
        if (origHost.endsWith("reddit.com") || origHost == "redd.it" || origHost == "v.redd.it") {
            resolveReddit(url)?.let { return it }
        }
        if (origHost.endsWith("rutube.ru")) {
            resolveRutube(url)?.let { return it }
        }

        // 4. Probe HTTP target (follows redirects for shorteners, Instagram /share/, TorrServer, Debrid, Torrentio JSON)
        val probe = runCatching { fetchUrl(url, userAgent = DESKTOP_UA) }.getOrNull()
        val finalUrl = probe?.finalUrl ?: url
        val ctBase = probe?.contentType?.lowercase()?.substringBefore(';')?.trim() ?: ""

        if (finalUrl.startsWith("magnet:", ignoreCase = true) ||
            finalUrl.substringBefore('?').endsWith(".torrent", ignoreCase = true) ||
            ctBase == "application/x-bittorrent" ||
            probe?.dispositionName?.endsWith(".torrent", ignoreCase = true) == true
        ) {
            return resolveMagnetLink(finalUrl)
        }
        extractYouTubeVideoId(finalUrl)?.let { ytId ->
            return buildYouTubeResult(ytId, finalUrl)
        }
        extractVimeoVideoId(finalUrl)?.let { vimeoId ->
            return resolveVimeo(vimeoId, finalUrl)
        }

        // Check content-type, magic container bytes, Content-Disposition, or HTTP range stream from TorrServer/Debrid/LAN
        val dispMime = probe?.dispositionName?.let { guessMimeFromUrl(it) } ?: ""
        val finalMime = when {
            probe != null && isDirectMediaContentType(probe.contentType) -> ctBase
            probe != null && probe.magicMime.isNotEmpty() -> probe.magicMime
            dispMime.isNotEmpty() -> dispMime
            guessMimeFromUrl(finalUrl).isNotEmpty() -> guessMimeFromUrl(finalUrl)
            probe != null && (ctBase == "application/octet-stream" ||
                (looksLikeStreamOrLocalUrl(finalUrl) && !ctBase.contains("html") && !ctBase.contains("json"))) -> "video/mp4"
            else -> ""
        }
        if (finalMime.isNotEmpty()) {
            val fileName = probe?.dispositionName?.takeIf { it.isNotBlank() }
                ?: runCatching { Uri.parse(finalUrl).lastPathSegment?.substringBefore('?') }.getOrNull()
                    ?.takeIf { it.isNotBlank() }
                ?: "Stream"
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

        val host = runCatching { Uri.parse(finalUrl).host?.lowercase()?.removePrefix("www.")?.removePrefix("m.") ?: "" }.getOrDefault("")
        val html = probe?.body ?: ""

        // Torrentio Stremio JSON (/stream/movie/tt....json)
        if ((host.contains("torrentio") || ctBase.contains("json")) &&
            html.trimStart().startsWith("{") && html.contains("\"streams\"")
        ) {
            resolveTorrentioJson(url, html)?.let { return it }
        }

        if (host == "tiktok.com" || host.endsWith(".tiktok.com")) {
            return resolveTikTok(url, finalUrl, html, probe?.cookies ?: "")
        }
        if (origHost.endsWith("instagram.com") || origHost == "instagr.am" || host.endsWith("instagram.com") || host == "instagr.am") {
            return resolveInstagram(url, finalUrl, html, probe?.cookies ?: "", probe?.statusCode ?: 0, context)
        }
        if (host == "x.com" || host == "twitter.com") {
            resolveTwitterX(finalUrl)?.let { return it }
        }
        if (host.endsWith("dailymotion.com") || host == "dai.ly") {
            resolveDailymotion(finalUrl)?.let { return it }
        }
        if (host.endsWith("streamable.com")) {
            resolveStreamable(finalUrl)?.let { return it }
        }
        if (host.endsWith("coub.com")) {
            resolveCoub(finalUrl)?.let { return it }
        }
        if (host.endsWith("reddit.com") || host == "redd.it" || host == "v.redd.it") {
            resolveReddit(finalUrl)?.let { return it }
        }
        if (host.endsWith("rutube.ru")) {
            resolveRutube(finalUrl)?.let { return it }
        }

        // 5. Generic direct video extractor (+ optional native Chromium WebView sniff fallback)
        return resolveGenericPage(url, finalUrl, html, context)
    }

    private fun fetchYouTubePlayerJson(videoId: String): JSONObject? {
        var playerJson: JSONObject? = null
        runCatching {
            val req = JSONObject().apply {
                put("videoId", videoId)
                put(
                    "context",
                    JSONObject().put(
                        "client",
                        JSONObject()
                            .put("clientName", "ANDROID_VR")
                            .put("clientVersion", "1.56.21")
                            .put("deviceMake", "Oculus")
                            .put("deviceModel", "Quest 3")
                            .put("osName", "Android")
                            .put("osVersion", "12L")
                            .put("androidSdkVersion", 32)
                            .put("hl", "en")
                            .put("gl", "US")
                    )
                )
            }
            val res = postJson(
                "https://www.youtube.com/youtubei/v1/player?prettyPrint=false",
                req,
                userAgent = YT_VR_UA
            )
            if (res.statusCode in 200..299 && res.body.startsWith("{")) {
                playerJson = JSONObject(res.body)
            }
        }
        val hasCaptions = playerJson?.optJSONObject("captions")
            ?.optJSONObject("playerCaptionsTracklistRenderer")
            ?.optJSONArray("captionTracks")
            ?.let { it.length() > 0 } == true
        val hasStreaming = playerJson?.optJSONObject("streamingData") != null
        if (!hasCaptions || !hasStreaming) {
            runCatching {
                val watchRes = fetchUrl("https://www.youtube.com/watch?v=$videoId&hl=en", userAgent = DESKTOP_UA, maxBytes = 1_200_000)
                val extracted = extractJsonObjectAfter(watchRes.body, "ytInitialPlayerResponse = ")
                if (extracted != null) {
                    if (playerJson == null || !hasStreaming) {
                        playerJson = extracted
                    } else if (!hasCaptions && extracted.optJSONObject("captions") != null) {
                        playerJson?.put("captions", extracted.optJSONObject("captions"))
                    }
                }
            }
        }
        return playerJson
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
        return JSONObject().put("ok", false).put("error", "no_direct_video")
    }

    private fun unescapeJsonString(raw: String): String {
        return raw
            .replace("""\\/""", "/")
            .replace("""\/""", "/")
            .replace("""\\u0026""", "&")
            .replace("""\u0026""", "&")
            .replace("""\\u002F""", "/")
            .replace("""\u002F""", "/")
            .replace("""\\u003D""", "=")
            .replace("""\u003D""", "=")
            .replace("&amp;", "&")
            .trim()
    }

    private fun resolveTikTok(originalUrl: String, finalUrl: String, initialHtml: String, initialCookies: String): JSONObject {
        // Tier 1: Clean watermark-free MP4 via TikWM API (hdplay -> play, never wmplay)
        runCatching {
            val apiUrl = "https://www.tikwm.com/api/?hd=1&url=" + URLEncoder.encode(originalUrl, "UTF-8")
            val apiRes = fetchUrl(apiUrl, userAgent = BROWSER_UA, maxBytes = 300_000)
            if (apiRes.statusCode in 200..299 && apiRes.body.trimStart().startsWith("{")) {
                val root = JSONObject(apiRes.body)
                if (root.optInt("code", -1) == 0) {
                    val data = root.optJSONObject("data")
                    val rawPlay = data?.optString("hdplay", "")?.trim()
                        ?.takeIf { it.isNotEmpty() }
                        ?: data?.optString("play", "")?.trim()
                        ?: ""
                    if (rawPlay.isNotBlank()) {
                        val cleanUrl = if (rawPlay.startsWith("/")) "https://www.tikwm.com$rawPlay" else rawPlay
                        val ttTitle = data?.optString("title", "")?.trim()?.takeIf { it.isNotEmpty() } ?: "TikTok Video"
                        return JSONObject().apply {
                            put("ok", true)
                            put("kind", "direct")
                            put("originalUrl", originalUrl)
                            put("resolvedUrl", cleanUrl)
                            put("mime", "video/mp4")
                            put("title", ttTitle.take(120))
                            put("width", 720)
                            put("height", 1280)
                            put("isPortrait", true)
                            put("headers", JSONObject().put("User-Agent", BROWSER_UA))
                        }
                    }
                }
            }
        }

        // Tier 2: Fallback to non-watermarked playAddr JSON inside TikTok HTML
        var probedCookies = initialCookies
        val html = if (initialHtml.isNotEmpty()) initialHtml else {
            val res = runCatching { fetchUrl(finalUrl, userAgent = DESKTOP_UA, maxBytes = 850_000) }.getOrNull()
            if (res != null && probedCookies.isBlank()) probedCookies = res.cookies
            res?.body ?: ""
        }
        var title = extractMetaContent(html, "og:title") ?: "TikTok Video"
        val candidates = listOf(
            Regex(""""playAddr"\s*:\s*"([^"]+)""""),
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
                if (probedCookies.isNotBlank()) put("Cookie", probedCookies)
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

        return JSONObject().put("ok", false).put("error", "no_direct_video")
    }

    private fun extractInstagramVideoFromText(text: String): String? {
        if (text.isEmpty()) return null
        val candidates = listOfNotNull(
            extractMetaContent(text, "og:video:secure_url"),
            extractMetaContent(text, "og:video:url"),
            extractMetaContent(text, "og:video"),
            Regex("""\\"video_url\\":\\"([^\\"]+)\\"""").find(text)?.groupValues?.getOrNull(1),
            Regex(""""video_url"\s*:\s*"([^"]+)"""").find(text)?.groupValues?.getOrNull(1),
            Regex(""""video_versions"\s*:\s*\[\s*\{[^\}]*?"url"\s*:\s*"([^"]+)"""").find(text)?.groupValues?.getOrNull(1),
            Regex("""<video\b[^>]*\bsrc=["']([^"']+)["']""", RegexOption.IGNORE_CASE).find(text)?.groupValues?.getOrNull(1)
        )
        for (raw in candidates) {
            val clean = unescapeJsonString(raw)
            if (clean.startsWith("http", ignoreCase = true) &&
                !clean.contains(".html", ignoreCase = true) &&
                !clean.contains("instagram.com/accounts", ignoreCase = true)
            ) {
                return clean
            }
        }
        return null
    }

    private fun buildInstagramDirectResult(
        originalUrl: String,
        directUrl: String,
        title: String,
        width: Int = 720,
        height: Int = 1280
    ): JSONObject {
        val cleanW = if (width > 0) width else 720
        val cleanH = if (height > 0) height else 1280
        return JSONObject().apply {
            put("ok", true)
            put("kind", "direct")
            put("originalUrl", originalUrl)
            put("resolvedUrl", directUrl)
            put("mime", "video/mp4")
            put("title", title.take(120))
            put("width", cleanW)
            put("height", cleanH)
            put("isPortrait", cleanH >= cleanW)
            put(
                "headers",
                JSONObject()
                    .put("Referer", "https://www.instagram.com/")
                    .put("User-Agent", DESKTOP_UA)
            )
        }
    }

    private fun instagramShortcodeToMediaId(shortcode: String): String? {
        val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
        var id = BigInteger.ZERO
        val base = BigInteger.valueOf(64L)
        for (ch in shortcode) {
            val idx = alphabet.indexOf(ch)
            if (idx < 0) return null
            id = id.multiply(base).add(BigInteger.valueOf(idx.toLong()))
        }
        return if (id > BigInteger.ZERO) id.toString() else null
    }

    private fun resolveInstagram(
        originalUrl: String,
        finalUrl: String,
        initialHtml: String,
        initialCookies: String,
        initialStatus: Int,
        context: Context?
    ): JSONObject {
        var title = extractMetaContent(initialHtml, "og:title")
            ?.takeIf { it.isNotBlank() && !it.equals("Instagram", ignoreCase = true) }
            ?: "Instagram Video"

        // Tier 1: Direct video URL already present in initial HTML
        extractInstagramVideoFromText(initialHtml)?.let { direct ->
            return buildInstagramDirectResult(originalUrl, direct, title)
        }

        val shortcode = extractInstagramShortcode(finalUrl) ?: extractInstagramShortcode(originalUrl)
        var loginRequired = finalUrl.contains("/accounts/login", ignoreCase = true) ||
            initialStatus == 401 || initialStatus == 429

        val savedIgCookies = runCatching {
            if (context != null) CookieManager.getInstance().getCookie("https://www.instagram.com") ?: "" else ""
        }.getOrDefault("")
        var cookies = savedIgCookies.ifBlank { initialCookies }
        var lsdToken = "AVqbxe3J_YA"

        // Tier 2: Instagram mobile media info API using shortcode -> mediaId + CookieManager cookies
        if (!shortcode.isNullOrBlank()) {
            instagramShortcodeToMediaId(shortcode)?.let { mediaId ->
                val infoRes = runCatching {
                    val hdrs = LinkedHashMap<String, String>().apply {
                        put("X-IG-App-ID", "936619743392459")
                        put("Referer", "https://www.instagram.com/reel/$shortcode/")
                        if (cookies.isNotBlank()) put("Cookie", cookies)
                    }
                    fetchUrl(
                        "https://i.instagram.com/api/v1/media/$mediaId/info/",
                        userAgent = BROWSER_UA,
                        maxBytes = 400_000,
                        extraHeaders = hdrs
                    )
                }.getOrNull()
                if (infoRes != null && infoRes.statusCode in 200..299 && infoRes.body.trimStart().startsWith("{")) {
                    val rootObj = runCatching { JSONObject(infoRes.body) }.getOrNull()
                    val item = rootObj?.optJSONArray("items")?.optJSONObject(0)
                    val cap = item?.optJSONObject("caption")?.optString("text", "")?.trim()
                    if (!cap.isNullOrBlank()) title = cap
                    var vUrl = item?.optJSONArray("video_versions")?.optJSONObject(0)?.optString("url", "")?.trim() ?: ""
                    var w = item?.optInt("original_width", 720) ?: 720
                    var h = item?.optInt("original_height", 1280) ?: 1280
                    if (vUrl.isBlank()) {
                        val carousel = item?.optJSONArray("carousel_media")
                        if (carousel != null) {
                            for (i in 0 until carousel.length()) {
                                val ci = carousel.optJSONObject(i) ?: continue
                                val cand = ci.optJSONArray("video_versions")?.optJSONObject(0)?.optString("url", "")?.trim() ?: ""
                                if (cand.startsWith("http")) {
                                    vUrl = cand
                                    w = ci.optInt("original_width", w)
                                    h = ci.optInt("original_height", h)
                                    break
                                }
                            }
                        }
                    }
                    if (vUrl.startsWith("http")) {
                        return buildInstagramDirectResult(originalUrl, unescapeJsonString(vUrl), title, w, h)
                    }
                } else if (infoRes != null && (infoRes.statusCode == 401 || infoRes.statusCode == 403)) {
                    loginRequired = true
                }
            }

            // Tier 3: Captioned embed JSON
            runCatching {
                val embUrl = "https://www.instagram.com/p/$shortcode/embed/captioned/"
                val embHeaders = if (cookies.isNotBlank()) mapOf("Cookie" to cookies) else emptyMap()
                val embRes = fetchUrl(embUrl, userAgent = DESKTOP_UA, maxBytes = 900_000, extraHeaders = embHeaders)
                if (embRes.cookies.isNotBlank() && savedIgCookies.isBlank()) cookies = embRes.cookies
                Regex(""""LSD"\s*,\s*\[\]\s*,\s*\{"token"\s*:\s*"([^"]+)"""")
                    .find(embRes.body)?.groupValues?.getOrNull(1)?.takeIf { it.isNotBlank() }
                    ?.let { lsdToken = it }

                extractMetaContent(embRes.body, "og:title")
                    ?.takeIf { it.isNotBlank() && !it.equals("Instagram", ignoreCase = true) }
                    ?.let { title = it }

                extractInstagramVideoFromText(embRes.body)?.let { direct ->
                    return buildInstagramDirectResult(originalUrl, direct, title)
                }
            }

            // Tier 4: Public/authenticated GraphQL post query (PolarisPostActionLoadPostQueryQuery)
            var csrf = Regex("""(?:^|;\s*)csrftoken=([^;]+)""").find(cookies)?.groupValues?.getOrNull(1) ?: ""
            if (csrf.isBlank()) {
                runCatching {
                    val initRes = fetchUrl("https://www.instagram.com/accounts/login/", userAgent = DESKTOP_UA, maxBytes = 32_000)
                    if (initRes.cookies.isNotBlank()) {
                        cookies = if (cookies.isBlank()) initRes.cookies else "$cookies; ${initRes.cookies}"
                        csrf = Regex("""(?:^|;\s*)csrftoken=([^;]+)""").find(cookies)?.groupValues?.getOrNull(1) ?: ""
                    }
                }
            }
            for (docId in listOf("8845758582119845", "10015901848480474")) {
                val gqlRes = runCatching {
                    val gqlHeaders = LinkedHashMap<String, String>().apply {
                        put("X-IG-App-ID", "936619743392459")
                        put("X-FB-LSD", lsdToken)
                        put("X-FB-Friendly-Name", "PolarisPostActionLoadPostQueryQuery")
                        put("X-ASBD-ID", "129477")
                        put("Origin", "https://www.instagram.com")
                        put("Referer", "https://www.instagram.com/p/$shortcode/")
                        if (csrf.isNotBlank()) put("X-CSRFToken", csrf)
                        if (cookies.isNotBlank()) put("Cookie", cookies)
                    }
                    postForm(
                        "https://www.instagram.com/graphql/query",
                        mapOf(
                            "av" to "0",
                            "__d" to "www",
                            "__user" to "0",
                            "__a" to "1",
                            "lsd" to lsdToken,
                            "fb_api_caller_class" to "RelayModern",
                            "fb_api_req_friendly_name" to "PolarisPostActionLoadPostQueryQuery",
                            "variables" to JSONObject().put("shortcode", shortcode).toString(),
                            "doc_id" to docId
                        ),
                        extraHeaders = gqlHeaders,
                        userAgent = DESKTOP_UA
                    )
                }.getOrNull() ?: continue

                if (gqlRes.statusCode == 401 || gqlRes.statusCode == 429 ||
                    gqlRes.body.contains(""""require_login":true""", ignoreCase = true)
                ) {
                    loginRequired = true
                }

                if (gqlRes.statusCode in 200..299 && gqlRes.body.trimStart().startsWith("{")) {
                    val mediaObj = runCatching {
                        val data = JSONObject(gqlRes.body).optJSONObject("data")
                        data?.optJSONObject("xdt_shortcode_media") ?: data?.optJSONObject("shortcode_media")
                    }.getOrNull()
                    if (mediaObj != null) {
                        var vUrl = mediaObj.optString("video_url", "").trim()
                        var w = mediaObj.optJSONObject("dimensions")?.optInt("width", 720) ?: 720
                        var h = mediaObj.optJSONObject("dimensions")?.optInt("height", 1280) ?: 1280
                        if (vUrl.isBlank()) {
                            val sidecar = mediaObj.optJSONObject("edge_sidecar_to_children")?.optJSONArray("edges")
                            if (sidecar != null) {
                                for (i in 0 until sidecar.length()) {
                                    val node = sidecar.optJSONObject(i)?.optJSONObject("node") ?: continue
                                    val cand = node.optString("video_url", "").trim()
                                    if (cand.startsWith("http")) {
                                        vUrl = cand
                                        w = node.optJSONObject("dimensions")?.optInt("width", w) ?: w
                                        h = node.optJSONObject("dimensions")?.optInt("height", h) ?: h
                                        break
                                    }
                                }
                            }
                        }
                        val capText = mediaObj.optJSONObject("edge_media_to_caption")
                            ?.optJSONArray("edges")?.optJSONObject(0)
                            ?.optJSONObject("node")?.optString("text", "")?.trim()
                        if (!capText.isNullOrBlank()) title = capText
                        if (vUrl.startsWith("http")) {
                            return buildInstagramDirectResult(originalUrl, unescapeJsonString(vUrl), title, w, h)
                        }
                    }
                    extractInstagramVideoFromText(gqlRes.body)?.let { direct ->
                        return buildInstagramDirectResult(originalUrl, direct, title)
                    }
                }
            }
        }

        // Tier 5: Native Chromium WebView sniffer (uses saved session cookies + full JS execution)
        if (context != null) {
            val sniffTarget = if (!shortcode.isNullOrBlank()) "https://www.instagram.com/reel/$shortcode/" else originalUrl
            val sniff = runCatching { NativeMediaSniffer.sniffVideoUrl(context, sniffTarget, 9000L) }.getOrNull()
            if (sniff != null && !sniff.videoUrl.isNullOrBlank()) {
                val res = buildInstagramDirectResult(originalUrl, sniff.videoUrl, sniff.title?.takeIf { !it.equals("Instagram", true) } ?: title)
                res.optJSONObject("headers")?.apply {
                    put("User-Agent", sniff.userAgent)
                    if (sniff.cookies.isNotBlank()) put("Cookie", sniff.cookies)
                }
                return res
            }
            if (sniff != null && sniff.loginRequired) {
                loginRequired = true
            }
        }

        val hasSession = savedIgCookies.contains("sessionid=")
        return JSONObject()
            .put("ok", false)
            .put("error", if (loginRequired || !hasSession) "instagram_login_required" else "no_direct_video")
    }

    private fun resolveTwitterX(url: String): JSONObject? {
        val m = Regex("""(?:x\.com|twitter\.com)/([^/]+)/status/(\d+)""", RegexOption.IGNORE_CASE).find(url) ?: return null
        val user = m.groupValues[1]
        val statusId = m.groupValues[2]
        return runCatching {
            val res = fetchUrl("https://api.fxtwitter.com/$user/status/$statusId", userAgent = BROWSER_UA, maxBytes = 250_000)
            if (res.statusCode in 200..299 && res.body.trimStart().startsWith("{")) {
                val root = JSONObject(res.body)
                val tweet = root.optJSONObject("tweet") ?: return@runCatching null
                val title = tweet.optString("text", "").replace(Regex("\\s+"), " ").trim().ifBlank { "X Video" }
                val vid = tweet.optJSONObject("media")?.optJSONArray("videos")?.optJSONObject(0) ?: return@runCatching null
                val vidUrl = vid.optString("url", "").trim()
                if (vidUrl.startsWith("http")) {
                    val w = vid.optInt("width", 1280)
                    val h = vid.optInt("height", 720)
                    return@runCatching JSONObject().apply {
                        put("ok", true)
                        put("kind", "direct")
                        put("originalUrl", url)
                        put("resolvedUrl", vidUrl)
                        put("mime", guessMimeFromUrl(vidUrl).ifBlank { "video/mp4" })
                        put("title", title.take(120))
                        put("width", w)
                        put("height", h)
                        put("isPortrait", h > w)
                        put("headers", JSONObject().put("User-Agent", BROWSER_UA))
                    }
                }
            }
            null
        }.getOrNull()
    }

    private fun resolveDailymotion(url: String): JSONObject? {
        val m = Regex("""(?:dailymotion\.com/(?:video|embed/video)/|dai\.ly/)([A-Za-z0-9]+)""", RegexOption.IGNORE_CASE).find(url)
            ?: return null
        val dmId = m.groupValues[1]
        return runCatching {
            val res = fetchUrl("https://www.dailymotion.com/player/metadata/video/$dmId", userAgent = BROWSER_UA, maxBytes = 250_000)
            if (res.statusCode in 200..299 && res.body.trimStart().startsWith("{")) {
                val obj = JSONObject(res.body)
                val title = obj.optString("title", "").trim().ifBlank { "Dailymotion Video" }
                val qualities = obj.optJSONObject("qualities")
                val autoArr = qualities?.optJSONArray("auto")
                var chosenUrl = ""
                var chosenMime = "application/x-mpegURL"
                if (autoArr != null) {
                    for (i in 0 until autoArr.length()) {
                        val item = autoArr.optJSONObject(i) ?: continue
                        val u = item.optString("url", "").trim()
                        if (u.startsWith("http")) {
                            chosenUrl = u
                            chosenMime = item.optString("type", "application/x-mpegURL").ifBlank { "application/x-mpegURL" }
                            break
                        }
                    }
                }
                if (chosenUrl.isNotBlank()) {
                    return@runCatching JSONObject().apply {
                        put("ok", true)
                        put("kind", "direct")
                        put("originalUrl", url)
                        put("resolvedUrl", chosenUrl)
                        put("mime", chosenMime)
                        put("title", title.take(120))
                        put("width", 1280)
                        put("height", 720)
                        put("isPortrait", false)
                        put("headers", JSONObject().put("Referer", "https://www.dailymotion.com/"))
                    }
                }
            }
            null
        }.getOrNull()
    }

    private fun resolveStreamable(url: String): JSONObject? {
        val m = Regex("""streamable\.com/(?:e/)?([A-Za-z0-9]+)""", RegexOption.IGNORE_CASE).find(url) ?: return null
        val code = m.groupValues[1]
        return runCatching {
            val res = fetchUrl("https://api.streamable.com/videos/$code", userAgent = BROWSER_UA, maxBytes = 200_000)
            if (res.statusCode in 200..299 && res.body.trimStart().startsWith("{")) {
                val obj = JSONObject(res.body)
                val title = obj.optString("title", "").trim().ifBlank { "Streamable Video" }
                val files = obj.optJSONObject("files")
                val mp4Obj = files?.optJSONObject("mp4") ?: files?.optJSONObject("mp4-mobile")
                var vUrl = mp4Obj?.optString("url", "")?.trim() ?: ""
                vUrl = vUrl.replace(Regex("""^https?:https?:""", RegexOption.IGNORE_CASE), "https:")
                if (vUrl.startsWith("//")) vUrl = "https:$vUrl"
                if (vUrl.startsWith("http")) {
                    val w = mp4Obj?.optInt("width", 1280) ?: 1280
                    val h = mp4Obj?.optInt("height", 720) ?: 720
                    return@runCatching JSONObject().apply {
                        put("ok", true)
                        put("kind", "direct")
                        put("originalUrl", url)
                        put("resolvedUrl", vUrl)
                        put("mime", "video/mp4")
                        put("title", title.take(120))
                        put("width", w)
                        put("height", h)
                        put("isPortrait", h > w)
                    }
                }
            }
            null
        }.getOrNull()
    }

    private fun resolveCoub(url: String): JSONObject? {
        val m = Regex("""coub\.com/view/([A-Za-z0-9]+)""", RegexOption.IGNORE_CASE).find(url) ?: return null
        val code = m.groupValues[1]
        return runCatching {
            val res = fetchUrl("https://coub.com/api/v2/coubs/$code.json", userAgent = BROWSER_UA, maxBytes = 250_000)
            if (res.statusCode in 200..299 && res.body.trimStart().startsWith("{")) {
                val obj = JSONObject(res.body)
                val title = obj.optString("title", "").trim().ifBlank { "Coub Video" }
                val html5 = obj.optJSONObject("file_versions")?.optJSONObject("html5")
                val vidObj = html5?.optJSONObject("video")
                val audObj = html5?.optJSONObject("audio")
                val videoUrl = (vidObj?.optJSONObject("high")?.optString("url", "")
                    ?: vidObj?.optJSONObject("med")?.optString("url", "") ?: "").trim()
                val audioUrl = (audObj?.optJSONObject("high")?.optString("url", "")
                    ?: audObj?.optJSONObject("med")?.optString("url", "") ?: "").trim()
                if (videoUrl.startsWith("http")) {
                    return@runCatching JSONObject().apply {
                        put("ok", true)
                        put("kind", "direct")
                        put("originalUrl", url)
                        put("resolvedUrl", videoUrl)
                        if (audioUrl.startsWith("http")) put("audioUrl", audioUrl)
                        put("mime", "video/mp4")
                        put("title", title.take(120))
                        put("width", 1280)
                        put("height", 720)
                        put("isPortrait", false)
                    }
                }
            }
            null
        }.getOrNull()
    }

    private fun resolveReddit(url: String): JSONObject? {
        return runCatching {
            val targetUrl = if (url.contains("redd.it/", ignoreCase = true) && !url.contains("/comments/", ignoreCase = true)) {
                runCatching { fetchUrl(url, userAgent = DESKTOP_UA, maxBytes = 16_000).finalUrl }.getOrDefault(url)
            } else {
                url
            }
            val clean = targetUrl.substringBefore('?').trimEnd('/')
            if (!clean.contains("reddit.com/", ignoreCase = true)) return@runCatching null
            val jsonRes = fetchUrl(
                "$clean.json?raw_json=1",
                userAgent = "android:com.sublyter.app:v1.4 (by /u/sublyter)",
                maxBytes = 400_000
            )
            if (jsonRes.statusCode !in 200..299 || !jsonRes.body.trimStart().startsWith("[")) return@runCatching null
            val arr = JSONArray(jsonRes.body)
            val post = arr.optJSONObject(0)
                ?.optJSONObject("data")
                ?.optJSONArray("children")
                ?.optJSONObject(0)
                ?.optJSONObject("data") ?: return@runCatching null
            val title = post.optString("title", "").trim().ifBlank { "Reddit Video" }
            val cross = post.optJSONArray("crosspost_parent_list")?.optJSONObject(0)
            val rv = post.optJSONObject("secure_media")?.optJSONObject("reddit_video")
                ?: post.optJSONObject("media")?.optJSONObject("reddit_video")
                ?: cross?.optJSONObject("secure_media")?.optJSONObject("reddit_video")
                ?: return@runCatching null
            val streamUrl = rv.optString("hls_url", "").trim()
                .ifBlank { rv.optString("fallback_url", "").trim() }
            if (!streamUrl.startsWith("http")) return@runCatching null
            val w = rv.optInt("width", 1280)
            val h = rv.optInt("height", 720)
            JSONObject().apply {
                put("ok", true)
                put("kind", "direct")
                put("originalUrl", url)
                put("resolvedUrl", streamUrl)
                put("mime", guessMimeFromUrl(streamUrl).ifBlank { "application/x-mpegURL" })
                put("title", title.take(120))
                put("width", w)
                put("height", h)
                put("isPortrait", h > w)
            }
        }.getOrNull()
    }

    private fun resolveRutube(url: String): JSONObject? {
        val m = Regex("""rutube\.ru/(?:video|shorts|play/embed)/([0-9a-f]{20,40})""", RegexOption.IGNORE_CASE).find(url)
            ?: return null
        val vidId = m.groupValues[1]
        return runCatching {
            val res = fetchUrl("https://rutube.ru/api/play/options/$vidId/?format=json", userAgent = DESKTOP_UA, maxBytes = 300_000)
            if (res.statusCode !in 200..299 || !res.body.trimStart().startsWith("{")) return@runCatching null
            val obj = JSONObject(res.body)
            val title = obj.optString("title", "").trim().ifBlank { "Rutube Video" }
            val m3u8 = obj.optJSONObject("video_balancer")?.optString("m3u8", "")?.trim() ?: ""
            if (!m3u8.startsWith("http")) return@runCatching null
            JSONObject().apply {
                put("ok", true)
                put("kind", "direct")
                put("originalUrl", url)
                put("resolvedUrl", m3u8)
                put("mime", "application/x-mpegURL")
                put("title", title.take(120))
                put("isPortrait", url.contains("/shorts/", ignoreCase = true))
            }
        }.getOrNull()
    }

    private fun resolveMagnetLink(magnetUrl: String, fileIdxOverride: Int? = null, titleHint: String? = null): JSONObject {
        val torCandidates = listOf("http://127.0.0.1:8090", "http://localhost:8090", "http://127.0.0.1:8091")
        val baseTorrServer = torCandidates.firstOrNull { base ->
            runCatching {
                val conn = (URL("$base/echo").openConnection() as HttpURLConnection).apply {
                    connectTimeout = 1200
                    readTimeout = 1200
                    requestMethod = "GET"
                }
                try { conn.responseCode in 200..299 } finally { conn.disconnect() }
            }.getOrDefault(false)
        } ?: ""

        if (baseTorrServer.isEmpty()) {
            return JSONObject().put("ok", false).put("error", "torrent_engine_missing")
        }

        val addRes = runCatching {
            val body = JSONObject()
                .put("action", "add")
                .put("link", magnetUrl)
                .put("save_to_db", false)
            postJson("$baseTorrServer/torrents", body, userAgent = BROWSER_UA)
        }.getOrNull()

        var hash = Regex("""btih:([A-Fa-f0-9]{32,40}|[A-Za-z2-7]{32})""", RegexOption.IGNORE_CASE)
            .find(magnetUrl)?.groupValues?.getOrNull(1) ?: ""
        var fileIdx = fileIdxOverride ?: 1
        var fileTitle = titleHint?.takeIf { it.isNotBlank() } ?: ""

        if (addRes != null && addRes.statusCode in 200..299 && addRes.body.trimStart().startsWith("{")) {
            runCatching {
                val obj = JSONObject(addRes.body)
                val h = obj.optString("hash", "").trim()
                if (h.isNotEmpty()) hash = h
                val stats = obj.optJSONObject("data")?.optJSONObject("TorrServer")?.optJSONArray("Files")
                    ?: obj.optJSONArray("file_stats")
                if (stats != null && stats.length() > 0) {
                    var bestSize = -1L
                    for (i in 0 until stats.length()) {
                        val f = stats.optJSONObject(i) ?: continue
                        val p = f.optString("path", "")
                        val id = f.optInt("id", i + 1)
                        val len = f.optLong("length", 0L)
                        if (fileIdxOverride != null && id == fileIdxOverride) {
                            fileIdx = id
                            if (p.isNotBlank()) fileTitle = p.substringAfterLast('/')
                            break
                        }
                        if (guessMimeFromUrl(p).isNotEmpty() && len > bestSize) {
                            bestSize = len
                            fileIdx = id
                            fileTitle = p.substringAfterLast('/')
                        }
                    }
                }
                if (fileTitle.isBlank()) {
                    fileTitle = obj.optString("title", "").trim()
                }
            }
        }

        val linkParam = when {
            hash.isNotBlank() -> hash
            magnetUrl.startsWith("http", ignoreCase = true) -> URLEncoder.encode(magnetUrl, "UTF-8")
            else -> return JSONObject().put("ok", false).put("error", "torrent_engine_missing")
        }

        val streamUrl = "$baseTorrServer/stream/video?link=$linkParam&index=$fileIdx&play"
        val mime = guessMimeFromUrl(fileTitle).ifBlank { "video/x-matroska" }
        return JSONObject().apply {
            put("ok", true)
            put("kind", "direct")
            put("originalUrl", magnetUrl)
            put("resolvedUrl", streamUrl)
            put("mime", mime)
            put("title", fileTitle.ifBlank { "Torrent Stream" }.take(120))
            put("isPortrait", false)
        }
    }

    private fun resolveTorrentioJson(originalUrl: String, jsonBody: String): JSONObject? {
        return runCatching {
            val obj = JSONObject(jsonBody)
            val streams = obj.optJSONArray("streams") ?: return@runCatching null
            if (streams.length() == 0) return@runCatching null
            for (i in 0 until streams.length()) {
                val s = streams.optJSONObject(i) ?: continue
                val directUrl = s.optString("url", "").trim()
                val title = s.optString("title", s.optString("name", "Torrentio Stream")).lines().firstOrNull()?.trim() ?: "Torrentio Stream"
                if (directUrl.startsWith("http", ignoreCase = true)) {
                    val bName = s.optJSONObject("behaviorHints")?.optString("filename", "") ?: ""
                    return@runCatching JSONObject().apply {
                        put("ok", true)
                        put("kind", "direct")
                        put("originalUrl", originalUrl)
                        put("resolvedUrl", directUrl)
                        put("mime", guessMimeFromUrl(bName).ifBlank { guessMimeFromUrl(directUrl) }.ifBlank { "video/mp4" })
                        put("title", (bName.ifBlank { title }).take(120))
                        put("isPortrait", false)
                    }
                }
            }
            val first = streams.optJSONObject(0) ?: return@runCatching null
            val infoHash = first.optString("infoHash", "").trim()
            if (infoHash.isNotEmpty()) {
                val fileIdx = if (first.has("fileIdx")) first.optInt("fileIdx", 0) + 1 else null
                val title = first.optString("title", "Torrent Stream").lines().firstOrNull()?.trim() ?: "Torrent Stream"
                val sb = StringBuilder("magnet:?xt=urn:btih:").append(infoHash)
                val sources = first.optJSONArray("sources")
                if (sources != null) {
                    for (j in 0 until minOf(sources.length(), 8)) {
                        val src = sources.optString(j, "").trim()
                        if (src.startsWith("tracker:", ignoreCase = true)) {
                            sb.append("&tr=").append(URLEncoder.encode(src.removePrefix("tracker:"), "UTF-8"))
                        }
                    }
                }
                return@runCatching resolveMagnetLink(sb.toString(), fileIdx, title)
            }
            null
        }.getOrNull()
    }

    private fun resolveGenericPage(originalUrl: String, finalUrl: String, html: String, context: Context? = null): JSONObject {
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
            val lower = resolved.lowercase()
            if (lower.contains("youtube.com/embed") || lower.contains("/embed/") || lower.endsWith(".html")) continue
            val mime = guessMimeFromUrl(resolved).ifBlank { "video/mp4" }
            if (resolved.startsWith("http")) {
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
        }

        if (context != null) {
            val sniff = runCatching { NativeMediaSniffer.sniffVideoUrl(context, finalUrl, 8500L) }.getOrNull()
            if (sniff != null && !sniff.videoUrl.isNullOrBlank()) {
                val mime = guessMimeFromUrl(sniff.videoUrl).ifBlank { "video/mp4" }
                return JSONObject().apply {
                    put("ok", true)
                    put("kind", "direct")
                    put("originalUrl", originalUrl)
                    put("resolvedUrl", sniff.videoUrl)
                    put("mime", mime)
                    put("title", (sniff.title?.takeIf { it.isNotBlank() } ?: title).take(120))
                    put("headers", JSONObject().apply {
                        put("Referer", finalUrl)
                        put("User-Agent", sniff.userAgent)
                        if (sniff.cookies.isNotBlank()) put("Cookie", sniff.cookies)
                    })
                }
            }
        }

        return JSONObject().put("ok", false).put("error", "no_direct_video")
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

        val playerJson = fetchYouTubePlayerJson(cleanId)

        var audioStreamUrl = ""
        val formats = playerJson?.optJSONObject("streamingData")?.optJSONArray("adaptiveFormats")
        if (formats != null) {
            var bestAudioBitrate = -1
            for (i in 0 until formats.length()) {
                val f = formats.optJSONObject(i) ?: continue
                val mime = f.optString("mimeType", "").lowercase()
                val u = f.optString("url", "")
                if (mime.startsWith("audio/") && u.startsWith("http")) {
                    val isMp4Audio = mime.startsWith("audio/mp4")
                    val br = (if (isMp4Audio) 10_000_000 else 0) + f.optInt("bitrate", 0)
                    if (br > bestAudioBitrate) {
                        bestAudioBitrate = br
                        audioStreamUrl = u
                    }
                }
            }
        }

        val audioHeaders = JSONObject().put("User-Agent", YT_VR_UA)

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
                        if (audioStreamUrl.isNotBlank()) {
                            put("audioStreamUrl", audioStreamUrl)
                            put("audioHeaders", audioHeaders)
                        }
                    }
                }
            }
        }

        return JSONObject().apply {
            put("ok", false)
            put("error", "no_captions")
            if (audioStreamUrl.isNotBlank()) {
                put("audioStreamUrl", audioStreamUrl)
                put("audioHeaders", audioHeaders)
            }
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
