library openfiliate_flutter;

import 'dart:async';
import 'dart:convert';
import 'package:http/http.dart' as http;
import 'src/platform_web.dart' if (dart.library.io) 'src/platform_io.dart';

class OpenFiliateRewardPayload {
  final String? mobileOfferingKey;
  final String? appleOfferIdentifier;
  final String? googlePlayOfferId;
  final String? discountLabel;
  final Map<String, String> subscriberAttributes;

  const OpenFiliateRewardPayload({
    this.mobileOfferingKey,
    this.appleOfferIdentifier,
    this.googlePlayOfferId,
    this.discountLabel,
    this.subscriberAttributes = const {},
  });

  factory OpenFiliateRewardPayload.fromJson(Map<String, dynamic> json) {
    final rawAttrs = json['subscriberAttributes'];
    final attrs = <String, String>{};
    if (rawAttrs is Map) {
      rawAttrs.forEach((key, value) {
        if (key != null && value != null) {
          attrs[key.toString()] = value.toString();
        }
      });
    }
    return OpenFiliateRewardPayload(
      mobileOfferingKey: json['mobileOfferingKey'] as String?,
      appleOfferIdentifier: json['appleOfferIdentifier'] as String?,
      googlePlayOfferId: json['googlePlayOfferId'] as String?,
      discountLabel: json['discountLabel'] as String?,
      subscriberAttributes: attrs,
    );
  }
}

class OpenFiliateIdentifyResult {
  final bool attributed;
  final String? customerId;
  final String? affiliateId;
  final String? appleAppAccountTokenUuid;
  final String? googleObfuscatedAccountId;

  const OpenFiliateIdentifyResult({
    required this.attributed,
    this.customerId,
    this.affiliateId,
    this.appleAppAccountTokenUuid,
    this.googleObfuscatedAccountId,
  });

  factory OpenFiliateIdentifyResult.fromJson(Map<String, dynamic> json) {
    return OpenFiliateIdentifyResult(
      attributed: json['attributed'] == true,
      customerId: json['customerId'] as String?,
      affiliateId: json['affiliateId'] as String?,
      appleAppAccountTokenUuid: json['appleAppAccountTokenUuid'] as String?,
      googleObfuscatedAccountId: json['googleObfuscatedAccountId'] as String?,
    );
  }
}

class OpenFiliateRedeemResult {
  final bool valid;
  final String? code;
  final String? couponId;
  final String? redemptionId;
  final String? discountLabel;
  final String? buyerDiscountLabel;
  final String? mobileOfferingKey;
  final String? appleOfferIdentifier;
  final String? googlePlayOfferId;
  final String? appleAppAccountTokenUuid;
  final String? googleObfuscatedAccountId;
  final OpenFiliateRewardPayload? rewardPayload;
  final String? reason;

  const OpenFiliateRedeemResult({
    required this.valid,
    this.code,
    this.couponId,
    this.redemptionId,
    this.discountLabel,
    this.buyerDiscountLabel,
    this.mobileOfferingKey,
    this.appleOfferIdentifier,
    this.googlePlayOfferId,
    this.appleAppAccountTokenUuid,
    this.googleObfuscatedAccountId,
    this.rewardPayload,
    this.reason,
  });

  factory OpenFiliateRedeemResult.fromJson(Map<String, dynamic> json) {
    final rawReward = json['rewardPayload'];
    final reward = rawReward is Map<String, dynamic>
        ? OpenFiliateRewardPayload.fromJson(rawReward)
        : null;
    final rawCustomer = json['customer'];
    final customer = rawCustomer is Map<String, dynamic> ? rawCustomer : null;
    final label = (json['discountLabel'] as String?) ??
        (json['buyerDiscountLabel'] as String?) ??
        reward?.discountLabel;
    return OpenFiliateRedeemResult(
      valid: json['valid'] == true,
      code: json['code'] as String?,
      couponId: json['couponId'] as String?,
      redemptionId: (json['redemptionId'] as String?) ?? (json['couponId'] as String?),
      discountLabel: label,
      buyerDiscountLabel: label,
      mobileOfferingKey: (json['mobileOfferingKey'] as String?) ?? reward?.mobileOfferingKey,
      appleOfferIdentifier: (json['appleOfferIdentifier'] as String?) ?? reward?.appleOfferIdentifier,
      googlePlayOfferId: (json['googlePlayOfferId'] as String?) ?? reward?.googlePlayOfferId,
      appleAppAccountTokenUuid: (json['appleAppAccountTokenUuid'] as String?) ??
          (customer?['appleAppAccountTokenUuid'] as String?),
      googleObfuscatedAccountId: (json['googleObfuscatedAccountId'] as String?) ??
          (customer?['googleObfuscatedAccountId'] as String?),
      rewardPayload: reward,
      reason: json['reason'] as String?,
    );
  }
}

