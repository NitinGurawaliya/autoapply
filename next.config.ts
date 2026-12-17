import type { NextConfig } from "next";

// Headers every response gets. A strict Content-Security-Policy is a later step: Next's dev tooling and the
// Google sign-in redirect need a tuned policy, and a wrong one breaks the app for everyone.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  // HTTPS only, two years (browsers ignore it on plain-HTTP localhost). Keeps the __Secure- cookies (guest, session)
  // from ever being asked for over HTTP. No includeSubDomains: the owner's other subdomains are not ours to pin.
  { key: "Strict-Transport-Security", value: "max-age=63072000" },
];

// A visitor with no session gets the saved copy of a public page (each page's saved/page.tsx), built once a day at most,
// instead of a fresh build for every visit. Not inside an app's own browser on a job page, which shows "Open in your
// browser" (lib/in-app-browser.ts names the same apps). A filter or a page number is always built fresh.
const signedOut = ["authjs.session-token", "__Secure-authjs.session-token"].map((key) => ({ type: "cookie" as const, key }));
const inAppBrowser = { type: "header" as const, key: "user-agent", value: ".*(?:[Ll]inked[Ii]n[Aa]pp|Instagram|FBAN|FBAV|FB_IAB|TwitterAndroid).*" };
const noQuery = (...keys: string[]) => keys.map((key) => ({ type: "query" as const, key }));

// One address for the site: Google sign-in and the payment webhook know the www one (APP_URL).
const bare = process.env.APP_URL?.trim().match(/^https:\/\/www\.([a-z0-9.-]+)\/?$/)?.[1];

const nextConfig: NextConfig = {
  async redirects() {
    if (!bare) return [];
    return [{ source: "/:path*", has: [{ type: "host", value: bare.replaceAll(".", "\\.") }], destination: `https://www.${bare}/:path*`, permanent: true }];
  },
  async rewrites() {
    return {
      beforeFiles: [
        { source: "/j/:slug", destination: "/j/:slug/saved", missing: [...signedOut, inAppBrowser] },
        { source: "/companies/:slug", destination: "/companies/:slug/saved", missing: [...signedOut, ...noQuery("q", "f", "page", "view", "tab")] },
        { source: "/companies/browse/:letter", destination: "/companies/browse/:letter/saved", missing: [...signedOut, ...noQuery("page")] },
        { source: "/search/:hub", destination: "/search/:hub/saved", missing: [...signedOut, ...noQuery("q", "city", "exp", "field", "role", "company", "days", "pay", "remote", "sort", "page")] },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  // pdf-parse and its canvas stay outside the bundle, as its guide says for Vercel (the parse fails bundled).
  serverExternalPackages: ["pdf-parse", "@napi-rs/canvas"],
  // The governance rules are read from disk at runtime (modules/governance/rules.ts): ship them with every server route.
  // The blog and legal pages read content/ (lib/content.ts); the landing page lists the posts at request time.
  outputFileTracingIncludes: { "/**": ["./config/rules.json", "./content/**/*"] },
  poweredByHeader: false,
  experimental: {
    // Keep a page the user has just visited in the browser for a minute, so going feed → applications → feed does not
    // rebuild it on the server each time. Saves drop every kept page (lib/forget-pages.ts); the deck skips cards
    // already swiped (feed/swipe-deck.tsx); polling screens still poll.
    staleTimes: { dynamic: 60 },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
