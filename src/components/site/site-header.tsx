"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { cn } from "cn";
import { FaceLogo } from "@/components/brand/face";
import { buttonVariants } from "@/components/ui/button";

// The public site's header (L1): a bar that floats over the page. At the top it is as wide as the page's column; once
// the page has scrolled it draws in to a shorter bar in the middle, so it stays in reach without covering the text.

const NAV = [
  { href: "/#how", label: "How it works" },
  { href: "/companies", label: "Companies hiring" },
  { href: "/blog", label: "Blog" },
];

export function SiteHeader() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const read = () => setScrolled(window.scrollY > 24);
    read();
    window.addEventListener("scroll", read, { passive: true });
    return () => window.removeEventListener("scroll", read);
  }, []);

  return (
    <header className="pointer-events-none sticky top-0 z-20 px-3 pt-3 lg:px-5 lg:pt-4">
      <div
        className={cn(
          "pointer-events-auto mx-auto flex h-14 w-full items-center gap-6 rounded-full border border-line bg-surface pr-2.5 pl-5 shadow-lift transition-[max-width] duration-300 ease-calm motion-reduce:transition-none lg:h-16 lg:pr-3 lg:pl-6",
          scrolled ? "max-w-220" : "max-w-290",
        )}
      >
        <Link href="/" aria-label="Wingman, home" className="flex flex-1 items-center text-foreground">
          <FaceLogo size={30} />
        </Link>
        <nav aria-label="Site" className="hidden items-center gap-8 type-body text-muted-foreground lg:flex">
          {NAV.map((item) => (
            <Link key={item.href} href={item.href} className="hover:text-foreground">
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="flex flex-1 items-center justify-end gap-5">
          <Link href="/blog" className="type-body text-muted-foreground lg:hidden">
            Blog
          </Link>
          <Link href="/sign-in" className="flex min-h-11 items-center pr-1.5 type-body whitespace-nowrap underline decoration-1 underline-offset-4 lg:pr-0">
            Sign in
          </Link>
          <Link href="/sign-in" className={cn(buttonVariants({ variant: "primary", size: "md" }), "hidden rounded-full lg:inline-flex")}>
            Start with your resume
          </Link>
        </div>
      </div>
    </header>
  );
}
