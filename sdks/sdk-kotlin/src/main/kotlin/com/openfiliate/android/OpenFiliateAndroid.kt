package com.openfiliate.android

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

private fun JSONObject.optNullableString(key: String): String? {
    if (isNull(key)) return null
    val raw = optString(key, "")
    return if (raw.isEmpty() || raw == "null") null else raw
}

data class RewardPayload(
    val mobileOfferingKey: String? = null,
    val appleOfferIdentifier: String? = null,
    val googlePlayOfferId: String? = null,
    val discountLabel: String? = null,
    val subscriberAttributes: Map<String, String> = emptyMap(),
)

data class IdentifyResult(
    val attributed: Boolean,
    val customerId: String? = null,
    val affiliateId: String? = null,
    val appleAppAccountTokenUuid: String? = null,
    val googleObfuscatedAccountId: String? = null,
)

data class RedeemResult(
    val valid: Boolean,
    val code: String?,
    val redemptionId: String?,
    val discountLabel: String?,
    val buyerDiscountLabel: String?,
    val mobileOfferingKey: String?,
    val appleOfferIdentifier: String? = null,
    val googlePlayOfferId: String? = null,
    val appleAppAccountTokenUuid: String? = null,
    val googleObfuscatedAccountId: String? = null,
    val rewardPayload: RewardPayload? = null,
    val reason: String? = null,
)

/**
 * Official Android / Kotlin SDK for OpenFiliate creator promo codes & Google Play Billing RTDN attribution.
 *
 * Only a publishable key (`of_pk_...`) is accepted: a secret key (`of_sk_...`) or OAuth token
 * (`of_oat_...`) throws [IllegalArgumentException], because anyone can unpack an app and read it.
 */
