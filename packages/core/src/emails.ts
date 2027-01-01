import {
  formatLocalizedMoney,
  getLocaleDefinition,
  getLocaleDirection,
  normalizeLocale,
  tForLocale,
  translateKey,
  type CustomI18nOverrides,
} from "./i18n.js";
import { generateBrandThemeTokens } from "./oklch.js";
import type { PartnerCommissionTerms } from "./partner-terms.js";

export interface EmailBrandConfig {
  brandName: string;
  primaryColorHex?: string;
  portalUrl: string;
  hidePoweredBy?: boolean;
  locale?: string | null;
  i18nOverrides?: CustomI18nOverrides | null;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeEmailHref(rawUrl: string | undefined | null, fallback = "https://openfiliate.com"): string {
  const candidate = String(rawUrl ?? "").replace(/[\u0000-\u001F\u007F]+/g, "").trim();
  if (!candidate) return fallback;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    // Reject non-HTTP(S) or malformed URLs (e.g. javascript:, data:)
  }
  return fallback;
}

function sanitizeSubject(raw: string): string {
  return raw.replace(/[\r\n\u0000]+/g, " ").trim();
}

function et(
  brand: EmailBrandConfig,
  key: string,
  vars?: Record<string, string | number | null | undefined>,
): string {
  return tForLocale(brand.locale, `emails.${key}`, vars, brand.i18nOverrides).replace(/[\r\n\u0000]+/g, " ");
}

function wrapWhiteLabelHtml(brand: EmailBrandConfig, title: string, bodyHtml: string): string {
  const tokens = generateBrandThemeTokens(brand.primaryColorHex ?? "#5b6f00");
  const loc = normalizeLocale(brand.locale);
  const dir = getLocaleDirection(loc);
  const safeBrand = escapeHtml(brand.brandName);
  const safeTitle = escapeHtml(title);
  // Our own account emails (sign-in links, security notices) aren't from a partner program.
  const isPlatform = brand.brandName.trim() === "OpenFiliate";
  const sender = isPlatform ? safeBrand : `${safeBrand} ${escapeHtml(et(brand, "partnersSuffix"))}`;
  const isOpenFiliateBrand = /^openfiliate(\b|\s|$)/i.test(brand.brandName.trim());
  const headerBadge = isOpenFiliateBrand
    ? `<img src="https://openfiliate.com/icon-192.png" width="24" height="24" alt="" style="vertical-align:middle;border-radius:6px;margin-inline-end:8px;" />`
    : `<span style="display:inline-block;padding:2px 7px;border-radius:6px;background:${tokens.primaryHex};color:${tokens.onPrimaryHex};font-size:12px;font-weight:700;vertical-align:middle;margin-inline-end:8px;">${escapeHtml(brand.brandName.trim().slice(0, 2).toUpperCase())}</span>`;
  const footer = brand.hidePoweredBy || isPlatform
    ? `<p style="color:#686862;font-size:12px;">${escapeHtml(et(brand, "sentByWhiteLabel", { brand: brand.brandName }))}</p>`
    : `<p style="color:#686862;font-size:12px;">${escapeHtml(et(brand, "sentByPowered", { brand: brand.brandName }))} <a href="https://openfiliate.com" style="color:${tokens.primaryHex};font-weight:600;text-decoration:none;">OpenFiliate</a></p>`;

  return `<!doctype html>
<html lang="${loc}" dir="${dir}">
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#fcfcf8;padding:24px;color:#292929;direction:${dir};">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e5e5de;border-radius:14px;padding:28px;">
    <div style="font-weight:700;font-size:17px;margin-bottom:16px;color:${tokens.primaryHex};">${headerBadge}<span style="vertical-align:middle;">${sender}</span></div>
    <h2 style="margin:0 0 12px;font-size:20px;color:#292929;">${safeTitle}</h2>
    <div style="font-size:15px;line-height:1.6;color:#3d3d3a;">${bodyHtml}</div>
    <hr style="border:none;border-top:1px solid #e5e5de;margin:24px 0;" />
    ${footer}
  </div>
</body>
</html>`;
}

function primaryBtnHtml(brand: EmailBrandConfig, label: string, url?: string): string {
  const tokens = generateBrandThemeTokens(brand.primaryColorHex ?? "#5b6f00");
  const href = escapeHtml(sanitizeEmailHref(url ?? brand.portalUrl, sanitizeEmailHref(brand.portalUrl)));
  return `<p><a href="${href}" style="display:inline-block;padding:10px 18px;border-radius:999px;background:${tokens.primaryHex};color:${tokens.onPrimaryHex};text-decoration:none;font-weight:600;">${escapeHtml(label)}</a></p>`;
}

export function renderPartnerApprovedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; referralUrl: string; couponCode?: string | null; discountLabel?: string | null },
): RenderedEmail {
  const cleanReferralUrl = sanitizeEmailHref(data.referralUrl, sanitizeEmailHref(brand.portalUrl));
  const safeUrl = escapeHtml(cleanReferralUrl);
  const promoLabel = escapeHtml(et(brand, "promoCodeLabel"));
  const linkLabel = escapeHtml(et(brand, "referralLinkLabel"));
  const codeBlock = data.couponCode
    ? `<p><strong>${promoLabel}:</strong> <code style="background:#f7f7f2;padding:4px 8px;border-radius:6px;font-weight:700;">${escapeHtml(data.couponCode)}</code> ${data.discountLabel ? `(${escapeHtml(data.discountLabel)})` : ""}</p>`
    : "";
  const subject = sanitizeSubject(et(brand, "approvedSubject", { brand: brand.brandName }));
  const title = et(brand, "approvedTitle", { name: data.displayName });
  const bodyLead = escapeHtml(et(brand, "approvedBody"));
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<p>${bodyLead}</p>
     <p><strong>${linkLabel}:</strong> <a href="${safeUrl}">${safeUrl}</a></p>
     ${codeBlock}
     ${primaryBtnHtml(brand, et(brand, "openPortalCta"))}`,
  );
  const text = `${title}\n\n${et(brand, "referralLinkLabel")}: ${cleanReferralUrl}${data.couponCode ? `\n${et(brand, "promoCodeLabel")}: ${data.couponCode}` : ""}\n${sanitizeEmailHref(brand.portalUrl)}`;
  return { subject, html, text };
}

export function renderPartnerRejectedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; reason?: string | null; reapplyAfterDate?: string | null },
): RenderedEmail {
  const subject = et(brand, "rejectedSubject", { brand: brand.brandName });
  const title = et(brand, "rejectedTitle");
  const bodyCopy = escapeHtml(et(brand, "rejectedBody", { name: data.displayName, brand: brand.brandName }));
  const note = data.reason
    ? `<p><strong>${escapeHtml(et(brand, "teamNoteLabel"))}:</strong> ${escapeHtml(data.reason)}</p>`
    : "";
  // When the program lets declined applicants try again, say from when (YYYY-MM-DD).
  const reapply = data.reapplyAfterDate ? et(brand, "reapplyAfter", { date: data.reapplyAfterDate }) : "";
  const html = wrapWhiteLabelHtml(brand, title, `<p>${bodyCopy}</p>${note}${reapply ? `<p>${escapeHtml(reapply)}</p>` : ""}`);
  const text = `${et(brand, "rejectedBody", { name: data.displayName, brand: brand.brandName })}${data.reason ? ` (${data.reason})` : ""}${reapply ? ` ${reapply}` : ""}`;
  return { subject, html, text };
}

/** The brand's decision on a partner's application to a brief (creator campaign). */
export function renderBriefApplicationDecisionEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; campaignTitle: string; decision: "approved" | "rejected"; reviewerNote?: string | null; reapplyAfterDate?: string | null },
): RenderedEmail {
  const vars = { name: data.displayName, brand: brand.brandName, campaign: data.campaignTitle };
  const approved = data.decision === "approved";
  const subject = sanitizeSubject(et(brand, approved ? "briefApprovedSubject" : "briefRejectedSubject", vars));
  const title = et(brand, approved ? "briefApprovedTitle" : "briefRejectedTitle", vars);
  const bodyText = et(brand, approved ? "briefApprovedBody" : "briefRejectedBody", vars);
  const noteHtml = data.reviewerNote
    ? `<p><strong>${escapeHtml(et(brand, "teamNoteLabel"))}:</strong> ${escapeHtml(data.reviewerNote)}</p>`
    : "";
  const reapply = !approved && data.reapplyAfterDate ? et(brand, "reapplyAfter", { date: data.reapplyAfterDate }) : "";
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<p>${escapeHtml(bodyText)}</p>${noteHtml}${reapply ? `<p>${escapeHtml(reapply)}</p>` : ""}${primaryBtnHtml(brand, et(brand, "openPortalCta"))}`,
  );
  const text = `${bodyText}${data.reviewerNote ? ` (${data.reviewerNote})` : ""}${reapply ? ` ${reapply}` : ""} ${sanitizeEmailHref(brand.portalUrl)}`;
  return { subject, html, text };
}

