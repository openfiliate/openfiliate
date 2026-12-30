/** The server SDK reads the referral cookies from web Requests and from Node.js requests (Express, Fastify, http). */
import { describe, expect, it } from "vitest";
import { OpenFiliateServer } from "../sdks/sdk-server/src/index.js";

describe("readAttributionCookies", () => {
  const of = new OpenFiliateServer({ secretKey: "of_sk_test_x" });
  const cookie = "a=b; _of_clk=clk_1; _of_cpn=maya20";
  const expected = { clickId: "clk_1", firstClickId: null, couponCode: "MAYA20" };

  it("works the same for both kinds of request", () => {
    expect(of.readAttributionCookies(new Request("https://shop.example", { headers: { Cookie: cookie } }))).toEqual(expected);
    expect(of.readAttributionCookies({ headers: { cookie } })).toEqual(expected);
    expect(of.readAttributionCookies({ headers: {} })).toEqual({ clickId: null, firstClickId: null, couponCode: null });
  });
});
