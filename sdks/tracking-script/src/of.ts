const w = window as unknown as Record<string, any>;
const d = document;
const loc = location;
const enc = encodeURIComponent;
const K_CLK = "_of_clk";
const K_CPN = "_of_cpn";
const K_F = "_of_fclk";
const OC = "of_click_id";
const OP = "of_coupon_code";
const DOF = "data-of-";

if (!w.__ofLoaded && (top === self || (innerWidth > 1 && innerHeight > 1))) {
  w.__ofLoaded = 1;
  const ls = (k: string, v?: string | 0): any => {
    try {
      return v == 0 ? localStorage.removeItem(k) : v ? localStorage.setItem(k, v) : localStorage.getItem(k);
    } catch {}
  };
  const up = (s: string) => s.trim().toUpperCase();
  const qs = <T extends Element = HTMLElement>(s: string, r: ParentNode = d) => r.querySelector<T>(s);
  const qsa = <T extends Element = HTMLElement>(s: string, r: ParentNode = d) => r.querySelectorAll<T>(s);
  const ga = (el: Element | null | undefined, k: string) => el?.getAttribute(k) || "";
  const sa = (el: Element, k: string, v: string) => el.setAttribute(k, v);
  const ce = <K extends keyof HTMLElementTagNameMap>(t: K, p: Node, x?: string) => {
    const e = p.appendChild(d.createElement(t));
    if (x) e.textContent = x;
    return e;
  };
  const on = (t: EventTarget | null | undefined, e: string, f: (ev: any) => void, c?: boolean) =>
    t?.addEventListener(e, f, c);
  const sc = qs<HTMLScriptElement>("script[data-key^=of_pk_]") || (d.currentScript as HTMLScriptElement | null);
  const ua = (el: Element | null | undefined, k: string) => ga(el, "data-" + k);
  const da = (k: string) => ua(sc, k);
  const split = (v: string) => v.split(/\s*,\s*/);
  const shd = (el: HTMLElement) => el.shadowRoot || el.attachShadow({ mode: "open" });
  const EV_C = "click";
  const CID_Q = "of_cid";
  const W_Q = "of_w";
  const cpBtn = (p: Node, v: string) =>
    on(ce("button", p, v), EV_C, (e) => {
      e.currentTarget.textContent = "✓";
      navigator.clipboard?.writeText(v).catch(() => {});
    });

  const pubKey = da("key");
  const endpoint = (da("endpoint") || sc?.src?.replace(/\/of\.js.*$/, "") || loc.origin).replace(/\/$/, "");
  const hp = loc.hostname.split(".");
  const hn = /\.com?\.[a-z]{2}$/.test(loc.hostname) ? 3 : 2;
  const dm = da("cookie-domain") || (hp.length < hn ? "" : "." + hp.slice(-hn).join("."));
  const paramNames = split(da("param") || "via,ref,aff,tap_s,fpr,dub_id,am_id");
  const couponParams = split(da("coupon-param") || "promo,coupon,discount");
  // identify/conversion always send the latest click as clickId and the first as firstClickId; the server
  // credits the one the program's model picks (it validates both ids). The site's tag may pin the model:
  // "first-touch" puts the first click on single-id checkout links while its window came from the server;
  // "last-touch" stops sending the first click.
  const attr = da("attribution");
  const ftA = attr.replace("_", "-") == "first-touch";
  const stripQ = (ks: string[], h?: 1) => {
    const u = new URL(loc.href);
    for (const k of ks) u.searchParams.delete(k);
    if (h) u.hash = "";
    return u + "";
  };
  // Recorded landing URLs never carry the #fragment or auth/session/personal parameters.
  const cleanLoc = () =>
    stripQ(
      split("code,state,token,access_token,id_token,sso,reset,invite,email,e,password,pw,auth,key,secret,sig,signature,session,sid"),
      1,
    );
  const showBanner = da("welcome-banner") == "true";
  const cleanUrl = da("clean-url") == "true";
  const stripeAuto = da("stripe-auto") != "false";

  // data-consent="opt-in": store nothing until `of("consent","granted")`; "gcm" waits for Google Consent
  // Mode (ad_storage, else analytics_storage, granted in the dataLayer); "tcf" for TCF purpose 1 (__tcfapi).
  // data-gpc="respect": a browser Global Privacy Control signal also defers storage until consent.
  const cm = da("consent");
  const gpc = da("gpc") == "respect" && !!(navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl;
  let consent = !/^(opt-in|gcm|tcf)$/.test(cm) && !gpc;
  // The visitor said yes on this page: an answer that asks for consent in their region can't take it back.
  let said: boolean | undefined;
  // True when this visitor must be asked first and hasn't answered.
  const ask = (x: unknown) => x && !said && !(consent = !1);
  // What this page knows, by storage key: the value, the code or mark kept with it, and the days it has left.
  // Without consent this is all there is; consent writes it to the browser, and a denial only empties the browser.
  type Known = { val?: string | null; c?: string | null; d: number };
  const mem: Record<string, Known | 0> = {};

  const readCk = (k: string) => {
    try {
      return decodeURIComponent(d.cookie.match("(?:^|; )" + k + "=([^;]*)")?.[1] || "") || null;
    } catch {
      return null;
    }
  };

  const setCk = (k: string, v: string, age: number) => {
    const b = `${k}=${enc(v)};Path=/;Max-Age=${age};SameSite=Lax${loc.protocol[5] ? ";Secure" : ""}`;
    try {
      // Drop this host's own cookie first: it would hide the domain-wide one from servers (or keep the old
      // value where the browser refuses the domain, such as *.myshopify.com).
      if (dm) (d.cookie = `${k}=;Path=/;Max-Age=0`), (d.cookie = `${b};Domain=${dm}`);
      if (!dm || !readCk(k)) d.cookie = b;
    } catch {}
  };
  const wipe = (k: string) => (setCk(k, "", 0), ls(k, 0));
  const clr = (k: string) => ((mem[k] = 0), wipe(k));

  const post = (p: string, b: unknown) =>
    fetch(`${endpoint}/v1/sdk/${p}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(pubKey && { Authorization: "Bearer " + pubKey }) },
      body: JSON.stringify(b),
      keepalive: !0,
    });
  // consentRequired: the visitor's region needs consent and the program asks for it. Checked before anything
  // in the answer is stored, whichever call it came from (a click, a promo code).
  const postJ = (p: string, b: unknown) => post(p, b).then((r) => r.json()).then((j) => (ask(j?.consentRequired), j));

  const save = (k: string, val: string, d = 30, c?: string | null) => {
    mem[k] = { val, c, d };
    if (!consent) return;
    setCk(k, val, (d * 86400) | 0);
    ls(k, JSON.stringify({ v: val, c, exp: Date.now() + d * 864e5 }));
  };

  const saveCpn = (code: string, days?: number) => up(code) && save(K_CPN, up(code), days);

  const known = (k: string): Known => {
    // The first click is read again every time: another tab may have dropped one the server didn't know.
    if (mem[k] && (!consent || k != K_F)) return mem[k];
    let s: Known = { val: readCk(k) || readCk(k + "_js"), d: 30 };
    try {
      const p = JSON.parse(ls(k) || "0");
      const d = (p.exp - Date.now()) / 864e5;
      if (d > 0) {
        const val = p.v || p.id || p.code;
        if (!s.val && consent && val) save(k, val, d, p.c);
        s = { val, c: p.c || p.code, d };
      } else if (p) ls(k, 0);
    } catch {}
    return s.val ? (mem[k] = s) : s;
  };
  const getCid = () => known(K_CLK).val || null;
  const getF = () => known(K_F).val;
  const getCpn = () => known(K_CPN).val || known(K_CLK).c || null;
  // The click put on single-id checkout links / cart attributes: on first-touch sites the first click,
  // only while its unexpired window is server-derived; otherwise (and never outranking it) the latest.
  const pc = () => (ftA && known(K_F).c == "s" && getF()) || getCid();

  const clrCpn = () => {
    clr(K_CPN);
    const s = known(K_CLK);
    if (s.val) save(K_CLK, s.val, s.d);
  };

  // A click is known (again): on first-touch sites an unmarked first click is confirmed with the server.
  const told = () => {
    const f = known(K_F);
    if (f.val && f.c != "s" && ftA && pubKey && consent)
      postJ("clicks/confirm", { clickId: f.val }).then(
        (j) => (j?.windowSeconds > 0 ? save(K_F, f.val!, j.windowSeconds / 86400, "s") : j?.error?.code == "click_not_found" && clr(K_F)),
        () => {},
      );
    dispatchEvent(new CustomEvent("openfiliate:attributed", { detail: { clickId: getCid(), couponCode: getCpn() } }));
  };
  // sv: the window came from our API (clicks/coupon cookieWindowDays). Nothing in the URL (of_w, of_m) marks
  // a click: a URL click id is stored unmarked and, on first-touch sites, confirmed once with the server.
  const saveClk = (cid: string, days?: number, code?: string | null, sv?: unknown) => {
    if (code) saveCpn(code, days);
    save(K_CLK, cid, days, getCpn());
    // First touch: written once and never replaced while it is still valid; "s" marks a server window.
    if (!getF()) save(K_F, cid, days, sv ? "s" : null);
    told();
  };

  const decA = (a: HTMLAnchorElement, cid: string | null, cpn: string | null) => {
    if (!stripeAuto || (!cid && !cpn)) return;
    try {
      const hr = ga(a, "href");
      if (!hr || hr[0] == "#") return;
      const u = new URL(a.href);
      if (!/^https?:/.test(u.protocol)) return;
      const sp = u.searchParams;
      const setN = (k: string, v: string) => sp.has(k) || sp.set(k, v);
      const h = "." + u.hostname;
      if (h.endsWith(".stripe.com")) {
        if (cid) setN("client_reference_id", "of_" + cid);
        if (cpn) setN("prefilled_promo_code", cpn);
      } else if (u.href.includes("lemonsqueezy.com/checkout/buy/")) {
        if (cid) sp.set(`checkout[custom][${OC}]`, cid);
        if (cpn) (sp.set(`checkout[custom][${OP}]`, cpn), setN("checkout[discount_code]", cpn));
      } else if (h.endsWith(".myshopify.com") || a.hasAttribute(DOF + "shopify-checkout")) {
        if (cid) (sp.set(CID_Q, cid), sp.set(`attributes[${OC}]`, cid));
        if (cpn && !u.pathname.startsWith("/discount/")) {
          u.search = "?redirect=" + enc(u.pathname + u.search || "/checkout");
          u.pathname = "/discount/" + enc(cpn);
        }
      } else if (h.endsWith(".polar.sh") || a.hasAttribute(DOF + "checkout")) {
        if (cid) (sp.set(`metadata[${OC}]`, cid), sp.set(OC, cid));
        if (cpn) (sp.set(`metadata[${OP}]`, cpn), setN("discount_code", cpn));
      } else return;
      a.href = u + "";
    } catch {}
  };

  const decDom = (clickId?: string | null, code?: string | null) => {
    const cid = clickId ?? pc();
    const cpn = code ?? getCpn();
    if (!cid && !cpn) return;
    if (stripeAuto) {
      const cr = "client-reference-id";
      for (const a of qsa<HTMLAnchorElement>("a[href]")) decA(a, cid, cpn);
      if (cid) for (const el of qsa("stripe-pricing-table")) ga(el, cr) || sa(el, cr, "of_" + cid);
      for (const el of qsa("[data-paddle-product],.paddle_button")) {
        try {
          const pr = JSON.parse(ua(el, "custom-data") || "{}");
          if (cid && !pr[OC]) pr[OC] = cid;
          if (cpn) ((pr[OP] = cpn), ua(el, "discount-code") || sa(el, "data-discount-code", cpn));
          sa(el, "data-custom-data", JSON.stringify(pr));
        } catch {}
      }
    }
    for (const f of qsa<HTMLFormElement>(`form[${DOF}track]`))
      for (const [k, v] of [[OC, cid], [OP, cpn]] as const)
        if (v) {
          const i = qs<HTMLInputElement>(`input[name=${k}]`, f) || ce("input", f);
          i.type = "hidden";
          i.name = k;
          i.value = v;
        }
    for (const i of qsa<HTMLInputElement>(`input[${DOF}coupon-input],input[${DOF}auto-fill]`)) {
      const v = ga(i, DOF + "auto-fill") == "click_id" ? cid : cpn;
      if (v && !i.value) i.value = v;
    }
  };

  const renderBnr = (b: Record<string, string | undefined>) => {
    const txt = [b.affiliateName || b.couponCode, b.discountLabel].filter(Boolean).join(" · ");
    if (!showBanner || !txt) return;
    qs("#of-b")?.remove();
    const h = ce("div", d.body);
    h.id = "of-b";
    const s = ce("div", shd(h));
    s.style.cssText = "position:fixed;right:8px;bottom:8px;background:#000;color:#fff";
    ce("span", s, txt);
    if (b.couponCode) cpBtn(s, b.couponCode);
    on(ce("button", s, "×"), EV_C, () => h.remove());
  };

  const applyCpn = async (raw: string, sub1?: string | null) => {
    const code = up(raw);
    if (code && pubKey)
      try {
        const j = await postJ("coupons/validate", { code, landingUrl: cleanLoc(), referrer: d.referrer, sub1 });
        const c = j?.code;
        if (j?.valid && c) {
          const days = j.cookieWindowDays || 30;
          const bnr = { affiliateName: j.affiliate?.displayName, couponCode: c, discountLabel: j.discountLabel };
          saveCpn(c, days);
          if (j.clickId && !getCid()) saveClk(j.clickId, days, c, j.cookieWindowDays);
          decDom(pc(), c);
          renderBnr(bnr);
          dispatchEvent(new CustomEvent("openfiliate:coupon", { detail: j }));
          return { ...bnr, valid: !0, code: c, stripePromotionCodeId: j.rewardPayload?.stripePromotionCodeId || null };
        }
        if (getCpn() == code) clrCpn();
        renderBnr({ affiliateName: code + " ✕" });
        return { valid: !1, code, reason: j?.reason };
      } catch {}
    return { valid: !1, code };
  };

  const mountW = async (t: string | HTMLElement, u: Record<string, unknown>) => {
    const el = (t as any)?.trim ? qs(t as string) : (t as HTMLElement);
    if (el && pubKey && u?.email)
      try {
        const dta = await postJ("referral-widget", u);
        const url = dta?.shortUrl || dta?.referralUrl;
        if (url) {
          const sh = shd(el);
          sh.textContent = "";
          cpBtn(sh, url);
          return dta;
        }
      } catch {}
    return null;
  };

  on(
    d,
    EV_C,
    (e) => {
      const a = e.target?.closest?.("a");
      if (a) decA(a, pc(), getCpn());
    },
    !0,
  );
  on(d, "submit", (e) => {
    const f = e.target?.closest?.(`form[${DOF}coupon-widget]`);
    if (f) {
      e.preventDefault();
      const v = qs<HTMLInputElement>("input", f)?.value;
      const st = qs(`[${DOF}coupon-status]`, f);
      if (v) void applyCpn(v).then((r) => st && (st.textContent = r.valid ? r.code + " ✓" : "✕"));
    }
  });
  if (w.MutationObserver) {
    let qd = 0;
    new MutationObserver(() => qd || ((qd = 1), requestAnimationFrame(() => ((qd = 0), decDom())))).observe(d, {
      childList: !0,
      subtree: !0,
    });
  }

  const track = async () => {
    if (d.readyState[0] === "l") await new Promise((r) => on(d, "DOMContentLoaded", r));
    const sp = new URLSearchParams(loc.search);
    const gp = (k: string) => sp.get(k);
    const exCid = (gp(CID_Q) || gp(K_CLK))?.match(/^(?:of_(?=clk_))?([\w-]{4,64})$/)?.[1] || null;
    // An earlier click or code is kept (no new promo applied) only when the site's tag says first touch.
    const keep = ftA && (getF() || getCid() || getCpn());
    // Every new click is stored as the latest (_of_clk); only _of_fclk is written once. Nothing in the URL
    // can stop a later click from being stored: of_m is not read, and of_w only sets how long the browser
    // keeps the id (1-365 days). The server checks every id and its own expiry before crediting it.
    // of_c: the server knows this visitor is in a region where storing a click id needs consent
    // (EEA, UK, Switzerland) and the program asks for it: keep ids in memory until consent is given.
    const wait = ask(gp("of_c"));
    const winDays = Math.min(365, Math.max(1, +gp(W_Q)! || 30));
    const urlPromo = gp(couponParams.find(gp)!);
    const s1 = gp("sub1") || gp("tm_subid1");
    // The click this browser had before: the server chains a visitor's clicks into one conversion path.
    const prev = getCid();
    // data-partner: the page belongs to this partner. Like a ?via= link, but only for visitors no click brought before.
    // Our own short links (of_l) always say `via`, whatever names the tag reads.
    const handle = gp(gp("of_l") ? "via" : paramNames.find(gp)!) || (!prev && da("partner"));
    if (exCid) {
      if (prev && prev != exCid && pubKey && consent) post("clicks/confirm", { clickId: exCid, previousClickId: prev }).catch(() => {});
      saveClk(exCid, winDays, urlPromo);
    }

    if (!exCid && handle && pubKey) {
      const landingUrl = cleanLoc();
      const report = () =>
        postJ("clicks", {
          // Everything else in the address (sub ids, `tap_s`) the server reads from landingUrl.
          handle,
          landingUrl,
          referrer: d.referrer,
          sub1: s1,
          previousClickId: prev,
          consent: said,
        })
          .then((j) => {
            if (j?.clickId) saveClk(j.clickId, j.cookieWindowDays || winDays, urlPromo, j.cookieWindowDays);
            if (j?.banner && !urlPromo) renderBnr(j.banner);
            decDom();
          })
          .catch(() => {});
      // A partner's short link to a visitor who must be asked first: the visit is not reported before a yes.
      if (wait) held = report;
      else await report();
    }

    if (urlPromo && pubKey && !keep) await applyCpn(urlPromo, s1);
    for (const el of qsa(`[${DOF}referral-widget]`))
      void mountW(el, {
        email: ua(el, "user-email"),
        displayName: ua(el, "user-name"),
        externalCustomerId: ua(el, "user-id"),
        customerSignature: ua(el, "customer-signature"),
      });
    if (cleanUrl) {
      const c = stripQ([...paramNames, ...couponParams, CID_Q, K_CLK, W_Q, "of_m", "of_l"]);
      if (c != loc.href) history.replaceState(null, "", c);
    }
    decDom();
  };

  let tp: Promise<void>;
  // The report of a visit that waits for a yes.
  let held: (() => Promise<void>) | undefined;
  // A storage or network failure in tracking never makes later of() calls reject.
  const runTrack = () => (tp = track().catch(() => {}));
  // The server answers firstClickInvalid when the stored first click is unknown or expired: it is
  // dropped so it never stands in for a valid click again.
  const send = (p: string, b: any) =>
    tp.then(() =>
      post(p, { ...b, clickId: getCid(), firstClickId: /^last/.test(attr) ? null : getF(), couponCode: b.couponCode || getCpn(), consentMode: cm || "none" }).then(
        (r) => (r.clone().json().then((j: any) => j?.firstClickInvalid && clr(K_F), () => {}), r),
      ),
    );

  const identify = (a1: any, a2?: any) =>
    a1 && pubKey ? send("customers/identify", a1.trim ? { ...a2, externalId: a1 } : a1) : null;
  const setC = (yes: boolean) => {
    const ks = [K_CLK, K_CPN, K_F];
    // Read before the switch: without consent the page's own memory is what counts.
    const now = ks.map(known);
    consent = said = yes;
    if (yes) (tp = tp.then(held)), (held = void 0);
    ks.map((k, i) => (yes ? now[i]!.val && save(k, now[i]!.val!, now[i]!.d, now[i]!.c) : wipe(k)));
    if (!yes) wipe(K_CLK + "_js");
    else if (getCid()) told();
    return !0;
  };
  const cmds: Record<string, (a1?: any, a2?: any) => unknown> = {
    getClickId: pc,
    getFirstClickId: getF,
    getCoupon: getCpn,
    coupon: (c) => (c?.trim ? applyCpn(c) : null),
    clearCoupon: () => (clrCpn(), !0),
    mountReferralWidget: mountW,
    consent: (a) => (a == "granted" || a == "denied") && setC(a == "granted"),
    customer: identify,
    identify,
    lead: identify,
    conversion: (a1, a2, p = a2 || a1) =>
      p?.signedToken ? send("conversions", p).then((r) => r.json()) : tp.then(() => ({ rejected: !0 })),
  };
  const api = (cmd: string, a1?: any, a2?: any): unknown => cmds[cmd]?.(a1, a2) ?? null;

  const q = w.of?.q || [];
  w.of = api;
  w.OpenFiliate = { getClickId: pc, getPromoCode: getCpn, identify, track: runTrack };
  void runTrack();
  for (const a of q) api(...(a as [string, any, any]));
  // gcm/tcf follow the CMP both ways, from its first answer on: "denied" clears ids an earlier page stored (this
  // page keeps them in memory, so a banner that confirms the earlier choice a moment later loses nothing).
  const cmp = (g: boolean) => g !== said && setC(g);
  if (cm == "gcm")
    setInterval(() => {
      // The browser can't tell which region a default with `region` is for: one that denies counts for everybody
      // until an update, and one that grants for nobody.
      const val = (c: any) => c.ad_storage || c.analytics_storage;
      const o: [any, any, any, any] = [{}, {}, {}, {}];
      for (const e of w.dataLayer || [])
        e?.[0] == "consent" && Object.assign(o[e[1] == "update" ? 3 : e[2].region ? (val(e[2]) == "denied" ? 2 : 0) : 1], e[2]);
      const v = val(Object.assign(...o));
      v && cmp(v == "granted");
    }, 500);
  if (cm == "tcf") w.__tcfapi?.("addEventListener", 2, (t: any, ok: any) => ok && cmp(!t.gdprApplies || !!t.purpose.consents[1]));
}
