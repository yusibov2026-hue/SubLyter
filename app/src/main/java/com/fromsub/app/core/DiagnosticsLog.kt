package com.fromsub.app.core

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class DiagEntry(
    val timestampMs: Long,
    val level: String,
    val tag: String,
    val message: String
)

object DiagnosticsLog {
    private const val MAX_ENTRIES = 120
    private val entries = ArrayDeque<DiagEntry>(MAX_ENTRIES)
    private val lock = Any()

    private val GROQ_KEY_RE = Regex("""gsk_[A-Za-z0-9_-]{8,}""")
    private val GEMINI_KEY_RE = Regex("""AIza[A-Za-z0-9_-]{12,}""")
    private val AUTH_HEADER_RE = Regex("""(?i)(Bearer|Token)\s+[A-Za-z0-9._\-]{8,}""")
    private val QUERY_KEY_RE = Regex("""(?i)([?&](?:key|api_key|token|apikey)=)[^&\s]+""")

    fun redactSecrets(raw: String): String {
        return raw
            .replace(GROQ_KEY_RE, "[REDACTED_GROQ_KEY]")
            .replace(GEMINI_KEY_RE, "[REDACTED_GEMINI_KEY]")
            .replace(AUTH_HEADER_RE, "$1 [REDACTED]")
            .replace(QUERY_KEY_RE, "$1[REDACTED]")
    }

    fun logInfo(tag: String, msg: String) = append("INFO", tag, msg)

    fun logWarn(tag: String, msg: Any?) {
        val text = when (msg) {
            is Throwable -> "${msg.javaClass.simpleName}: ${msg.message ?: ""}"
            else -> msg?.toString() ?: ""
        }
        append("WARN", tag, text)
    }

    fun logError(tag: String, msg: Any?) {
        val text = when (msg) {
            is Throwable -> "${msg.javaClass.simpleName}: ${msg.message ?: ""}"
            else -> msg?.toString() ?: ""
        }
        append("ERROR", tag, text)
    }

    private fun append(level: String, tag: String, rawMessage: String) {
        val clean = redactSecrets(rawMessage).take(500)
        synchronized(lock) {
            if (entries.size >= MAX_ENTRIES) {
                entries.removeFirst()
            }
            entries.addLast(DiagEntry(System.currentTimeMillis(), level, tag, clean))
        }
    }

    fun snapshot(): List<DiagEntry> = synchronized(lock) { entries.toList() }

    fun clear() = synchronized(lock) { entries.clear() }

    fun formatLogsText(appVersion: String = "1.5.0"): String {
        val list = snapshot()
        val fmt = SimpleDateFormat("HH:mm:ss.SSS", Locale.US)
        val header = "=== SubLyter Native v$appVersion Diagnostics (${list.size} entries) ==="
        if (list.isEmpty()) return "$header\n(No warnings or errors logged)"
        val body = list.joinToString("\n") { e ->
            "[${fmt.format(Date(e.timestampMs))}] ${e.level} [${e.tag}] ${e.message}"
        }
        return "$header\n$body"
    }
}
