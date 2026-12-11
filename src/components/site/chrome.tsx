import type { ReactNode } from "react";
import Link from "next/link";
import { cn } from "cn";
import { Wings } from "@/components/brand/logo";
import { FaceLogo } from "@/components/brand/face";
import { buttonVariants } from "@/components/ui/button";
import { Icon } from "@/components/ui/icons";
import { whatsappStartUrl } from "@/lib/site";

// The public site's frame and its two ways to start (design/landing.html, L1): the header, the footer, the resume box
// and the WhatsApp button. Used by the landing page, the blog and the legal pages; none of it is in the signed-in app.

/** The page's column: 1160 wide at most. */
export function Wrap({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mx-auto box-border w-full max-w-290 px-5", className)}>{children}</div>;
}

/** A section's headline and the line under it. */
export function SectionHead({ title, sub, className }: { title: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <h2 className="m-0 type-headline">{title}</h2>
      {sub ? <p className="m-0 mt-3 max-w-140 type-section font-normal text-muted-foreground">{sub}</p> : null}
    </div>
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

/** Opens WhatsApp with "Hi" typed to our number. `lead` is the filled button (a phone's main action). */
export function WhatsAppStart({ lead = false, className, children = "Start on WhatsApp" }: { lead?: boolean; className?: string; children?: ReactNode }) {
  return (
    <a href={whatsappStartUrl()} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ variant: lead ? "primary" : "plain", size: "lg" }), className)}>
      <ChatIcon />
      {children}
    </a>
  );
}

/** The other way in: the web's own sign-in, which goes on to the resume. */
export function ResumeStart({ className, quiet = false, children = "Start with your resume" }: { className?: string; quiet?: boolean; children?: ReactNode }) {
  return (
    <Link href="/sign-in" className={cn(buttonVariants({ variant: quiet ? "plain" : "primary", size: "lg" }), className)}>
      {children}
    </Link>
  );
}

/**
 * The two ways to start, as the design orders them: on a wide screen the resume box leads and WhatsApp sits under it;
 * on a phone WhatsApp is the filled button, because the visitor is already holding it.
 */
export function Starts({ className }: { className?: string }) {
  return (
    <div className={cn("flex max-w-135 flex-col-reverse gap-3.5 lg:flex-col", className)}>
      <Link href="/sign-in" className="flex flex-wrap items-center gap-3.5 rounded-card border border-dashed border-line-strong bg-surface p-3.5 text-foreground lg:flex-nowrap lg:py-2.5 lg:pr-2.5 lg:pl-4">
        <span aria-hidden="true" className="flex h-10.5 w-8.5 flex-none items-center justify-center rounded-tag bg-sunk text-muted-foreground">
          <Icon name="file" size={18} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="type-body font-semibold">Start with your resume</span>
          <span className="type-meta text-muted-foreground">A PDF. Two minutes to set up.</span>
        </span>
        <span className={cn(buttonVariants({ variant: "plain", size: "lg" }), "w-full lg:hidden")}>Upload on the web</span>
        <span className={cn(buttonVariants({ variant: "primary", size: "lg" }), "hidden lg:inline-flex")}>Start with your resume</span>
      </Link>
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center lg:gap-3.5">
        <WhatsAppStart lead className="lg:hidden" />
        <WhatsAppStart className="hidden lg:inline-flex" />
        <span className="type-meta text-muted-foreground lg:max-w-72">No sign-up. Send your resume in a chat.</span>
      </div>
    </div>
  );
}

/** The three worries, answered beside the button. */
export function Reassurances({ className }: { className?: string }) {
  return (
    <ul className={cn("m-0 flex list-none flex-wrap gap-x-5 gap-y-2 p-0 type-meta", className)}>
      {["Free for now", "Never a job-site password", "Nothing sent unless you pick it"].map((line) => (
        <li key={line} className="flex items-center gap-1.5">
          <Icon name="check" size={14} className="flex-none" />
          {line}
        </li>
      ))}
    </ul>
  );
}

export { SiteHeader } from "./site-header";

const FOOT = [
  { title: "Product", links: [{ href: "/#how", label: "How it works" }, { href: "/companies", label: "Companies hiring" }, { href: "/sign-in", label: "Sign in" }] },
  { title: "Read", links: [{ href: "/blog", label: "Blog" }] },
  { title: "Legal", links: [{ href: "/privacy", label: "Privacy" }, { href: "/terms", label: "Terms" }] },
];

export function SiteFooter() {
  return (
    <Wrap>
      <footer className="grid grid-cols-2 gap-10 pt-14 pb-10 type-meta text-muted-foreground lg:grid-cols-[minmax(0,1fr)_repeat(3,9.5rem)]">
        <div className="col-span-2 flex flex-col gap-2.5 lg:col-span-1">
          <span className="text-foreground">
            <FaceLogo size={26} />
          </span>
          <span className="max-w-70">Swipe right on a job. The application gets filled in and sent.</span>
        </div>
        {FOOT.map((group) => (
          <div key={group.title} className="flex flex-col gap-2.5">
            <span className="type-body font-medium text-foreground">{group.title}</span>
            {group.links.map((link) => (
              <Link key={link.href} href={link.href} className="hover:text-foreground">
                {link.label}
              </Link>
            ))}
          </div>
        ))}
      </footer>
      <div className="flex justify-between border-t border-line pt-5 pb-24 type-meta text-muted-foreground lg:pb-8">
        <span>© {new Date().getFullYear()} Wingman</span>
        <span>Made in India</span>
      </div>
    </Wrap>
  );
}

/** A phone's bar that stays at the bottom: the one action, always in reach. */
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
