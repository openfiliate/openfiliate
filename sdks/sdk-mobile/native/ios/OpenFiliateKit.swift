import Foundation
#if canImport(StoreKit)
import StoreKit
#endif
#if canImport(UIKit)
import UIKit
#endif

public enum OpenFiliateError: Error, LocalizedError {
    case httpError(statusCode: Int, message: String)

    public var errorDescription: String? {
        switch self {
        case let .httpError(statusCode, message):
            return "OpenFiliate HTTP \(statusCode): \(message)"
        }
    }
}

/// Thrown when the app SDK is given a secret key (`of_sk_...`) or OAuth token (`of_oat_...`).
public struct OpenFiliateConfigurationError: Error, LocalizedError, Sendable {
    public let message: String
    public var errorDescription: String? { message }

    static let secretKeyInApp = OpenFiliateConfigurationError(
        message: "OpenFiliate: a secret key or OAuth token can't be used in an app. Anyone can unpack your app and read it. "
            + "Use your publishable key (of_pk_...) here, and keep secret keys on your server."
    )
}

/// Native iOS StoreKit 2 + RevenueCat Attribution Client for OpenFiliate (Zero IDFA / ATT Safe)
public struct OpenFiliateCouponRedemption: Codable, Sendable {
    public let valid: Bool
    public let code: String?
    public let discountLabel: String?
    public let reason: String?
    public let customer: CustomerInfo?
    public let rewardPayload: RewardPayload?

    public struct CustomerInfo: Codable, Sendable {
        public let id: String
        public let externalId: String
        public let appleAppAccountTokenUuid: String
    }

    public struct PromotionalOfferSignature: Codable, Sendable {
        public let keyID: String
        public let nonce: String
        public let timestamp: Int
        public let signatureBase64: String
    }

    public struct RewardPayload: Codable, Sendable {
        public let mobileOfferingKey: String?
        public let stripePromotionCodeId: String?
        public let appleOfferIdentifier: String?
        public let promotionalOfferSignature: PromotionalOfferSignature?
        public let subscriberAttributes: [String: String]
    }
}