export function renderTrialStartedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; channel: string; couponCode?: string | null },
): RenderedEmail {
  const subject = et(brand, "trialSubject", { brand: brand.brandName });
  const via = data.couponCode ? data.couponCode : "link";
  const bodyCopy = escapeHtml(
    et(brand, "trialBody", {
      name: data.displayName,
      channel: data.channel.toUpperCase(),
      via,
    }),
  );
  const html = wrapWhiteLabelHtml(
    brand,
    et(brand, "trialTitle"),
    `<p>${bodyCopy}</p>${primaryBtnHtml(brand, et(brand, "openPortalCta"))}`,
  );
  const text = `${et(brand, "trialBody", { name: data.displayName, channel: data.channel.toUpperCase(), via })} ${brand.portalUrl}`;
  return { subject, html, text };
}

export function renderCommissionEarnedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; commissionMinor: number; currency: string; maturesAtDate: string; isFirst?: boolean },
): RenderedEmail {
  const amount = formatLocalizedMoney(data.commissionMinor, data.currency, brand.locale);
  // The partner's very first sale gets a celebratory subject and heading.
  const subject = data.isFirst
    ? sanitizeSubject(etd(brand, "firstSaleSubject", "Your first sale with {{brand}}: {{amount}}", { amount, brand: brand.brandName }))
    : et(brand, "commissionSubject", { amount, brand: brand.brandName });
  const bodyCopy = escapeHtml(
    et(brand, "commissionBody", {
      name: data.displayName,
      amount,
      date: data.maturesAtDate,
    }),
  );
  const html = wrapWhiteLabelHtml(
    brand,
    data.isFirst ? etd(brand, "firstSaleTitle", "Congratulations on your first sale, {{name}}!", { name: data.displayName }) : et(brand, "commissionTitle", { amount }),
    `<p>${bodyCopy}</p>${primaryBtnHtml(brand, et(brand, "viewEarningsCta"))}`,
  );
  const text = `${subject} — ${et(brand, "commissionBody", { name: data.displayName, amount, date: data.maturesAtDate })} ${brand.portalUrl}`;
  return { subject, html, text };
}

export function renderManualBonusEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; amountMinor: number; currency: string; memo: string; status: "pending" | "approved" },
): RenderedEmail {
  const amount = formatLocalizedMoney(data.amountMinor, data.currency, brand.locale);
  const subject = et(brand, "bonusSubject", { amount, brand: brand.brandName });
  const bodyCopy = escapeHtml(
    et(brand, "bonusBody", {
      name: data.displayName,
      brand: brand.brandName,
      amount,
      memo: data.memo,
    }),
  );
  const html = wrapWhiteLabelHtml(
    brand,
    et(brand, "bonusTitle", { amount }),
    `<p>${bodyCopy}</p>${primaryBtnHtml(brand, et(brand, "openPortalCta"))}`,
  );
  const text = `${et(brand, "bonusBody", { name: data.displayName, brand: brand.brandName, amount, memo: data.memo })} ${brand.portalUrl}`;
  return { subject, html, text };
}

export function renderPayoutDisbursedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; amountMinor: number; currency: string; rail: string; transferRef?: string },
): RenderedEmail {
  const amount = formatLocalizedMoney(data.amountMinor, data.currency, brand.locale);
  const subject = et(brand, "payoutSentSubject", { brand: brand.brandName, amount });
  const bodyCopy = escapeHtml(et(brand, "payoutSentBody", { name: data.displayName, amount, rail: data.rail }));
  const refLine = data.transferRef ? `<p style="font-size:13px;color:#686862;">Ref: <code>${escapeHtml(data.transferRef)}</code></p>` : "";
  const html = wrapWhiteLabelHtml(
    brand,
    et(brand, "payoutSentTitle", { amount }),
    `<p>${bodyCopy}</p>${refLine}${primaryBtnHtml(brand, et(brand, "viewReceiptCta"))}`,
  );
  const text = `${et(brand, "payoutSentBody", { name: data.displayName, amount, rail: data.rail })} ${brand.portalUrl}`;
  return { subject, html, text };
}

export function renderPayoutBouncedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; amountMinor: number; currency: string; rail: string; reason: string },
): RenderedEmail {
  const amount = formatLocalizedMoney(data.amountMinor, data.currency, brand.locale);
  const subject = et(brand, "payoutBouncedSubject", { brand: brand.brandName, amount });
  const bodyCopy = escapeHtml(
    et(brand, "payoutBouncedBody", {
      name: data.displayName,
      amount,
      rail: data.rail,
      reason: data.reason,
    }),
  );
  const html = wrapWhiteLabelHtml(
    brand,
    et(brand, "payoutBouncedTitle", { amount }),
    `<p>${bodyCopy}</p>${primaryBtnHtml(brand, et(brand, "updatePayoutCta"))}`,
  );
  const text = `${et(brand, "payoutBouncedBody", { name: data.displayName, amount, rail: data.rail, reason: data.reason })} ${brand.portalUrl}`;
  return { subject, html, text };
}

