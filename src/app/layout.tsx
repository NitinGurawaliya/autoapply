import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque, Geist, Geist_Mono, Schibsted_Grotesk } from "next/font/google";
import { Analytics } from "@vercel/analytics/next";
import { absoluteUrl } from "@/lib/job-slug";
import { ThemeProvider } from "next-themes";
import { Suspense } from "react";
import { NavTrail } from "@/components/site/nav-trail";
import { Toaster } from "@/components/ui/sonner";
import { ReducedMotion } from "@/components/motion-config";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

// Display face for headings and big numbers (the design's Bricolage Grotesque 600-800, optical size axis).
const bricolage = Bricolage_Grotesque({
  variable: "--font-bricolage",
  subsets: ["latin"],
  axes: ["opsz"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Direction B's one family (Phase O, design/craft-b2.html), used when the page runs in look "b".
const schibsted = Schibsted_Grotesk({
  variable: "--font-schibsted",
  subsets: ["latin"],
});

// Which look the app runs in (Phase O): "b" (Direction B, the default since every screen was rebuilt, 18 Nov) or
// "classic" (the old lime look, kept one release as a fallback). NEXT_PUBLIC_LOOK=classic sets the default back;
// "?look=b" or "?look=classic" on any page saves a cookie that wins. The script runs before first paint (Next guide:
// preventing flash).
const LOOK = process.env.NEXT_PUBLIC_LOOK === "classic" ? "classic" : "b";
const LOOK_SCRIPT =
  '(function(){try{var q=new URLSearchParams(location.search).get("look");' +
  'if(q==="b"||q==="classic")document.cookie="look="+q+";path=/;max-age=31536000;samesite=lax";' +
  'var m=document.cookie.match(/(?:^|; )look=(b|classic)/);' +
  'if(m)document.documentElement.setAttribute("data-look",m[1])}catch(e){}})()';

export const metadata: Metadata = {
  title: "Wingman",
  description: "Swipe right. A governed agent applies for you.",
  // Absolute URLs for the share card (app/opengraph-image.tsx) on every platform; the large card on X.
  metadataBase: new URL(absoluteUrl("/")),
  twitter: { card: "summary_large_image" },
};

// Edge to edge on phones with a notch (pages pad with env(safe-area-inset-*)); the browser bar takes the page's
// --background (Direction B's light and dark values in globals.css).
export const viewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#11100e" },
  ],
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    // next-themes sets the "dark" class from the phone's setting before paint, hence suppressHydrationWarning.
    <html
      lang="en"
      suppressHydrationWarning
      data-look={LOOK}
      className={`${geistSans.variable} ${geistMono.variable} ${bricolage.variable} ${schibsted.variable} h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: LOOK_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col">
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          <ReducedMotion>
            {children}
            <Suspense fallback={null}>
              <NavTrail />
            </Suspense>
            <Toaster />
          </ReducedMotion>
        </ThemeProvider>
        {/* Vercel Web Analytics (owner, 12 Dec): cookieless page views only; no custom events, nothing personal.
            Its script is served by Vercel, so not on another host. */}
        {process.env.VERCEL === "1" ? <Analytics /> : null}
      </body>
    </html>
  );
}
