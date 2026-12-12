"use client";

import { AppNav } from "@/components/patterns/app-nav";

function Frame({ label, width, children }: { label: string; width?: number; children: React.ReactNode }) {
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="type-meta text-muted-foreground">{label}</figcaption>
      <div className="flex flex-col justify-between overflow-hidden rounded-card border border-line bg-background" style={{ width, height: 120 }}>
        {children}
      </div>
    </figure>
  );
}

const avatar = (
  <span className="flex size-11 items-center justify-center rounded-full bg-secondary type-meta font-semibold text-foreground shadow-lift">KM</span>
);

export function NavPreview() {
  return (
    <main className="flex min-h-screen w-full flex-col gap-10 bg-sunk p-8">
      <Frame label="Large, 1024 px up: Discover">
        <AppNav size="lg" placement="static" profile={avatar} current="/feed" />
      </Frame>
      <Frame label="Large: Applications, 2 need you">
        <AppNav size="lg" placement="static" profile={avatar} current="/applications" waitingCount={2} />
      </Frame>
      <div className="flex flex-wrap gap-8">
        <Frame label="Phone, 390 px: Discover" width={390}>
          <AppNav size="sm" placement="static" profile={avatar} current="/feed" />
        </Frame>
        <Frame label="Phone: Applications, 2 need you" width={390}>
          <AppNav size="sm" placement="static" profile={avatar} current="/applications" waitingCount={2} />
        </Frame>
      </div>
    </main>
  );
}