export function renderClawbackNoticeEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; clawbackMinor: number; currency: string; orderRef: string; newPayableMinor: number; reason?: string | null },
): RenderedEmail {
  const delta = formatLocalizedMoney(data.clawbackMinor, data.currency, brand.locale);
  const reasonNote = data.reason?.trim().slice(0, 500) || "";
  const balance = formatLocalizedMoney(data.newPayableMinor, data.currency, brand.locale);
  const subject = et(brand, "clawbackSubject", { orderRef: data.orderRef });
  const bodyCopy = escapeHtml(
    et(brand, "clawbackBody", {
      name: data.displayName,
      orderRef: data.orderRef,
      delta,
      balance,
    }),
  );
  const reasonHtml = reasonNote ? `<p><strong>${escapeHtml(et(brand, "teamNoteLabel"))}:</strong> ${escapeHtml(reasonNote)}</p>` : "";
  const html = wrapWhiteLabelHtml(brand, et(brand, "clawbackTitle", { delta }), `<p>${bodyCopy}</p>${reasonHtml}`);
  const text = `${et(brand, "clawbackBody", { name: data.displayName, orderRef: data.orderRef, delta, balance })}${reasonNote ? `\n${et(brand, "teamNoteLabel")}: ${reasonNote}` : ""}`;
  return { subject, html, text };
}

export function renderCouponLeakAlertEmail(
  brand: EmailBrandConfig,
  data: { couponCode: string; affiliateHandle: string; referrerOrReason: string },
): RenderedEmail {
  const subject = et(brand, "leakAlertSubject", { code: data.couponCode });
  const bodyCopy = escapeHtml(
    et(brand, "leakAlertBody", {
      code: data.couponCode,
      handle: data.affiliateHandle,
      reason: data.referrerOrReason,
    }),
  );
  const html = wrapWhiteLabelHtml(brand, et(brand, "leakAlertTitle", { code: data.couponCode }), `<p>${bodyCopy}</p>`);
  const text = et(brand, "leakAlertBody", { code: data.couponCode, handle: data.affiliateHandle, reason: data.referrerOrReason });
  return { subject, html, text };
}

/** Sent once when a webhook endpoint is paused after repeated failures (or a 410 Gone reply). */
export function renderWebhookPausedEmail(
  brand: EmailBrandConfig,
  data: { endpointUrl: string; failures: number; gone: boolean; settingsUrl?: string },
): RenderedEmail {
  const vars = { url: data.endpointUrl, count: data.failures };
  const subject = et(brand, "webhookPausedSubject", vars);
  const bodyKey = data.gone ? "webhookPausedGoneBody" : "webhookPausedBody";
  const bodyCopy = escapeHtml(et(brand, bodyKey, vars));
  const nextCopy = escapeHtml(et(brand, "webhookPausedNext"));
  const html = wrapWhiteLabelHtml(
    brand,
    et(brand, "webhookPausedTitle"),
    `<p>${bodyCopy}</p><p>${nextCopy}</p>${
      data.settingsUrl ? `<p><a href="${escapeHtml(data.settingsUrl)}">${escapeHtml(et(brand, "webhookPausedCta"))}</a></p>` : ""
    }`,
  );
  const text = `${et(brand, bodyKey, vars)} ${et(brand, "webhookPausedNext")}${data.settingsUrl ? ` ${data.settingsUrl}` : ""}`;
  return { subject, html, text };
}

export function renderCouponRotatedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; oldCode: string; newCode: string },
): RenderedEmail {
  const subject = et(brand, "rotatedSubject", { brand: brand.brandName, newCode: data.newCode });
  const bodyCopy = escapeHtml(
    et(brand, "rotatedBody", {
      name: data.displayName,
      oldCode: data.oldCode,
      newCode: data.newCode,
    }),
  );
  const html = wrapWhiteLabelHtml(
    brand,
    et(brand, "rotatedTitle", { newCode: data.newCode }),
    `<p>${bodyCopy}</p>${primaryBtnHtml(brand, et(brand, "openPortalCta"))}`,
  );
  const text = `${et(brand, "rotatedBody", { name: data.displayName, oldCode: data.oldCode, newCode: data.newCode })} ${brand.portalUrl}`;
  return { subject, html, text };
}

export function renderDeliverableFeedbackEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; campaignTitle: string; decision: "revision_requested" | "rejected"; reviewerNote?: string | null },
): RenderedEmail {
  const label =
    data.decision === "revision_requested"
      ? et(brand, "deliverableRevisionLabel")
      : et(brand, "deliverableUpdateLabel");
  const subject = sanitizeSubject(`${label}: ${data.campaignTitle} (${brand.brandName})`);
  const noteHtml = data.reviewerNote
    ? `<p><strong>${escapeHtml(et(brand, "teamNoteLabel"))}:</strong> ${escapeHtml(data.reviewerNote)}</p>`
    : "";
  const bodyText =
    data.decision === "revision_requested"
      ? et(brand, "deliverableRevisionBody", { name: data.displayName, brand: brand.brandName, campaign: data.campaignTitle })
      : et(brand, "deliverableRejectedBody", { name: data.displayName, campaign: data.campaignTitle });
  const body =
    data.decision === "revision_requested"
      ? `<p>${escapeHtml(bodyText)}</p>${noteHtml}${primaryBtnHtml(brand, et(brand, "openPortalCta"))}`
      : `<p>${escapeHtml(bodyText)}</p>${noteHtml}`;
  return {
    subject,
    html: wrapWhiteLabelHtml(brand, `${label}: ${data.campaignTitle}`, body),
    text: `${bodyText}${data.reviewerNote ? ` (${data.reviewerNote})` : ""} ${brand.portalUrl}`,
  };
}

export function renderTierOrBonusUnlockedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; title: string; bonusMinor?: number; currency?: string; newGroupName?: string },
): RenderedEmail {
  const bonusStr =
    data.bonusMinor && data.currency
      ? ` (+${formatLocalizedMoney(data.bonusMinor, data.currency, brand.locale)})`
      : "";
  const groupStr = data.newGroupName ? ` (${escapeHtml(data.newGroupName)})` : "";
  const subject = et(brand, "milestoneSubject", { title: data.title });
  const bodyCopy = escapeHtml(et(brand, "milestoneBody", { name: data.displayName }));
  const html = wrapWhiteLabelHtml(
    brand,
    data.title,
    `<p>${bodyCopy}${groupStr}${escapeHtml(bonusStr)}</p>${primaryBtnHtml(brand, et(brand, "openPortalCta"))}`,
  );
  const text = `${subject} — ${et(brand, "milestoneBody", { name: data.displayName })}${bonusStr}`;
  return { subject, html, text };
}

