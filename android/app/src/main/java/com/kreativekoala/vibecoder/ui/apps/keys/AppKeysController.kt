package com.kreativekoala.vibecoder.ui.apps.keys

import com.kreativekoala.vibecoder.data.model.SecretsResponse
import com.kreativekoala.vibecoder.data.repository.SecretsApi
import com.kreativekoala.vibecoder.data.repository.SecretsFailure
import com.kreativekoala.vibecoder.data.repository.SecretsResult
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.net.URI

enum class KeysLoad { LOADING, READY, HIDDEN, ERROR }

const val STRIPE_SECRET_KEY = "STRIPE_SECRET_KEY"

/** One key an app needs (or has): never a value. */
data class KeyRow(val name: String, val usedBy: List<String>, val purpose: String?, val isSet: Boolean)

enum class KeysError { UNAUTHORIZED, FORBIDDEN, RATE_LIMITED, STORE_DOWN, INVALID_VALUE, NETWORK, OTHER }

enum class KeyNoteKind { SAVED, REMOVED }
data class KeyNote(val name: String, val kind: KeyNoteKind)

/** Stripe Connect states from the server's `pay.connect` (contract states 1-3). */
enum class ConnectStatus { NOT_CONNECTED, PENDING, CONNECTED }

data class AppKeysState(
    val load: KeysLoad = KeysLoad.LOADING,
    val rows: List<KeyRow> = emptyList(),
    val hasPay: Boolean = false,
    val payWebhookUrl: String? = null,
    /** The Stripe secret key is stored (from the server's `pay.ready`, or the stored-key list on an older server). */
    val payReady: Boolean = false,
    /** Checkouts that failed in the last 7 days while no key was stored; null when unknown. */
    val failedCheckouts7d: Int? = null,
    /** From `pay.connect`; null when the server does not offer Connect (switch off, or an older server): the manual steps then. */
    val connect: ConnectStatus? = null,
    val connectTestMode: Boolean = false,
    /** A Connect call answered connect_disabled: hide the Connect UI and fall back to the manual steps. */
    val connectDisabled: Boolean = false,
    val connectBusy: Boolean = false,
    val confirmingDisconnect: Boolean = false,
    /** A checked Stripe URL for the screen to open once; cleared by [AppKeysController.onConnectUrlOpened]. */
    val connectUrl: String? = null,
    val connectError: KeysError? = null,
    /** Text the creator is typing, by key name. Memory only: never saved, logged or sent anywhere but the save call. */
    val drafts: Map<String, String> = emptyMap(),
    val replacing: String? = null,
    val confirmingRemove: String? = null,
    val busy: String? = null,
    val note: KeyNote? = null,
    val error: KeysError? = null
) {
    val total get() = rows.size
    val missing get() = rows.count { !it.isSet }
    private val stripeKeyStored get() = rows.any { it.name == STRIPE_SECRET_KEY && it.isSet }
    /** Connect is offered for this app and not switched off. */
    val connectActive get() = load == KeysLoad.READY && hasPay && connect != null && !connectDisabled
    /** "Payments are off" notice with the 3 manual steps (PR #407): only while Connect is not offered. */
    val showPayBanner get() = load == KeysLoad.READY && hasPay && !connectActive && !payReady && !stripeKeyStored
    /** "Connect with Stripe" notice (states 1 and 2); a creator on the manual key path who can already take payments does not see it. */
    val showConnectBanner get() = connectActive && connect != ConnectStatus.CONNECTED && !payReady && !stripeKeyStored
    /** "Stripe connected" row with Disconnect (state 3). */
    val showConnectedRow get() = connectActive && connect == ConnectStatus.CONNECTED
    // a state is easy to log by accident; keep the typed values out of it
    override fun toString() = "AppKeysState(load=$load, rows=${rows.size}, busy=$busy, error=$error)"
}

/**
 * Framework-free state machine for the "App keys" section of a project. Inject a fake [SecretsApi] and a TestScope in unit tests.
 * A key's value only ever lives in [AppKeysState.drafts] until the save call succeeds, then it is dropped.
 */
