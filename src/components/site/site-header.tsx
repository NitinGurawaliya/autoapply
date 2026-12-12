import Link from "next/link";
import { cn } from "cn";
import { FaceLogo } from "@/components/brand/face";
import { buttonVariants } from "@/components/ui/button";
import { guestOnboardingEnabled } from "@/lib/guest-gate";

// The public site's header (design/journey.html Landing, D3): one rounded bar, 1140 wide at most, that stays 12 px from
// the top over the page, frosted. The face and the name, three links, Sign in, and the one action. On a phone only the
// name and the action are left.

const NAV = [
  { href: "/#how", label: "How it works" },
  { href: "/companies", label: "Companies hiring" },
  { href: "/blog", label: "Blog" },
];

export function SiteHeader() {
  return (
    <header className="sticky top-3 z-20 mx-auto mt-3 flex h-15 w-[calc(100%-1.5rem)] max-w-285 items-center gap-6 rounded-full bg-background/85 pr-2 pl-4.5 shadow-soft ring-1 ring-line backdrop-blur-md">
      <Link href="/" aria-label="Wingman, home" className="flex items-center text-foreground">
        <FaceLogo size={30} />
      </Link>
      <nav aria-label="Site" className="hidden gap-6 type-body text-muted-foreground md:flex">
        {NAV.map((item) => (
          <Link key={item.href} href={item.href} className="hover:text-foreground">
            {item.label}
          </Link>
        ))}
      </nav>
      <div className="ml-auto flex items-center gap-3.5">
        <Link href="/sign-in" className="hidden type-body hover:text-foreground md:inline">
          Sign in
        </Link>
        {/* The resume first, signed out (owner, D5); "Sign in" beside it stays for returning users. */}
        <Link href={guestOnboardingEnabled() ? "/onboarding/resume" : "/sign-in"} className={cn(buttonVariants({ variant: "primary", size: "md" }), "rounded-full px-4.5")}>
          See jobs that fit me
        </Link>
      </div>
    </header>
  );
}