export function renderApplicationReceivedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string },
): RenderedEmail {
  const subject = et(brand, "appReceivedSubject", { brand: brand.brandName });
  const bodyCopy = escapeHtml(et(brand, "appReceivedBody", { name: data.displayName }));
  const html = wrapWhiteLabelHtml(brand, et(brand, "appReceivedTitle"), `<p>${bodyCopy}</p>`);
  const text = et(brand, "appReceivedBody", { name: data.displayName });
  return { subject, html, text };
}

export function renderTaxFormActionRequiredEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; payableMinor: number; currency: string; reason?: string | null },
): RenderedEmail {
  const amt = formatLocalizedMoney(data.payableMinor, data.currency, brand.locale);
  const subject = et(brand, "taxActionSubject", { amount: amt });
  const reasonLine = data.reason
    ? `<p><strong>${escapeHtml(et(brand, "teamNoteLabel"))}:</strong> ${escapeHtml(data.reason)}</p>`
    : "";
  const bodyCopy = escapeHtml(et(brand, "taxActionBody", { name: data.displayName, amount: amt }));
  const html = wrapWhiteLabelHtml(
    brand,
    et(brand, "taxActionTitle", { amount: amt }),
    `<p>${bodyCopy}</p>${reasonLine}${primaryBtnHtml(brand, et(brand, "completeTaxCta"))}`,
  );
  const text = `${subject} — ${brand.portalUrl}`;
  return { subject, html, text };
}

export function renderTeamInviteEmail(
  brand: EmailBrandConfig,
  data: { orgName: string; role: string; inviteUrl: string },
): RenderedEmail {
  const roleClean = data.role.replace(/_/g, " ");
  const subject = et(brand, "teamInviteSubject", { orgName: data.orgName });
  const bodyCopy = escapeHtml(et(brand, "teamInviteBody", { orgName: data.orgName, role: roleClean }));
  const html = wrapWhiteLabelHtml(
    brand,
    et(brand, "teamInviteTitle", { orgName: data.orgName }),
    `<p>${bodyCopy}</p>${primaryBtnHtml(brand, et(brand, "acceptInviteCta"), data.inviteUrl)}`,
  );
  const text = `${subject}: ${data.inviteUrl}`;
  return { subject, html, text };
}

export function renderPasswordResetEmail(
  brand: EmailBrandConfig,
  data: { resetUrl: string; audienceLabel?: string },
): RenderedEmail {
  const subject = et(brand, "passwordResetSubject", { brand: brand.brandName });
  const bodyCopy = escapeHtml(
    et(brand, "passwordResetBody", { audience: data.audienceLabel ?? "account" }),
  );
  const ignoreCopy = escapeHtml(et(brand, "passwordResetIgnore"));
  const html = wrapWhiteLabelHtml(
    brand,
    et(brand, "passwordResetTitle"),
    `<p>${bodyCopy}</p>
     ${primaryBtnHtml(brand, et(brand, "resetPasswordCta"), data.resetUrl)}
     <p style="font-size:13px;color:#686862;">${ignoreCopy}</p>`,
  );
  const text = `${subject}: ${data.resetUrl}`;
  return { subject, html, text };
}

/**
 * Passwordless sign-in link. Plain subject ("Your {brand} sign-in link"), the 15-minute expiry, and
 * a "didn't ask? ignore" line. The link opens a page with a "Sign in" button; opening it alone
 * (or a mail scanner prefetching it) signs nobody in.
 */
export function renderMagicLinkEmail(
  brand: EmailBrandConfig,
  data: { signInUrl: string; expiresInMinutes?: number },
): RenderedEmail {
  const minutes = data.expiresInMinutes ?? 15;
  const subject = sanitizeSubject(et(brand, "magicLinkSubject", { brand: brand.brandName }));
  const title = et(brand, "magicLinkTitle", { brand: brand.brandName });
  const body = et(brand, "magicLinkBody", { brand: brand.brandName });
  const expiry = et(brand, "magicLinkExpiry", { minutes });
  const ignore = et(brand, "magicLinkIgnore");
  const cta = et(brand, "magicLinkCta");
  const safeUrl = sanitizeEmailHref(data.signInUrl, sanitizeEmailHref(brand.portalUrl));
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<p>${escapeHtml(body)}</p>
     ${primaryBtnHtml(brand, cta, safeUrl)}
     <p style="font-size:13px;color:#686862;">${escapeHtml(expiry)}</p>
     <p style="font-size:13px;color:#686862;">${escapeHtml(ignore)}</p>`,
  );
  const text = `${body}\n\n${safeUrl}\n\n${expiry}\n${ignore}`;
  return { subject, html, text };
}

export function renderPayoutDestinationChangedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; methodType: string; maskedDestination: string },
): RenderedEmail {
  const railLabel = data.methodType.replace(/_/g, " ").toUpperCase();
  const subject = et(brand, "payoutChangedSubject", { brand: brand.brandName });
  const title = et(brand, "payoutChangedTitle");
  const bodyCopy = escapeHtml(
    et(brand, "payoutChangedBody", {
      name: data.displayName,
      rail: railLabel,
      destination: data.maskedDestination,
    }),
  );
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<p>${bodyCopy}</p>${primaryBtnHtml(brand, et(brand, "updatePayoutCta"))}`,
  );
  const text = `${bodyCopy} ${brand.portalUrl}`;
  return { subject, html, text };
}

/**
 * The brand proposed a Stripe account as the partner's payout destination. Nothing changes until the
 * partner confirms it in the portal (where they see it masked with the brand's name) or rejects it.
 */
export function renderStripeAccountLinkProposedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; maskedAccount: string },
): RenderedEmail {
  const subject = sanitizeSubject(et(brand, "stripeLinkProposedSubject", { brand: brand.brandName }));
  const title = et(brand, "stripeLinkProposedTitle");
  const body = et(brand, "stripeLinkProposedBody", { name: data.displayName, brand: brand.brandName, destination: data.maskedAccount });
  const html = wrapWhiteLabelHtml(brand, title, `<p>${escapeHtml(body)}</p>${primaryBtnHtml(brand, et(brand, "stripeLinkProposedCta"))}`);
  const text = `${body}\n\n${brand.portalUrl}`;
  return { subject, html, text };
}

