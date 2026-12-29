package com.kreativekoala.vibecoder.util

import android.app.Activity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.currentStateAsState
import kotlinx.coroutines.delay

/**
 * Runs a remembered success moment ([EnjoyMoment.Pending]) on the screen that shows its result, once [EnjoyMoment.ready] has held
 * for [EnjoyMoment.DWELL_MS]. Any change (the screen pauses, loses focus to a share sheet or dialog, starts work) restarts the wait.
 * [onResumed] runs on each ON_RESUME so a moment waiting for the person to come back from another app can run.
 */
@Composable
fun EnjoyMomentEffect(
    pending: EnjoyMoment.Pending?,
    previewVisible: Boolean,
    resultVisible: Boolean,
    busy: Boolean,
    dialogOpen: Boolean,
    onResumed: () -> Unit,
    onHandled: () -> Unit,
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val lifecycleState by lifecycleOwner.lifecycle.currentStateAsState()
    val focused = LocalWindowInfo.current.isWindowFocused
    val resumedCallback by rememberUpdatedState(onResumed)
    val handledCallback by rememberUpdatedState(onHandled)

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME) resumedCallback() }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val screen = EnjoyMoment.Screen(
        resumed = lifecycleState.isAtLeast(Lifecycle.State.RESUMED),
        focused = focused,
        previewVisible = previewVisible,
        resultVisible = resultVisible,
        busy = busy,
        dialogOpen = dialogOpen,
    )
    val ready = EnjoyMoment.ready(pending, screen)
    LaunchedEffect(ready, pending) {
        val moment = pending ?: return@LaunchedEffect
        if (!ready) return@LaunchedEffect
        delay(EnjoyMoment.DWELL_MS)
        (context as? Activity)?.let { EnjoyPrompt.onSuccess(it, moment.placement) }
        handledCallback()
    }
}
