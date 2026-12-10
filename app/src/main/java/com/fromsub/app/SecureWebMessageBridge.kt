package com.fromsub.app

import android.net.Uri
import android.util.Log
import android.webkit.WebView
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.util.concurrent.Executors

@OptIn(UnstableApi::class)
class SecureWebMessageBridge(private val manager: ExoPlayerManager) {

    companion object {
        const val TAG = "SecureWebMessageBridge"
        const val JS_OBJECT_NAME = "SubLyterSecureBridge"
        const val APP_ORIGIN = "https://appassets.androidplatform.net"

        private val ALLOWED_KEY_ALIASES = setOf(
            "groq_api_keys",
            "groq_api_key",
            "groq_api_key_2",
            "gemini_api_key",
            "deepgram_api_key"
        )
    }

    private val vaultExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "SubLyter-SecureBridge").apply { isDaemon = true }
    }

    fun attach(webView: WebView): Boolean {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            Log.w(TAG, "WEB_MESSAGE_LISTENER is not supported on this WebView")
            return false
        }
        WebViewCompat.addWebMessageListener(
            webView,
            JS_OBJECT_NAME,
            setOf(APP_ORIGIN)
        ) { view, message, sourceOrigin, isMainFrame, replyProxy ->
            handleMessage(view, message, sourceOrigin, isMainFrame, replyProxy)
        }
        return true
    }

    private fun handleMessage(
        view: WebView,
        message: WebMessageCompat,
        sourceOrigin: Uri,
        isMainFrame: Boolean,
        replyProxy: JavaScriptReplyProxy
    ) {
        if (!isMainFrame ||
            !sourceOrigin.scheme.equals("https", ignoreCase = true) ||
            !sourceOrigin.host.equals("appassets.androidplatform.net", ignoreCase = true) ||
            sourceOrigin.port != -1
        ) {
            Log.w(TAG, "Rejected WebMessage from untrusted origin=$sourceOrigin isMainFrame=$isMainFrame")
            return
        }

        val raw = message.data ?: return
        val json = try {
            JSONObject(raw)
        } catch (e: Exception) {
            Log.w(TAG, "Failed to parse WebMessage JSON: ${e.javaClass.simpleName}")
            return
        }

        val reqId = json.optInt("id", -1)
        val action = json.optString("action", "")

        when (action) {
            "vault.getAll" -> {
                vaultExecutor.execute {
                    val data = JSONObject()
                    for (alias in ALLOWED_KEY_ALIASES) {
                        data.put(alias, manager.keyVault.getSecureKey(alias))
                    }
                    sendReply(
                        view,
                        replyProxy,
                        JSONObject()
                            .put("id", reqId)
                            .put("ok", true)
                            .put("data", data)
                    )
                }
            }

            "vault.get" -> {
                val alias = json.optString("alias", "").trim()
                if (alias !in ALLOWED_KEY_ALIASES) {
                    sendReply(
                        view,
                        replyProxy,
                        JSONObject()
                            .put("id", reqId)
                            .put("ok", false)
                            .put("error", "disallowed_alias")
                    )
                    return
                }
                vaultExecutor.execute {
                    val value = manager.keyVault.getSecureKey(alias)
                    sendReply(
                        view,
                        replyProxy,
                        JSONObject()
                            .put("id", reqId)
                            .put("ok", true)
                            .put("value", value)
                    )
                }
            }

            "vault.save" -> {
                val alias = json.optString("alias", "").trim()
                if (alias !in ALLOWED_KEY_ALIASES) {
                    sendReply(
                        view,
                        replyProxy,
                        JSONObject()
                            .put("id", reqId)
                            .put("ok", false)
                            .put("error", "disallowed_alias")
                    )
                    return
                }
                val value = json.optString("value", "")
                vaultExecutor.execute {
                    val saved = manager.keyVault.saveSecureKey(alias, value)
                    sendReply(
                        view,
                        replyProxy,
                        JSONObject()
                            .put("id", reqId)
                            .put("ok", saved)
                    )
                }
            }

            "vault.saveBatch" -> {
                val entries = json.optJSONObject("entries")
                if (entries == null || entries.length() == 0) {
                    sendReply(
                        view,
                        replyProxy,
                        JSONObject()
                            .put("id", reqId)
                            .put("ok", false)
                            .put("error", "empty_entries")
                    )
                    return
                }
                vaultExecutor.execute {
                    val keysIter = entries.keys()
                    var allOk = true
                    while (keysIter.hasNext()) {
                        val key = keysIter.next().trim()
                        if (key in ALLOWED_KEY_ALIASES) {
                            val ok = manager.keyVault.saveSecureKey(key, entries.optString(key, ""))
                            if (!ok) allOk = false
                        }
                    }
                    sendReply(
                        view,
                        replyProxy,
                        JSONObject()
                            .put("id", reqId)
                            .put("ok", allOk)
                    )
                }
            }

            "clipboard.read" -> {
                val text = manager.getClipboardText()
                sendReply(
                    view,
                    replyProxy,
                    JSONObject()
                        .put("id", reqId)
                        .put("ok", true)
                        .put("value", text)
                )
            }

            else -> {
                sendReply(
                    view,
                    replyProxy,
                    JSONObject()
                        .put("id", reqId)
                        .put("ok", false)
                        .put("error", "unknown_action")
                )
            }
        }
    }

    private fun sendReply(view: WebView, replyProxy: JavaScriptReplyProxy, payload: JSONObject) {
        view.post {
            try {
                replyProxy.postMessage(payload.toString())
            } catch (e: Exception) {
                Log.w(TAG, "Failed to post reply: ${e.javaClass.simpleName}")
            }
        }
    }

    fun release() {
        vaultExecutor.shutdownNow()
    }
}
