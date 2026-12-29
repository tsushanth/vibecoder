package com.kreativekoala.vibecoder.ui.apps.autopilot

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.util.Log
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.kreativekoala.vibecoder.MainActivity
import com.kreativekoala.vibecoder.R
import com.kreativekoala.vibecoder.data.repository.WinbackApi
import com.kreativekoala.vibecoder.ui.paywall.PlayOffers
import com.kreativekoala.vibecoder.ui.theme.DarkSurface
import com.kreativekoala.vibecoder.ui.theme.TextPrimary
import com.kreativekoala.vibecoder.ui.theme.TextSecondary
import com.kreativekoala.vibecoder.ui.theme.VibePurple
import com.kreativekoala.vibecoder.util.WinbackOffer
import com.revenuecat.purchases.Purchases
import com.revenuecat.purchases.awaitOfferings
import com.revenuecat.purchases.models.SubscriptionOption
import com.revenuecat.purchases.purchaseWith
import kotlinx.coroutines.CancellationException

private const val TAG = "AutopilotWinback"

/**
 * The win-back offer inside the Autopilot card (needs-Pro and paused states, Pro gate on). Shown only when Google Play returned the
 * offer tagged winback14 here AND the server says this account is eligible (it answers eligible:false whenever its gate is off).
 * The free days and the later price come from Google Play at runtime; nothing about the price is written in the app.
 * [active] is AutopilotProView.offerSlot. [onPurchased] runs once a purchase leaves an active entitlement.
 */
@Composable
internal fun AutopilotWinbackOffer(projectId: String, active: Boolean, winback: WinbackApi, onPurchased: () -> Unit) {
    val context = LocalContext.current
    var offer by remember(projectId) { mutableStateOf<Pair<SubscriptionOption, WinbackOffer.Terms>?>(null) }
    var shown by remember(projectId) { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    val purchased by rememberUpdatedState(onPurchased)

    LaunchedEffect(projectId, active) {
        if (!active) { offer = null; return@LaunchedEffect }
        val found = try {
            PlayOffers.winback(Purchases.sharedInstance.awaitOfferings().current?.availablePackages.orEmpty())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "offerings not loaded: ${e.javaClass.simpleName}"); null
        } ?: return@LaunchedEffect
        // Ask the server only when Google Play has the offer for this account, as in ScribeAI.
        if (!winback.isEligible()) return@LaunchedEffect
        offer = found
        if (!shown) { shown = true; winback.report(WinbackOffer.EVENT_SHOWN, mapOf("where" to "autopilot")) }
    }

    val (option, terms) = offer ?: return
    Column(
        Modifier.fillMaxWidth()
            .background(DarkSurface, RoundedCornerShape(10.dp))
            .border(BorderStroke(1.dp, VibePurple), RoundedCornerShape(10.dp))
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp)
    ) {
        Text(stringResource(R.string.winback_title, terms.freeDays), style = MaterialTheme.typography.titleSmall, color = TextPrimary, fontWeight = FontWeight.SemiBold)
        Text(stringResource(R.string.winback_terms, terms.freeDays, terms.price), style = MaterialTheme.typography.bodySmall, color = TextSecondary)
        Button(
            onClick = {
                if (busy) return@Button
                val act = context.findActivity() ?: run {
                    com.kreativekoala.vibecoder.util.TapFeedback.show(context, R.string.paywall_error_purchase)
                    com.kreativekoala.vibecoder.util.TapFeedback.report("winback_purchase_not_started", "no_activity")
                    return@Button
                }
                busy = true
                winback.report(WinbackOffer.EVENT_CLICKED, mapOf("where" to "autopilot"))
                Purchases.sharedInstance.purchaseWith(
                    PlayOffers.winbackPurchaseParams(act, option),
                    onError = { error, userCancelled ->
                        busy = false
                        if (userCancelled) winback.report(WinbackOffer.EVENT_DISMISSED, mapOf("where" to "play_sheet"))
                        else {
                            winback.report(WinbackOffer.EVENT_PURCHASE_FAILED, mapOf("code" to error.code.name))
                            com.kreativekoala.vibecoder.util.TapFeedback.show(context, R.string.paywall_error_purchase)
                        }
                    },
                    onSuccess = { _, customerInfo ->
                        busy = false
                        winback.report(WinbackOffer.EVENT_ACCEPTED, mapOf("option" to option.id))
                        if (customerInfo.entitlements.active.isNotEmpty()) {
                            MainActivity.setPremiumUser(context, true)
                            offer = null
                            purchased()
                        }
                    }
                )
            },
            enabled = !busy,
            colors = ButtonDefaults.buttonColors(containerColor = VibePurple),
            shape = RoundedCornerShape(10.dp),
            modifier = Modifier.fillMaxWidth()
        ) { Text(stringResource(R.string.winback_start, terms.freeDays)) }
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
