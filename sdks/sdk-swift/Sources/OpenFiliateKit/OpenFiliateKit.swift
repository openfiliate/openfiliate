import CryptoKit
import Foundation

public struct OpenFiliateRewardPayload: Decodable, Sendable {
    public let mobileOfferingKey: String?
    public let stripePromotionCodeId: String?
    public let appleOfferIdentifier: String?
    public let googlePlayOfferId: String?
    public let discountLabel: String?
    public let subscriberAttributes: [String: String]?
}

public struct OpenFiliateCustomerTokens: Decodable, Sendable {
    public let id: String?
    public let externalId: String?
    public let appleAppAccountTokenUuid: String?
    public let googleObfuscatedAccountId: String?
}

public struct OpenFiliateIdentifyResult: Decodable, Sendable {
    public let attributed: Bool
    public let customerId: String?
    public let affiliateId: String?
    public let appleAppAccountTokenUuid: String?
    public let googleObfuscatedAccountId: String?
}

public struct OpenFiliateRedeemResult: Decodable, Sendable {
    public let valid: Bool
    public let code: String?
    public let couponId: String?
    public let redemptionId: String?
    public let discountLabel: String?
    public let buyerDiscountLabel: String?
    public let mobileOfferingKey: String?
    public let appleOfferIdentifier: String?
    public let googlePlayOfferId: String?
    public let appleAppAccountTokenUuid: String?
    public let googleObfuscatedAccountId: String?
    public let customer: OpenFiliateCustomerTokens?
    public let rewardPayload: OpenFiliateRewardPayload?
    public let reason: String?

    private enum CodingKeys: String, CodingKey {
        case valid
        case code
        case couponId
        case redemptionId
        case discountLabel
        case buyerDiscountLabel
        case mobileOfferingKey
        case appleOfferIdentifier
        case googlePlayOfferId
        case appleAppAccountTokenUuid
        case googleObfuscatedAccountId
        case customer
        case rewardPayload
        case reason
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.valid = (try? c.decode(Bool.self, forKey: .valid)) ?? false
        self.code = try? c.decodeIfPresent(String.self, forKey: .code)
        self.couponId = try? c.decodeIfPresent(String.self, forKey: .couponId)
        self.redemptionId = try? c.decodeIfPresent(String.self, forKey: .redemptionId)
        let customerVal = try? c.decodeIfPresent(OpenFiliateCustomerTokens.self, forKey: .customer)
        let rewardVal = try? c.decodeIfPresent(OpenFiliateRewardPayload.self, forKey: .rewardPayload)
        self.customer = customerVal
        self.rewardPayload = rewardVal

        let rawDiscount = (try? c.decodeIfPresent(String.self, forKey: .discountLabel))
            ?? (try? c.decodeIfPresent(String.self, forKey: .buyerDiscountLabel))
            ?? rewardVal?.discountLabel
        self.discountLabel = rawDiscount
        self.buyerDiscountLabel = rawDiscount
        self.mobileOfferingKey = (try? c.decodeIfPresent(String.self, forKey: .mobileOfferingKey))
            ?? rewardVal?.mobileOfferingKey
        self.appleOfferIdentifier = (try? c.decodeIfPresent(String.self, forKey: .appleOfferIdentifier))
            ?? rewardVal?.appleOfferIdentifier
        self.googlePlayOfferId = (try? c.decodeIfPresent(String.self, forKey: .googlePlayOfferId))
            ?? rewardVal?.googlePlayOfferId
        self.appleAppAccountTokenUuid = (try? c.decodeIfPresent(String.self, forKey: .appleAppAccountTokenUuid))
            ?? customerVal?.appleAppAccountTokenUuid
        self.googleObfuscatedAccountId = (try? c.decodeIfPresent(String.self, forKey: .googleObfuscatedAccountId))
            ?? customerVal?.googleObfuscatedAccountId
        self.reason = try? c.decodeIfPresent(String.self, forKey: .reason)
    }
}

public enum OpenFiliateError: Error, LocalizedError, Sendable {
    /// A secret key (`of_sk_...`) or OAuth token (`of_oat_...`) was given to the app SDK.
    case secretKeyInApp

    public var errorDescription: String? {
        switch self {
        case .secretKeyInApp:
            return "OpenFiliate: a secret key or OAuth token can't be used in an app. Anyone can unpack your app and read it. "
                + "Use your publishable key (of_pk_...) here, and keep secret keys on your server."
        }
    }
}

