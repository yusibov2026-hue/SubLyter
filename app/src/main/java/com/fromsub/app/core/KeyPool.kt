package com.fromsub.app.core

import kotlin.math.max

data class PickedKey(
    val key: String = "",
    val waitMs: Long = 0L,
    val allLimited: Boolean = false,
    val allInvalid: Boolean = false
)

class KeyPool(private val getKeysFn: () -> List<String>) {
    private var counter = 0
    private val cooldowns = HashMap<String, Long>()
    private val invalidKeys = HashSet<String>()
    private val lock = Any()

    fun getKeys(): List<String> = getKeysFn().filter { it.isNotBlank() }

    fun markRateLimited(key: String, cooldownSec: Int = 8, now: Long = System.currentTimeMillis()) {
        if (key.isBlank()) return
        val ms = max(1000L, cooldownSec.coerceAtLeast(1) * 1000L)
        synchronized(lock) {
            val prev = cooldowns[key] ?: 0L
            cooldowns[key] = max(prev, now + ms)
        }
    }

    fun markInvalid(key: String) {
        if (key.isBlank()) return
        synchronized(lock) {
            invalidKeys.add(key)
        }
    }

    fun reset() {
        synchronized(lock) {
            cooldowns.clear()
            invalidKeys.clear()
        }
    }

    fun hasValidKeys(): Boolean {
        val keys = getKeys()
        synchronized(lock) {
            return keys.any { !invalidKeys.contains(it) }
        }
    }

    fun pickKey(now: Long = System.currentTimeMillis()): PickedKey {
        val keys = getKeys()
        if (keys.isEmpty()) return PickedKey()
        synchronized(lock) {
            val validKeys = keys.filter { !invalidKeys.contains(it) }
            if (validKeys.isEmpty()) return PickedKey(allInvalid = true)

            for (step in validKeys.indices) {
                val idx = (counter + step) % validKeys.size
                val cand = validKeys[idx]
                val until = cooldowns[cand] ?: 0L
                if (now >= until) {
                    counter = (idx + 1) % 1_000_000
                    return PickedKey(key = cand)
                }
            }

            var bestKey = validKeys[0]
            var earliest = cooldowns[bestKey] ?: now
            for (i in 1 until validKeys.size) {
                val k = validKeys[i]
                val u = cooldowns[k] ?: now
                if (u < earliest) {
                    earliest = u
                    bestKey = k
                }
            }
            return PickedKey(
                key = bestKey,
                waitMs = max(0L, earliest - now),
                allLimited = true
            )
        }
    }

    companion object {
        fun parseMultiKeys(raw: String): List<String> {
            return raw.split(Regex("""[\r\n,;]+"""))
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .distinct()
        }
    }
}