export function renderDisputeReinstatedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; reinstatedMinor: number; currency: string; orderRef: string },
): RenderedEmail {
  const amount = formatLocalizedMoney(data.reinstatedMinor, data.currency, brand.locale);
  const subject = et(brand, "disputeReinstatedSubject", { amount, orderRef: data.orderRef });
  const title = et(brand, "disputeReinstatedTitle", { amount });
  const bodyCopy = escapeHtml(
    et(brand, "disputeReinstatedBody", {
      name: data.displayName,
      amount,
      orderRef: data.orderRef,
    }),
  );
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<p>${bodyCopy}</p>${primaryBtnHtml(brand, et(brand, "viewEarningsCta"))}`,
  );
  const text = `${bodyCopy} ${brand.portalUrl}`;
  return { subject, html, text };
}

/** Like `et`, with English copy used until the key exists in the locale catalogs. */
function etd(
  brand: EmailBrandConfig,
  key: string,
  defaultText: string,
  vars?: Record<string, string | number | null | undefined>,
): string {
  return translateKey({ locale: brand.locale, key: `emails.${key}`, vars, overrides: brand.i18nOverrides, defaultText }).replace(
    /[\r\n\u0000]+/g,
    " ",
  );
}

export type PartnerStatusNotice = "paused" | "resumed" | "banned";

/** Tells a partner that the merchant paused, resumed or ended their partnership, with the team's note. */
export function renderPartnerStatusChangedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; status: PartnerStatusNotice; reason?: string | null },
): RenderedEmail {
  const copy: Record<PartnerStatusNotice, { subject: string; title: string; body: string }> = {
    paused: {
      subject: "Your {{brand}} partnership is paused",
      title: "Partnership paused",
      body: "Hi {{name}}, {{brand}} has paused your partner account. Your links and promo codes don't earn new commissions while paused. Commissions you already earned are kept.",
    },
    resumed: {
      subject: "Your {{brand}} partnership is active again",
      title: "Partnership resumed",
      body: "Hi {{name}}, {{brand}} has resumed your partner account. Your links and promo codes earn commissions again.",
    },
    banned: {
      subject: "Your {{brand}} partnership has ended",
      title: "Partnership ended",
      body: "Hi {{name}}, {{brand}} has ended your partnership. Your links and promo codes no longer earn commissions and unpaid commissions were cancelled.",
    },
  };
  const c = copy[data.status];
  const vars = { brand: brand.brandName, name: data.displayName };
  const subject = sanitizeSubject(etd(brand, `status_${data.status}Subject`, c.subject, vars));
  const title = etd(brand, `status_${data.status}Title`, c.title, vars);
  const bodyText = etd(brand, `status_${data.status}Body`, c.body, vars);
  const reason = data.reason?.trim().slice(0, 500) || "";
  const note = reason ? `<p><strong>${escapeHtml(et(brand, "teamNoteLabel"))}:</strong> ${escapeHtml(reason)}</p>` : "";
  const cta = data.status === "banned" ? "" : primaryBtnHtml(brand, et(brand, "openPortalCta"));
  const html = wrapWhiteLabelHtml(brand, title, `<p>${escapeHtml(bodyText)}</p>${note}${cta}`);
  const text = `${bodyText}${reason ? `\n${et(brand, "teamNoteLabel")}: ${reason}` : ""}`;
  return { subject, html, text };
}

/** Tells the merchant team that someone applied to their program and is waiting for review. */
export function renderMerchantNewApplicationEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; email: string; programName: string; reviewUrl: string; source?: string | null },
): RenderedEmail {
  const vars = { name: data.displayName, email: data.email, program: data.programName, source: data.source ?? "" };
  const subject = sanitizeSubject(etd(brand, "merchantNewAppSubject", "New partner application for {{program}}: {{name}}", vars));
  const title = etd(brand, "merchantNewAppTitle", "{{name}} applied to {{program}}", vars);
  const bodyText = etd(
    brand,
    "merchantNewAppBody",
    "{{name}} ({{email}}) applied to become a partner. Review the application to approve or decline it; they are emailed either way.",
    vars,
  );
  const cta = etd(brand, "merchantNewAppCta", "Review application");
  const html = wrapWhiteLabelHtml(brand, title, `<p>${escapeHtml(bodyText)}</p>${primaryBtnHtml(brand, cta, data.reviewUrl)}`);
  const text = `${bodyText}\n${sanitizeEmailHref(data.reviewUrl, sanitizeEmailHref(brand.portalUrl))}`;
  return { subject, html, text };
}

export type ProgramStatusNotice = "paused" | "archived" | "resumed";

/** Tells a program's partners that the merchant paused, closed or reopened the whole program. */
export function renderProgramStatusChangedEmail(
  brand: EmailBrandConfig,
  data: { displayName: string; status: ProgramStatusNotice },
): RenderedEmail {
  const copy: Record<ProgramStatusNotice, { subject: string; title: string; body: string }> = {
    paused: {
      subject: "The {{brand}} partner program is paused",
      title: "Program paused",
      body: "Hi {{name}}, {{brand}} has paused its partner program. While it is paused, new clicks and new customers are not credited. Renewals from customers you already referred still earn, and commissions you already earned are paid as usual.",
    },
    archived: {
      subject: "The {{brand}} partner program has closed",
      title: "Program closed",
      body: "Hi {{name}}, {{brand}} has closed its partner program. Your links and promo codes no longer credit new customers. Commissions you already earned are still paid out as usual; you can see them in your partner portal.",
    },
    resumed: {
      subject: "The {{brand}} partner program is open again",
      title: "Program reopened",
      body: "Hi {{name}}, {{brand}} has reopened its partner program. Your links and promo codes credit new customers again.",
    },
  };
  const c = copy[data.status];
  const vars = { brand: brand.brandName, name: data.displayName };
  const subject = sanitizeSubject(etd(brand, `program_${data.status}Subject`, c.subject, vars));
  const title = etd(brand, `program_${data.status}Title`, c.title, vars);
  const bodyText = etd(brand, `program_${data.status}Body`, c.body, vars);
  const html = wrapWhiteLabelHtml(brand, title, `<p>${escapeHtml(bodyText)}</p>${primaryBtnHtml(brand, et(brand, "openPortalCta"))}`);
  return { subject, html, text: `${bodyText}\n${sanitizeEmailHref(brand.portalUrl)}` };
}

/** Daily note to the merchant team about partner applications waiting longer than they should. */
/**
 * Getting-started emails after approval: "share" (a few days in, link not used yet) and "checkin"
 * (two weeks in, no sale yet). Sent once each by the onboarding sweep; partners can switch them off.
 */
export function renderPartnerOnboardingEmail(
  brand: EmailBrandConfig,
  data: { step: "share" | "checkin"; displayName: string; referralUrl: string; messagesUrl: string },
): RenderedEmail {
  const vars = { brand: brand.brandName, name: data.displayName };
  if (data.step === "share") {
    const subject = sanitizeSubject(etd(brand, "onboardShareSubject", "Your {{brand}} link is ready to share", vars));
    const title = etd(brand, "onboardShareTitle", "Ready for your first referral, {{name}}?", vars);
    const body = etd(brand, "onboardShareBody", "Your link hasn't had any visits yet. A few ideas that work well:", vars);
    const tips = [
      etd(brand, "onboardShareTip1", "Add the link to your bio or link page."),
      etd(brand, "onboardShareTip2", "Mention it in your next post or video, with your honest take."),
      etd(brand, "onboardShareTip3", "Where people can't click (podcasts, live streams), say your promo code instead."),
    ];
    const link = sanitizeEmailHref(data.referralUrl, sanitizeEmailHref(brand.portalUrl));
    const html = wrapWhiteLabelHtml(
      brand,
      title,
      `<p>${escapeHtml(body)}</p><ul>${tips.map((x) => `<li>${escapeHtml(x)}</li>`).join("")}</ul><p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p>${primaryBtnHtml(brand, etd(brand, "onboardShareCta", "Open your portal"))}`,
    );
    const text = `${title}\n\n${body}\n- ${tips.join("\n- ")}\n\n${link}\n${sanitizeEmailHref(brand.portalUrl)}`;
    return { subject, html, text };
  }
  const subject = sanitizeSubject(etd(brand, "onboardCheckinSubject", "How's it going with {{brand}}?", vars));
  const title = etd(brand, "onboardCheckinTitle", "Anything that would help you get your first sale?", vars);
  const body = etd(
    brand,
    "onboardCheckinBody",
    "It's been two weeks since you joined. If something would help (a promo code, product details or images), send the brand a message from your portal. The media kit there has ready-made images and copy.",
    vars,
  );
  const html = wrapWhiteLabelHtml(brand, title, `<p>${escapeHtml(body)}</p>${primaryBtnHtml(brand, etd(brand, "onboardCheckinCta", "Message the brand"), data.messagesUrl)}`);
  const text = `${title}\n\n${body}\n\n${sanitizeEmailHref(data.messagesUrl, sanitizeEmailHref(brand.portalUrl))}`;
  return { subject, html, text };
}

/** New paid ads on the brand's keywords that carry a partner's referral (trademark bidding). */
export function renderMerchantTrademarkAlertEmail(
  brand: EmailBrandConfig,
  data: { programName: string; findings: Array<{ handle: string; keyword: string; title: string; url: string }>; reviewUrl: string },
): RenderedEmail {
  const vars = { program: data.programName, count: data.findings.length };
  const subject = sanitizeSubject(etd(brand, "trademarkAlertSubject", "{{count}} partner {{count|ad|ads}} on your brand name ({{program}})", vars));
  const title = etd(brand, "trademarkAlertTitle", "Partners bidding on your brand name", vars);
  const intro = etd(brand, "trademarkAlertBody", "These search ads on your brand keywords send people through a partner's referral link:", vars);
  const rows = data.findings.slice(0, 20).map((f) => `@${f.handle} · "${f.keyword}" · ${f.title} · ${sanitizeEmailHref(f.url)}`);
  const hasLink = /^https?:\/\//i.test(data.reviewUrl);
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<p>${escapeHtml(intro)}</p><ul>${rows.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}</ul>${hasLink ? primaryBtnHtml(brand, etd(brand, "trademarkAlertCta", "Review in the console"), data.reviewUrl) : ""}`,
  );
  const text = `${intro}\n\n- ${rows.join("\n- ")}${hasLink ? `\n\n${sanitizeEmailHref(data.reviewUrl)}` : ""}`;
  return { subject, html, text };
}

