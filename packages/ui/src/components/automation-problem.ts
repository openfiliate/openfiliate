type Translate = (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;

/** Why an automation's last run didn't work, from the code the API returns as `last_problem`. */
export function automationProblemText(t: Translate, code: string): string {
  const status = /^http_(\d+)$/.exec(code)?.[1];
  if (status) return t("automationsUi.pHttp", { status }, "Last run failed: the address answered with error {{status}}.");
  switch (code) {
    case "unreachable":
      return t("automationsUi.pUnreachable", undefined, "Last run failed: the address didn't answer.");
    case "address_refused":
      return t("automationsUi.pAddress", undefined, "Last run failed: this address can't be used. Delete the rule and add it again with a public https address.");
    case "recipient_refused":
      return t("automationsUi.pRecipient", undefined, "Last run failed: the email address isn't on your team or on a verified sending domain.");
    case "email_limit":
      return t("automationsUi.pEmailLimit", undefined, "Last run was skipped: this automation reached its hourly email limit.");
    case "group_missing":
      return t("automationsUi.pGroup", undefined, "Last run failed: the group no longer exists.");
    case "code_failed":
      return t("automationsUi.pCode", undefined, "Last run failed: the promo code couldn't be created. Another partner may have it already.");
    default:
      return t("automationsUi.pOther", undefined, "Last run failed. Delete the rule and add it again, or contact support.");
  }
}
