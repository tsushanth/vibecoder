package com.kreativekoala.vibecoder.ui.apps.keys

import com.kreativekoala.vibecoder.data.model.RequiredSecret
import com.kreativekoala.vibecoder.data.model.SecretInfo
import com.kreativekoala.vibecoder.data.model.SecretsConnectInfo
import com.kreativekoala.vibecoder.data.model.SecretsPayInfo
import com.kreativekoala.vibecoder.data.model.SecretsResponse
import com.kreativekoala.vibecoder.data.repository.SecretsApi
import com.kreativekoala.vibecoder.data.repository.SecretsFailure
import com.kreativekoala.vibecoder.data.repository.SecretsResult
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class AppKeysControllerTest {
    private class FakeApi : SecretsApi {
        var listResult: SecretsResult<SecretsResponse> = SecretsResult.Ok(SecretsResponse())
        var setResult: SecretsResult<Unit> = SecretsResult.Ok(Unit)
        var removeResult: SecretsResult<Unit> = SecretsResult.Ok(Unit)
        var setGate: CompletableDeferred<Unit>? = null
        val listCalls = mutableListOf<String>()
        val setCalls = mutableListOf<Triple<String, String, String>>()
        val removeCalls = mutableListOf<Pair<String, String>>()
        override suspend fun list(projectId: String): SecretsResult<SecretsResponse> { listCalls += projectId; return listResult }
        override suspend fun set(projectId: String, name: String, value: String): SecretsResult<Unit> {
            setCalls += Triple(projectId, name, value); setGate?.await(); return setResult
        }
        override suspend fun remove(projectId: String, name: String): SecretsResult<Unit> { removeCalls += projectId to name; return removeResult }
        var startResult: SecretsResult<String> = SecretsResult.Ok("https://connect.stripe.com/setup/s/acct_1/abc")
        var disconnectResult: SecretsResult<Unit> = SecretsResult.Ok(Unit)
        val startCalls = mutableListOf<String>()
        val disconnectCalls = mutableListOf<String>()
        override suspend fun startConnect(projectId: String): SecretsResult<String> { startCalls += projectId; return startResult }
        override suspend fun disconnect(projectId: String): SecretsResult<Unit> { disconnectCalls += projectId; return disconnectResult }
    }

    private fun response(required: List<Pair<String, List<String>>>, set: List<String> = emptyList(), pay: String? = null) = SecretsResponse(
        secrets = set.map { SecretInfo(it, "2026-10-07T00:00:00Z") },
        required = required.map { RequiredSecret(it.first, it.second, null) },
        pay = pay?.let { SecretsPayInfo(it) }
    )

    private fun TestScope.ready(api: FakeApi, required: List<Pair<String, List<String>>> = listOf("WEATHER_KEY" to listOf("weather"), "MAPS_KEY" to listOf("maps")), set: List<String> = emptyList()): AppKeysController {
        api.listResult = SecretsResult.Ok(response(required, set))
        val c = AppKeysController(api, this)
        c.load("proj-1"); advanceUntilIdle()
        return c
    }

    @Test fun load_mergesRequiredWithStoredAndKeepsExtrasLast() = runTest {
        val c = ready(FakeApi(), listOf("B_KEY" to listOf("b"), "A_KEY" to listOf("a")), set = listOf("A_KEY", "OLD_KEY"))
        val s = c.state.value
        assertEquals(KeysLoad.READY, s.load)
        assertEquals(listOf("B_KEY", "A_KEY", "OLD_KEY"), s.rows.map { it.name })
        assertEquals(listOf(false, true, true), s.rows.map { it.isSet })
        assertEquals(listOf("a"), s.rows[1].usedBy)
        assertEquals(1, s.missing); assertEquals(3, s.total)
    }

    @Test fun load_payInfoShowsWebhookUrl() = runTest {
        val api = FakeApi(); api.listResult = SecretsResult.Ok(response(listOf("STRIPE_SECRET_KEY" to listOf("pay")), pay = "https://p.example/app/pay/webhook"))
        val c = AppKeysController(api, this); c.load("proj-1"); advanceUntilIdle()
        assertTrue(c.state.value.hasPay); assertEquals("https://p.example/app/pay/webhook", c.state.value.payWebhookUrl)
    }

    private fun payResponse(set: List<String> = emptyList(), ready: Boolean? = null, failed: Int? = null) = SecretsResponse(
        secrets = set.map { SecretInfo(it, "t") },
        required = listOf(RequiredSecret("STRIPE_SECRET_KEY", listOf("pay"), null), RequiredSecret("STRIPE_WEBHOOK_SECRET", listOf("pay"), null)),
        pay = SecretsPayInfo("https://p.example/app/pay/webhook", ready, failed)
    )

    @Test fun payBanner_shownWhileTheStripeKeyIsMissing_withTheTriedCount() = runTest {
        val api = FakeApi(); api.listResult = SecretsResult.Ok(payResponse(ready = false, failed = 3))
        val c = AppKeysController(api, this); c.load("proj-1"); advanceUntilIdle()
        assertTrue(c.state.value.showPayBanner); assertEquals(3, c.state.value.failedCheckouts7d)
    }

    @Test fun payBanner_hiddenWhenReady_orKeyStored_orOldServer_orNoPay() = runTest {
        val ready = FakeApi(); ready.listResult = SecretsResult.Ok(payResponse(ready = true))
        val a = AppKeysController(ready, this); a.load("p"); advanceUntilIdle(); assertFalse(a.state.value.showPayBanner)
        val stored = FakeApi(); stored.listResult = SecretsResult.Ok(payResponse(set = listOf("STRIPE_SECRET_KEY")))
        val b = AppKeysController(stored, this); b.load("p"); advanceUntilIdle(); assertFalse(b.state.value.showPayBanner)
        val old = FakeApi(); old.listResult = SecretsResult.Ok(payResponse())
        val c = AppKeysController(old, this); c.load("p"); advanceUntilIdle()
        assertTrue("an older server without ready still shows it while the key is missing", c.state.value.showPayBanner); assertNull(c.state.value.failedCheckouts7d)
        val noPay = FakeApi(); noPay.listResult = SecretsResult.Ok(response(listOf("WEATHER_KEY" to listOf("weather"))))
        val d = AppKeysController(noPay, this); d.load("p"); advanceUntilIdle(); assertFalse(d.state.value.showPayBanner)
    }

    @Test fun payBanner_goesAwayOnceTheKeyIsSaved() = runTest {
        val api = FakeApi(); api.listResult = SecretsResult.Ok(payResponse(ready = false, failed = 1))
        val c = AppKeysController(api, this); c.load("proj-1"); advanceUntilIdle()
        c.onDraftChanged("STRIPE_SECRET_KEY", listOf("sk", "test", "x".repeat(24)).joinToString("_")); c.save("STRIPE_SECRET_KEY"); advanceUntilIdle()
        assertFalse(c.state.value.showPayBanner)
    }

    @Test fun load_hiddenWhenAppHasNoKeyOrKeySupportIsOff() = runTest {
        val none = FakeApi(); none.listResult = SecretsResult.Ok(SecretsResponse(emptyList(), emptyList(), null))
        val a = AppKeysController(none, this); a.load("p"); advanceUntilIdle(); assertEquals(KeysLoad.HIDDEN, a.state.value.load)
        val off = FakeApi(); off.listResult = SecretsResult.Failed(SecretsFailure.Unavailable)
        val b = AppKeysController(off, this); b.load("p"); advanceUntilIdle(); assertEquals(KeysLoad.HIDDEN, b.state.value.load)
        val notMine = FakeApi(); notMine.listResult = SecretsResult.Failed(SecretsFailure.Forbidden)
        val c = AppKeysController(notMine, this); c.load("p"); advanceUntilIdle(); assertEquals(KeysLoad.HIDDEN, c.state.value.load)
    }

    @Test fun load_failureShowsErrorAndRetryReloads() = runTest {
        val api = FakeApi(); api.listResult = SecretsResult.Failed(SecretsFailure.StoreDown)
        val c = AppKeysController(api, this); c.load("p"); advanceUntilIdle()
        assertEquals(KeysLoad.ERROR, c.state.value.load); assertEquals(KeysError.STORE_DOWN, c.state.value.error)
        api.listResult = SecretsResult.Ok(response(listOf("K_KEY" to listOf("k"))))
        c.retry(); advanceUntilIdle()
        assertEquals(KeysLoad.READY, c.state.value.load); assertEquals(2, api.listCalls.size)
    }

    @Test fun load_sameProjectTwiceDoesNotRefetch() = runTest {
        val api = FakeApi(); val c = ready(api)
        c.load("proj-1"); advanceUntilIdle()
        assertEquals(1, api.listCalls.size)
    }

    @Test fun save_sendsTrimmedValueThenDropsTheDraftAndMarksSet() = runTest {
        val api = FakeApi(); val c = ready(api)
        c.onDraftChanged("WEATHER_KEY", "  sk-123\n")
        c.save("WEATHER_KEY"); advanceUntilIdle()
        assertEquals(listOf(Triple("proj-1", "WEATHER_KEY", "sk-123")), api.setCalls)
        val s = c.state.value
        assertTrue(s.rows.first { it.name == "WEATHER_KEY" }.isSet)
        assertTrue(s.drafts.isEmpty()); assertNull(s.busy); assertNull(s.replacing)
        assertEquals(KeyNote("WEATHER_KEY", KeyNoteKind.SAVED), s.note)
    }

    @Test fun save_failureKeepsTheDraftSoNothingIsRetyped() = runTest {
        val api = FakeApi(); val c = ready(api)
        api.setResult = SecretsResult.Failed(SecretsFailure.Network)
        c.onDraftChanged("MAPS_KEY", "abc"); c.save("MAPS_KEY"); advanceUntilIdle()
        val s = c.state.value
        assertEquals(KeysError.NETWORK, s.error); assertEquals("abc", s.drafts["MAPS_KEY"]); assertNull(s.busy)
        assertFalse(s.rows.first { it.name == "MAPS_KEY" }.isSet)
    }

    @Test fun save_blankOrTooLongIsRefusedWithoutACall() = runTest {
        val api = FakeApi(); val c = ready(api)
        c.onDraftChanged("MAPS_KEY", "   \n"); c.save("MAPS_KEY"); advanceUntilIdle()
        assertEquals(KeysError.INVALID_VALUE, c.state.value.error)
        c.onDraftChanged("MAPS_KEY", "x".repeat(AppKeysController.MAX_VALUE + 1)); c.save("MAPS_KEY"); advanceUntilIdle()
        assertEquals(KeysError.INVALID_VALUE, c.state.value.error)
        c.onDraftChanged("MAPS_KEY", "x".repeat(AppKeysController.MAX_VALUE)); c.save("MAPS_KEY"); advanceUntilIdle()
        assertEquals(1, api.setCalls.size)
        assertEquals(0, api.setCalls.count { it.third.isBlank() })
    }

    @Test fun save_whileAnotherSaveIsRunningIsIgnored() = runTest {
        val api = FakeApi(); val c = ready(api); api.setGate = CompletableDeferred()
        c.onDraftChanged("WEATHER_KEY", "one"); c.onDraftChanged("MAPS_KEY", "two")
        c.save("WEATHER_KEY"); advanceUntilIdle()
        assertEquals("WEATHER_KEY", c.state.value.busy)
        c.save("MAPS_KEY"); c.save("WEATHER_KEY"); advanceUntilIdle()
        assertEquals(1, api.setCalls.size)
        api.setGate!!.complete(Unit); advanceUntilIdle()
        assertNull(c.state.value.busy)
    }

    @Test fun save_aKeyTheAppDoesNotListIsIgnored() = runTest {
        val api = FakeApi(); val c = ready(api)
        c.onDraftChanged("OTHER_KEY", "v"); c.save("OTHER_KEY"); advanceUntilIdle()
        assertTrue(api.setCalls.isEmpty())
    }

    @Test fun remove_needsAConfirmationFirst() = runTest {
        val api = FakeApi(); val c = ready(api, set = listOf("WEATHER_KEY"))
        c.confirmRemove("WEATHER_KEY"); advanceUntilIdle()
        assertTrue(api.removeCalls.isEmpty())
        c.askRemove("WEATHER_KEY"); c.cancelRemove(); c.confirmRemove("WEATHER_KEY"); advanceUntilIdle()
        assertTrue(api.removeCalls.isEmpty())
        c.askRemove("WEATHER_KEY"); c.confirmRemove("WEATHER_KEY"); advanceUntilIdle()
        assertEquals(listOf("proj-1" to "WEATHER_KEY"), api.removeCalls)
        val s = c.state.value
        assertFalse(s.rows.first { it.name == "WEATHER_KEY" }.isSet); assertNull(s.confirmingRemove)
        assertEquals(KeyNote("WEATHER_KEY", KeyNoteKind.REMOVED), s.note)
    }

    @Test fun confirming_aDifferentKeyThanTheOneAskedIsIgnored() = runTest {
        val api = FakeApi(); val c = ready(api, set = listOf("WEATHER_KEY", "MAPS_KEY"))
        c.askRemove("WEATHER_KEY"); c.confirmRemove("MAPS_KEY"); advanceUntilIdle()
        assertTrue(api.removeCalls.isEmpty())
    }

    @Test fun remove_failureKeepsTheKeySetAndReportsTheError() = runTest {
        val api = FakeApi(); val c = ready(api, set = listOf("WEATHER_KEY"))
        api.removeResult = SecretsResult.Failed(SecretsFailure.Unauthorized)
        c.askRemove("WEATHER_KEY"); c.confirmRemove("WEATHER_KEY"); advanceUntilIdle()
        assertTrue(c.state.value.rows.first { it.name == "WEATHER_KEY" }.isSet)
        assertEquals(KeysError.UNAUTHORIZED, c.state.value.error); assertNull(c.state.value.busy)
    }

    @Test fun cancelEdit_dropsTheDraft_andClearDraftsDropsAll() = runTest {
        val c = ready(FakeApi(), set = listOf("WEATHER_KEY"))
        c.startReplace("WEATHER_KEY"); c.onDraftChanged("WEATHER_KEY", "secret-a"); c.onDraftChanged("MAPS_KEY", "secret-b")
        c.cancelEdit("WEATHER_KEY")
        assertNull(c.state.value.replacing); assertNull(c.state.value.drafts["WEATHER_KEY"]); assertEquals("secret-b", c.state.value.drafts["MAPS_KEY"])
        c.clearDrafts(); assertTrue(c.state.value.drafts.isEmpty())
    }

    @Test fun aTypedValueNeverShowsUpWhenTheStateIsPrinted() = runTest {
        val c = ready(FakeApi())
        c.onDraftChanged("WEATHER_KEY", "super-secret-value")
        assertFalse(c.state.value.toString().contains("super-secret-value"))
    }

    // ---- Stripe Connect (pay.connect) ----

    /** With Connect on, `required` no longer lists the Stripe keys; [extraRequired] stands for an app that also needs other keys. */
    private fun connectResponse(
        connected: Boolean = false, charges: Boolean = false, live: Boolean? = false, ready: Boolean = false, failed: Int? = 2,
        extraRequired: List<String> = emptyList(), set: List<String> = emptyList()
    ) = SecretsResponse(
        secrets = set.map { SecretInfo(it, "t") },
        required = extraRequired.map { RequiredSecret(it, listOf("x"), null) },
        pay = SecretsPayInfo("https://p.example/app/pay/webhook", ready, failed, SecretsConnectInfo(connected, charges, connected, live))
    )

    private fun TestScope.connectReady(api: FakeApi, resp: SecretsResponse = connectResponse()): AppKeysController {
        api.listResult = SecretsResult.Ok(resp)
        val c = AppKeysController(api, this); c.load("proj-1"); advanceUntilIdle()
        return c
    }

    @Test fun connect_absent_keepsTheManualStepsExactly() = runTest {
        val api = FakeApi(); api.listResult = SecretsResult.Ok(payResponse(ready = false, failed = 3))
        val c = AppKeysController(api, this); c.load("proj-1"); advanceUntilIdle()
        val s = c.state.value
        assertNull(s.connect); assertFalse(s.connectActive)
        assertTrue(s.showPayBanner); assertFalse(s.showConnectBanner); assertFalse(s.showConnectedRow)
    }

    @Test fun connect_parsedFromJson_withAndWithoutConnect() {
        val gson = com.google.gson.Gson()
        val with = gson.fromJson("""{"pay":{"webhookUrl":"w","ready":false,"failedCheckouts7d":3,"connect":{"connected":true,"chargesEnabled":false,"detailsSubmitted":true,"livemode":false}}}""", SecretsResponse::class.java)
        assertEquals(SecretsConnectInfo(true, false, true, false), with.pay?.connect)
        val without = gson.fromJson("""{"pay":{"webhookUrl":"w","ready":false}}""", SecretsResponse::class.java)
        assertNull(without.pay?.connect)
    }

    @Test fun connect_state1_notConnected_showsOneButtonInsteadOfTheSteps_evenWithNoKeyRows() = runTest {
        val c = connectReady(FakeApi())
        val s = c.state.value
        assertEquals("an app that sells things but needs no key still shows the Connect notice", KeysLoad.READY, s.load)
        assertEquals(ConnectStatus.NOT_CONNECTED, s.connect); assertTrue(s.rows.isEmpty())
        assertTrue(s.showConnectBanner); assertFalse(s.showPayBanner); assertFalse(s.showConnectedRow)
        assertEquals(2, s.failedCheckouts7d)
    }

    @Test fun connect_state2_pendingShowsTheSameButton() = runTest {
        val c = connectReady(FakeApi(), connectResponse(connected = true, charges = false))
        assertEquals(ConnectStatus.PENDING, c.state.value.connect)
        assertTrue(c.state.value.showConnectBanner); assertFalse(c.state.value.showPayBanner)
    }

    @Test fun connect_state3_connectedShowsTheRowAndNoBanner_withTestMode() = runTest {
        val c = connectReady(FakeApi(), connectResponse(connected = true, charges = true, ready = true, live = false))
        val s = c.state.value
        assertEquals(ConnectStatus.CONNECTED, s.connect)
        assertTrue(s.showConnectedRow); assertFalse(s.showConnectBanner); assertFalse(s.showPayBanner); assertTrue(s.connectTestMode)
        val live = connectReady(FakeApi(), connectResponse(connected = true, charges = true, ready = true, live = true))
        assertFalse(live.state.value.connectTestMode)
    }

    @Test fun connect_manualKeyAlreadyStored_showsNoConnectBanner() = runTest {
        val c = connectReady(FakeApi(), connectResponse(ready = true, extraRequired = listOf("STRIPE_SECRET_KEY"), set = listOf("STRIPE_SECRET_KEY")))
        assertFalse(c.state.value.showConnectBanner); assertFalse(c.state.value.showPayBanner)
    }

    @Test fun connect_noPayAndNoKeys_staysHidden() = runTest {
        val api = FakeApi(); api.listResult = SecretsResult.Ok(SecretsResponse(emptyList(), emptyList(), null))
        val c = AppKeysController(api, this); c.load("p"); advanceUntilIdle()
        assertEquals(KeysLoad.HIDDEN, c.state.value.load)
    }

    @Test fun start_emitsTheStripeUrl_onceThenReloadsOnResume() = runTest {
        val api = FakeApi(); val c = connectReady(api)
        c.onResume(); advanceUntilIdle()
        assertEquals("no reload on resume before a trip to Stripe", 1, api.listCalls.size)
        c.startConnect(); advanceUntilIdle()
        assertEquals(listOf("proj-1"), api.startCalls)
        assertEquals("https://connect.stripe.com/setup/s/acct_1/abc", c.state.value.connectUrl)
        assertFalse(c.state.value.connectBusy)
        c.onConnectUrlOpened(true)
        assertNull(c.state.value.connectUrl)
        // the creator finished onboarding in the browser
        api.listResult = SecretsResult.Ok(connectResponse(connected = true, charges = true, ready = true))
        c.onResume(); advanceUntilIdle()
        assertEquals(2, api.listCalls.size)
        assertEquals("a quiet reload keeps the section on screen", KeysLoad.READY, c.state.value.load)
        assertTrue(c.state.value.showConnectedRow)
        c.onResume(); advanceUntilIdle()
        assertEquals("only one reload per trip", 2, api.listCalls.size)
    }

    @Test fun start_noBrowserReportsAnErrorAndDoesNotReloadOnResume() = runTest {
        val api = FakeApi(); val c = connectReady(api)
        c.startConnect(); advanceUntilIdle()
        c.onConnectUrlOpened(false)
        assertNull(c.state.value.connectUrl); assertEquals(KeysError.OTHER, c.state.value.connectError)
        c.onResume(); advanceUntilIdle()
        assertEquals(1, api.listCalls.size)
    }

    @Test fun start_refusesUrlsThatAreNotStripeHttps() = runTest {
        for (bad in listOf("http://connect.stripe.com/setup", "https://evil.example/connect.stripe.com", "https://connect.stripe.com.evil.example/x",
                "https://stripe.com.evil.example/", "https://notstripe.com/", "https://user@connect.stripe.com/", "javascript:alert(1)", "intent://connect.stripe.com#Intent;end", "")) {
            val api = FakeApi(); api.startResult = SecretsResult.Ok(bad)
            val c = connectReady(api); c.startConnect(); advanceUntilIdle()
            assertNull(bad, c.state.value.connectUrl); assertEquals(bad, KeysError.OTHER, c.state.value.connectError)
        }
        assertTrue(AppKeysController.isStripeUrl("https://connect.stripe.com/setup/s/x"))
        assertTrue(AppKeysController.isStripeUrl("https://dashboard.stripe.com/x"))
        assertTrue(AppKeysController.isStripeUrl("HTTPS://Connect.Stripe.com/x"))
        assertFalse(AppKeysController.isStripeUrl("https://connect.stripe.com:8443/x"))
    }

    @Test fun start_isIgnoredWithoutConnect_orWhileBusy() = runTest {
        val api = FakeApi(); api.listResult = SecretsResult.Ok(payResponse(ready = false))
        val c = AppKeysController(api, this); c.load("p"); advanceUntilIdle()
        c.startConnect(); advanceUntilIdle()
        assertTrue(api.startCalls.isEmpty())
    }

    @Test fun start_errorsShowAShortMessage() = runTest {
        val api = FakeApi(); val c = connectReady(api)
        api.startResult = SecretsResult.Failed(SecretsFailure.RateLimited)
        c.startConnect(); advanceUntilIdle()
        assertEquals(KeysError.RATE_LIMITED, c.state.value.connectError); assertFalse(c.state.value.connectBusy)
        api.startResult = SecretsResult.Failed(SecretsFailure.StoreDown)
        c.startConnect(); advanceUntilIdle()
        assertEquals("stripe_unavailable is not a key store problem", KeysError.OTHER, c.state.value.connectError)
        assertTrue(c.state.value.showConnectBanner)
    }

    @Test fun connectDisabled_fallsBackToTheManualSteps() = runTest {
        val api = FakeApi(); val c = connectReady(api, connectResponse(extraRequired = listOf("WEATHER_KEY")))
        api.startResult = SecretsResult.Failed(SecretsFailure.Unavailable)
        // the server still says connect on the reload (stale), but the switch is off: stay on the manual steps
        c.startConnect(); advanceUntilIdle()
        val s = c.state.value
        assertTrue(s.connectDisabled); assertFalse(s.connectActive)
        assertFalse(s.showConnectBanner); assertFalse(s.showConnectedRow); assertTrue(s.showPayBanner)
        assertNull(s.connectError); assertEquals(2, api.listCalls.size)
        assertEquals(KeysLoad.READY, s.load)
    }

    @Test fun disconnect_needsConfirmation_thenDeletesAndReloads() = runTest {
        val api = FakeApi(); val c = connectReady(api, connectResponse(connected = true, charges = true, ready = true))
        c.confirmDisconnect(); advanceUntilIdle()
        assertTrue(api.disconnectCalls.isEmpty())
        c.askDisconnect(); c.cancelDisconnect(); c.confirmDisconnect(); advanceUntilIdle()
        assertTrue(api.disconnectCalls.isEmpty())
        c.askDisconnect(); assertTrue(c.state.value.confirmingDisconnect)
        api.listResult = SecretsResult.Ok(connectResponse())
        c.confirmDisconnect(); advanceUntilIdle()
        assertEquals(listOf("proj-1"), api.disconnectCalls)
        val s = c.state.value
        assertFalse(s.confirmingDisconnect); assertFalse(s.connectBusy); assertEquals(2, api.listCalls.size)
        assertEquals(ConnectStatus.NOT_CONNECTED, s.connect); assertTrue(s.showConnectBanner)
    }

    @Test fun disconnect_askIsIgnoredUnlessConnected() = runTest {
        val c = connectReady(FakeApi())
        c.askDisconnect(); assertFalse(c.state.value.confirmingDisconnect)
    }

    @Test fun disconnect_failureKeepsTheConnectedRowAndReports() = runTest {
        val api = FakeApi(); val c = connectReady(api, connectResponse(connected = true, charges = true, ready = true))
        api.disconnectResult = SecretsResult.Failed(SecretsFailure.Network)
        c.askDisconnect(); c.confirmDisconnect(); advanceUntilIdle()
        val s = c.state.value
        assertEquals(KeysError.NETWORK, s.connectError); assertTrue(s.showConnectedRow); assertFalse(s.confirmingDisconnect)
        assertEquals(1, api.listCalls.size)
    }

    @Test fun disconnect_connectDisabledFallsBack() = runTest {
        val api = FakeApi(); val c = connectReady(api, connectResponse(connected = true, charges = true, ready = true, extraRequired = listOf("WEATHER_KEY")))
        api.disconnectResult = SecretsResult.Failed(SecretsFailure.Unavailable)
        c.askDisconnect(); c.confirmDisconnect(); advanceUntilIdle()
        assertTrue(c.state.value.connectDisabled); assertFalse(c.state.value.showConnectedRow); assertFalse(c.state.value.confirmingDisconnect)
    }
}
