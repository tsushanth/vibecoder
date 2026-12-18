package com.kreativekoala.vibecoder.util

/**
 * The win-back offer: Google Play's developer-determined offer tagged [TAG] (some days free, then the normal monthly price, card
 * required, renews unless cancelled). Ported from ScribeAI (utils/WinbackOffer.kt) for RevenueCat's subscription options. Google
 * Play returns this offer to every app that asks, and RevenueCat's default option prefers the longest free trial, so:
 *  - the normal paywall purchase never uses it ([standardOptionId] and [standardFreeDays] leave it out), and
 *  - it is offered only when the server says this account is eligible (GET /api/offers/winback, [isEligible]) and is found by its
 *    tag, never by its place in Google Play's list ([pick]).
 * Plain types only, so all of it is unit-tested without the SDK; ui/paywall/PlayOffers.kt maps RevenueCat's types onto these.
 */
object WinbackOffer {
    const val TAG = "winback14"
    /** RevenueCat's own tag for an offer its default-option logic must skip (SubscriptionOptions.RC_IGNORE_OFFER_TAG). */
    const val RC_IGNORE_TAG = "rc-ignore-offer"

    /** The events POST /api/offers/winback/events accepts. */
    const val EVENT_SHOWN = "offer_shown"
    const val EVENT_CLICKED = "offer_clicked"
    const val EVENT_ACCEPTED = "offer_accepted"
    const val EVENT_DISMISSED = "offer_dismissed"
    const val EVENT_PURCHASE_FAILED = "purchase_failed"

    data class Phase(val priceAmountMicros: Long, val billingPeriod: String, val formattedPrice: String)
    /** One subscription option: [id] is RevenueCat's option id ("basePlan" or "basePlan:offer"). */
    data class Candidate(val id: String, val tags: List<String>, val phases: List<Phase>)

    /** What the card says, and the option that opens Google Play's purchase screen for this offer. */
    data class Terms(val freeDays: Int, val price: String, val optionId: String)

    fun isWinback(offer: Candidate): Boolean = TAG in offer.tags

    /** Every option except the win-back one, in Google Play's order. */
    fun standard(offers: List<Candidate>): List<Candidate> = offers.filterNot(::isWinback)

    /** True only for a successful answer that offers exactly this tag. The server answers eligible:false whenever its Pro gate is off. */
    fun isEligible(success: Boolean?, eligible: Boolean?, offerTag: String?): Boolean =
        success == true && eligible == true && offerTag == TAG

    /** The option tagged [TAG] made of exactly one free phase then a paid monthly phase, or null. */
    fun pick(offers: List<Candidate>): Terms? {
        val offer = offers.firstOrNull(::isWinback) ?: return null
        if (offer.phases.size != 2) return null
        val (free, paid) = offer.phases
        if (free.priceAmountMicros != 0L || paid.priceAmountMicros <= 0L || paid.billingPeriod != "P1M") return null
        val days = periodToDays(free.billingPeriod) ?: return null
        return Terms(days, paid.formattedPrice, offer.id)
    }

    /**
     * The option the normal purchase buys. While RevenueCat's default option ([defaultId]) is not the win-back offer it is kept, so
     * nothing changes for a product without that offer. Otherwise the best other option: a clean free trial (longest first), then a
     * plain base plan, then anything else with a paid phase; RevenueCat's ignore tag is skipped too. Null when no such option exists:
     * the purchase is then refused rather than falling back to the win-back offer.
     */
    fun standardOptionId(offers: List<Candidate>, defaultId: String?): String? {
        val default = offers.firstOrNull { it.id == defaultId }
        if (default != null && !isWinback(default)) return default.id
        if (default == null && defaultId != null && offers.none(::isWinback)) return defaultId
        val usable = standard(offers).filter { o -> RC_IGNORE_TAG !in o.tags && o.phases.any { it.priceAmountMicros > 0 } }
        fun tier(o: Candidate): Int {
            val paid = o.phases.count { it.priceAmountMicros > 0 }
            val free = o.phases.count { it.priceAmountMicros == 0L }
            return when {
                free == 1 && paid == 1 && freeDays(o) != null -> 0
                free == 0 && paid == 1 -> 1
                else -> 2
            }
        }
        return usable.withIndex().sortedWith(
            compareBy<IndexedValue<Candidate>> { tier(it.value) }.thenByDescending { freeDays(it.value) ?: 0 }.thenBy { it.index }
        ).firstOrNull()?.value?.id
    }

    /** Free days of the option [standardOptionId] picks, for the paywall's plan label; null when it has no free trial. */
    fun standardFreeDays(offers: List<Candidate>, defaultId: String?): Int? {
        val id = standardOptionId(offers, defaultId) ?: return null
        return offers.firstOrNull { it.id == id }?.let(::freeDays)
    }

    private fun freeDays(o: Candidate): Int? = o.phases.firstOrNull { it.priceAmountMicros == 0L }?.let { periodToDays(it.billingPeriod) }

    /** ISO-8601 period (P14D, P2W, P1M) to days; a month counts as 30. Null if malformed or zero. */
    fun periodToDays(period: String): Int? {
        val m = Regex("^P(?:(\\d+)Y)?(?:(\\d+)M)?(?:(\\d+)W)?(?:(\\d+)D)?$").matchEntire(period) ?: return null
        if (m.groupValues.drop(1).all { it.isEmpty() }) return null
        val (y, mo, w, d) = m.groupValues.drop(1).map { it.toLongOrNull() ?: 0L }
        val days = y * 365 + mo * 30 + w * 7 + d
        return if (days in 1..Int.MAX_VALUE) days.toInt() else null
    }
}
