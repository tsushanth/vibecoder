package com.kreativekoala.vibecoder.analytics

import android.content.Context
import com.kreativekoala.vibecoder.BuildConfig
import com.kreativekoala.vibecoder.lifecycle.LifecycleSender
import com.kreativekoala.vibecoder.lifecycle.RatingCounters
import com.kreativekoala.vibecoder.lifecycle.SendOutcome
import java.util.concurrent.Executors

/**
 * Where a new install stops on the way to its first app (activation push 2026-12-27). The server's app_events start only after
 * sign-in, so the steps before it (landing, an idea typed, Get started) were invisible. These are id-free counters in Supabase
 * app_lifecycle.prompt_counters (app "vibebuild", family "pulse", the same wire and key as [RatingCounters]): each send adds 1 to a
 * (day, trigger) row. No install id, no user id, no text; the body carries only the trigger name, the UTC day and the device facts
 * LifecycleSender adds for robot filtering. Robots and non-Play installs get ".robot", our *.prtest builds ".prtest" on the trigger.
 *
 * Funnel steps ([STEPS]) are sent at most once per install, so a day's count is a number of installs. Installs that existed before
 * this release send the name with "_upd", so the new-user funnel is not mixed with old users. A step that could not be sent
 * (offline, 5xx) stays pending and is sent on the next app start. Taps ([TAPS]) are plain counts, sent every time, fire and forget.
 * Debug builds send nothing.
 */
object ActivationSteps {
    // Once per install, in funnel order.
    const val FIRST_OPEN = "act_first_open"
    const val IDEA_TYPED = "act_landing_idea_typed"
    const val CTA_WITH_IDEA = "act_landing_cta_idea"
    const val CTA_PLAIN = "act_landing_cta_plain"
    const val SIGNED_IN = "act_signed_in"
    const val IDEA_RESUMED = "act_idea_resumed"
    const val BUILD_STARTED = "act_build_started"
    const val CORE_DONE = "act_core_done"
    val STEPS = listOf(FIRST_OPEN, IDEA_TYPED, CTA_WITH_IDEA, CTA_PLAIN, SIGNED_IN, IDEA_RESUMED, BUILD_STARTED, CORE_DONE)

    // Every time.
    const val EXAMPLE_TAP = "act_example_tap" // a landing example card filled the box
    const val STARTER_TAP = "act_starter_tap" // a template or idea chip on the Create screen filled the box
    const val IDEA_RESUME_BLOCKED = "act_idea_resume_blocked" // a saved idea was put back but did not start (the check refused it)
    val TAPS = setOf(EXAMPLE_TAP, STARTER_TAP, IDEA_RESUME_BLOCKED)

    private const val PREFS = "activation_steps"

    interface Store {
        fun get(key: String): String?
        fun put(key: String, value: String)
    }

    /** Pure once-per-install logic (unit tested). [send] returns true when a trigger is done with (sent, or refused for good). */
    class Tracker(private val store: Store, private val send: (String) -> Boolean) {
        /** Decides once whether this install is fresh (installed with this tracking) or an older install that updated. */
        fun start(freshInstall: Boolean) {
            if (store.get(KEY_FRESH) == null) store.put(KEY_FRESH, if (freshInstall) "1" else "0")
            step(FIRST_OPEN)
        }

        /** Marks [name] (one of [STEPS]) and sends everything pending. A step already marked is not sent again. */
        fun step(name: String) {
            if (name !in STEPS) return
            if (store.get(KEY_FRESH) == null) store.put(KEY_FRESH, "0")
            if (store.get(name) == null) store.put(name, PENDING)
            flush()
        }

        fun trigger(base: String): String = if (store.get(KEY_FRESH) == "1") base else base + "_upd"

        fun flush() {
            for (base in STEPS) {
                if (store.get(base) == PENDING && send(trigger(base))) store.put(base, SENT)
            }
        }

        companion object {
            const val KEY_FRESH = "fresh"
            const val PENDING = "pending"
            const val SENT = "sent"
        }
    }

    private val io = Executors.newSingleThreadExecutor { r -> Thread(r, "activation-steps").apply { isDaemon = true } }
    @Volatile private var tracker: Tracker? = null
    @Volatile private var sender: ((String) -> Boolean)? = null

    /** Call once from Application.onCreate (after LifecycleSender.extras is set). Never throws, never blocks. */
    fun start(context: Context) {
        try {
            if (BuildConfig.DEBUG) return
            val http = LifecycleSender(BuildConfig.LIFECYCLE_BASE_URL, BuildConfig.LIFECYCLE_APP_KEY)
            if (!http.configured) return
            val app = context.applicationContext
            val robot = try { com.kreativekoala.ratingkit.RobotDevice.reason(app) } catch (_: Throwable) { null }
            val prtest = app.packageName.endsWith(".prtest")
            val send: (String) -> Boolean = { trigger ->
                val body = RatingCounters.body(RatingCounters.tag(trigger, robot, prtest) to "shown", System.currentTimeMillis())
                http.post(LifecycleSender.SIGNAL, body) != SendOutcome.RETRY_LATER
            }
            sender = send
            val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val store = object : Store {
                override fun get(key: String): String? = prefs.getString(key, null)
                override fun put(key: String, value: String) { prefs.edit().putString(key, value).apply() }
            }
            val t = Tracker(store, send)
            tracker = t
            val fresh = try {
                val pi = app.packageManager.getPackageInfo(app.packageName, 0)
                pi.firstInstallTime == pi.lastUpdateTime
            } catch (_: Throwable) { false }
            io.execute { try { t.start(fresh) } catch (_: Throwable) {} }
        } catch (_: Throwable) {
        }
    }

    /** A funnel step (one of [STEPS]) was reached. Safe from any thread; never throws. */
    fun step(name: String) {
        val t = tracker ?: return
        try { io.execute { try { t.step(name) } catch (_: Throwable) {} } } catch (_: Throwable) {}
    }

    /** A tap (one of [TAPS]); counted every time. */
    fun tap(name: String) {
        if (name !in TAPS) return
        val s = sender ?: return
        try { io.execute { try { s(name) } catch (_: Throwable) {} } } catch (_: Throwable) {}
    }
}
