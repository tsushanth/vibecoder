package com.kreativekoala.vibecoder.data.repository

import android.util.Log
import com.kreativekoala.vibecoder.data.model.WinbackEventRequest
import com.kreativekoala.vibecoder.data.remote.VibeBuildApi
import com.kreativekoala.vibecoder.util.WinbackOffer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import javax.inject.Inject
import javax.inject.Singleton

/** Seam for the win-back offer's server calls, so the card's logic can be tested with a fake. */
interface WinbackApi {
    /** Whether the server offers this account the win-back offer now. False when signed out, offline or on any error. */
    suspend fun isEligible(): Boolean
    /** Reports one step of the offer (WinbackOffer.EVENT_*). Fire and forget. */
    fun report(event: String, props: Map<String, String>? = null)
}

@Singleton
class WinbackRepository @Inject constructor(private val api: VibeBuildApi) : WinbackApi {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override suspend fun isEligible(): Boolean = try {
        api.getWinbackOffer().let { WinbackOffer.isEligible(it.success, it.eligible, it.offerTag) }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.w(TAG, "Win-back eligibility check failed: ${e.javaClass.simpleName}")
        false
    }

    override fun report(event: String, props: Map<String, String>?) {
        scope.launch {
            try { api.winbackEvent(WinbackEventRequest(event, props)) } catch (e: Exception) { Log.w(TAG, "Win-back event not sent: ${e.javaClass.simpleName}") }
        }
    }

    private companion object { const val TAG = "Winback" }
}
