# OpenFiliate Web SDK

Record partner clicks and promo codes in single-page apps, with typed calls. Most sites only need the `of.js` script tag; use this package when you want the same thing from React, Next.js, Vue or plain TypeScript.

[OpenFiliate](https://openfiliate.com) runs affiliate, referral and creator programs. Use it hosted or [self-host it](https://github.com/openfiliate/openfiliate).

## Install

```bash
npm install @openfiliate/sdk-web
```

## Use

```tsx
import { createOpenFiliateClient } from "@openfiliate/sdk-web";

const of = createOpenFiliateClient({ publishableKey: "of_pk_live_..." });
const clickId = of.getClickId(); // send this with your sign-up or checkout request

// Next.js, in the root layout: records ?via= links and ?promo= codes
import { OpenFiliateAnalytics } from "@openfiliate/sdk-web/next";
<OpenFiliateAnalytics publishableKey="of_pk_live_..." />;

// React, anywhere below the provider
import { OpenFiliateProvider, useOpenFiliate } from "@openfiliate/sdk-web/react";
```

## Good to know

- Use only a publishable key (`of_pk_...`) in a browser. The SDK refuses secret keys.
- Programs that ask EEA, UK and Swiss visitors first store nothing for them until you call `setConsent(true)`. Set `consentMode: "opt-in"` to wait for every visitor.
- Self-hosting? Set `endpoint` to your own instance.

## Links

- [Guide](https://docs.openfiliate.com/sdk-web)
- [Source and issues](https://github.com/openfiliate/openfiliate)

MIT License
