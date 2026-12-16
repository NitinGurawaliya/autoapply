import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "cn";
import { Wings } from "@/components/brand/logo";
import { WingmanFace, type Expression } from "@/components/brand/face";
import { buttonVariants } from "@/components/ui/button";
import { Reveal } from "@/components/site/motion";
import { Icon } from "@/components/ui/icons";
import { companyPagesEnabled } from "@/lib/company-pages-gate";
import { guestOnboardingEnabled } from "@/lib/guest-gate";
import { whatsappStartUrl } from "@/lib/site";

// The public site's frame and its ways to start (design/journey.html Landing, D3): the column, a section's head with
// Wingman beside it, the two buttons, the ticks, the footer. Used by the landing page, the blog and the legal pages;
// none of it is in the signed-in app.

/** The page's column: 1180 wide at most, 20 at the sides. */
export function Wrap({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mx-auto box-border w-full max-w-295 px-5", className)}>{children}</div>;
}

/** Wingman's line over a section: his face and a few words, as he says them. */
export function Kick({ children, expression = "idle", className }: { children: ReactNode; expression?: Expression; className?: string }) {
  return (
    <p className={cn("m-0 mb-3 inline-flex items-center gap-2.5 type-body font-semibold", className)}>
      <WingmanFace size={30} expression={expression} />
      {children}
    </p>
  );
}

/** A section's head: Wingman's line, the headline, and the line under it; it rises in on scroll. */
export function SectionHead({
  kick,
  expression,
  title,
  sub,
  center = false,
  className,
}: {
  kick?: ReactNode;
  expression?: Expression;
  title: ReactNode;
  sub?: ReactNode;
  center?: boolean;
  className?: string;
}) {
  return (
    <Reveal className={cn(center && "text-center", className)}>
      {kick ? <Kick expression={expression}>{kick}</Kick> : null}
      <h2 className="m-0 mb-4 type-headline">{title}</h2>
      {sub ? <p className={cn("m-0 max-w-140 text-lg opacity-75", center && "mx-auto")}>{sub}</p> : null}
    </Reveal>
  );
}

/** A speech bubble, drawn in the page's own line weight: the mark on every "Start on WhatsApp". */
export function ChatIcon({ size = 18 }: { size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true" className="flex-none">
      <path d="M10 2.5a7.5 7.5 0 0 0-6.4 11.4L2.5 17.5l3.7-1A7.5 7.5 0 1 0 10 2.5Z" />
    </svg>
  );
}

/** The journey's large button: 52 high, 16 px label. */
const big = "h-13 px-6 text-base";

/** Opens WhatsApp with "Hi" typed to our number. `lead` is the filled button (a phone's main action). */
export function WhatsAppStart({ lead = false, className, children = "Start on WhatsApp" }: { lead?: boolean; className?: string; children?: ReactNode }) {
  return (
    <a href={whatsappStartUrl()} data-cta="wink" target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: lead ? "primary" : "plain", size: "lg" }), className)}>
      <ChatIcon />
      {children}
    </a>
  );
}

/**
 * With the guest upload on (D5), the resume comes first, signed out; else the sign-in, which goes on to it. `from=site`
 * lets that page send a signed-in user with a profile to the feed instead of the replace-resume page.
 */
const startHref = () => (guestOnboardingEnabled() ? "/onboarding/resume?from=site" : "/sign-in");

/** The one action: see the jobs that fit, which starts with the resume. */
export function JobsStart({ className, children = "See jobs that fit me" }: { className?: string; children?: ReactNode }) {
  return (
    <Link href={startHref()} data-cta="wow" className={cn(buttonVariants({ variant: "primary", size: "lg" }), big, "shadow-[0_12px_28px_-12px] shadow-primary/70", className)}>
      {children}
    </Link>
  );
}

/** The other way in, used by a blog post: the web's own sign-in, which goes on to the resume. */
export function ResumeStart({ className, quiet = false, children = "Start with your resume" }: { className?: string; quiet?: boolean; children?: ReactNode }) {
  return (
    <Link href={startHref()} className={cn(buttonVariants({ variant: quiet ? "plain" : "primary", size: "lg" }), className)}>
      {children}
    </Link>
  );
}

/** The two ways to start, side by side and centred: the jobs, then WhatsApp. `onPhoto` puts WhatsApp on a white fill. */
export function Starts({ onPhoto = false, className }: { onPhoto?: boolean; className?: string }) {
  return (
    <div className={cn("flex flex-wrap justify-center gap-3", className)}>
      <JobsStart />
      <WhatsAppStart className={cn(big, "bg-surface", onPhoto && "border-transparent")} />
    </div>
  );
}

/** The three worries, answered under the buttons. */
export function Ticks({ className }: { className?: string }) {
  return (
    <ul className={cn("m-0 mt-4 flex list-none flex-wrap justify-center gap-x-5 gap-y-2 p-0 type-body text-muted-foreground", className)}>
      {["Free", "Only jobs you swipe right on", "Never a job-site password"].map((line) => (
        <li key={line} className="inline-flex items-center gap-1.75">
          <span aria-hidden="true" className="inline-flex size-4 flex-none items-center justify-center rounded-[50%] bg-inverse text-inverse-foreground">
            <Icon name="check" size={10} />
          </span>
          {line}
        </li>
      ))}
    </ul>
  );
}

export { SiteHeader } from "./site-header";

/** The footer's links; Companies hiring only while the company pages are on (a 404 otherwise, as in PublicNav). */
const foot = () => [
  { href: "/#how", label: "How it works" },
  ...(companyPagesEnabled() ? [{ href: "/companies", label: "Companies hiring" }] : []),
  { href: "/blog", label: "Blog" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
];

/** One line: the name on the left, the links on the right. */
export function SiteFooter() {
  return (
    <Wrap>
      <footer className="flex flex-col gap-3 border-t border-line-strong pt-6.5 pb-24 type-body text-muted-foreground lg:flex-row lg:justify-between lg:pb-10">
        <span>© {new Date().getFullYear()} Wingman</span>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-2 gap-y-1">
          {foot().map((link, index) => (
            <span key={link.href} className="inline-flex gap-2">
              {index > 0 ? <span aria-hidden="true">·</span> : null}
              <Link href={link.href} className="hover:text-foreground">
                {link.label}
              </Link>
            </span>
          ))}
        </nav>
      </footer>
    </Wrap>
  );
}

/** A phone's bar that stays at the bottom on the blog: the one action, always in reach. */
export function StickyStart() {
  return (
    <div className="fixed inset-x-0 bottom-0 z-20 flex items-center justify-between gap-3 border-t border-line-strong bg-surface px-4 pt-3 pb-[max(12px,env(safe-area-inset-bottom))] lg:hidden">
      <span className="flex flex-col">
        <span className="type-meta font-semibold">Free for now</span>
        <span className="type-meta whitespace-nowrap text-muted-foreground">About 2 minutes</span>
      </span>
      <WhatsAppStart lead className="h-11 px-4" />
    </div>
  );
}

/** The Wings W as a blog cover: the title's two or three words, large, on the ink colour or the sunk one. */
export function Cover({ words, ink = false, className }: { words: string; ink?: boolean; className?: string }) {
  return (
    <div className={cn("relative flex items-end overflow-hidden p-5", ink ? "bg-inverse text-inverse-foreground" : "bg-sunk text-foreground", className)}>
      <span aria-hidden="true" className={cn("absolute -top-6 -right-5", ink ? "text-inverse-foreground/15" : "text-surface")}>
        <Wings size={190} />
      </span>
      <span className="relative type-score">{words}</span>
    </div>
  );
}