/** A partner invited someone to help manage their partner account (team member). */
export function renderPartnerTeamInviteEmail(
  brand: EmailBrandConfig,
  data: { ownerName: string; programName: string; acceptUrl: string; expiresInDays: number },
): RenderedEmail {
  const vars = { owner: data.ownerName, program: data.programName, days: data.expiresInDays };
  const subject = sanitizeSubject(etd(brand, "partnerTeamInviteSubject", "{{owner}} invited you to their {{program}} partner account", vars));
  const title = etd(brand, "partnerTeamInviteTitle", "You're invited to a partner team", vars);
  const body = etd(
    brand,
    "partnerTeamInviteBody",
    "{{owner}} added you as a team member of their {{program}} partner account. You'll be able to manage links, campaigns, content and messages. Payouts, tax and account settings stay with {{owner}}.",
    vars,
  );
  const cta = etd(brand, "partnerTeamInviteCta", "Accept and sign in");
  const expiry = etd(brand, "partnerTeamInviteExpiry", "This link works once and expires in {{days}} days.", vars);
  const hasLink = /^https?:\/\//i.test(data.acceptUrl);
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<p>${escapeHtml(body)}</p>${hasLink ? primaryBtnHtml(brand, cta, data.acceptUrl) : ""}<p style="font-size:12px;color:#6b6b63">${escapeHtml(expiry)}</p>`,
  );
  const text = `${body}${hasLink ? `\n\n${sanitizeEmailHref(data.acceptUrl)}` : ""}\n\n${expiry}`;
  return { subject, html, text };
}

/** A brand wrote to the partner (two-way messages). */
export function renderPartnerMessageEmail(
  brand: EmailBrandConfig,
  data: { programName: string; preview: string; replyUrl: string },
): RenderedEmail {
  const vars = { program: data.programName };
  const subject = sanitizeSubject(etd(brand, "partnerMessageSubject", "New message from {{program}}", vars));
  const title = etd(brand, "partnerMessageTitle", "You have a new message", vars);
  const intro = etd(brand, "partnerMessageBody", "{{program}} sent you a message:", vars);
  const cta = etd(brand, "partnerMessageCta", "Read and reply");
  const preview = data.preview.length > 300 ? `${data.preview.slice(0, 297)}…` : data.preview;
  const hasLink = /^https?:\/\//i.test(data.replyUrl);
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<p>${escapeHtml(intro)}</p><blockquote style="margin:0;padding:8px 12px;border-left:3px solid #d6d6cf;white-space:pre-wrap">${escapeHtml(preview)}</blockquote>${hasLink ? primaryBtnHtml(brand, cta, data.replyUrl) : ""}`,
  );
  const text = `${intro}\n\n${preview}${hasLink ? `\n\n${sanitizeEmailHref(data.replyUrl)}` : ""}`;
  return { subject, html, text };
}