public actor OpenFiliateKit {
    public static let shared = OpenFiliateKit()
    private var publishableKey: String = ""
    private var endpoint: URL = URL(string: "https://t.openfiliate.com")!
    private var activeClickId: String? = nil
    private var activeCouponCode: String? = nil
    private var secretKeyRejected = false

    private static let clickIdDefaultsKey = "com.openfiliate.sdk.activeClickId"
    private static let couponDefaultsKey = "com.openfiliate.sdk.activeCouponCode"

    /// Only a publishable key (`of_pk_...`) is accepted. Given a secret key (`of_sk_...`) or OAuth
    /// token (`of_oat_...`), the key is not kept and every call throws `OpenFiliateConfigurationError`.
    public func configure(publishableKey: String, endpoint: URL = URL(string: "https://t.openfiliate.com")!) {
        let trimmedKey = publishableKey.trimmingCharacters(in: .whitespacesAndNewlines)
        self.secretKeyRejected = trimmedKey.hasPrefix("of_sk_") || trimmedKey.hasPrefix("of_oat_")
        self.publishableKey = self.secretKeyRejected ? "" : publishableKey
        self.endpoint = endpoint
        if self.activeClickId == nil {
            self.activeClickId = UserDefaults.standard.string(forKey: Self.clickIdDefaultsKey)
        }
        if self.activeCouponCode == nil {
            self.activeCouponCode = UserDefaults.standard.string(forKey: Self.couponDefaultsKey)
        }
    }

    private func sendJson(path: String, body: [String: Any], allowClientStatus: Bool = false) async throws -> Data {
        if secretKeyRejected { throw OpenFiliateConfigurationError.secretKeyInApp }
        var req = URLRequest(url: endpoint.appendingPathComponent(path))
        req.httpMethod = "POST"
        req.timeoutInterval = 10
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("Bearer \(publishableKey)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await URLSession.shared.data(for: req)
        if let http = response as? HTTPURLResponse, !(200...299).contains(http.statusCode) {
            if !(allowClientStatus && (400...499).contains(http.statusCode)) {
                let snippet = String(data: data, encoding: .utf8) ?? ""
                throw OpenFiliateError.httpError(statusCode: http.statusCode, message: snippet)
            }
        }
        return data
    }

    public func trackClick(handle: String, landingUrl: String? = nil, sub1: String? = nil) async throws -> String? {
        var body: [String: Any] = ["handle": handle]
        if let landingUrl { body["landingUrl"] = landingUrl }
        if let sub1 { body["sub1"] = sub1 }
        let data = try await sendJson(path: "v1/sdk/clicks", body: body)
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let cid = json?["clickId"] as? String
        if let cid {
            self.activeClickId = cid
            UserDefaults.standard.set(cid, forKey: Self.clickIdDefaultsKey)
        }
        return cid
    }

    /// - Parameter identitySignature: HMAC-SHA256(identify secret, externalId) computed on your server;
    ///   required when the program turns on signed identify.
    public func identifyCustomer(externalId: String, email: String? = nil, couponCode: String? = nil, identitySignature: String? = nil) async throws -> String? {
        var body: [String: Any] = ["externalId": externalId]
        if let email { body["email"] = email }
        if let identitySignature, !identitySignature.isEmpty { body["identitySignature"] = identitySignature }
        if let activeClickId { body["clickId"] = activeClickId }
        if let resolvedCoupon = couponCode ?? activeCouponCode { body["couponCode"] = resolvedCoupon }
        let data = try await sendJson(path: "v1/sdk/customers/identify", body: body)
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        return json?["appleAppAccountTokenUuid"] as? String
    }

    public func redeemCoupon(_ rawCode: String, appUserId: String, identitySignature: String? = nil) async throws -> OpenFiliateCouponRedemption {
        var body: [String: Any] = [
            "code": rawCode,
            "customerExternalId": appUserId,
            "platform": "ios",
            "appBundleId": Bundle.main.bundleIdentifier ?? ""
        ]
        if let identitySignature, !identitySignature.isEmpty { body["identitySignature"] = identitySignature }
        let data = try await sendJson(path: "v1/sdk/coupons/redeem", body: body, allowClientStatus: true)
        let decoded = try JSONDecoder().decode(OpenFiliateCouponRedemption.self, from: data)
        if decoded.valid, let code = decoded.code {
            self.activeCouponCode = code
            UserDefaults.standard.set(code, forKey: Self.couponDefaultsKey)
        }
        return decoded
    }

    #if canImport(StoreKit)
    @available(iOS 15.0, macOS 12.0, *)
    public func purchaseWithAttribution(
        _ product: Product,
        redemption: OpenFiliateCouponRedemption
    ) async throws -> Product.PurchaseResult {
        var options: Set<Product.PurchaseOption> = []
        if let tokenStr = redemption.customer?.appleAppAccountTokenUuid, let uuid = UUID(uuidString: tokenStr) {
            options.insert(.appAccountToken(uuid))
        }
        if let offerId = redemption.rewardPayload?.appleOfferIdentifier,
           let sig = redemption.rewardPayload?.promotionalOfferSignature,
           let nonceUuid = UUID(uuidString: sig.nonce),
           let sigData = Data(base64Encoded: sig.signatureBase64) {
            options.insert(
                .promotionalOffer(
                    offerID: offerId,
                    keyID: sig.keyID,
                    nonce: nonceUuid,
                    signature: sigData,
                    timestamp: sig.timestamp
                )
            )
        }
        return try await product.purchase(options: options)
    }

    #if canImport(UIKit) && !os(watchOS)
    @available(iOS 16.0, *)
    @MainActor
    public static func presentOfferCodeRedeemSheet(in windowScene: UIWindowScene) async throws {
        try await AppStore.presentOfferCodeRedeemSheet(in: windowScene)
    }
    #endif
    #endif
}
