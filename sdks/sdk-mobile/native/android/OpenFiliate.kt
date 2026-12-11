package com.openfiliate.sdk

import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLDecoder
import java.security.MessageDigest
import kotlin.coroutines.resume

data class OpenFiliateRedemption(
    val valid: Boolean,
    val code: String?,
    val discountLabel: String?,
    val customerId: String?,
    val googleObfuscatedAccountId: String?,
    val mobileOfferingKey: String?,
    val googlePlayOfferId: String?,
    val subscriberAttributes: Map<String, String>,
    val reason: String? = null
)

private fun JSONObject.optCleanString(key: String): String? {
    if (isNull(key)) return null
    val raw = optString(key, "")
    return if (raw.isEmpty() || raw == "null") null else raw
}

/**
 * Native Android Kotlin SDK for Google Play Billing v7 + Google Play Install Referrer + RevenueCat/Adapty attribution (Zero Advertising ID).
 */
object OpenFiliate {
    private const val PREFS_NAME = "com.openfiliate.sdk.prefs"
    private const val KEY_CLICK_ID = "active_click_id"
    private const val KEY_COUPON_CODE = "active_coupon_code"
    private const val KEY_INSTALL_REFERRER_CONSUMED = "install_referrer_consumed"

    @Volatile
    private var publishableKey: String = ""
    @Volatile
    private var endpoint: String = "https://t.openfiliate.com"
    @Volatile
    private var activeClickId: String? = null
    @Volatile
    private var activeCouponCode: String? = null
    @Volatile
    private var prefs: SharedPreferences? = null

    /**
     * Only a publishable key (`of_pk_...`) is accepted: a secret key (`of_sk_...`) or OAuth token
     * (`of_oat_...`) throws [IllegalArgumentException], because anyone can unpack an app and read it.
     */
    fun configure(
        publishableKey: String,
        endpoint: String = "https://t.openfiliate.com",
        context: Context? = null
    ) {
        val trimmedKey = publishableKey.trim()
        require(!trimmedKey.startsWith("of_sk_") && !trimmedKey.startsWith("of_oat_")) {
            "OpenFiliate: a secret key or OAuth token can't be used in an app. Anyone can unpack your app and read it. " +
                "Use your publishable key (of_pk_...) here, and keep secret keys on your server."
        }
        this.publishableKey = publishableKey
        this.endpoint = endpoint.trimEnd('/')
        if (context != null) {
            val sp = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            this.prefs = sp
            if (this.activeClickId == null) {
                this.activeClickId = sp.getString(KEY_CLICK_ID, null)
            }
            if (this.activeCouponCode == null) {
                this.activeCouponCode = sp.getString(KEY_COUPON_CODE, null)
            }
        }
    }

    private fun saveClickId(cid: String) {
        this.activeClickId = cid
        this.prefs?.edit()?.putString(KEY_CLICK_ID, cid)?.apply()
    }

    private fun saveCouponCode(code: String) {
        val norm = code.trim().uppercase()
        if (norm.isNotEmpty()) {
            this.activeCouponCode = norm
            this.prefs?.edit()?.putString(KEY_COUPON_CODE, norm)?.apply()
        }
    }

    private fun postJson(path: String, payload: JSONObject): JSONObject {
        val conn = (URL("$endpoint/$path").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            instanceFollowRedirects = false
            connectTimeout = 10_000
            readTimeout = 10_000
            setRequestProperty("Content-Type", "application/json")
            setRequestProperty("Authorization", "Bearer $publishableKey")
        }
        return try {
            conn.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            val stream = if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.bufferedReader()?.use { it.readText() } ?: "{}"
            runCatching { JSONObject(body) }.getOrElse {
                JSONObject().put("valid", false).put("reason", "http_${conn.responseCode}")
            }
        } finally {
            conn.disconnect()
        }
    }

    suspend fun trackClick(handle: String, landingUrl: String? = null, sub1: String? = null): String? =
        withContext(Dispatchers.IO) {
            val payload = JSONObject().put("handle", handle)
            if (landingUrl != null) payload.put("landingUrl", landingUrl)
            if (sub1 != null) payload.put("sub1", sub1)
            val json = postJson("v1/sdk/clicks", payload)
            val cid = json.optCleanString("clickId")
            if (cid != null) saveClickId(cid)
            cid
        }