class AppKeysController(
    private val api: SecretsApi,
    private val scope: CoroutineScope
) {
    private val _state = MutableStateFlow(AppKeysState())
    val state: StateFlow<AppKeysState> = _state.asStateFlow()

    private var projectId: String? = null
    /** Set when a Stripe URL was handed to the screen; the next resume reloads the list. */
    private var awaitingReturn = false

    fun load(projectId: String, force: Boolean = false) {
        if (!force && this.projectId == projectId && _state.value.load != KeysLoad.ERROR) return
        this.projectId = projectId
        awaitingReturn = false
        _state.update { AppKeysState(load = KeysLoad.LOADING) }
        fetch(projectId, quiet = false)
    }

    /** Reloads without blanking the section (after Stripe, or after a disconnect). */
    private fun refresh() {
        val id = projectId ?: return
        if (_state.value.load != KeysLoad.READY) { load(id, force = true); return }
        fetch(id, quiet = true)
    }

    private fun fetch(projectId: String, quiet: Boolean) {
        scope.launch {
            when (val r = api.list(projectId)) {
                is SecretsResult.Ok -> _state.update { prev ->
                    val next = readyState(r.value, connectDisabled = quiet && prev.connectDisabled)
                    // keep the card open state and typed values across a quiet reload
                    if (quiet && next.load == KeysLoad.READY) next.copy(drafts = prev.drafts, replacing = prev.replacing) else next
                }
                is SecretsResult.Failed -> _state.update {
                    when {
                        // no key support for this app, or not the creator's app: nothing to show either way
                        r.failure == SecretsFailure.Unavailable || r.failure == SecretsFailure.Forbidden -> AppKeysState(load = KeysLoad.HIDDEN)
                        quiet -> it.copy(connectBusy = false, error = r.failure.toError())
                        else -> AppKeysState(load = KeysLoad.ERROR, error = r.failure.toError())
                    }
                }
            }
        }
    }

    private fun readyState(resp: SecretsResponse, connectDisabled: Boolean): AppKeysState {
        val set = resp.secrets.orEmpty().mapNotNull { it.name }.toSet()
        val required = resp.required.orEmpty().mapNotNull { req ->
            req.name?.let { KeyRow(it, req.connectors.orEmpty(), req.purpose, it in set) }
        }
        val known = required.map { it.name }.toSet()
        val extras = set.filter { it !in known }.sorted().map { KeyRow(it, emptyList(), null, true) }
        val rows = required + extras
        val pay = resp.pay
        val connect = pay?.connect?.let { c ->
            when {
                c.connected != true -> ConnectStatus.NOT_CONNECTED
                c.chargesEnabled != true -> ConnectStatus.PENDING
                else -> ConnectStatus.CONNECTED
            }
        }
        // an app that needs no key, has none stored and is not offered Connect has nothing to show
        if (rows.isEmpty() && (connect == null || connectDisabled)) return AppKeysState(load = KeysLoad.HIDDEN)
        return AppKeysState(
            load = KeysLoad.READY, rows = rows, hasPay = pay != null, payWebhookUrl = pay?.webhookUrl,
            payReady = pay?.ready == true || STRIPE_SECRET_KEY in set,
            failedCheckouts7d = pay?.failedCheckouts7d?.takeIf { it >= 0 },
            connect = connect, connectTestMode = pay?.connect?.livemode == false, connectDisabled = connectDisabled
        )
    }

    fun retry() { projectId?.let { load(it, force = true) } }

    fun onDraftChanged(name: String, text: String) =
        _state.update { it.copy(drafts = it.drafts + (name to text), error = null, note = null) }

    fun startReplace(name: String) = _state.update { it.copy(replacing = name, confirmingRemove = null, error = null, note = null) }

    fun cancelEdit(name: String) = _state.update {
        it.copy(replacing = if (it.replacing == name) null else it.replacing, drafts = it.drafts - name, error = null)
    }

    fun save(name: String) {
        val id = projectId ?: return
        val s = _state.value
        if (s.busy != null || s.rows.none { it.name == name }) return
        // pasted keys often carry a trailing newline or space
        val value = s.drafts[name].orEmpty().trim()
        if (value.isEmpty() || value.length > MAX_VALUE) { _state.update { it.copy(error = KeysError.INVALID_VALUE) }; return }
        _state.update { it.copy(busy = name, error = null, note = null, confirmingRemove = null) }
        scope.launch {
            when (val r = api.set(id, name, value)) {
                is SecretsResult.Ok -> _state.update {
                    it.copy(
                        rows = it.rows.map { row -> if (row.name == name) row.copy(isSet = true) else row },
                        drafts = it.drafts - name, replacing = null, busy = null, note = KeyNote(name, KeyNoteKind.SAVED)
                    )
                }
                // the draft stays so the creator can retry without retyping
                is SecretsResult.Failed -> _state.update { it.copy(busy = null, error = r.failure.toError()) }
            }
        }
    }

    fun askRemove(name: String) = _state.update { it.copy(confirmingRemove = name, replacing = null, error = null, note = null) }

    fun cancelRemove() = _state.update { it.copy(confirmingRemove = null) }

    fun confirmRemove(name: String) {
        val id = projectId ?: return
        val s = _state.value
        if (s.busy != null || s.confirmingRemove != name) return
        _state.update { it.copy(busy = name, error = null, note = null) }
        scope.launch {
            when (val r = api.remove(id, name)) {
                is SecretsResult.Ok -> _state.update {
                    it.copy(
                        rows = it.rows.map { row -> if (row.name == name) row.copy(isSet = false) else row },
                        confirmingRemove = null, busy = null, note = KeyNote(name, KeyNoteKind.REMOVED)
                    )
                }
                is SecretsResult.Failed -> _state.update { it.copy(busy = null, confirmingRemove = null, error = r.failure.toError()) }
            }
        }
    }

    /** "Connect with Stripe": asks the server for an onboarding link and hands it to the screen only if it is a Stripe https URL. */
    fun startConnect() {
        val id = projectId ?: return
        val s = _state.value
        if (!s.connectActive || s.connectBusy || s.busy != null) return
        _state.update { it.copy(connectBusy = true, connectError = null, error = null, note = null) }
        scope.launch {
            when (val r = api.startConnect(id)) {
                is SecretsResult.Ok -> {
                    if (isStripeUrl(r.value)) {
                        awaitingReturn = true
                        _state.update { it.copy(connectBusy = false, connectUrl = r.value) }
                    } else {
                        _state.update { it.copy(connectBusy = false, connectError = KeysError.OTHER) }
                    }
                }
                is SecretsResult.Failed -> onConnectFailure(r.failure)
            }
        }
    }

    /** The screen opened (or failed to open) [AppKeysState.connectUrl]. */
    fun onConnectUrlOpened(opened: Boolean = true) {
        if (!opened) awaitingReturn = false
        _state.update { it.copy(connectUrl = null, connectError = if (opened) it.connectError else KeysError.OTHER) }
    }

    /** The screen came back to the foreground: after a trip to Stripe, reload so the new connection state shows. */
    fun onResume() {
        if (!awaitingReturn) return
        awaitingReturn = false
        refresh()
    }

    fun askDisconnect() = _state.update { if (it.showConnectedRow) it.copy(confirmingDisconnect = true, connectError = null) else it }

    fun cancelDisconnect() = _state.update { it.copy(confirmingDisconnect = false) }

    fun confirmDisconnect() {
        val id = projectId ?: return
        val s = _state.value
        if (!s.confirmingDisconnect || s.connectBusy) return
        _state.update { it.copy(connectBusy = true, connectError = null) }
        scope.launch {
            when (val r = api.disconnect(id)) {
                is SecretsResult.Ok -> {
                    _state.update { it.copy(confirmingDisconnect = false) }
                    refresh()
                }
                is SecretsResult.Failed -> onConnectFailure(r.failure)
            }
        }
    }

    private fun onConnectFailure(f: SecretsFailure) {
        if (f == SecretsFailure.Unavailable) {
            // connect_disabled (or the app is gone): drop the Connect UI and reload, so the manual steps and keys come back
            _state.update { it.copy(connectDisabled = true, connectBusy = false, confirmingDisconnect = false) }
            refresh()
            return
        }
        _state.update {
            it.copy(
                connectBusy = false, confirmingDisconnect = false,
                // 502 here means Stripe did not answer, not the key store
                connectError = if (f == SecretsFailure.StoreDown) KeysError.OTHER else f.toError()
            )
        }
    }

    /** Drops every typed value, for when the screen goes away. */
    fun clearDrafts() = _state.update { it.copy(drafts = emptyMap(), replacing = null) }

    private fun SecretsFailure.toError() = when (this) {
        SecretsFailure.Unauthorized -> KeysError.UNAUTHORIZED
        SecretsFailure.Forbidden -> KeysError.FORBIDDEN
        SecretsFailure.RateLimited -> KeysError.RATE_LIMITED
        SecretsFailure.StoreDown -> KeysError.STORE_DOWN
        SecretsFailure.InvalidValue -> KeysError.INVALID_VALUE
        SecretsFailure.Network -> KeysError.NETWORK
        SecretsFailure.Unavailable, is SecretsFailure.Other -> KeysError.OTHER
    }

    companion object {
        const val MAX_VALUE = 4096

        /** Only https links on stripe.com (connect.stripe.com or a subdomain) are opened; anything else is refused. */
        fun isStripeUrl(url: String): Boolean {
            val u = runCatching { URI(url.trim()) }.getOrNull() ?: return false
            if (!u.scheme.equals("https", ignoreCase = true) || u.rawUserInfo != null) return false
            if (u.port != -1 && u.port != 443) return false
            val host = u.host?.lowercase()?.trimEnd('.') ?: return false
            return host == "connect.stripe.com" || host.endsWith(".stripe.com")
        }
    }
}
