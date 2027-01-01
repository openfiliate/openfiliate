export interface SignupQuestion {
  key: string;
  label: string;
  required?: boolean;
}

/** What a new program's application form asks, so a merchant can tell a real promoter from a coupon hunter. All optional and editable. */
export const DEFAULT_SIGNUP_QUESTIONS: SignupQuestion[] = [
  { key: "social_handle", label: "Link to your website or main channel", required: false },
  { key: "audience_size", label: "About how many people do you reach each month?", required: false },
  { key: "promotion_plan", label: "How will you promote us?", required: false },
];

/** Labels programs got before; kept so their forms are translated too. */
const EARLIER_DEFAULT_LABELS: Record<string, string> = {
  social_handle: "Primary Channel (YouTube / TikTok / Blog)",
  audience_size: "Estimated Monthly Reach",
};

/** The key of a question the merchant left as it came: the portal shows it in the applicant's language. */
export function defaultSignupQuestionKey(question: SignupQuestion): string | null {
  const standard = DEFAULT_SIGNUP_QUESTIONS.find((q) => q.key === question.key);
  return standard && (question.label === standard.label || question.label === EARLIER_DEFAULT_LABELS[question.key]) ? question.key : null;
}