/// Official iOS / macOS Swift SDK for OpenFiliate post-ATT creator promo codes & StoreKit 2 attribution.
public actor OpenFiliateMobileClient {
    private let publishableKey: String
    private let endpoint: URL
    private let session: URLSession
    private let timeout: TimeInterval

    /// - Parameter timeout: seconds before a request gives up (default 10).
    /// - Note: only a publishable key (`of_pk_...`) is accepted. A secret key makes every call throw
    ///   `OpenFiliateError.secretKeyInApp`.
    public init(
        publishableKey: String,
        endpoint: URL = URL(string: "https://t.openfiliate.com")!,
        session: URLSession = .shared,
        timeout: TimeInterval = 10
    ) {
        self.publishableKey = publishableKey
        self.endpoint = endpoint
        self.session = session
        self.timeout = timeout > 0 ? timeout : 10
    }

    /// Throws `OpenFiliateError.secretKeyInApp` for a secret key (`of_sk_...`) or OAuth token (`of_oat_...`).
    public nonisolated static func validatePublishableKey(_ key: String) throws {
        let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
        if k.hasPrefix("of_sk_") || k.hasPrefix("of_oat_") {
            throw OpenFiliateError.secretKeyInApp
        }
    }

    private func makeRequest(path: String, payload: [String: String]) throws -> URLRequest {
        try Self.validatePublishableKey(publishableKey)
        var req = URLRequest(url: endpoint.appendingPathComponent(path))
        req.httpMethod = "POST"
        req.timeoutInterval = timeout
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(publishableKey, forHTTPHeaderField: "X-OpenFiliate-Publishable-Key")
        req.setValue("Bearer \(publishableKey)", forHTTPHeaderField: "Authorization")
        req.httpBody = try JSONSerialization.data(withJSONObject: payload)
        return req
    }

    private nonisolated static func sha256UuidV5(_ seed: String) -> UUID {
        let digest = Array(SHA256.hash(data: Data(seed.utf8)))
        var bytes: uuid_t = (
            digest[0], digest[1], digest[2], digest[3],
            digest[4], digest[5],
            (digest[6] & 0x0F) | 0x50,
            digest[7],
            (digest[8] & 0x3F) | 0x80,
            digest[9], digest[10], digest[11],
            digest[12], digest[13], digest[14], digest[15]
        )
        return withUnsafePointer(to: &bytes) { ptr in
            ptr.withMemoryRebound(to: uuid_t.self, capacity: 1) { UUID(uuid: $0.pointee) }
        }
    }

    /// Canonical server-matching RFC 4122 UUIDv5 StoreKit 2 `appAccountToken` scoped to `(orgId, programId, appUserId)`.
    public nonisolated static func appAccountToken(orgId: String, programId: String, appUserId: String) -> UUID {
        let cleanId = appUserId.trimmingCharacters(in: .whitespacesAndNewlines)
        return sha256UuidV5("openfiliate:storekit2:\(orgId):\(programId):\(cleanId)")
    }

    /// Offline client-only RFC 4122 UUIDv5 StoreKit 2 `appAccountToken` fallback (`"openfiliate:apple:" + appUserId`).
    /// Prefer passing the `appleAppAccountTokenUuid` returned by `redeemCode` or `identifyCustomer`.
    public nonisolated static func deriveStoreKitAppAccountToken(appUserId: String) -> UUID {
        let cleanId = appUserId.trimmingCharacters(in: .whitespacesAndNewlines)
        return sha256UuidV5("openfiliate:apple:\(cleanId)")
    }

    /// - Parameter identitySignature: HMAC-SHA256(identify secret, appUserId) computed on your server;
    ///   required when the program turns on signed identify.
    public func identifyCustomer(appUserId: String, email: String? = nil, identitySignature: String? = nil) async throws -> OpenFiliateIdentifyResult {
        var payload: [String: String] = ["externalId": appUserId]
        if let email, !email.isEmpty {
            payload["email"] = email
        }
        if let identitySignature, !identitySignature.isEmpty {
            payload["identitySignature"] = identitySignature
        }
        let req = try makeRequest(path: "v1/sdk/customers/identify", payload: payload)
        let (data, _) = try await session.data(for: req)
        return try JSONDecoder().decode(OpenFiliateIdentifyResult.self, from: data)
    }

    public func redeemCode(_ rawCode: String, appUserId: String, platform: String = "ios", identitySignature: String? = nil) async throws -> OpenFiliateRedeemResult {
        let normalized = rawCode
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .uppercased()
        var payload: [String: String] = [
            "code": normalized,
            "customerExternalId": appUserId,
            "appUserId": appUserId,
            "platform": platform,
        ]
        if let identitySignature, !identitySignature.isEmpty {
            payload["identitySignature"] = identitySignature
        }
        let req = try makeRequest(path: "v1/sdk/coupons/redeem", payload: payload)
        let (data, _) = try await session.data(for: req)
        return try JSONDecoder().decode(OpenFiliateRedeemResult.self, from: data)
    }

    public func redeemCoupon(_ rawCode: String, appUserId: String, platform: String = "ios", identitySignature: String? = nil) async throws -> OpenFiliateRedeemResult {
        try await redeemCode(rawCode, appUserId: appUserId, platform: platform, identitySignature: identitySignature)
    }
}
