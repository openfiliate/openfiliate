/**
 * Running several websites, apps or brands from one workspace. Plan limits quoted here come from `PLAN_ENTITLEMENTS`
 * in the Cloud repository; console labels are the English strings of the Cloud console.
 */
import type { DocGuideEntry } from "./docs-catalog.js";

export const BRANDS_GUIDE: DocGuideEntry = {
  id: "multiple-brands",
  aliases: ["brands", "several-brands", "multi-brand", "multiple-programs", "workspaces"],
  category: "getting-started",
  categoryLabel: "Getting Started",
  title: "Several Websites, Apps or Brands",
  shortTitle: "Several brands",
  summary:
    "Run a partner program for each website, app or brand from one workspace: what each one keeps separate, what they share, and how every sale reaches the right one.",
  readingMinutes: 7,
  surfaces: ["cloud"],
  sections: [
    {
      id: "program-or-workspace",
      heading: "Add a program or a workspace?",
      paragraphs: [
        "Add a **program** for each website, app or brand of your company. Programs share one team, one plan and one bill, and you switch between them at the top of the console. Add a **workspace** only for a separate company with its own team and bill. One sign-in can belong to several workspaces.",
        "Free includes 1 program and Growth 3; Scale and Enterprise have no limit. Archived programs don't count.",
      ],
    },
    {
      id: "separate-and-shared",
      heading: "What is separate and what is shared",
      paragraphs: [
        "Partners see only the program they joined: its name, logo and support email. Two things can still show that your programs belong together: the workspace's short name in `partners.openfiliate.com` addresses, and the list partners get when they open that address without a program or have joined more than one. Turn on **Keep programs separate** under **Settings** → **General** to avoid both. Links you already shared keep working. Each program can also have its own [custom domain](guide:domains).",
      ],
      table: {
        headers: ["Belongs to", "What"],
        rows: [
          ["**One program**", "Partners, links, promo codes, commission rules, currency, publishable key, recruiting page, logo, support email, payout account, payout schedule and balances."],
          ["**One program or all of them**", "Custom domains, the sending domain for partner emails, secret keys, webhooks, and team apps such as Slack."],
          ["**The workspace**", "Team, plan and bill. Tax too: your company is the payer, so what a partner earns in all your programs counts toward one yearly total."],
        ],
      },
      bullets: [
        "A partner of two of your programs has an account in each, with its own password, balance and email settings.",
        "A promo code can exist in only one of your programs, because a checkout can't tell two identical codes apart.",
      ],
    },
    {
      id: "add-a-program",
      heading: "Add another website",
      paragraphs: ["Everything you set up now is for the program chosen at the top of the console."],
      steps: [
        "Open the list at the top of the console and choose **Add a program for another website or app**. Under **Paying partners**, **Same as** another program copies its payout account, schedule and tax form rule.",
        "Install the tracking code on the new website with the new program's own publishable key (see [Start here](guide:quickstart)). With another program's key, that program's partners would be credited. **Reports** warns you when clicks land on another program's website.",
        "**Integrations**: connect the website's store. A Shopify, WooCommerce, Webflow or Framer site belongs to one program.",
        "**Brand**: add the logo and the support email partners see.",
        "**Settings** → **Domains & email**: choose which program uses a [custom domain](guide:domains) or a sending domain. Programs without their own use the one shared by all programs, or OpenFiliate's address.",
      ],
    },
    {
      id: "shared-stripe-account",
      heading: "One Stripe account for several brands",
      paragraphs: [
        "Several programs can use the same [Stripe](guide:billing) account. Each payment goes to the program of the click it came from, else of its promo code, else of the customer. Refunds follow the sale they belong to.",
      ],
    },
    {
      id: "team-per-program",
      heading: "Give a teammate only some programs",
      paragraphs: [
        "When you invite an agency or the manager of one brand under **Settings** → **Team**, choose **Only the programs you choose**. They don't see your other programs, billing, the team or workspace settings, and get no emails about them. Use **Change** in the team list to add or remove programs later.",
        "The owner always has every program. Everyone else can be limited, admins too. Secret keys a teammate created never reach further than the teammate does.",
      ],
    },
    {
      id: "pay-several-programs",
      heading: "Pay partners of several programs together",
      paragraphs: [
        "When two or more programs have money ready, **Payouts** shows **Ready to pay in all programs**. **Pay several programs** lists how much each one pays, to how many partners, and who can't be paid yet and why. Pick the programs and confirm once.",
      ],
      bullets: [
        "Each program still gets its own payout run, records and emails, so partners see only their own brand.",
        "With **We pay everyone for you**, each program has its own funding invoice.",
        "If a run fails, try it again: no partner is paid twice.",
      ],
    },
    {
      id: "name-the-program",
      heading: "Name the program in the API, CLI and chat",
      paragraphs: [
        "With several programs, OpenFiliate doesn't guess: a request that changes something is refused when nothing in it says which program it is for, so nothing lands in the wrong brand. Name the program from the start, even while you have only one, and adding another later changes nothing.",
      ],
      bullets: [
        "**API**: send `programId`. `GET /v1/programs` lists your programs. A secret key limited to one program needs no `programId`.",
        "**CLI**: add `--program prg_…`. In a project, `OPENFILIATE_PROGRAM_ID` in its env file says which program it belongs to.",
        "**AI assistants**: say which brand you mean. The assistant asks when it isn't clear.",
        "**Slack**: add `program:` and the program's short name to a command. Without it, OpenFiliate answers with the list. **Discord**: connect each server from the program it belongs to.",
      ],
    },
    {
      id: "compare-programs",
      heading: "Compare and search all programs",
      paragraphs: [
        "**Compare all programs** in the same list shows partners, clicks, sales, commissions and open to-dos of every program for the last 30 days. `GET /v1/analytics/programs` returns the same figures for any period. Amounts in different currencies are never added together.",
        "To find a partner or an order in any program, press `Ctrl K` (`⌘K` on a Mac) and type a name, email, promo code or order number. Opening a result switches to its program.",
      ],
    },
    {
      id: "plan-ends",
      heading: "If your plan ends",
      paragraphs: ["Nothing is deleted when you move to a smaller plan, and partners keep what they earned."],
      bullets: [
        "All your programs keep running. You can't add another while you have more than your plan includes.",
        "Custom domains are paused: partner pages open at OpenFiliate's address. Links already shared on your domain and your tracking code keep working.",
        "On Free, we no longer pay partners for you. Pay them from **Payouts** with your own payout accounts or a CSV file.",
        "Your team keeps its access. You can't invite anyone else while the team is larger than your plan allows.",
      ],
    },
  ],
};
