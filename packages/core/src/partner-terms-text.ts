import { normalizeLocale, type SupportedLocaleCode } from "./i18n.js";

/** The parts of a commission sentence in each language. Numbers, money and periods arrive formatted. */
export interface TermsText {
  first: (rate: string) => string;
  each: (rate: string) => string;
  perSale: (amount: string) => string;
  perCustomer: (amount: string) => string;
  /** Joined to `each`. */
  forPayments: (n: number) => string;
  forPeriod: (period: string) => string;
  lifetime: string;
  renewal: (first: string, then: string) => string;
  later: (rate: string, period: string) => string;
  minimum: (amount: string) => string;
  limit: (amount: string) => string;
}

export const TERMS_TEXT: Record<SupportedLocaleCode, TermsText> = {
  en: {
    first: (r) => `${r} of the first payment`,
    each: (r) => `${r} of each payment`,
    perSale: (a) => `${a} per sale`,
    perCustomer: (a) => `${a} per new customer`,
    forPayments: (n) => ` for up to ${n} payment${n === 1 ? "" : "s"}`,
    forPeriod: (p) => ` for ${p}`,
    lifetime: " for as long as the customer stays",
    renewal: (a, b) => ` (${a} first payment, then ${b})`,
    later: (r, p) => `, ${r} after ${p}`,
    minimum: (a) => `, once the customer has paid ${a}`,
    limit: (a) => `, up to ${a} in total`,
  },
  de: {
    first: (r) => `${r} der ersten Zahlung`,
    each: (r) => `${r} jeder Zahlung`,
    perSale: (a) => `${a} pro Verkauf`,
    perCustomer: (a) => `${a} pro Neukunde`,
    forPayments: (n) => (n === 1 ? " für höchstens 1 Zahlung" : ` für bis zu ${n} Zahlungen`),
    forPeriod: (p) => ` für ${p}`,
    lifetime: ", solange der Kunde bleibt",
    renewal: (a, b) => ` (${a} bei der ersten Zahlung, danach ${b})`,
    // "nach 12 Monaten", "nach 10 Tagen"
    later: (r, p) => `, ${r} nach ${p.replace(/(Monate|Tage)$/, "$1n")}`,
    minimum: (a) => `, sobald der Kunde ${a} bezahlt hat`,
    limit: (a) => `, insgesamt höchstens ${a}`,
  },
  fr: {
    first: (r) => `${r} du premier paiement`,
    each: (r) => `${r} de chaque paiement`,
    perSale: (a) => `${a} par vente`,
    perCustomer: (a) => `${a} par nouveau client`,
    forPayments: (n) => (n === 1 ? ", pour 1 paiement au maximum" : `, pour ${n} paiements au maximum`),
    forPeriod: (p) => ` pendant ${p}`,
    lifetime: " tant que le client reste",
    renewal: (a, b) => ` (${a} au premier paiement, puis ${b})`,
    later: (r, p) => `, ${r} après ${p}`,
    minimum: (a) => `, une fois que le client a payé ${a}`,
    limit: (a) => `, jusqu'à ${a} au total`,
  },
  es: {
    first: (r) => `${r} del primer pago`,
    each: (r) => `${r} de cada pago`,
    perSale: (a) => `${a} por venta`,
    perCustomer: (a) => `${a} por cliente nuevo`,
    forPayments: (n) => (n === 1 ? ", como máximo 1 pago" : `, hasta ${n} pagos`),
    forPeriod: (p) => ` durante ${p}`,
    lifetime: " mientras el cliente siga",
    renewal: (a, b) => ` (${a} en el primer pago y luego ${b})`,
    later: (r, p) => `, ${r} después de ${p}`,
    minimum: (a) => `, cuando el cliente haya pagado ${a}`,
    limit: (a) => `, hasta ${a} en total`,
  },
  "pt-BR": {
    first: (r) => `${r} do primeiro pagamento`,
    each: (r) => `${r} de cada pagamento`,
    perSale: (a) => `${a} por venda`,
    perCustomer: (a) => `${a} por novo cliente`,
    forPayments: (n) => (n === 1 ? ", no máximo 1 pagamento" : `, em até ${n} pagamentos`),
    forPeriod: (p) => ` durante ${p}`,
    lifetime: " enquanto o cliente continuar",
    renewal: (a, b) => ` (${a} no primeiro pagamento e depois ${b})`,
    later: (r, p) => `, ${r} após ${p}`,
    minimum: (a) => `, depois que o cliente tiver pago ${a}`,
    limit: (a) => `, até ${a} no total`,
  },
  "zh-CN": {
    first: (r) => `首次付款的 ${r}`,
    each: (r) => `每次付款的 ${r}`,
    perSale: (a) => `每笔销售 ${a}`,
    perCustomer: (a) => `每位新客户 ${a}`,
    forPayments: (n) => `，最多 ${n} 次付款`,
    forPeriod: (p) => `，持续 ${p}`,
    lifetime: "，客户留存期间持续有效",
    renewal: (a, b) => `（首次付款 ${a}，之后 ${b}）`,
    later: (r, p) => `，${p}后为 ${r}`,
    minimum: (a) => `，客户累计付款达到 ${a} 后开始`,
    limit: (a) => `，总计最多 ${a}`,
  },
  "zh-TW": {
    first: (r) => `首次付款的 ${r}`,
    each: (r) => `每次付款的 ${r}`,
    perSale: (a) => `每筆銷售 ${a}`,
    perCustomer: (a) => `每位新客戶 ${a}`,
    forPayments: (n) => `，最多 ${n} 次付款`,
    forPeriod: (p) => `，持續 ${p}`,
    lifetime: "，客戶留存期間持續有效",
    renewal: (a, b) => `（首次付款 ${a}，之後 ${b}）`,
    later: (r, p) => `，${p}後為 ${r}`,
    minimum: (a) => `，客戶累計付款達到 ${a} 後開始`,
    limit: (a) => `，總計最多 ${a}`,
  },
  ja: {
    first: (r) => `初回支払いの${r}`,
    each: (r) => `各支払いの${r}`,
    perSale: (a) => `販売1件につき${a}`,
    perCustomer: (a) => `新規顧客1人につき${a}`,
    forPayments: (n) => `（最大${n}回の支払いまで）`,
    forPeriod: (p) => `（${p}間）`,
    lifetime: "（顧客が継続する限り）",
    renewal: (a, b) => `（初回${a}、以降${b}）`,
    later: (r, p) => `、${p}後は${r}`,
    minimum: (a) => `、顧客の支払い合計が${a}に達してから`,
    limit: (a) => `、合計${a}まで`,
  },
  ko: {
    first: (r) => `첫 결제의 ${r}`,
    each: (r) => `매 결제의 ${r}`,
    perSale: (a) => `판매당 ${a}`,
    perCustomer: (a) => `신규 고객당 ${a}`,
    forPayments: (n) => `(최대 ${n}회 결제)`,
    forPeriod: (p) => `(${p} 동안)`,
    lifetime: "(고객이 유지되는 동안)",
    renewal: (a, b) => ` (첫 결제 ${a}, 이후 ${b})`,
    later: (r, p) => `, ${p} 후 ${r}`,
    minimum: (a) => `, 고객의 누적 결제액이 ${a}에 도달한 후부터`,
    limit: (a) => `, 총 ${a}까지`,
  },
  ar: {
    first: (r) => `${r} من الدفعة الأولى`,
    each: (r) => `${r} من كل دفعة`,
    perSale: (a) => `${a} لكل عملية بيع`,
    perCustomer: (a) => `${a} لكل عميل جديد`,
    forPayments: (n) => ` (الحد الأقصى لعدد الدفعات: ${n})`,
    forPeriod: (p) => ` (المدة: ${p})`,
    lifetime: " طوال فترة بقاء العميل",
    renewal: (a, b) => ` (${a} للدفعة الأولى، ثم ${b})`,
    later: (r, p) => `، ثم ${r} بعد مرور ${p}`,
    minimum: (a) => `، بعد أن يدفع العميل ${a}`,
    limit: (a) => `، بحد أقصى ${a} إجمالاً`,
  },
};

export function termsTextFor(locale: string | null | undefined): TermsText {
  return TERMS_TEXT[normalizeLocale(locale)] ?? TERMS_TEXT.en;
}
