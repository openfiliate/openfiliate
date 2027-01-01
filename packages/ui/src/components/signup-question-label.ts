import { defaultSignupQuestionKey, type SignupQuestion } from "@openfiliate/core";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;

/** A standard question in the applicant's language; a question the merchant wrote or changed, exactly as they wrote it. */
export function signupQuestionLabel(question: SignupQuestion, t: T): string {
  switch (defaultSignupQuestionKey(question)) {
    case "social_handle":
      return t("portal.signupQuestionChannel", undefined, "Link to your website or main channel");
    case "audience_size":
      return t("portal.signupQuestionReach", undefined, "About how many people do you reach each month?");
    case "promotion_plan":
      return t("portal.signupQuestionPlan", undefined, "How will you promote us?");
    default:
      return question.label;
  }
}
