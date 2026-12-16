import Link from "next/link";
import { cn } from "cn";
import { FaceLogo } from "@/components/brand/face";
import { buttonVariants } from "@/components/ui/button";
import { ShrinkBar } from "@/components/site/motion";
import { companyPagesEnabled } from "@/lib/company-pages-gate";
import { guestOnboardingEnabled } from "@/lib/guest-gate";

// The public site's header (design/journey.html Landing, D3): one rounded, frosted bar, 1140 wide at most, 12 px from
// the top. Scrolled down (owner, 12 Dec) it draws in: 60 to 48 high, 1140 to 880 wide, a firmer fill and shadow; back at
// the top it opens again. Fixed over a spacer (ShrinkBar), so the page never moves; still under reduced motion. The face
// and the name, three links, Sign in, and the one action; on a phone only the name and the action.

/** Companies hiring only while the company pages are on (a 404 otherwise, as in PublicNav). */
const nav = () => [
  { href: "/#how", label: "How it works" },
  ...(companyPagesEnabled() ? [{ href: "/companies", label: "Companies hiring" }] : []),
  { href: "/blog", label: "Blog" },
];

export function SiteHeader() {
  return (
    <ShrinkBar
      className={cn(
        "group/bar flex h-15 w-full max-w-285 items-center gap-6 rounded-full bg-background/80 pr-2 pl-4.5 shadow-soft ring-1 ring-line backdrop-blur-md",
        "transition-[height,max-width,padding,background-color,box-shadow] duration-300 ease-calm motion-reduce:transition-none",
        "data-[scrolled=true]:h-12 data-[scrolled=true]:max-w-220 data-[scrolled=true]:bg-background/95 data-[scrolled=true]:pr-1.5 data-[scrolled=true]:pl-3.5 data-[scrolled=true]:shadow-lift",
      )}
    >
      <Link href="/" aria-label="Wingman, home" className="flex origin-left items-center text-foreground transition-transform duration-300 ease-calm group-data-[scrolled=true]/bar:scale-90 motion-reduce:transition-none">
        <FaceLogo size={30} />
      </Link>
      <nav aria-label="Site" className="hidden gap-6 type-body text-muted-foreground md:flex">
        {nav().map((item) => (
          <Link key={item.href} href={item.href} className="hover:text-foreground">
            {item.label}
          </Link>
        ))}
      </nav>
      <div className="ml-auto flex items-center gap-3.5">
        <Link href="/sign-in" className="hidden type-body hover:text-foreground md:inline">
          Sign in
        </Link>
        {/* The resume first, signed out (owner, D5); "Sign in" beside it stays for returning users. from=site: that page
            sends a signed-in user with a profile to the feed. */}
        <Link
          href={guestOnboardingEnabled() ? "/onboarding/resume?from=site" : "/sign-in"}
          className={cn(buttonVariants({ variant: "primary", size: "md" }), "rounded-full px-4.5 transition-[height,transform] duration-300 ease-calm group-data-[scrolled=true]/bar:h-9 motion-reduce:transition-none")}
        >
          See jobs that fit me
        </Link>
      </div>
    </ShrinkBar>
  );
}
