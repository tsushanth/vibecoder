package com.kreativekoala.vibecoder.ui.paywall

import android.app.Activity
import com.kreativekoala.vibecoder.util.WinbackOffer
import com.revenuecat.purchases.Package
import com.revenuecat.purchases.PurchaseParams
import com.revenuecat.purchases.models.StoreProduct
import com.revenuecat.purchases.models.SubscriptionOption

/**
 * RevenueCat's subscription options mapped onto [WinbackOffer]'s plain types. Every purchase in the app goes through
 * [standardPurchaseParams] or [winbackPurchaseParams], so the normal paywall never buys the win-back offer (tag winback14).
 */
internal object PlayOffers {
    private fun SubscriptionOption.toCandidate() = WinbackOffer.Candidate(
        id = id,
        tags = tags,
        phases = pricingPhases.map { WinbackOffer.Phase(it.price.amountMicros, it.billingPeriod.iso8601, it.price.formatted) }
    )

    private fun StoreProduct.options(): List<SubscriptionOption> = subscriptionOptions.orEmpty()

    private fun StoreProduct.hasWinback(): Boolean = options().any { WinbackOffer.TAG in it.tags }

    /**
     * The normal purchase. A product without the win-back offer is bought exactly as before (RevenueCat's default option). Otherwise
     * the best other option is bought explicitly. Null when the product has nothing but the win-back offer: no purchase then.
     */
    fun standardPurchaseParams(activity: Activity, pkg: Package): PurchaseParams? {
        val product = pkg.product
        if (!product.hasWinback()) return PurchaseParams.Builder(activity, pkg).build()
        val options = product.options()
        val id = WinbackOffer.standardOptionId(options.map { it.toCandidate() }, product.defaultOption?.id) ?: return null
        val option = options.firstOrNull { it.id == id } ?: return null
        return PurchaseParams.Builder(activity, option).build()
    }

    /** Free days the normal purchase starts with, for the plan label. Unchanged for a product without the win-back offer. */
    fun standardTrialPeriod(product: StoreProduct): Pair<String?, Int>? {
        if (!product.hasWinback()) {
            val free = product.subscriptionOptions?.freeTrial?.freePhase?.billingPeriod ?: return null
            return free.unit?.name to free.value
        }
        val days = WinbackOffer.standardFreeDays(product.options().map { it.toCandidate() }, product.defaultOption?.id) ?: return null
        return "DAY" to days
    }

    /** True when the normal purchase of [product] starts with a free trial (for the trial-started event). */
    fun standardHasTrial(product: StoreProduct): Boolean = standardTrialPeriod(product) != null

    /** The win-back offer found by its tag in any of [packages], with its terms; null when Google Play did not return it here. */
    fun winback(packages: List<Package>): Pair<SubscriptionOption, WinbackOffer.Terms>? {
        for (pkg in packages) {
            val options = pkg.product.options()
            val terms = WinbackOffer.pick(options.map { it.toCandidate() }) ?: continue
            val option = options.firstOrNull { it.id == terms.optionId } ?: continue
            return option to terms
        }
        return null
    }

    /**
     * The win-back purchase. The offer was chosen for this account by our server, so it is marked personalized (EU consumer law:
     * Google Play then tells the buyer the price was personalized). RevenueCat 9.22.2 has PurchaseParams.Builder.isPersonalizedPrice.
     */
    fun winbackPurchaseParams(activity: Activity, option: SubscriptionOption): PurchaseParams =
        PurchaseParams.Builder(activity, option).isPersonalizedPrice(true).build()
}
