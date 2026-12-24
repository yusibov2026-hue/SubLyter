package com.fromsub.app.core

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.max
import kotlin.math.roundToInt

class LocalDatabase(context: Context) : SQLiteOpenHelper(context, "sublyter_native.db", null, 1) {

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE history_projects (
                file_sig TEXT PRIMARY KEY,
                file_name TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                file_uri TEXT NOT NULL DEFAULT '',
                file_mime TEXT NOT NULL DEFAULT '',
                is_stream INTEGER NOT NULL DEFAULT 0,
                link_kind TEXT NOT NULL DEFAULT '',
                youtube_id TEXT NOT NULL DEFAULT '',
                resolved_url TEXT NOT NULL DEFAULT '',
                audio_url TEXT NOT NULL DEFAULT '',
                is_portrait INTEGER NOT NULL DEFAULT 0,
                width INTEGER NOT NULL DEFAULT 0,
                height INTEGER NOT NULL DEFAULT 0,
                headers_json TEXT NOT NULL DEFAULT '{}',
                updated_at INTEGER NOT NULL DEFAULT 0,
                model TEXT NOT NULL DEFAULT '',
                is_complete INTEGER NOT NULL DEFAULT 1,
                active_lang TEXT NOT NULL DEFAULT '',
                preview TEXT NOT NULL DEFAULT '',
                duration_sec INTEGER NOT NULL DEFAULT 0,
                line_count INTEGER NOT NULL DEFAULT 0,
                languages_json TEXT NOT NULL DEFAULT '[]',
                cues_json TEXT NOT NULL DEFAULT '[]',
                orig_cues_json TEXT NOT NULL DEFAULT '[]',
                translations_json TEXT NOT NULL DEFAULT '{}'
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE flashcards (
                id TEXT PRIMARY KEY,
                word TEXT NOT NULL,
                translation TEXT NOT NULL DEFAULT '',
                part_of_speech TEXT NOT NULL DEFAULT '',
                meaning TEXT NOT NULL DEFAULT '',
                nuance TEXT NOT NULL DEFAULT '',
                example TEXT NOT NULL DEFAULT '',
                context TEXT NOT NULL DEFAULT '',
                source_title TEXT NOT NULL DEFAULT '',
                reps INTEGER NOT NULL DEFAULT 0,
                due_at INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE voice_notes (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                duration_sec INTEGER NOT NULL DEFAULT 0,
                summary TEXT NOT NULL DEFAULT '',
                action_items_json TEXT NOT NULL DEFAULT '[]',
                key_dates_json TEXT NOT NULL DEFAULT '[]',
                tags_json TEXT NOT NULL DEFAULT '[]',
                transcript TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent()
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    // ---- Serialization helpers ----

    private fun cuesToJson(cues: List<SubCue>): String {
        val arr = JSONArray()
        for (c in cues) {
            val wArr = JSONArray()
            for (w in c.words) {
                wArr.put(JSONObject().apply {
                    put("w", w.word)
                    put("s", w.start)
                    put("e", w.end)
                    if (w.speaker != null) put("sp", w.speaker)
                })
            }
            arr.put(JSONObject().apply {
                put("s", c.start)
                put("e", c.end)
                put("t", c.text)
                if (c.speaker != null) put("sp", c.speaker)
                if (wArr.length() > 0) put("ws", wArr)
            })
        }
        return arr.toString()
    }

    private fun jsonToCues(raw: String): List<SubCue> {
        if (raw.isBlank()) return emptyList()
        return try {
            val arr = JSONArray(raw)
            val out = ArrayList<SubCue>(arr.length())
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                val wArr = o.optJSONArray("ws")
                val words = if (wArr != null) {
                    (0 until wArr.length()).mapNotNull { wi ->
                        val wo = wArr.optJSONObject(wi) ?: return@mapNotNull null
                        SubWord(
                            word = wo.optString("w", ""),
                            start = wo.optDouble("s", 0.0),
                            end = wo.optDouble("e", 0.0),
                            speaker = if (wo.has("sp")) wo.optInt("sp") else null
                        )
                    }
                } else emptyList()
                val cue = SubCue(
                    start = o.optDouble("s", 0.0),
                    end = o.optDouble("e", 0.0),
                    text = o.optString("t", ""),
                    words = words,
                    speaker = if (o.has("sp")) o.optInt("sp") else null
                )
                out.add(if (cue.words.isEmpty()) SubtitlesEngine.distributeWords(cue) else cue)
            }
            out
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun translationsToJson(map: Map<String, List<SubCue>>): String {
        val obj = JSONObject()
        for ((k, v) in map) obj.put(k, cuesToJson(v))
        return obj.toString()
    }

    private fun jsonToTranslations(raw: String): Map<String, List<SubCue>> {
        if (raw.isBlank()) return emptyMap()
        return try {
            val obj = JSONObject(raw)
            val map = LinkedHashMap<String, List<SubCue>>()
            val keys = obj.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                map[k] = jsonToCues(obj.optString(k, ""))
            }
            map
        } catch (_: Exception) {
            emptyMap()
        }
    }

    private fun headersToJson(map: Map<String, String>): String {
        val o = JSONObject()
        map.forEach { (k, v) -> o.put(k, v) }
        return o.toString()
    }

    private fun jsonToHeaders(raw: String): Map<String, String> {
        if (raw.isBlank()) return emptyMap()
        return try {
            val o = JSONObject(raw)
            val map = LinkedHashMap<String, String>()
            val keys = o.keys()
            while (keys.hasNext()) {
                val k = keys.next()
                map[k] = o.optString(k, "")
            }
            map
        } catch (_: Exception) {
            emptyMap()
        }
    }

    private fun jsonToStrList(raw: String): List<String> {
        if (raw.isBlank()) return emptyList()
        return try {
            val a = JSONArray(raw)
            (0 until a.length()).mapNotNull { a.optString(it, "").takeIf { s -> s.isNotEmpty() } }
        } catch (_: Exception) {
            emptyList()
        }
    }

    // ---- History CRUD ----

    fun saveHistoryProject(project: HistoryProject) {
        val preview = project.preview.ifBlank {
            project.cues.joinToString(" ") { it.text }.replace(Regex("""\s+"""), " ").trim().take(160)
        }
        val duration = if (project.durationSec > 0) project.durationSec else {
            max(0, (project.cues.maxOfOrNull { it.end } ?: 0.0).roundToInt())
        }
        val langs = buildList {
            project.translations.keys.forEach { if (it.isNotBlank()) add(it) }
            if (project.activeLang.isNotBlank() && !contains(project.activeLang)) add(project.activeLang)
        }
        val cv = ContentValues().apply {
            put("file_sig", project.fileSig)
            put("file_name", project.fileName)
            put("file_size", project.fileSize)
            put("file_uri", project.fileUri)
            put("file_mime", project.fileMime)
            put("is_stream", if (project.isStream) 1 else 0)
            put("link_kind", project.linkKind)
            put("youtube_id", project.youtubeId)
            put("resolved_url", project.resolvedUrl)
            put("audio_url", project.audioUrl)
            put("is_portrait", if (project.isPortrait) 1 else 0)
            put("width", project.width)
            put("height", project.height)
            put("headers_json", headersToJson(project.httpHeaders))
            put("updated_at", project.updatedAt)
            put("model", project.model)
            put("is_complete", if (project.isComplete) 1 else 0)
            put("active_lang", project.activeLang)
            put("preview", preview)
            put("duration_sec", duration)
            put("line_count", project.cues.size)
            put("languages_json", JSONArray(langs).toString())
            put("cues_json", cuesToJson(project.cues))
            put("orig_cues_json", cuesToJson(project.originalCues))
            put("translations_json", translationsToJson(project.translations))
        }
        writableDatabase.insertWithOnConflict("history_projects", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun listHistorySummaries(): List<HistoryProject> {
        val out = mutableListOf<HistoryProject>()
        val cols = arrayOf(
            "file_sig", "file_name", "file_size", "file_uri", "file_mime",
            "is_stream", "link_kind", "youtube_id", "resolved_url", "audio_url",
            "is_portrait", "width", "height", "headers_json", "updated_at",
            "model", "is_complete", "active_lang", "preview", "duration_sec",
            "line_count", "languages_json"
        )
        readableDatabase.query("history_projects", cols, null, null, null, null, "updated_at DESC", "60").use { c ->
            while (c.moveToNext()) {
                out.add(
                    HistoryProject(
                        fileSig = c.getString(0),
                        fileName = c.getString(1),
                        fileSize = c.getLong(2),
                        fileUri = c.getString(3),
                        fileMime = c.getString(4),
                        isStream = c.getInt(5) == 1,
                        linkKind = c.getString(6),
                        youtubeId = c.getString(7),
                        resolvedUrl = c.getString(8),
                        audioUrl = c.getString(9),
                        isPortrait = c.getInt(10) == 1,
                        width = c.getInt(11),
                        height = c.getInt(12),
                        httpHeaders = jsonToHeaders(c.getString(13)),
                        updatedAt = c.getLong(14),
                        model = c.getString(15),
                        isComplete = c.getInt(16) == 1,
                        activeLang = c.getString(17),
                        preview = c.getString(18),
                        durationSec = c.getInt(19),
                        lineCount = c.getInt(20),
                        languages = jsonToStrList(c.getString(21))
                    )
                )
            }
        }
        return out
    }

    fun loadHistoryProjectFull(fileSig: String): HistoryProject? {
        readableDatabase.query(
            "history_projects", null, "file_sig = ?", arrayOf(fileSig), null, null, null
        ).use { c ->
            if (!c.moveToFirst()) return null
            return HistoryProject(
                fileSig = c.getString(c.getColumnIndexOrThrow("file_sig")),
                fileName = c.getString(c.getColumnIndexOrThrow("file_name")),
                fileSize = c.getLong(c.getColumnIndexOrThrow("file_size")),
                fileUri = c.getString(c.getColumnIndexOrThrow("file_uri")),
                fileMime = c.getString(c.getColumnIndexOrThrow("file_mime")),
                isStream = c.getInt(c.getColumnIndexOrThrow("is_stream")) == 1,
                linkKind = c.getString(c.getColumnIndexOrThrow("link_kind")),
                youtubeId = c.getString(c.getColumnIndexOrThrow("youtube_id")),
                resolvedUrl = c.getString(c.getColumnIndexOrThrow("resolved_url")),
                audioUrl = c.getString(c.getColumnIndexOrThrow("audio_url")),
                isPortrait = c.getInt(c.getColumnIndexOrThrow("is_portrait")) == 1,
                width = c.getInt(c.getColumnIndexOrThrow("width")),
                height = c.getInt(c.getColumnIndexOrThrow("height")),
                httpHeaders = jsonToHeaders(c.getString(c.getColumnIndexOrThrow("headers_json"))),
                updatedAt = c.getLong(c.getColumnIndexOrThrow("updated_at")),
                model = c.getString(c.getColumnIndexOrThrow("model")),
                isComplete = c.getInt(c.getColumnIndexOrThrow("is_complete")) == 1,
                activeLang = c.getString(c.getColumnIndexOrThrow("active_lang")),
                preview = c.getString(c.getColumnIndexOrThrow("preview")),
                durationSec = c.getInt(c.getColumnIndexOrThrow("duration_sec")),
                lineCount = c.getInt(c.getColumnIndexOrThrow("line_count")),
                languages = jsonToStrList(c.getString(c.getColumnIndexOrThrow("languages_json"))),
                cues = jsonToCues(c.getString(c.getColumnIndexOrThrow("cues_json"))),
                originalCues = jsonToCues(c.getString(c.getColumnIndexOrThrow("orig_cues_json"))),
                translations = jsonToTranslations(c.getString(c.getColumnIndexOrThrow("translations_json")))
            )
        }
    }

    fun findHistoryByMedia(sig: String, uri: String, name: String, size: Long): HistoryProject? {
        loadHistoryProjectFull(sig)?.let { return it }
        if (uri.isNotBlank()) {
            readableDatabase.query("history_projects", arrayOf("file_sig"), "file_uri = ?", arrayOf(uri), null, null, "updated_at DESC", "1").use { c ->
                if (c.moveToFirst()) return loadHistoryProjectFull(c.getString(0))
            }
        }
        if (name.isNotBlank() && size > 0L) {
            readableDatabase.query("history_projects", arrayOf("file_sig"), "file_name = ? AND file_size = ?", arrayOf(name, size.toString()), null, null, "updated_at DESC", "1").use { c ->
                if (c.moveToFirst()) return loadHistoryProjectFull(c.getString(0))
            }
        }
        return null
    }

    fun deleteHistoryProject(fileSig: String) {
        writableDatabase.delete("history_projects", "file_sig = ?", arrayOf(fileSig))
    }

    fun clearHistory() {
        writableDatabase.delete("history_projects", null, null)
    }

    // ---- Flashcards CRUD ----

    fun listFlashcards(): List<Flashcard> {
        val out = mutableListOf<Flashcard>()
        readableDatabase.query("flashcards", null, null, null, null, null, "created_at DESC").use { c ->
            while (c.moveToNext()) {
                out.add(
                    Flashcard(
                        id = c.getString(0),
                        word = c.getString(1),
                        translation = c.getString(2),
                        partOfSpeech = c.getString(3),
                        meaning = c.getString(4),
                        nuance = c.getString(5),
                        example = c.getString(6),
                        context = c.getString(7),
                        sourceTitle = c.getString(8),
                        reps = c.getInt(9),
                        dueAt = c.getLong(10),
                        createdAt = c.getLong(11)
                    )
                )
            }
        }
        return out
    }

    fun saveFlashcard(card: Flashcard) {
        val cv = ContentValues().apply {
            put("id", card.id)
            put("word", card.word)
            put("translation", card.translation)
            put("part_of_speech", card.partOfSpeech)
            put("meaning", card.meaning)
            put("nuance", card.nuance)
            put("example", card.example)
            put("context", card.context)
            put("source_title", card.sourceTitle)
            put("reps", card.reps)
            put("due_at", card.dueAt)
            put("created_at", card.createdAt)
        }
        writableDatabase.insertWithOnConflict("flashcards", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun deleteFlashcard(id: String) {
        writableDatabase.delete("flashcards", "id = ?", arrayOf(id))
    }

    fun clearFlashcards() {
        writableDatabase.delete("flashcards", null, null)
    }

    // ---- Voice Notes CRUD ----

    fun listVoiceNotes(): List<VoiceNote> {
        val out = mutableListOf<VoiceNote>()
        readableDatabase.query("voice_notes", null, null, null, null, null, "created_at DESC").use { c ->
            while (c.moveToNext()) {
                out.add(
                    VoiceNote(
                        id = c.getString(0),
                        title = c.getString(1),
                        durationSec = c.getInt(2),
                        summary = c.getString(3),
                        actionItems = jsonToStrList(c.getString(4)),
                        keyDates = jsonToStrList(c.getString(5)),
                        tags = jsonToStrList(c.getString(6)),
                        transcript = c.getString(7),
                        createdAt = c.getLong(8)
                    )
                )
            }
        }
        return out
    }

    fun saveVoiceNote(note: VoiceNote) {
        val cv = ContentValues().apply {
            put("id", note.id)
            put("title", note.title)
            put("duration_sec", note.durationSec)
            put("summary", note.summary)
            put("action_items_json", JSONArray(note.actionItems).toString())
            put("key_dates_json", JSONArray(note.keyDates).toString())
            put("tags_json", JSONArray(note.tags).toString())
            put("transcript", note.transcript)
            put("created_at", note.createdAt)
        }
        writableDatabase.insertWithOnConflict("voice_notes", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun deleteVoiceNote(id: String) {
        writableDatabase.delete("voice_notes", "id = ?", arrayOf(id))
    }
}
