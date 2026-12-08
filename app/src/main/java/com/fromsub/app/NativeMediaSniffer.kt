package com.fromsub.app

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

object NativeMediaSniffer {

    private const val DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"

    data class SniffResult(
        val videoUrl: String?,
        val title: String?,
        val loginRequired: Boolean,
        val userAgent: String,
        val cookies: String
    )

    private fun isCandidateVideoStream(rawUrl: String): Boolean {
        val lower = rawUrl.lowercase()
        if (!lower.startsWith("http://") && !lower.startsWith("https://")) return false
        if (lower.contains(".js") || lower.contains(".css") || lower.contains(".png") ||
            lower.contains(".jpg") || lower.contains(".jpeg") || lower.contains(".webp") ||
            lower.contains(".svg") || lower.contains(".woff")
        ) {
            return false
        }
        val cleanPath = lower.substringBefore('?').substringBefore('#')
        if (cleanPath.endsWith(".mp4") || cleanPath.endsWith(".m3u8") || cleanPath.endsWith(".mpd") || cleanPath.endsWith(".webm")) {
            return true
        }
        if ((lower.contains("cdninstagram.com") || lower.contains("fbcdn.net")) &&
            (lower.contains(".mp4") || lower.contains("mime_type=video") || lower.contains("/v/t50.") || lower.contains("/o1/v/"))
        ) {
            return !lower.contains("bytestart=") || lower.contains(".mp4")
        }
        if (lower.contains("video.twimg.com") && (lower.contains(".mp4") || lower.contains(".m3u8"))) {
            return true
        }
        if (lower.contains("v.redd.it") && (lower.contains(".mp4") || lower.contains(".m3u8"))) {
            return true
        }
        return false
    }

    private fun stripPartialByteRange(url: String): String {
        if (!url.contains("bytestart=", ignoreCase = true) && !url.contains("byteend=", ignoreCase = true)) {
            return url
        }
        return url
            .replace(Regex("""([?&])bytestart=\d+(&|$)""")) { m -> if (m.groupValues[1] == "?" && m.groupValues[2] == "&") "?" else "" }
            .replace(Regex("""([?&])byteend=\d+(&|$)""")) { m -> if (m.groupValues[1] == "?" && m.groupValues[2] == "&") "?" else "" }
            .trimEnd('?', '&')
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun sniffVideoUrl(context: Context, targetUrl: String, timeoutMs: Long = 9000L): SniffResult {
        val mainHandler = Handler(Looper.getMainLooper())
        val latch = CountDownLatch(1)
        val finished = AtomicBoolean(false)
        val foundUrlRef = AtomicReference<String?>(null)
        val foundTitleRef = AtomicReference<String?>(null)
        val loginReqRef = AtomicBoolean(false)
        val webViewHolder = AtomicReference<WebView?>(null)

        fun finishNow() {
            if (!finished.compareAndSet(false, true)) return
            mainHandler.post {
                webViewHolder.getAndSet(null)?.let { wv ->
                    runCatching {
                        wv.stopLoading()
                        wv.loadUrl("about:blank")
                        wv.destroy()
                    }
                }
            }
            latch.countDown()
        }

        mainHandler.post {
            try {
                val cm = CookieManager.getInstance()
                cm.setAcceptCookie(true)
                val wv = WebView(context.applicationContext)
                cm.setAcceptThirdPartyCookies(wv, true)
                webViewHolder.set(wv)

                wv.settings.apply {
                    javaScriptEnabled = true
                    domStorageEnabled = true
                    databaseEnabled = false
                    mediaPlaybackRequiresUserGesture = false
                    userAgentString = DESKTOP_UA
                    loadsImagesAutomatically = false
                    mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                }

                val jsProbe = """
                    (function(){
                      try {
                        var vids = document.querySelectorAll('video, source');
                        for (var i = 0; i < vids.length; i++) {
                          var s = vids[i].currentSrc || vids[i].src || '';
                          if (s && s.indexOf('http') === 0) return JSON.stringify({url: s, title: document.title || ''});
                        }
                        if (window.performance && performance.getEntriesByType) {
                          var res = performance.getEntriesByType('resource');
                          for (var j = res.length - 1; j >= 0; j--) {
                            var n = res[j].name || '';
                            if (n.indexOf('.mp4') !== -1 || n.indexOf('.m3u8') !== -1) {
                              return JSON.stringify({url: n, title: document.title || ''});
                            }
                          }
                        }
                        return JSON.stringify({url: '', title: document.title || '', href: location.href || ''});
                      } catch(e) { return '{}'; }
                    })();
                """.trimIndent()

                fun scheduleProbe(delayMs: Long) {
                    mainHandler.postDelayed({
                        if (finished.get()) return@postDelayed
                        val activeWv = webViewHolder.get() ?: return@postDelayed
                        activeWv.evaluateJavascript(jsProbe) { raw ->
                            if (finished.get() || raw.isNullOrBlank()) return@evaluateJavascript
                            runCatching {
                                val unquoted = org.json.JSONTokener(raw).nextValue()?.toString() ?: return@runCatching
                                val obj = org.json.JSONObject(unquoted)
                                val title = obj.optString("title", "").trim()
                                if (title.isNotEmpty()) foundTitleRef.compareAndSet(null, title)
                                val href = obj.optString("href", "")
                                if (href.contains("/accounts/login", ignoreCase = true)) {
                                    loginReqRef.set(true)
                                }
                                val cand = obj.optString("url", "").trim()
                                if (isCandidateVideoStream(cand)) {
                                    foundUrlRef.compareAndSet(null, stripPartialByteRange(cand))
                                    finishNow()
                                }
                            }
                        }
                    }, delayMs)
                }

                wv.webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest?): WebResourceResponse? {
                        val u = request?.url?.toString() ?: return null
                        if (!finished.get() && isCandidateVideoStream(u)) {
                            foundUrlRef.compareAndSet(null, stripPartialByteRange(u))
                            finishNow()
                        }
                        return super.shouldInterceptRequest(view, request)
                    }

                    override fun onPageFinished(view: WebView?, url: String?) {
                        super.onPageFinished(view, url)
                        if (url != null && url.contains("/accounts/login", ignoreCase = true)) {
                            loginReqRef.set(true)
                        }
                        scheduleProbe(400L)
                        scheduleProbe(1800L)
                        scheduleProbe(4000L)
                    }
                }

                wv.loadUrl(targetUrl)
            } catch (_: Exception) {
                finishNow()
            }
        }

        latch.await(timeoutMs, TimeUnit.MILLISECONDS)
        if (!finished.get()) finishNow()

        val cookies = runCatching { CookieManager.getInstance().getCookie(targetUrl) ?: "" }.getOrDefault("")
        return SniffResult(
            videoUrl = foundUrlRef.get(),
            title = foundTitleRef.get(),
            loginRequired = loginReqRef.get(),
            userAgent = DESKTOP_UA,
            cookies = cookies
        )
    }
}