    private fun parseReferrerParams(rawReferrer: String): Map<String, String> {
        val query = rawReferrer.trim().removePrefix("?")
        if (query.isEmpty()) return emptyMap()
        val params = mutableMapOf<String, String>()
        for (pair in query.split("&")) {
            val idx = pair.indexOf('=')
            if (idx > 0) {
                val k = runCatching { URLDecoder.decode(pair.substring(0, idx), "UTF-8") }.getOrDefault(pair.substring(0, idx))
                val v = runCatching { URLDecoder.decode(pair.substring(idx + 1), "UTF-8") }.getOrDefault(pair.substring(idx + 1))
                if (v.isNotBlank()) params[k] = v
            }
        }
        return params
    }

    private fun hasAttributionParams(params: Map<String, String>): Boolean {
        val handle = params["via"] ?: params["ref"] ?: params["aff"] ?: params["dub_id"] ?: params["utm_content"]
        val hasHandle = handle != null && !handle.startsWith("utm_")
        val hasDirectCid = (params["of_cid"] ?: params["_of_clk"]) != null
        val hasPromo = (params["promo"] ?: params["coupon"] ?: params["discount"]) != null
        return hasHandle || hasDirectCid || hasPromo
    }

    /**
     * Parses a Google Play Store `install_referrer` query string (`via=alex&promo=ALEX20&sub1=tiktok`)
     * and deterministically persists click/coupon attribution across process restarts.
     */
    suspend fun captureInstallReferrer(rawReferrer: String): String? =
        withContext(Dispatchers.IO) {
            val params = parseReferrerParams(rawReferrer)
            if (params.isEmpty()) return@withContext null
            val promo = params["promo"] ?: params["coupon"] ?: params["discount"]
            if (promo != null) saveCouponCode(promo)

            val directCid = params["of_cid"] ?: params["_of_clk"]
            if (directCid != null && directCid.matches(Regex("^[a-zA-Z0-9_-]{4,64}$"))) {
                saveClickId(directCid)
                return@withContext directCid
            }
            val handle = params["via"] ?: params["ref"] ?: params["aff"] ?: params["dub_id"] ?: params["utm_content"]
            if (handle != null && !handle.startsWith("utm_")) {
                return@withContext trackClick(handle, sub1 = params["sub1"] ?: params["utm_source"])
            }
            null
        }

    /**
     * Connects once on first install to Google Play's `InstallReferrerClient` (if `com.android.installreferrer:installreferrer`
     * is bundled in the host app) and captures deterministic store link-to-install attribution.
     */
    suspend fun consumePlayInstallReferrer(context: Context): String? {
        val sp = this.prefs ?: context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).also {
            this.prefs = it
        }
        if (sp.getBoolean(KEY_INSTALL_REFERRER_CONSUMED, false)) {
            return activeClickId
        }
        val (responseCode, rawReferrer) = withContext(Dispatchers.Main) {
            suspendCancellableCoroutine<Pair<Int, String?>> { cont ->
                try {
                    val clientCls = Class.forName("com.android.installreferrer.api.InstallReferrerClient")
                    val listenerCls = Class.forName("com.android.installreferrer.api.InstallReferrerStateListener")
                    val builder = clientCls.getMethod("newBuilder", Context::class.java).invoke(null, context.applicationContext)
                    val client = builder.javaClass.getMethod("build").invoke(builder)
                    val proxy = java.lang.reflect.Proxy.newProxyInstance(
                        listenerCls.classLoader,
                        arrayOf(listenerCls)
                    ) { proxyObj, method, args ->
                        when (method.name) {
                            "hashCode" -> System.identityHashCode(proxyObj)
                            "equals" -> (proxyObj === args?.getOrNull(0))
                            "toString" -> "OpenFiliateInstallReferrerListener"
                            "onInstallReferrerServiceDisconnected" -> {
                                if (cont.isActive) cont.resume(Pair(-1, null))
                                null
                            }
                            "onInstallReferrerSetupFinished" -> {
                                val code = args?.getOrNull(0) as? Int ?: -1
                                var refStr: String? = null
                                if (code == 0) {
                                    val details = runCatching { clientCls.getMethod("getInstallReferrer").invoke(client) }.getOrNull()
                                    refStr = details?.let {
                                        runCatching { it.javaClass.getMethod("getInstallReferrer").invoke(it) as? String }.getOrNull()
                                    }
                                }
                                runCatching { clientCls.getMethod("endConnection").invoke(client) }
                                if (cont.isActive) cont.resume(Pair(code, refStr))
                                null
                            }
                            else -> null
                        }
                    }
                    clientCls.getMethod("startConnection", listenerCls).invoke(client, proxy)
                } catch (_: Throwable) {
                    if (cont.isActive) cont.resume(Pair(-1, null))
                }
            }
        }

