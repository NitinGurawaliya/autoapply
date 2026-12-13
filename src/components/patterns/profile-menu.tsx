"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "cn";
import { IconButton } from "@/components/ui/icon-button";
import { Icon } from "@/components/ui/icons";
import { Wings } from "@/components/brand/logo";
import { userInitials } from "@/components/ui/marks";
import { NotificationsToggle } from "@/components/notifications";
import { ThemeToggle } from "@/components/theme-toggle";
import { useShell } from "@/components/patterns/shell-context";

// The design's round initials button ("Your profile and sign out"). The pages that are not tabs live here.
const LINKS = [
  { href: "/answers", label: "Saved answers" },
  { href: "/gaps", label: "Fill your gaps" },
  { href: "/governance", label: "Governance" },
  { href: "/account", label: "Account and data" },
];

export function ProfileMenu({ align = "left" }: { align?: "left" | "right" }) {
  const shell = useShell();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();
  const [openedOn, setOpenedOn] = useState(pathname);

  // A new page closes the menu (also when the page changed some other way than its links).
  if (openedOn !== pathname) {
    setOpenedOn(pathname);
    if (open) setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!shell) return null;
  return (
    <div ref={root} className="relative flex-none">
      <IconButton
        ref={trigger}
        variant="subtle"
        aria-label="Your profile and sign out"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {userInitials(shell.name, shell.email)}
      </IconButton>
      {shell.pro ? <ProBadge /> : null}
      {open ? (
        <div
          role="menu"
          className={cn(
            "absolute top-13 z-50 box-border flex w-70 flex-col gap-1 rounded-panel bg-surface p-2 shadow-lift",
            align === "left" ? "left-0" : "right-0",
          )}
        >
          <div className="flex flex-col gap-0.5 px-2 pt-1.5 pb-2.5">
            <span className="truncate type-body font-semibold">{shell.name || "Your account"}</span>
            <span className="truncate type-meta text-muted-foreground">{shell.email}</span>
            {shell.pro ? (
              <span className="mt-1 flex items-center gap-1.5 type-meta font-semibold">
                <Wings size={16} />
                Wingman Pro
              </span>
            ) : null}
          </div>
          {[...(shell.search ? [{ href: "/search", label: "Search jobs" }] : []), ...(shell.companies ? [{ href: "/companies", label: "Companies hiring" }] : []), ...LINKS].map((link) => (
            <Link
              key={link.href}
              href={link.href}
              role="menuitem"
              onClick={() => setOpen(false)}
              className="flex min-h-11 items-center justify-between rounded-tile px-2 type-body font-semibold text-foreground no-underline outline-none hover:bg-subtle focus-visible:ring-2 focus-visible:ring-ring"
            >
              {link.label}
              <Icon name="chevronRight" size={18} className="text-muted-foreground" />
            </Link>
          ))}
          <NotificationsToggle />
          <ThemeToggle />
          <div className="mt-1 border-t border-line px-2 pt-2.5 pb-1">{shell.signOut}</div>
        </div>
      ) : null}
    </div>
  );
}

/** A Pro user's avatar wears the Wingman mark at its bottom right (design/journey.html `.av .wg`). */
export function ProBadge() {
  return (
    <span
      aria-hidden="true"
      data-pro-badge=""
      className="pointer-events-none absolute -right-1.5 -bottom-1 grid size-5 place-items-center rounded-full bg-surface shadow-soft"
    >
      <Wings size={13} />
    </span>
  );
}