/** A partner wrote to the brand (two-way messages). */
export function renderMerchantPartnerMessageEmail(
  brand: EmailBrandConfig,
  data: { partnerName: string; programName: string; preview: string; replyUrl: string },
): RenderedEmail {
  const vars = { partner: data.partnerName, program: data.programName };
  const subject = sanitizeSubject(etd(brand, "merchantPartnerMessageSubject", "{{partner}} sent you a message ({{program}})", vars));
  const title = etd(brand, "merchantPartnerMessageTitle", "New message from a partner", vars);
  const intro = etd(brand, "merchantPartnerMessageBody", "{{partner}} wrote:", vars);
  const cta = etd(brand, "merchantPartnerMessageCta", "Reply in the console");
  const preview = data.preview.length > 300 ? `${data.preview.slice(0, 297)}…` : data.preview;
  const hasLink = /^https?:\/\//i.test(data.replyUrl);
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<p>${escapeHtml(intro)}</p><blockquote style="margin:0;padding:8px 12px;border-left:3px solid #d6d6cf;white-space:pre-wrap">${escapeHtml(preview)}</blockquote>${hasLink ? primaryBtnHtml(brand, cta, data.replyUrl) : ""}`,
  );
  const text = `${intro}\n\n${preview}${hasLink ? `\n\n${sanitizeEmailHref(data.replyUrl)}` : ""}`;
  return { subject, html, text };
}

/** Daily nudge: sales held for fraud review earn the partner nothing until someone decides. */
export function renderMerchantHeldSalesDigestEmail(
  brand: EmailBrandConfig,
  data: { programName: string; heldCount: number; oldestDays: number; reviewUrl: string },
): RenderedEmail {
  const vars = { program: data.programName, count: data.heldCount, days: data.oldestDays };
  const subject = sanitizeSubject(etd(brand, "merchantHeldSubject", "{{count}} {{count|sale|sales}} held for review in {{program}}", vars));
  const title = etd(brand, "merchantHeldTitle", "Sales need your review", vars);
  const bodyText = etd(
    brand,
    "merchantHeldBody",
    "{{count}} {{count|sale|sales}} in {{program}} {{count|was held because it looked|were held because they looked}} risky (for example a partner buying through their own link). The oldest has waited {{days}} {{days|day|days}}. Approve the genuine ones so the partner is paid, or reject them.",
    vars,
  );
  const cta = etd(brand, "merchantHeldCta", "Review held sales");
  const hasLink = /^https?:\/\//i.test(data.reviewUrl);
  const button = hasLink ? primaryBtnHtml(brand, cta, data.reviewUrl) : "";
  const html = wrapWhiteLabelHtml(brand, title, `<p>${escapeHtml(bodyText)}</p>${button}`);
  const text = `${bodyText}${hasLink ? `\n${sanitizeEmailHref(data.reviewUrl)}` : ""}`;
  return { subject, html, text };
}

/** Payout runs to pay by hand and withdrawal requests nobody has decided on: partners wait for this money. */
export function renderMerchantPayoutsWaitingEmail(
  brand: EmailBrandConfig,
  data: { programName: string; runs: { count: number; amountLabel: string } | null; requests: { count: number; amountLabel: string } | null; payoutsUrl: string },
): RenderedEmail {
  const subject = sanitizeSubject(etd(brand, "merchantPayoutsSubject", "Payouts are waiting for you in {{program}}", { program: data.programName }));
  const title = etd(brand, "merchantPayoutsTitle", "Partners are waiting for their money");
  const lines = [
    data.runs &&
      etd(brand, "merchantPayoutsRuns", "{{count}} payout {{count|run|runs}} to pay ({{amount}}). Send the money, then mark {{count|the run|the runs}} as paid so your partners get their receipt.", {
        count: data.runs.count,
        amount: data.runs.amountLabel,
      }),
    data.requests &&
      etd(brand, "merchantPayoutsRequests", "{{count}} withdrawal {{count|request|requests}} to approve or decline ({{amount}}).", {
        count: data.requests.count,
        amount: data.requests.amountLabel,
      }),
  ].filter((line): line is string => Boolean(line));
  const cta = etd(brand, "merchantPayoutsCta", "Open payouts");
  const hasLink = /^https?:\/\//i.test(data.payoutsUrl);
  const html = wrapWhiteLabelHtml(brand, title, `${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}${hasLink ? primaryBtnHtml(brand, cta, data.payoutsUrl) : ""}`);
  const text = `${lines.join("\n")}${hasLink ? `\n${sanitizeEmailHref(data.payoutsUrl)}` : ""}`;
  return { subject, html, text };
}

export function renderMerchantPendingDigestEmail(
  brand: EmailBrandConfig,
  data: { programName: string; pendingCount: number; oldestDays: number; reviewUrl: string; expiringNote?: string | null },
): RenderedEmail {
  const vars = { program: data.programName, count: data.pendingCount, days: data.oldestDays };
  const subject = sanitizeSubject(etd(brand, "merchantDigestSubject", "{{count}} partner {{count|application|applications}} waiting for {{program}}", vars));
  const title = etd(brand, "merchantDigestTitle", "Applicants are waiting", vars);
  const bodyText = etd(
    brand,
    "merchantDigestBody",
    "{{count}} {{count|application|applications}} to {{program}} {{count|is waiting for a decision|are waiting for a decision}}; the oldest has waited {{days}} {{days|day|days}}. Applicants who hear back quickly are more likely to start promoting.",
    vars,
  );
  const note = data.expiringNote ? `<p>${escapeHtml(data.expiringNote)}</p>` : "";
  const cta = etd(brand, "merchantNewAppCta", "Review application");
  const hasLink = /^https?:\/\//i.test(data.reviewUrl);
  const button = hasLink ? primaryBtnHtml(brand, cta, data.reviewUrl) : "";
  const html = wrapWhiteLabelHtml(brand, title, `<p>${escapeHtml(bodyText)}</p>${note}${button}`);
  const text = `${bodyText}${data.expiringNote ? `\n${data.expiringNote}` : ""}${hasLink ? `\n${sanitizeEmailHref(data.reviewUrl)}` : ""}`;
  return { subject, html, text };
}

/**
 * Sender name for partner emails: "Acme" becomes "Acme Partners", but a program already named
 * "Acme Partners" or "Acme Affiliate Program" is used as is (never "Acme Partners Partners").
 */
export function partnerSenderName(name: string | null | undefined): string {
  const clean = (name ?? "").replace(/[\r\n]+/g, " ").trim();
  if (!clean) return "Partners";
  return /\b(partners?|affiliates?|ambassadors?|creators?|referrals?|program(me)?s?)\s*$/i.test(clean) ? clean : `${clean} Partners`;
}

/**
 * What an invited partner would earn, in one sentence, or null when the program's terms don't fit one
 * (the invitation then says nothing about pay rather than something incomplete).
 */
export function describeInviteOffer(brand: EmailBrandConfig, terms: PartnerCommissionTerms | null, currency: string): string | null {
  if (!terms || terms.laterRateBps != null || terms.minCustomerRevenueMinor || terms.maxCommissionPerPartnerMinor != null) return null;
  const locale = normalizeLocale(brand.locale);
  const percent = (bps: number) =>
    new Intl.NumberFormat(getLocaleDefinition(locale).intlLocale, { style: "percent", maximumFractionDigits: 2 }).format(bps / 10_000);
  if (terms.calcType === "flat") {
    if (terms.flatAmountMinor <= 0 || terms.recurrenceMode === "recurring_capped") return null;
    const vars = { amount: formatLocalizedMoney(terms.flatAmountMinor, currency, locale) };
    return et(brand, terms.recurrenceMode === "one_time" ? "inviteOfferPerCustomer" : "inviteOfferPerSale", vars);
  }
  if (terms.calcType !== "percentage" || terms.initialRateBps <= 0) return null;
  const rate = percent(terms.initialRateBps);
  if (terms.recurrenceMode === "one_time") return et(brand, "inviteOfferFirst", { rate });
  const sameRate = terms.renewalRateBps === terms.initialRateBps;
  if (terms.recurrenceMode === "recurring_capped") return sameRate ? et(brand, "inviteOfferLimited", { rate }) : null;
  if (sameRate) return et(brand, "inviteOfferEach", { rate });
  return terms.renewalRateBps > 0 ? et(brand, "inviteOfferThen", { rate, renewal: percent(terms.renewalRateBps) }) : null;
}

/** A brand invited someone to its partner program. The person never asked for this email. */
export function renderPartnerInvitationEmail(
  brand: EmailBrandConfig,
  data: { displayName?: string | null; acceptUrl: string; offer?: string | null; personalMessage?: string | null },
): RenderedEmail {
  const vars = { brand: brand.brandName, name: data.displayName?.trim() ?? "" };
  const subject = sanitizeSubject(et(brand, "inviteSubject", vars));
  const title = et(brand, vars.name ? "inviteTitleName" : "inviteTitle", vars);
  const body = et(brand, "inviteBody");
  const expiry = et(brand, "inviteExpiry");
  const note = data.personalMessage?.trim() ?? "";
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `${data.offer ? `<p><strong>${escapeHtml(data.offer)}</strong></p>` : ""}${note ? `<p style="white-space:pre-line;">${escapeHtml(note)}</p>` : ""}<p>${escapeHtml(body)}</p>
     ${primaryBtnHtml(brand, et(brand, "inviteCta"), data.acceptUrl)}
     <p style="font-size:13px;color:#686862;">${escapeHtml(expiry)}</p>`,
  );
  const text = [title, data.offer, note, body, sanitizeEmailHref(data.acceptUrl), expiry].filter(Boolean).join("\n\n");
  return { subject, html, text };
}

/** Asks a partner to prove that the address they signed up with is theirs. */
export function renderPartnerEmailVerificationEmail(brand: EmailBrandConfig, data: { verifyUrl: string }): RenderedEmail {
  const vars = { brand: brand.brandName };
  const subject = sanitizeSubject(et(brand, "verifySubject", vars));
  const title = et(brand, "verifyTitle");
  const body = et(brand, "verifyBody", vars);
  const ignore = et(brand, "verifyIgnore");
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<p>${escapeHtml(body)}</p>
     ${primaryBtnHtml(brand, et(brand, "verifyCta"), data.verifyUrl)}
     <p style="font-size:13px;color:#686862;">${escapeHtml(ignore)}</p>`,
  );
  return { subject, html, text: `${body}\n\n${sanitizeEmailHref(data.verifyUrl)}\n\n${ignore}` };
}

