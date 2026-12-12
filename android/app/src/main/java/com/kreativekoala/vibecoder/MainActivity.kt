package com.kreativekoala.vibecoder

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import com.kreativekoala.ratingkit.RatingKit
import com.kreativekoala.vibecoder.service.FacebookSDKHelper
import com.kreativekoala.vibecoder.service.TikTokHelper
import com.kreativekoala.vibecoder.navigation.VibeBuildNavGraph
import com.kreativekoala.vibecoder.ui.paywall.GenerationLimit
import com.kreativekoala.vibecoder.ui.paywall.PaywallHost
import com.kreativekoala.vibecoder.util.Monetization
import com.kreativekoala.vibecoder.util.PushOpen
import com.kreativekoala.vibecoder.data.repository.AuthRepository
import com.kreativekoala.vibecoder.data.repository.ProjectRepository
import com.kreativekoala.vibecoder.update.InAppUpdateManager
import com.kreativekoala.vibecoder.update.UpdateInterruptGuard
import javax.inject.Inject
import com.kreativekoala.vibecoder.ui.theme.VibePurple
import com.kreativekoala.vibecoder.ui.theme.VibeBuildTheme
import com.revenuecat.purchases.CustomerInfo
import com.revenuecat.purchases.Package
import com.revenuecat.purchases.PurchaseParams
import com.revenuecat.purchases.Purchases
import com.revenuecat.purchases.PurchasesError
import com.revenuecat.purchases.getOfferingsWith
import com.revenuecat.purchases.interfaces.UpdatedCustomerInfoListener
import com.revenuecat.purchases.purchaseWith
import com.revenuecat.purchases.restorePurchasesWith
import dagger.hilt.android.AndroidEntryPoint

@AndroidEntryPoint
class MainActivity : AppCompatActivity() {

    @Inject lateinit var projectRepository: ProjectRepository
    @Inject lateinit var authRepository: AuthRepository

    // Google Play in-app update (flexible). Bumped each time an update is downloaded and waiting for a restart.
    private var updateReadyTick by mutableIntStateOf(0)
    private lateinit var inAppUpdate: InAppUpdateManager

    companion object {
        private const val TAG = "MainActivity"
        private const val PREFS_NAME = "vibebuild_paywall_prefs"
        private const val KEY_GENERATION_COUNT = "generation_count"
        const val FREE_GENERATION_LIMIT = GenerationLimit.FREE_LIMIT
        private const val STATUS_TIMEOUT_MS = 5_000L
        private const val SYNC_ATTEMPTS = 60
        private const val SYNC_RETRY_MS = 2_000L

        fun incrementGenerationCount(context: Context) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val current = prefs.getInt(KEY_GENERATION_COUNT, 0)
            prefs.edit().putInt(KEY_GENERATION_COUNT, current + 1).apply()
            Log.d(TAG, "Generation count incremented to ${current + 1}")
        }

