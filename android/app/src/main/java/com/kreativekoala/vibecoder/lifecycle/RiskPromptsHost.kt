package com.kreativekoala.vibecoder.lifecycle

import android.content.Context
import android.os.Build
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.Locale

/** The question the screen should show now. */
data class ActivePrompt(val spec: PromptSpec, val daysAway: Long?)

/**
 * App-side glue for the questions: turns the app's real failure points into requests, lets [PromptPolicy] decide, holds the one
 * question the dialog should show, and sends the answer in the background (a body that cannot be sent now is kept for the next daily
 * run, for at most a week). Inert while the feature is off or not agreed to: every entry point returns at once.
 */
object RiskPrompts {
    private val _pending = MutableStateFlow<ActivePrompt?>(null)
    val pending: StateFlow<ActivePrompt?> = _pending.asStateFlow()

    @Volatile private var policy: PromptPolicy? = null

    /** The prompt last counted as shown, so a dialog that recomposes or comes back is not counted twice. */
    @Volatile private var shown: ActivePrompt? = null

    /**
     * A failure point or the return after a long absence. Also remembers the moment as the install's last error so the daily record
     * says what went wrong, even when the question is not asked. Safe to call from any thread.
     */
    fun onMoment(context: Context, trigger: String, daysAway: Long? = null) {
        if (!LifecycleReporter.enabled || trigger !in Moment.ALL) return
        if (trigger in Moment.FAILURES) LifecycleReporter.onError(trigger)
        val spec = PromptSpecs.of(trigger) ?: return
        val p = policy(context) ?: return
        // Only queued here. It counts as shown (and "shown" is sent) in [onShown], when the dialog is really on screen: the return
        // question is raised at launch, before sign-in, and must not be used up if the person never gets past sign-in.
        if (_pending.value != null || !p.canAsk(trigger, System.currentTimeMillis())) return
        _pending.value = ActivePrompt(spec, daysAway)
    }

    /** The dialog for [prompt] is on screen. Counts it once; if the policy refuses (another was already shown this launch), drops it. */
    fun onShown(context: Context, prompt: ActivePrompt) {
        if (prompt === shown) return
        if (!LifecycleReporter.enabled) return
        val p = policy(context) ?: return
        if (!p.markShown(prompt.spec.trigger, System.currentTimeMillis())) {
            _pending.compareAndSet(prompt, null)
            return
        }
        shown = prompt
        enqueueOrSend(context, SignalPayload.event(prompt.spec, "shown"))
    }

    /** The person picked an answer. [chip] must be one of the question's chips; anything else sends nothing. */
    fun answer(context: Context, chip: String, note: String?) {
        val a = _pending.value ?: return
        _pending.value = null
        if (!LifecycleReporter.enabled) return
        val body = SignalPayload.answer(
            a.spec, chip, note, LifecycleReporter.installId(), LifecycleReporter.lastScreen(), LifecycleReporter.lastError(),
            com.kreativekoala.vibecoder.BuildConfig.LIFECYCLE_VERSION, Build.VERSION.SDK_INT, Locale.getDefault().toLanguageTag(), a.daysAway,
        ) ?: return
        enqueueOrSend(context, body)
        enqueueOrSend(context, SignalPayload.event(a.spec, "answered"))
    }

    /** "Not now" or closing the dialog: quiet for [PromptPolicy.SNOOZE_DAYS] days. */
    fun dismiss(context: Context) {
        val a = _pending.value ?: return
        _pending.value = null
        policy(context)?.onDismissed(System.currentTimeMillis())
        if (LifecycleReporter.enabled) enqueueOrSend(context, SignalPayload.event(a.spec, "dismissed"))
    }

    /** "Don't ask again". */
    fun never(context: Context) {
        val a = _pending.value ?: return
        _pending.value = null
        policy(context)?.onNever()
        if (LifecycleReporter.enabled) enqueueOrSend(context, SignalPayload.event(a.spec, "dismissed"))
    }

    /** The app went to the background: a question is never left waiting for later. */
    fun clearPending() { _pending.value = null }

    /** Sends what could not be sent earlier. Blocking network, so only from a background thread. */
    internal fun flushPending(context: Context) {
        val p = policy(context) ?: return
        val sender = LifecycleSender(com.kreativekoala.vibecoder.BuildConfig.LIFECYCLE_BASE_URL, com.kreativekoala.vibecoder.BuildConfig.LIFECYCLE_APP_KEY)
        if (!sender.configured) return
        val now = System.currentTimeMillis()
        for (item in p.takePending(now)) {
            when (sender.post(LifecycleSender.SIGNAL, item.body)) {
                SendOutcome.RETRY_LATER -> p.enqueue(item.body, item.createdMs)
                SendOutcome.DELETED -> { LifecycleReporter.onServerDeleted(); return }
                else -> {}
            }
        }
    }

    internal fun wipe(context: Context) {
        _pending.value = null
        (policy ?: PromptPolicy(FileJsonStore(LifecycleReporter.promptFile(context.applicationContext)))).wipe()
    }

    private fun enqueueOrSend(context: Context, body: String) {
        val app = context.applicationContext
        val p = policy(app) ?: return
        val sender = LifecycleSender(com.kreativekoala.vibecoder.BuildConfig.LIFECYCLE_BASE_URL, com.kreativekoala.vibecoder.BuildConfig.LIFECYCLE_APP_KEY)
        if (!sender.configured) return
        Thread {
            try {
                when (sender.post(LifecycleSender.SIGNAL, body)) {
                    SendOutcome.RETRY_LATER -> p.enqueue(body, System.currentTimeMillis())
                    SendOutcome.DELETED -> LifecycleReporter.onServerDeleted()
                    else -> {}
                }
            } catch (_: Throwable) {
            }
        }.apply { isDaemon = true }.start()
    }

    private fun policy(context: Context): PromptPolicy? {
        policy?.let { return it }
        return synchronized(this) { policy ?: PromptPolicy(FileJsonStore(LifecycleReporter.promptFile(context.applicationContext))).also { policy = it } }
    }
}
