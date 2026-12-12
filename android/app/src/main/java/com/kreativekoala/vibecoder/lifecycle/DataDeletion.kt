package com.kreativekoala.vibecoder.lifecycle

import org.json.JSONObject

/** DELETED only when the server confirmed (2xx). Anything else is FAILED and nothing on the phone changes. */
enum class DeleteOutcome { DELETED, FAILED }

/** The decisions around deleting, with no Android in them so they are unit tested on the JVM. */
object LifecycleDeletion {
    /** Body of POST {base}/v1/delete. The server deletes every row for that install id (idempotent) and refuses the id afterwards. */
    fun requestBody(installId: String): String = JSONObject().put("app", HeartbeatPayload.APP).put("iid", installId).toString()

    /**
     * Not active (feature off, consent off, no id) means there is nothing to delete: FAILED and no request. Capture stops only after the
     * server confirms with a 2xx.
     */
    fun deleteMyData(active: Boolean, installId: String?, send: (String) -> SendOutcome, stopCapture: () -> Unit): DeleteOutcome {
        if (!active || installId.isNullOrBlank()) return DeleteOutcome.FAILED
        val out = try { send(requestBody(installId)) } catch (_: Throwable) { SendOutcome.RETRY_LATER }
        if (out != SendOutcome.SENT) return DeleteOutcome.FAILED
        stopCapture()
        return DeleteOutcome.DELETED
    }

    /** SENT clears the back-off; RETRY_LATER and DROP extend it; DELETED (HTTP 410) means the server wants no more from this id: stop capture. */
    fun afterHeartbeat(outcome: SendOutcome, recorder: LifecycleRecorder, nowMs: Long, stopCapture: () -> Unit) {
        when (outcome) {
            SendOutcome.SENT -> recorder.markHeartbeatSent(nowMs)
            SendOutcome.RETRY_LATER, SendOutcome.DROP -> recorder.markHeartbeatFailed(nowMs)
            SendOutcome.DELETED -> stopCapture()
        }
    }
}