class OpenFiliateAndroid(
    private val publishableKey: String,
    private val endpoint: String = "https://t.openfiliate.com",
) {
    init {
        val k = publishableKey.trim()
        require(!k.startsWith("of_sk_") && !k.startsWith("of_oat_")) {
            "OpenFiliate: a secret key or OAuth token can't be used in an app. Anyone can unpack your app and read it. " +
                "Use your publishable key (of_pk_...) here, and keep secret keys on your server."
        }
    }

    companion object {
        /**
         * Derives a privacy-safe <=64-char Google Play `obfuscatedExternalAccountId` matching `@openfiliate/core` `deriveGoogleObfuscatedAccountId`.
         */
        fun deriveGoogleObfuscatedAccountId(appUserId: String): String {
            val clean = appUserId.trim()
            if (clean.matches(Regex("^[a-zA-Z0-9_-]{1,64}$")) && !clean.contains("@")) {
                return clean
            }
            val digest = MessageDigest.getInstance("SHA-256")
                .digest("openfiliate:gplay:$clean".toByteArray(Charsets.UTF_8))
            return digest.joinToString("") { "%02x".format(it) }
        }

        fun obfuscatedAccountId(appUserId: String): String = deriveGoogleObfuscatedAccountId(appUserId)

        /**
         * Kept for source compatibility. The server derives the Play Billing account id from the
         * app user id alone, so this must return exactly the same value as the single-argument
         * overload — a differently seeded hash would never match a purchase on the server.
         */
        @Deprecated("Use obfuscatedAccountId(appUserId)", ReplaceWith("obfuscatedAccountId(appUserId)"))
        @Suppress("UNUSED_PARAMETER")
        fun obfuscatedAccountId(orgId: String, programId: String, appUserId: String): String =
            deriveGoogleObfuscatedAccountId(appUserId)
    }

    private fun postJson(path: String, payload: JSONObject): JSONObject {
        val conn = (URL("${endpoint.trimEnd('/')}/$path").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            instanceFollowRedirects = false
            connectTimeout = 8000
            readTimeout = 8000
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("X-OpenFiliate-Publishable-Key", publishableKey)
            setRequestProperty("Authorization", "Bearer $publishableKey")
        }
        return try {
            conn.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            val raw = (if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream)
                ?.bufferedReader()?.use { it.readText() } ?: "{}"
            runCatching { JSONObject(raw) }.getOrElse {
                JSONObject().put("valid", false).put("reason", "http_${conn.responseCode}")
            }
        } finally {
            conn.disconnect()
        }
    }

    /**
     * @param identitySignature HMAC-SHA256(identify secret, appUserId) computed on your server;
     *   required when the program turns on signed identify.
     */
    @JvmOverloads
    suspend fun identifyCustomer(appUserId: String, email: String? = null, identitySignature: String? = null): IdentifyResult =
        withContext(Dispatchers.IO) {
            val payload = JSONObject().put("externalId", appUserId)
            if (!email.isNullOrBlank()) payload.put("email", email)
            if (!identitySignature.isNullOrBlank()) payload.put("identitySignature", identitySignature)
            val json = postJson("v1/sdk/customers/identify", payload)
            IdentifyResult(
                attributed = json.optBoolean("attributed", false),
                customerId = json.optNullableString("customerId"),
                affiliateId = json.optNullableString("affiliateId"),
                appleAppAccountTokenUuid = json.optNullableString("appleAppAccountTokenUuid"),
                googleObfuscatedAccountId = json.optNullableString("googleObfuscatedAccountId")
                    ?: deriveGoogleObfuscatedAccountId(appUserId),
            )
        }

    @JvmOverloads
    suspend fun redeemCode(rawCode: String, appUserId: String, identitySignature: String? = null): RedeemResult = withContext(Dispatchers.IO) {
        val code = rawCode.trim().uppercase()
        val payload = JSONObject()
            .put("code", code)
            .put("customerExternalId", appUserId)
            .put("appUserId", appUserId)
            .put("platform", "android")
        if (!identitySignature.isNullOrBlank()) payload.put("identitySignature", identitySignature)
        val json = postJson("v1/sdk/coupons/redeem", payload)
        val customer = json.optJSONObject("customer")
        val rewardObj = json.optJSONObject("rewardPayload")
        val attrsObj = rewardObj?.optJSONObject("subscriberAttributes")
        val attrs = mutableMapOf<String, String>()
        if (attrsObj != null) {
            val attrsJson: JSONObject = attrsObj
            attrsJson.keys().forEach { k ->
                attrsJson.optNullableString(k)?.let { v -> attrs[k] = v }
            }
        }
        val parsedReward = rewardObj?.let {
            RewardPayload(
                mobileOfferingKey = it.optNullableString("mobileOfferingKey"),
                appleOfferIdentifier = it.optNullableString("appleOfferIdentifier"),
                googlePlayOfferId = it.optNullableString("googlePlayOfferId"),
                discountLabel = it.optNullableString("discountLabel"),
                subscriberAttributes = attrs,
            )
        }
        val label = json.optNullableString("discountLabel")
            ?: json.optNullableString("buyerDiscountLabel")
            ?: parsedReward?.discountLabel
        val offeringKey = json.optNullableString("mobileOfferingKey") ?: parsedReward?.mobileOfferingKey
        val appleOffer = json.optNullableString("appleOfferIdentifier") ?: parsedReward?.appleOfferIdentifier
        val gplayOffer = json.optNullableString("googlePlayOfferId") ?: parsedReward?.googlePlayOfferId
        val appleToken = json.optNullableString("appleAppAccountTokenUuid")
            ?: customer?.optNullableString("appleAppAccountTokenUuid")
        val googleId = json.optNullableString("googleObfuscatedAccountId")
            ?: customer?.optNullableString("googleObfuscatedAccountId")
            ?: deriveGoogleObfuscatedAccountId(appUserId)

        RedeemResult(
            valid = json.optBoolean("valid", false),
            code = json.optNullableString("code"),
            redemptionId = json.optNullableString("redemptionId") ?: json.optNullableString("couponId"),
            discountLabel = label,
            buyerDiscountLabel = label,
            mobileOfferingKey = offeringKey,
            appleOfferIdentifier = appleOffer,
            googlePlayOfferId = gplayOffer,
            appleAppAccountTokenUuid = appleToken,
            googleObfuscatedAccountId = googleId,
            rewardPayload = parsedReward,
            reason = json.optNullableString("reason"),
        )
    }

    suspend fun redeemCoupon(rawCode: String, appUserId: String, identitySignature: String? = null): RedeemResult =
        redeemCode(rawCode, appUserId, identitySignature)
}
