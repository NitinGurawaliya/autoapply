"use client";

import { useState, type ReactNode } from "react";
import { cn } from "cn";

// The company page's two halves (design/companies-v2.html 1, 2, 4): on a phone, tabs show Roles or About, one at a time,
// without a round trip (the address keeps ?tab=about so a reload or a shared link opens the same tab); on a large screen
// both show side by side and the tabs are hidden.
export function CompanyTabs({ initial, roles, about }: { initial: "roles" | "about"; roles: ReactNode; about: ReactNode }) {
  const [tab, setTab] = useState(initial);
  const choose = (next: "roles" | "about") => {
    setTab(next);
    const url = new URL(window.location.href);
    if (next === "about") url.searchParams.set("tab", "about");
    else url.searchParams.delete("tab");
    window.history.replaceState(window.history.state, "", url);
  };
  return (
    <>
      <div role="tablist" aria-label="Company" className="mt-5 flex gap-1 rounded-card bg-sunk p-1 lg:hidden">
        {(["roles", "about"] as const).map((name) => (
          <button
            key={name}
            type="button"
            role="tab"
            id={`tab-${name}`}
            aria-selected={tab === name}
            aria-controls={`panel-${name}`}
            onClick={() => choose(name)}
            className={cn(
              "flex h-10 flex-1 items-center justify-center rounded-control type-body transition-[background-color,box-shadow,color] duration-200 ease-calm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              tab === name ? "bg-surface font-semibold text-foreground shadow-lift" : "font-medium text-muted-foreground active:text-foreground",
            )}
          >
            {name === "roles" ? "Roles" : "About"}
          </button>
        ))}
      </div>
      <div className="lg:mt-8 lg:grid lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start lg:gap-8">
        <section id="panel-roles" role="tabpanel" aria-labelledby="tab-roles" className={cn(tab !== "roles" && "hidden lg:block")}>
          {roles}
        </section>
        <aside id="panel-about" role="tabpanel" aria-labelledby="tab-about" className={cn(tab !== "about" && "hidden lg:block")}>
          {about}
        </aside>
      </div>
    </>
  );
}
