import { describe, expect, it } from "vitest";

import { EMAIL_BODY_NOT_STORED, emailBodyForLog } from "../packages/core/src/ports.js";

describe("email log never stores one-time links", () => {
  it("withholds the body of every sign-in, reset, verification, invitation and confirmation email", () => {
    for (const template of [
      "partner.password_reset",
      "creator.password_reset",
      "cloud.password_reset",
      "admin.password_reset",
      "partner.magic_link",
      "cloud.magic_link",
      "account.verify_email",
      "cloud.team_invite",
      "partner.direct_invitation",
      "team.invitation",
      "wordpress_partner_link_confirm",
    ]) {
      expect(emailBodyForLog(template, "Reset: https://app.example/reset?token=abc123secret", undefined), template).toBe(EMAIL_BODY_NOT_STORED);
    }
  });

  it("keeps ordinary emails, with any listed secrets redacted", () => {
    expect(emailBodyForLog("merchant.pending_digest", "3 applications are waiting", undefined)).toBe("3 applications are waiting");
    expect(emailBodyForLog("partner.commission_earned", "Code SECRETVALUE123 earned $5", ["SECRETVALUE123"])).toBe("Code [redacted] earned $5");
  });
});

describe("partner email sender name", () => {
  it("adds 'Partners' only when the program name doesn't already say so", async () => {
    const { partnerSenderName } = await import("../packages/core/src/emails.js");
    expect(partnerSenderName("Acme")).toBe("Acme Partners");
    expect(partnerSenderName("Northwind Partners")).toBe("Northwind Partners");
    expect(partnerSenderName("Acme Affiliate Program")).toBe("Acme Affiliate Program");
    expect(partnerSenderName("Acme Ambassadors")).toBe("Acme Ambassadors");
    expect(partnerSenderName("Creators Club")).toBe("Creators Club Partners");
    expect(partnerSenderName("  ")).toBe("Partners");
    expect(partnerSenderName(null)).toBe("Partners");
    expect(partnerSenderName("Evil\r\nBcc: x@y.z")).toBe("Evil Bcc: x@y.z Partners");
  });
});

describe("commission email minimum", () => {
  it("parses the stored minimum and keeps it when switches are saved", async () => {
    const { parseEarningsAlertMinimum, serializeEmailPreferences } = await import("../packages/core/src/email-preferences.js");
    expect(parseEarningsAlertMinimum(null)).toBe(0);
    expect(parseEarningsAlertMinimum('{"earnings":true,"earningsMinMinor":2500}')).toBe(2500);
    expect(parseEarningsAlertMinimum('{"earningsMinMinor":-5}')).toBe(0);
    expect(parseEarningsAlertMinimum("not json")).toBe(0);
    const prev = '{"earnings":true,"earningsMinMinor":2500}';
    expect(JSON.parse(serializeEmailPreferences(prev, { earnings: false }))).toEqual({ earnings: false, earningsMinMinor: 2500 });
    expect(JSON.parse(serializeEmailPreferences(prev, { earnings: true }, null))).toEqual({ earnings: true });
    expect(JSON.parse(serializeEmailPreferences(prev, { earnings: true }, 900))).toEqual({ earnings: true, earningsMinMinor: 900 });
  });
});