/** The brand declined a partner's withdrawal request; the balance is untouched. */
export function renderWithdrawalDeclinedEmail(
  brand: EmailBrandConfig,
  data: { amountMinor: number; currency: string; note?: string | null },
): RenderedEmail {
  const vars = { brand: brand.brandName, amount: formatLocalizedMoney(data.amountMinor, data.currency, normalizeLocale(brand.locale)) };
  const subject = sanitizeSubject(et(brand, "withdrawalDeclinedSubject", vars));
  const title = et(brand, "withdrawalDeclinedTitle");
  const body = et(brand, "withdrawalDeclinedBody", vars);
  const balance = et(brand, "withdrawalDeclinedBalance");
  const note = data.note?.trim() ?? "";
  const noteLabel = et(brand, "teamNoteLabel");
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<p>${escapeHtml(body)}</p>${note ? `<p><strong>${escapeHtml(noteLabel)}:</strong> <span style="white-space:pre-line;">${escapeHtml(note)}</span></p>` : ""}<p>${escapeHtml(balance)}</p>${primaryBtnHtml(brand, et(brand, "openPortalCta"))}`,
  );
  const text = [body, note ? `${noteLabel}: ${note}` : "", balance, sanitizeEmailHref(brand.portalUrl)].filter(Boolean).join("\n\n");
  return { subject, html, text };
}

/**
 * A brand's announcement. Without `announcement` it is only a notice in our own words that one was posted:
 * for addresses nobody has proven, so announcements can't be used to write to strangers.
 */
export function renderPartnerAnnouncementEmail(
  brand: EmailBrandConfig,
  data: { announcement?: { title: string; body: string } | null },
): RenderedEmail {
  const vars = { brand: brand.brandName };
  const title = data.announcement?.title.trim() || et(brand, "announcementSubject", vars);
  const body = data.announcement?.body ?? et(brand, "announcementBody", vars);
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<div style="white-space:pre-line;">${escapeHtml(body)}</div>${primaryBtnHtml(brand, et(brand, "openPortalCta"))}`,
  );
  return { subject: sanitizeSubject(title), html, text: `${body}\n\n${sanitizeEmailHref(brand.portalUrl)}` };
}

/** Tells an account's owner that someone signed in from a device the account hasn't used before. */
export function renderNewSignInEmail(
  brand: EmailBrandConfig,
  data: { browser: string | null; os: string | null; country: string | null; atMs: number; securityUrl: string },
): RenderedEmail {
  const locale = normalizeLocale(brand.locale);
  const intlLocale = getLocaleDefinition(locale).intlLocale;
  let place: string | null = null;
  try {
    place = data.country ? (new Intl.DisplayNames([intlLocale], { type: "region" }).of(data.country) ?? data.country) : null;
  } catch {
    place = data.country;
  }
  const when = `${new Intl.DateTimeFormat(intlLocale, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(data.atMs)} UTC`;
  const facts: Array<[string, string]> = [
    [et(brand, "newSignInDevice"), [data.browser, data.os].filter(Boolean).join(", ") || et(brand, "newSignInUnknownDevice")],
    ...(place ? ([[et(brand, "newSignInPlace"), place]] as Array<[string, string]>) : []),
    [et(brand, "newSignInTime"), when],
  ];
  const vars = { brand: brand.brandName };
  const subject = sanitizeSubject(et(brand, "newSignInSubject", vars));
  const title = et(brand, "newSignInTitle");
  const body = et(brand, "newSignInBody", vars);
  const ok = et(brand, "newSignInOk");
  const notYou = et(brand, "newSignInNotYou");
  const html = wrapWhiteLabelHtml(
    brand,
    title,
    `<p>${escapeHtml(body)}</p>
     <p>${facts.map(([label, value]) => `${escapeHtml(label)}: <strong>${escapeHtml(value)}</strong>`).join("<br>")}</p>
     <p>${escapeHtml(ok)}</p>
     <p>${escapeHtml(notYou)}</p>
     ${primaryBtnHtml(brand, et(brand, "newSignInCta"), data.securityUrl)}`,
  );
  const text = [body, facts.map(([label, value]) => `${label}: ${value}`).join("\n"), ok, notYou, sanitizeEmailHref(data.securityUrl)].join("\n\n");
  return { subject, html, text };
}
