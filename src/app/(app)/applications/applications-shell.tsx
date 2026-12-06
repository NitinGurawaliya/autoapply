"use client";

import type { ReactNode } from "react";
import { useSelectedLayoutSegment } from "next/navigation";
import { cn } from "cn";
import { useDesktop } from "@/lib/use-desktop";

/**
 * Applications on a large screen (design/desktop.html): the list stays on the left and the application picked from it
 * opens on the right. On a phone it is one or the other, as before: the list at /applications, the application at
 * /applications/[id] (where the list is not mounted at all, so it does not load).
 */
export function ApplicationsShell({ list, children }: { list: ReactNode; children: ReactNode }) {
  const open = useSelectedLayoutSegment() !== null;
  const desktop = useDesktop();
  return (
    <div className="flex min-h-0 flex-1 flex-col lg:grid lg:grid-cols-[25rem_minmax(0,1fr)] lg:items-start lg:gap-16">
      {!open || desktop ? (
        <div className={cn("flex min-h-0 flex-1 flex-col lg:sticky lg:top-20 lg:max-h-[calc(100dvh-5rem)] lg:overflow-y-auto lg:[scrollbar-width:none]", open && "hidden lg:flex")}>{list}</div>
      ) : null}
      <div className={cn("min-w-0 flex-1 flex-col", open ? "flex" : "hidden lg:flex")}>{children}</div>
    </div>
  );
}