        if (responseCode == 1) {
            // FEATURE_NOT_SUPPORTED on device — never retry
            sp.edit().putBoolean(KEY_INSTALL_REFERRER_CONSUMED, true).apply()
            return null
        }
        if (responseCode != 0) {
            return null
        }
        if (rawReferrer.isNullOrBlank()) {
            sp.edit().putBoolean(KEY_INSTALL_REFERRER_CONSUMED, true).apply()
            return null
        }
        val params = parseReferrerParams(rawReferrer)
        if (!hasAttributionParams(params)) {
            sp.edit().putBoolean(KEY_INSTALL_REFERRER_CONSUMED, true).apply()
            return null
        }
        val cid = captureInstallReferrer(rawReferrer)
        if (cid != null || !activeCouponCode.isNullOrBlank()) {
            sp.edit().putBoolean(KEY_INSTALL_REFERRER_CONSUMED, true).apply()
        }
        return cid
    }

    /**
     * @param identitySignature HMAC-SHA256(identify secret, externalId) computed on your server;
     *   required when the program turns on signed identify.
     */
    @JvmOverloads
    suspend fun identifyCustomer(
        externalId: String,
        email: String? = null,
        couponCode: String? = null,
        identitySignature: String? = null
    ): Boolean =
        withContext(Dispatchers.IO) {
            val payload = JSONObject().put("externalId", externalId)
            if (email != null) payload.put("email", email)
            if (!identitySignature.isNullOrBlank()) payload.put("identitySignature", identitySignature)
            val resolvedClick = activeClickId ?: prefs?.getString(KEY_CLICK_ID, null)
            val resolvedCoupon = couponCode ?: activeCouponCode ?: prefs?.getString(KEY_COUPON_CODE, null)
            if (resolvedClick != null) payload.put("clickId", resolvedClick)
            if (resolvedCoupon != null) payload.put("couponCode", resolvedCoupon)
            val json = postJson("v1/sdk/customers/identify", payload)
            json.optBoolean("attributed", false)
        }

    fun deriveGoogleObfuscatedAccountId(customerExternalId: String): String {
        val clean = customerExternalId.trim()
        if (clean.matches(Regex("^[a-zA-Z0-9_-]{1,64}$")) && !clean.contains("@")) {
            return clean
        }
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("openfiliate:gplay:$clean".toByteArray(Charsets.UTF_8))
        return digest.joinToString("") { "%02x".format(it) }
    }

    @JvmOverloads
    suspend fun redeemCoupon(
        rawCode: String,
        appUserId: String,
        appBundleId: String? = null,
        identitySignature: String? = null
    ): OpenFiliateRedemption =
        withContext(Dispatchers.IO) {
            val payload = JSONObject()
                .put("code", rawCode)
                .put("customerExternalId", appUserId)
                .put("platform", "android")
            if (!appBundleId.isNullOrBlank()) payload.put("appBundleId", appBundleId)
            if (!identitySignature.isNullOrBlank()) payload.put("identitySignature", identitySignature)
            val json = postJson("v1/sdk/coupons/redeem", payload)
            val customer = json.optJSONObject("customer")
            val reward = json.optJSONObject("rewardPayload")
            val attrsObj = reward?.optJSONObject("subscriberAttributes")
            val attrs = mutableMapOf<String, String>()
            if (attrsObj != null) {
                val attrsJson: JSONObject = attrsObj
                attrsJson.keys().forEach { k ->
                    attrsJson.optCleanString(k)?.let { v -> attrs[k] = v }
                }
            }
            val valid = json.optBoolean("valid", false)
            val redeemedCode = json.optCleanString("code")
            if (valid && redeemedCode != null) saveCouponCode(redeemedCode)

            OpenFiliateRedemption(
                valid = valid,
                code = redeemedCode,
                discountLabel = json.optCleanString("discountLabel") ?: json.optCleanString("buyerDiscountLabel"),
                customerId = customer?.optCleanString("id"),
                googleObfuscatedAccountId = json.optCleanString("googleObfuscatedAccountId")
                    ?: customer?.optCleanString("googleObfuscatedAccountId")
                    ?: deriveGoogleObfuscatedAccountId(appUserId),
                mobileOfferingKey = json.optCleanString("mobileOfferingKey") ?: reward?.optCleanString("mobileOfferingKey"),
                googlePlayOfferId = json.optCleanString("googlePlayOfferId") ?: reward?.optCleanString("googlePlayOfferId"),
                subscriberAttributes = attrs,
                reason = json.optCleanString("reason")
            )
        }

    @JvmOverloads
    suspend fun redeemCode(
        rawCode: String,
        appUserId: String,
        appBundleId: String? = null,
        identitySignature: String? = null
    ): OpenFiliateRedemption =
        redeemCoupon(rawCode, appUserId, appBundleId, identitySignature)
}
