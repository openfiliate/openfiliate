import { countryDisplayName } from "./PayoutDisplay.js";

/** Every ISO 3166-1 country and territory. */
const COUNTRIES =
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(
    " ",
  );
const EU = new Set("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE".split(" "));

export type TaxFormType = "W9" | "W8BEN" | "W8BENE" | "DAC7";

/** All countries, sorted by their name in the given language. */
export function taxCountryOptions(locale?: string): Array<{ code: string; name: string }> {
  return COUNTRIES.map((code) => ({ code, name: countryDisplayName(code, locale) })).sort((a, b) => a.name.localeCompare(b.name, locale));
}

/** The form for a partner's country: their choice stays while it can be right, otherwise the usual one for that country. */
export function taxFormForCountry(country: string, current: TaxFormType, entity: "individual" | "llc" | "corporation"): TaxFormType {
  if (country === "US") return "W9";
  const foreign = entity === "corporation" ? "W8BENE" : "W8BEN";
  if (EU.has(country)) return current === "W9" ? "DAC7" : current;
  return current === "W9" || current === "DAC7" ? foreign : current;
}

/** W-9 is for the US only, and the US files nothing else. An empty country fits nothing yet, and contradicts nothing. */
export function taxFormContradictsCountry(form: TaxFormType, country: string): boolean {
  return country !== "" && (form === "W9") !== (country === "US");
}