        /** A message that was answered in words built nothing: it is not one of the person's builds. */
        fun refundGenerationCount(context: Context) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val current = prefs.getInt(KEY_GENERATION_COUNT, 0)
            if (current > 0) prefs.edit().putInt(KEY_GENERATION_COUNT, current - 1).apply()
        }

        fun getGenerationCount(context: Context): Int {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return prefs.getInt(KEY_GENERATION_COUNT, 0)
        }

        /** Raises the local counter to the server's project count if that is higher (never lowers it). */
        fun syncGenerationCount(context: Context, serverCount: Int) {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val current = prefs.getInt(KEY_GENERATION_COUNT, 0)
            val merged = GenerationLimit.merge(current, serverCount)
            if (merged != current) prefs.edit().putInt(KEY_GENERATION_COUNT, merged).apply()
        }

        fun isPremiumUser(context: Context): Boolean {
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            return prefs.getBoolean("is_premium", false)
        }

        fun setPremiumUser(context: Context, premium: Boolean) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit().putBoolean("is_premium", premium).apply()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Every screen is on the dark theme, so the bars always get light icons. The default style follows the phone's
        // light/dark setting instead, which puts dark icons on the navy background when the phone is in light mode.
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT)
        )

        RatingKit.trackAppOpen(this)

        inAppUpdate = InAppUpdateManager(
            activity = this,
            canInterrupt = { UpdateInterruptGuard.canInterrupt() },
            onDownloaded = { updateReadyTick++ },
        )

        // Only on a real start: a recreated activity still carries the notification's intent.
        if (savedInstanceState == null) noteNotificationTap(intent)

        setContent {
            VibeBuildTheme {
                Box(Modifier.fillMaxSize()) {
                    AppContentWithPaywallGate()
                    UpdateReadySnackbar(updateReadyTick, onRestart = { inAppUpdate.completeUpdate() })
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        inAppUpdate.onResume()
    }

    override fun onPause() {
        inAppUpdate.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        inAppUpdate.onDestroy()
        super.onDestroy()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        noteNotificationTap(intent)
    }

    private fun noteNotificationTap(intent: Intent?) {
        // Reopened from the recent-apps list: the old notification's extras are still on the intent.
        if (intent != null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        PushOpen.offer(PushOpen.parse(intent?.getStringExtra(PushOpen.EXTRA_PROJECT_ID), intent?.getStringExtra(PushOpen.EXTRA_KIND), intent?.getStringExtra(PushOpen.EXTRA_TOKEN)))
    }

    /** "Update ready" with a Restart action, shown when Play has finished downloading an update (again on each resume while it waits). */
    @Composable
    private fun BoxScope.UpdateReadySnackbar(tick: Int, onRestart: () -> Unit) {
        val host = remember { SnackbarHostState() }
        val message = stringResource(R.string.update_ready)
        val action = stringResource(R.string.update_restart)
        LaunchedEffect(tick) {
            if (tick > 0) {
                val result = host.showSnackbar(message, actionLabel = action, duration = SnackbarDuration.Indefinite)
                if (result == SnackbarResult.ActionPerformed) onRestart()
            }
        }
        // Sits above the bottom navigation bar of the main screen.
        SnackbarHost(host, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 80.dp))
    }

    @Composable
    private fun AppContentWithPaywallGate() {
        // The app is free for everyone: no entitlement check, no limit gate, straight to the app.
        if (Monetization.ALL_FREE) {
            VibeBuildNavGraph()
            return
        }

        var isPremium by remember { mutableStateOf<Boolean?>(null) }
        var generationCount by remember { mutableIntStateOf(getGenerationCount(this@MainActivity)) }

        // Check subscription status via RevenueCat. Uses restorePurchasesWith
        // rather than a plain getCustomerInfo() — after a reinstall or
        // cleared app data RevenueCat starts as a brand-new anonymous user
        // (until VibeBuildApplication logs it in as the signed-in Supabase
        // user) with no purchase history even though Google Play Billing
        // still knows the account owns an active subscription. restore
        // re-syncs Play Store purchases to the current RC user before
        // reporting entitlements, so a real purchaser doesn't see the
        // paywall again after a reinstall without manually finding the
        // Restore button. Confirmed bug 2026-08-04, not hypothetical: this
        // is exactly what happens after any app-data-clearing device event.
        LaunchedEffect(Unit) {
            Purchases.sharedInstance.restorePurchasesWith(
                onError = { error ->
                    Log.e(TAG, "Error restoring/checking entitlements: ${error.message}")
                    // Don't downgrade — use cached value so offline purchase still works
                    isPremium = isPremiumUser(this@MainActivity)
                },
                onSuccess = { customerInfo ->
                    val hasPro = customerInfo.entitlements["pro"]?.isActive == true
                    val hasTeam = customerInfo.entitlements["team"]?.isActive == true
                    val hasAny = customerInfo.entitlements.active.isNotEmpty()
                    val isActive = hasPro || hasTeam || hasAny
                    isPremium = isActive
                    setPremiumUser(this@MainActivity, isActive)
                    Log.d(TAG, "RC entitlements after restore: active=${customerInfo.entitlements.active.keys}, isPremium=$isActive")
                }
            )
        }

        // Signing in switches RevenueCat from the anonymous user to the Supabase user, which can reveal an entitlement the launch
        // restore did not see. Only ever unlocks here; a downgrade is picked up by the next launch check.
        DisposableEffect(Unit) {
            Purchases.sharedInstance.updatedCustomerInfoListener = UpdatedCustomerInfoListener { customerInfo ->
                if (customerInfo.entitlements.active.isNotEmpty()) {
                    setPremiumUser(this@MainActivity, true)
                    isPremium = true
                }
            }
            onDispose { Purchases.sharedInstance.removeUpdatedCustomerInfoListener() }
        }

        // The local build counter is reset by clearing the app's data, so once the user is signed in take the server's project count
        // as a floor. Waits for the session (a fresh install signs in after this screen starts) and gives up quietly offline.
        LaunchedEffect(Unit) {
            repeat(SYNC_ATTEMPTS) {
                val uid = authRepository.currentUser?.uid
                if (uid != null) {
                    val count = runCatching { projectRepository.countMyProjects(uid) }.getOrNull()
                    if (count != null) {
                        syncGenerationCount(this@MainActivity, count)
                        generationCount = getGenerationCount(this@MainActivity)
                        return@LaunchedEffect
                    }
                }
                kotlinx.coroutines.delay(SYNC_RETRY_MS)
            }
        }

        // The launch gate must never leave a blank screen: if the store does not answer (no Play Billing, slow network), use the last
        // known subscription status after a few seconds and carry on.
        LaunchedEffect(Unit) {
            kotlinx.coroutines.delay(STATUS_TIMEOUT_MS)
            if (isPremium == null) isPremium = isPremiumUser(this@MainActivity)
        }

        val premium = isPremium
        if (premium == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = VibePurple) }
            return
        }

        val shouldShowPaywall = GenerationLimit.isOverLimit(premium, generationCount)

        if (shouldShowPaywall) {
            PaywallHost(
                placement = "hard_paywall",
                hardGate = true,
                onUnlocked = { isPremium = true },
                onDismiss = {}
            )
        } else {
            VibeBuildNavGraph()
        }
    }
}
