package com.kreativekoala.vibecoder

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import java.util.concurrent.Executors

/**
 * Reports the previous run's native crashes (SIGABRT, SIGSEGV) to the failure reporter on the next start.
 *
 * The Java crash handler never sees a native crash, and Play's report has only the backtrace, not the abort message
 * (for example "FORTIFY: pthread_mutex_lock called on a destroyed mutex") or the crashing thread's name. Android 11+
 * keeps both in ApplicationExitInfo (the tombstone, Android 12+). RiddleVerse Play crash h-1f11ff900f could not be pinned down
 * without them. No user content: only the system's abort text, thread name, signal and process uptime.
 */
object NativeExitReporter {
    private const val PREFS = "native_exit_reporter"
    private const val LAST_TS = "last_reported_ts"
    private const val MAX_AGE_MS = 7L * 24 * 60 * 60 * 1000
    private const val MAX_REPORTS = 3

    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "native-exit-reporter").apply { isDaemon = true } }

    data class Exit(val timestamp: Long, val description: String?, val tombstone: () -> ByteArray?)

    fun reportPrevious(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
        val app = context.applicationContext
        io.execute {
            try {
                val am = app.getSystemService(ActivityManager::class.java) ?: return@execute
                val exits = am.getHistoricalProcessExitReasons(app.packageName, 0, 10)
                    .filter { it.reason == ApplicationExitInfo.REASON_CRASH_NATIVE && it.processName == app.packageName }
                    .map { e -> Exit(e.timestamp, e.description) { runCatching { e.traceInputStream?.use { it.readBytes() } }.getOrNull() } }
                val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                val picked = select(exits, prefs.getLong(LAST_TS, 0L), System.currentTimeMillis())
                if (picked.isEmpty()) return@execute
                prefs.edit().putLong(LAST_TS, picked.maxOf { it.timestamp }).apply()
                for (e in picked) {
                    val t = e.tombstone()?.let { parseTombstone(it) } ?: Tombstone()
                    val ctx = buildMap {
                        t.threadName?.let { put("thread", it) }
                        t.signal?.let { put("signal", it) }
                        t.uptimeSec?.let { put("process_uptime_s", it.toString()) }
                        t.cause?.let { put("cause", it.take(200)) }
                        put("exit_age_min", ((System.currentTimeMillis() - e.timestamp) / 60_000).toString())
                    }
                    val message = (t.abortMessage ?: e.description ?: "native crash").take(300)
                    FailureReporter.nativeCrash(message, ctx)
                }
            } catch (_: Throwable) {}
        }
    }

    /** Native exits newer than the last reported one and at most a week old, newest first, capped. */
    internal fun select(exits: List<Exit>, lastReportedTs: Long, now: Long): List<Exit> =
        exits.filter { it.timestamp > lastReportedTs && now - it.timestamp <= MAX_AGE_MS }
            .sortedByDescending { it.timestamp }
            .take(MAX_REPORTS)

    data class Tombstone(
        val abortMessage: String? = null, val threadName: String? = null, val signal: String? = null,
        val uptimeSec: Long? = null, val cause: String? = null,
    )

    /**
     * Reads the few fields we report from a tombstone (AOSP system/core/debuggerd/proto/tombstone.proto: tid = 6,
     * signal_info = 10, abort_message = 14, causes = 15, threads = 16 map<uint32, Thread{id = 1, name = 2}>,
     * process_uptime = 20). Falls back to the text tombstone format ("Abort message: '...'") used before Android 12.
     */
    internal fun parseTombstone(bytes: ByteArray): Tombstone? = runCatching { parseProto(bytes) }.getOrNull()
        ?.takeIf { it.abortMessage != null || it.threadName != null || it.signal != null }
        ?: parseText(String(bytes, Charsets.UTF_8))

    private fun parseText(s: String): Tombstone? {
        val abort = Regex("Abort message: '(.*)'").find(s)?.groupValues?.get(1)
        val thread = Regex("pid: \\d+, tid: \\d+, name: (\\S+)").find(s)?.groupValues?.get(1)
        val sig = Regex("signal \\d+ \\((\\w+)\\)").find(s)?.groupValues?.get(1)
        return if (abort == null && thread == null && sig == null) null else Tombstone(abort, thread, sig)
    }

    private fun parseProto(b: ByteArray): Tombstone {
        var tid = -1L; var abort: String? = null; var uptime: Long? = null; var signal: String? = null; var cause: String? = null
        val threads = HashMap<Long, String>()
        fields(b) { f, v, bytes ->
            when (f) {
                6 -> tid = v
                14 -> abort = bytes?.let { String(it, Charsets.UTF_8) }?.takeIf { it.isNotBlank() }
                20 -> uptime = v
                10 -> bytes?.let { fields(it) { sf, _, sb -> if (sf == 2 && sb != null) signal = String(sb, Charsets.UTF_8) } }
                15 -> if (cause == null) bytes?.let { fields(it) { cf, _, cb -> if (cf == 1 && cb != null) cause = String(cb, Charsets.UTF_8) } }
                16 -> bytes?.let { entry ->
                    var key = -1L; var name: String? = null
                    fields(entry) { ef, ev, eb ->
                        if (ef == 1) key = ev
                        if (ef == 2 && eb != null) fields(eb) { tf, _, tb -> if (tf == 2 && tb != null) name = String(tb, Charsets.UTF_8) }
                    }
                    if (key >= 0 && name != null) threads[key] = name!!
                }
            }
        }
        return Tombstone(abort, threads[tid], signal, uptime, cause)
    }

    /** Walks one level of protobuf wire format: (field, varint value, length-delimited bytes). */
    private fun fields(b: ByteArray, on: (Int, Long, ByteArray?) -> Unit) {
        var i = 0
        fun varint(): Long {
            var r = 0L; var shift = 0
            while (true) {
                val x = b[i++].toInt() and 0xff
                r = r or ((x and 0x7f).toLong() shl shift)
                if (x and 0x80 == 0) return r
                shift += 7
                require(shift < 64)
            }
        }
        while (i < b.size) {
            val key = varint()
            val field = (key ushr 3).toInt(); val wire = (key and 7).toInt()
            when (wire) {
                0 -> on(field, varint(), null)
                1 -> { require(i + 8 <= b.size); i += 8 }
                2 -> {
                    val len = varint().toInt(); require(len >= 0 && i + len <= b.size)
                    on(field, 0, b.copyOfRange(i, i + len)); i += len
                }
                5 -> { require(i + 4 <= b.size); i += 4 }
                else -> throw IllegalArgumentException("wire $wire")
            }
        }
    }
}