/// Cross-platform Dart / Flutter SDK for OpenFiliate iOS, Android & Web creator promo codes.
class OpenFiliateFlutter {
  final String publishableKey;
  final String endpoint;
  /// How long a request may take before it fails with a [TimeoutException] (default 10 seconds).
  final Duration timeout;
  final http.Client _http;

  /// Only a publishable key (`of_pk_...`) is accepted: a secret key (`of_sk_...`) or OAuth token
  /// (`of_oat_...`) throws an [ArgumentError], because anyone can unpack an app and read it.
  OpenFiliateFlutter({
    required this.publishableKey,
    this.endpoint = 'https://t.openfiliate.com',
    http.Client? httpClient,
    this.timeout = const Duration(seconds: 10),
  }) : _http = httpClient ?? http.Client() {
    final k = publishableKey.trim();
    if (k.startsWith('of_sk_') || k.startsWith('of_oat_')) {
      throw ArgumentError.value(
        k.startsWith('of_sk_') ? 'of_sk_...' : 'of_oat_...',
        'publishableKey',
        "OpenFiliate: a secret key or OAuth token can't be used in an app. Anyone can unpack your app and read it. "
            'Use your publishable key (of_pk_...) here, and keep secret keys on your server.',
      );
    }
  }

  String get _baseEndpoint => endpoint.replaceAll(RegExp(r'/+$'), '');

  Map<String, String> get _headers => {
        'Content-Type': 'application/json',
        'X-OpenFiliate-Publishable-Key': publishableKey,
        'Authorization': 'Bearer $publishableKey',
      };

  Future<OpenFiliateIdentifyResult> identifyCustomer({
    required String appUserId,
    String? email,
    String? clickId,
    String? couponCode,
    /// HMAC-SHA256(identify secret, appUserId) computed on your server; required when the program
    /// turns on signed identify.
    String? identitySignature,
  }) async {
    final uri = Uri.parse('$_baseEndpoint/v1/sdk/customers/identify');
    final body = <String, dynamic>{'externalId': appUserId};
    if (email != null && email.isNotEmpty) body['email'] = email;
    if (clickId != null && clickId.isNotEmpty) body['clickId'] = clickId;
    if (couponCode != null && couponCode.isNotEmpty) body['couponCode'] = couponCode;
    if (identitySignature != null && identitySignature.isNotEmpty) body['identitySignature'] = identitySignature;
    final response = await _http.post(uri, headers: _headers, body: jsonEncode(body)).timeout(timeout);
    final decoded = jsonDecode(response.body) as Map<String, dynamic>;
    return OpenFiliateIdentifyResult.fromJson(decoded);
  }

  Future<OpenFiliateRedeemResult> redeemCode({
    required String code,
    required String appUserId,
    /// `ios` or `android`; read from the device when left out.
    String? platform,
    String? identitySignature,
  }) async {
    final uri = Uri.parse('$_baseEndpoint/v1/sdk/coupons/redeem');
    final response = await _http
        .post(
          uri,
          headers: _headers,
          body: jsonEncode({
            'code': code.trim().toUpperCase(),
            'customerExternalId': appUserId,
            'appUserId': appUserId,
            'platform': platform ?? currentPlatform(),
            if (identitySignature != null && identitySignature.isNotEmpty) 'identitySignature': identitySignature,
          }),
        )
        .timeout(timeout);
    final decoded = jsonDecode(response.body) as Map<String, dynamic>;
    return OpenFiliateRedeemResult.fromJson(decoded);
  }

  Future<OpenFiliateRedeemResult> redeemCoupon({
    required String code,
    required String appUserId,
    /// `ios` or `android`; read from the device when left out.
    String? platform,
    String? identitySignature,
  }) {
    return redeemCode(code: code, appUserId: appUserId, platform: platform, identitySignature: identitySignature);
  }
}
