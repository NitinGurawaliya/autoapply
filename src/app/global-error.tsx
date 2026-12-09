"use client";

import { useEffect } from "react";
import { Screen } from "@/components/patterns/layout";
import { PageError } from "@/components/patterns/states";
import "./globals.css";

// The last screen: the root layout itself failed, so this draws its own document (Next: global-error replaces the
// root layout, without its theme provider). The theme is set from the user's choice (next-themes keeps it in
// localStorage "theme") or the phone's setting.
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    try {
      const chosen = localStorage.getItem("theme");
      const dark = chosen === "dark" || (chosen !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
      document.documentElement.classList.toggle("dark", dark);
    } catch {
      // The light look stays.
    }
  }, []);
  return (
    <html lang="en" data-look="b" className="h-full antialiased">
      <body className="min-h-full flex flex-col">
        <title>Wingman</title>
        <Screen className="justify-center">
          <PageError title="Could not load Wingman" boundary="global" error={error} reset={() => window.location.reload()} />
        </Screen>
      </body>
    </html>
  );
}
