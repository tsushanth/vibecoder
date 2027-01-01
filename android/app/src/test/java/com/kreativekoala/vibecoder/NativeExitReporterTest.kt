package com.kreativekoala.vibecoder

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.ByteArrayOutputStream

/** The previous run's native crash (h-1f11ff900f shape) is reported with its abort message and thread name. */
class NativeExitReporterTest {
    private fun varint(o: ByteArrayOutputStream, v: Long) { var x = v; while (true) { if (x and 0x7f.inv().toLong() == 0L) { o.write(x.toInt()); return }; o.write(((x and 0x7f) or 0x80).toInt()); x = x ushr 7 } }
    private fun num(o: ByteArrayOutputStream, f: Int, v: Long) { varint(o, (f.toLong() shl 3) or 0); varint(o, v) }
    private fun bytes(o: ByteArrayOutputStream, f: Int, b: ByteArray) { varint(o, (f.toLong() shl 3) or 2); varint(o, b.size.toLong()); o.write(b) }
    private fun msg(build: (ByteArrayOutputStream) -> Unit) = ByteArrayOutputStream().also(build).toByteArray()
    private fun thread(tid: Long, name: String) = msg { e -> num(e, 1, tid); bytes(e, 2, msg { t -> num(t, 1, tid); bytes(t, 2, name.toByteArray()) }) }

    private val abort = "FORTIFY: pthread_mutex_lock called on a destroyed mutex (0x7a3c)"

    @Test fun parsesProtoTombstone() {
        val tomb = msg { o ->
            num(o, 1, 1) // arch
            bytes(o, 2, "realme/RE58C2:13".toByteArray())
            num(o, 5, 12000); num(o, 6, 12249)
            bytes(o, 10, msg { s -> num(s, 1, 6); bytes(s, 2, "SIGABRT".toByteArray()) })
            bytes(o, 14, abort.toByteArray())
            bytes(o, 16, thread(12000, "kreativekoala.vibecoder"))
            bytes(o, 16, thread(12249, "vb-worker"))
            o.write(byteArrayOf(0x59)); o.write(ByteArray(8)) // field 11, fixed64: skipped
            num(o, 20, 3)
        }
        val t = NativeExitReporter.parseTombstone(tomb)!!
        assertEquals(abort, t.abortMessage)
        assertEquals("vb-worker", t.threadName)
        assertEquals("SIGABRT", t.signal)
        assertEquals(3L, t.uptimeSec)
    }

    @Test fun parsesTextTombstone() {
        val text = "pid: 12000, tid: 12249, name: vb-worker  >>> com.kreativekoala.vibecoder <<<\n" +
            "signal 6 (SIGABRT), code -1 (SI_QUEUE), fault addr --------\nAbort message: '$abort'\n"
        val t = NativeExitReporter.parseTombstone(text.toByteArray())!!
        assertEquals(abort, t.abortMessage); assertEquals("vb-worker", t.threadName); assertEquals("SIGABRT", t.signal)
    }

    @Test fun garbage_isNull() = assertNull(NativeExitReporter.parseTombstone(byteArrayOf(0x0f, 0x7f, 0x01)))

    @Test fun select_newerThanLast_withinAWeek_newestFirst_capped() {
        val now = 10L * 24 * 3600_000
        fun e(ts: Long) = NativeExitReporter.Exit(ts, null) { null }
        val exits = listOf(e(now - 8L * 24 * 3600_000), e(now - 5000), e(now - 4000), e(now - 3000), e(now - 2000), e(now - 1000))
        val picked = NativeExitReporter.select(exits, lastReportedTs = now - 4500, now = now)
        assertEquals(listOf(now - 1000, now - 2000, now - 3000), picked.map { it.timestamp })
        assertEquals(emptyList<Long>(), NativeExitReporter.select(exits, now - 1000, now).map { it.timestamp })
    }
}
