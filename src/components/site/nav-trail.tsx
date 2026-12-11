"use client";

import { useEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Icon } from "@/components/ui/icons";

// Where the person has been in this tab (owner, 12 Dec: "the navigation has to be good"). Every page change is noted
// here (NavTrail, in the root layout), one entry a page: a change of filters on the same page updates its entry rather
// than adding one, so Back goes to the last page, not the last filter. A public page's Back is a link to that entry,
// named for it ("Okta", "Java jobs in Bengaluru"), so where it goes and what it says always agree. Arriving from outside
// (a search engine, a shared link) there is no entry, and Back goes to the page's parent instead. Back returns to the
// place on that page the person left (a long list keeps its place). Kept in memory only: a reload starts again from the
// parent.

type Step = { pathname: string; path: string; y: number };
let trail: Step[] = [];
const labels = new Map<string, string>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => trail;
const NONE: Step[] = [];
const serverSnapshot = () => NONE;
// Set by Back: the page it goes to, whose place is put back once it has loaded.
let restoring: string | null = null;

function restore(y: number) {
  // The page may still be streaming in: wait (up to 2 s) until it is tall enough to scroll to its old place.
  const until = Date.now() + 2000;
  const step = () => {
    if (document.documentElement.scrollHeight - window.innerHeight >= y || Date.now() > until) window.scrollTo(0, y);
    else requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Notes each page as it is shown. Rendered once, in the root layout. */
export function NavTrail() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  useEffect(() => {
    const path = search ? `${pathname}?${search}` : pathname;
    const last = trail[trail.length - 1];
    if (last?.pathname === pathname) {
      if (last.path === path) return;
      trail = [...trail.slice(0, -1), { pathname, path, y: 0 }];
    } else {
      // Back to a page already on the trail (the browser's Back, or a link to it): the trail returns there too.
      const at = trail.findIndex((step) => step.pathname === pathname);
      const back = at >= 0 && restoring === path ? trail[at]!.y : null;
      trail = at >= 0 ? [...trail.slice(0, at), { pathname, path, y: 0 }] : [...trail, { pathname, path, y: 0 }].slice(-30);
      if (back) restore(back);
    }
    restoring = null;
    changed();
  }, [pathname, search]);
  // The place on the page, kept on its step for a Back to it.
  useEffect(() => {
    const onScroll = () => {
      // Only while that page is the one shown: the jump to the top of the next page is not its place.
      const last = trail[trail.length - 1];
      if (last && last.pathname === window.location.pathname) last.y = window.scrollY;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return null;
}

// Pages outside the public ones, by their address: what a Back to them is called.
const APP_LABELS: Array<[RegExp, string]> = [
  [/^\/feed/, "Your feed"],
  [/^\/applications/, "Applications"],
  [/^\/jobs\//, "The job"],
  [/^\/account/, "Account"],
  [/^\/$/, "Home"],
];
// Steps that are never a place to go back to.
const SKIP = /^\/(sign-in|onboarding|api)(\/|$)/;

function labelOf(step: Step): string | null {
  const own = labels.get(step.pathname);
  if (own) return own;
  return APP_LABELS.find(([pattern]) => pattern.test(step.pathname))?.[1] ?? null;
}

/**
 * The public pages' Back: to the page the person came from in this tab, named for it; else to `parent`. `here` names
 * this page for the Back of the pages after it. With no parent (a top-level page) it shows nothing unless there is a
 * page to go back to.
 */
export function PublicBack({ here, parent }: { here?: string; parent: { href: string; label: string } | null }) {
  const pathname = usePathname();
  useEffect(() => {
    if (!here || labels.get(pathname) === here) return;
    labels.set(pathname, here);
    changed();
  }, [pathname, here]);
  const steps = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  let previous: { href: string; label: string; y: number } | null = null;
  for (let at = steps.length - 1; at >= 0; at--) {
    const step = steps[at]!;
    if (step.pathname === pathname) continue;
    const label = SKIP.test(step.pathname) ? null : labelOf(step);
    if (label) previous = { href: step.path, label, y: step.y };
    break;
  }
  const to = previous ?? parent;
  if (!to) return <div aria-hidden="true" className="h-2" />;
  return (
    <nav aria-label="Back" className="-ml-1.5 flex min-h-11 items-center">
      <Link
        href={to.href}
        scroll={!previous?.y}
        onClick={() => {
          if (previous) restoring = previous.href;
        }}
        className="flex min-h-11 max-w-full items-center gap-1 pr-2 type-body text-muted-foreground no-underline active:text-foreground hover:text-foreground">
        <Icon name="back" size={20} className="flex-none" />
        <span className="truncate">{to.label}</span>
      </Link>
    </nav>
  );
}
