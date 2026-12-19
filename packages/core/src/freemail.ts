/**
 * Consumer mailbox providers. An address on one of these domains says nothing about the company
 * a person works for, so domain-wide matching (B2B deal locks, corporate trial detection) must
 * never treat the domain itself as an organisation. Kept in one place so every feature agrees.
 */
export const FREEMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "yahoo.co.jp", "yahoo.fr", "yahoo.de", "yahoo.es",
  "yahoo.it", "yahoo.com.br", "yahoo.co.in", "ymail.com", "rocketmail.com", "outlook.com", "outlook.fr",
  "outlook.de", "hotmail.com", "hotmail.co.uk", "hotmail.fr", "hotmail.de", "hotmail.it", "hotmail.es", "live.com",
  "live.co.uk", "live.fr", "live.de", "msn.com", "icloud.com", "me.com", "mac.com", "aol.com", "aim.com",
  "proton.me", "protonmail.com", "protonmail.ch", "pm.me", "tutanota.com", "tuta.io", "fastmail.com", "hey.com",
  "zoho.com", "zohomail.com", "mail.com", "email.com", "inbox.com", "gmx.com", "gmx.net", "gmx.de", "gmx.at",
  "gmx.ch", "web.de", "t-online.de", "freenet.de", "yandex.com", "yandex.ru", "ya.ru", "mail.ru", "bk.ru",
  "inbox.ru", "list.ru", "rambler.ru", "qq.com", "foxmail.com", "163.com", "126.com", "yeah.net", "sina.com",
  "sina.cn", "sohu.com", "aliyun.com", "naver.com", "daum.net", "hanmail.net", "kakao.com", "orange.fr",
  "wanadoo.fr", "free.fr", "laposte.net", "sfr.fr", "libero.it", "virgilio.it", "tiscali.it", "seznam.cz",
  "wp.pl", "o2.pl", "interia.pl", "onet.pl", "rediffmail.com", "comcast.net", "verizon.net", "att.net",
  "sbcglobal.net", "bellsouth.net", "cox.net", "charter.net", "btinternet.com", "sky.com", "virginmedia.com",
  "ntlworld.com", "shaw.ca", "rogers.com", "sympatico.ca", "bigpond.com", "optusnet.com.au", "uol.com.br",
  "bol.com.br", "terra.com.br", "hushmail.com", "mailfence.com", "posteo.de", "duck.com",
]);

/**
 * Domains reserved for documentation and testing (RFC 2606 / RFC 6761). No organisation can own
 * one, and they can't receive mail, so they say nothing about who someone works for either.
 */
const RESERVED_EXAMPLE_DOMAINS: ReadonlySet<string> = new Set(["example.com", "example.net", "example.org"]);
const RESERVED_EXAMPLE_TLDS = [".example", ".test", ".invalid", ".localhost"] as const;

export function isReservedExampleDomain(domain: string | null | undefined): boolean {
  if (!domain) return false;
  const d = domain.trim().toLowerCase().replace(/\.$/, "");
  if (!d) return false;
  if (RESERVED_EXAMPLE_DOMAINS.has(d) || [...RESERVED_EXAMPLE_DOMAINS].some((r) => d.endsWith(`.${r}`))) return true;
  return RESERVED_EXAMPLE_TLDS.some((tld) => d.endsWith(tld) || d === tld.slice(1));
}

export function isFreemailDomain(domain: string | null | undefined): boolean {
  if (!domain) return false;
  return FREEMAIL_DOMAINS.has(domain.trim().toLowerCase().replace(/\.$/, ""));
}

/**
 * True when an email domain says nothing about the organisation behind it: a consumer mailbox
 * provider or a reserved example/test domain. Domain-wide matching (colleague self-referral,
 * B2B deal locks, one customer per company domain) uses this. Join guards that ask for a
 * "business email" keep using isFreemailDomain.
 */
export function isNonOrganisationEmailDomain(domain: string | null | undefined): boolean {
  return isFreemailDomain(domain) || isReservedExampleDomain(domain);
}
