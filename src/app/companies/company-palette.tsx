"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import { cn } from "cn";
import { Icon } from "@/components/ui/icons";
import { CompanyMark } from "@/components/ui/marks";
import { ease } from "@/lib/motion";

type Row = { slug: string; name: string; logoUrl: string | null; jobs: number };

/** The typed part of a name in bold: "ICICI Bank" for "ici". */
function Marked({ name, typed }: { name: string; typed: string }) {
  const at = typed ? name.toLowerCase().indexOf(typed.toLowerCase()) : -1;
  if (at < 0) return <>{name}</>;
  return (
    <>
      {name.slice(0, at)}
      <b className="font-semibold">{name.slice(at, at + typed.length)}</b>
      {name.slice(at + typed.length)}
    </>
  );
}

/**
 * The company box (design/companies-v2.html 5 and 6, C4): looks like a search field; a tap (or "/") opens a palette
 * over the page with companies as you type and, last, a search of the roles for the same words. Arrow keys move,
 * Enter opens, Escape closes. Without scripts the form still searches the roles.
 */
export function CompanyPalette({ className }: { className?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  // The last answer with the term it answers: a slow reply for an older term is never shown (or opened) for the new one.
  const [found, setFound] = useState<{ term: string; rows: Row[] }>({ term: "", rows: [] });
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key === "/" && !open && !(target && /input|textarea|select/i.test(target.tagName))) {
        event.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  useEffect(() => {
    const term = typed.trim();
    if (term.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetch(`/api/companies/suggest?q=${encodeURIComponent(term)}`, { signal: controller.signal })
        .then((response) => (response.ok ? response.json() : { rows: [] }))
        .then((body: { rows: Row[] }) => {
          setFound({ term, rows: body.rows });
          setActive(0);
        })
        .catch(() => undefined);
    }, 120);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [typed]);

  const term = typed.trim();
  // Fewer than two letters, or no answer yet for this term: no suggestions (an older answer stays in state, unseen).
  const rows = term.length >= 2 && found.term === term ? found.rows : [];
  const choices = [...rows.map((row) => `/companies/${row.slug}`), ...(term ? [`/search?q=${encodeURIComponent(term)}`] : [])];
  const go = (href: string | undefined) => {
    if (!href) return;
    setOpen(false);
    router.push(href);
  };
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen(true)}
        className={cn("flex h-13 w-full items-center gap-2.5 rounded-card bg-surface px-4 text-left type-body text-faint shadow-lift active:bg-sunk", className)}
      >
        <Icon name="search" size={18} />
        <span className="flex-1">Search a company</span>
        <kbd className="hidden rounded-tag bg-sunk px-1.5 py-0.5 font-sans type-meta text-muted-foreground lg:inline">/</kbd>
      </button>
      <AnimatePresence>
        {open ? (
          <div
            className="fixed inset-0 z-50"
            role="dialog"
            aria-modal="true"
            aria-label="Search companies"
            onKeyDown={(event) => {
              if (event.key === "Escape") close();
            }}
          >
            <motion.div className="absolute inset-0 bg-scrim backdrop-blur-[2px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16, ease: ease.calm }} onClick={close} />
            <motion.form
              role="search"
              action="/search"
              onSubmit={(event) => {
                event.preventDefault();
                go(choices[active]);
              }}
              initial={{ opacity: 0, y: -8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -8, scale: 0.98 }}
              transition={{ duration: 0.18, ease: ease.calm }}
              className="relative mx-auto mt-3 w-[calc(100%-1.5rem)] max-w-140 overflow-hidden rounded-card bg-popover text-popover-foreground shadow-float lg:mt-24"
            >
              <label className="flex h-14 items-center gap-2.5 border-b border-line px-4">
                <Icon name="search" size={18} className="text-muted-foreground" />
                <input
                  ref={input}
                  name="q"
                  value={typed}
                  onChange={(event) => setTyped(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      setActive((at) => Math.min(at + 1, Math.max(choices.length - 1, 0)));
                    } else if (event.key === "ArrowUp") {
                      event.preventDefault();
                      setActive((at) => Math.max(at - 1, 0));
                    }
                  }}
                  maxLength={60}
                  placeholder="Search a company"
                  aria-label="Company name"
                  autoComplete="off"
                  enterKeyHint="go"
                  className="h-full min-w-0 flex-1 bg-transparent type-body text-foreground outline-none placeholder:text-faint"
                />
                <button type="button" onClick={close} className="flex size-9 items-center justify-center rounded-full text-muted-foreground active:bg-sunk" aria-label="Close">
                  <Icon name="close" size={18} />
                </button>
              </label>
              {term.length >= 2 ? (
                <div className="flex flex-col p-1.5">
                  {rows.length > 0 ? <p className="m-0 px-2.5 pt-1.5 pb-1 type-meta text-muted-foreground">Companies</p> : null}
                  {rows.map((row, at) => (
                    <a
                      key={row.slug}
                      href={`/companies/${row.slug}`}
                      onClick={(event) => {
                        event.preventDefault();
                        go(`/companies/${row.slug}`);
                      }}
                      onMouseEnter={() => setActive(at)}
                      className={cn("flex min-h-13 items-center gap-3 rounded-control px-2.5", active === at && "bg-sunk")}
                    >
                      <CompanyMark name={row.name} logoUrl={row.logoUrl} size={36} />
                      <span className="min-w-0 flex-1 truncate type-body">
                        <Marked name={row.name} typed={term} />
                      </span>
                      <span className="flex-none type-meta text-muted-foreground tabular-nums">{row.jobs.toLocaleString("en-IN")}</span>
                    </a>
                  ))}
                  <p className="m-0 px-2.5 pt-2 pb-1 type-meta text-muted-foreground">Jobs</p>
                  <a
                    href={choices[choices.length - 1]}
                    onClick={(event) => {
                      event.preventDefault();
                      go(choices[choices.length - 1]);
                    }}
                    onMouseEnter={() => setActive(rows.length)}
                    className={cn("flex min-h-13 items-center gap-3 rounded-control px-2.5", active === rows.length && "bg-sunk")}
                  >
                    <span className="flex size-9 flex-none items-center justify-center rounded-control bg-sunk text-muted-foreground">
                      <Icon name="search" size={16} />
                    </span>
                    <span className="min-w-0 flex-1 truncate type-body">Search roles for “{term}”</span>
                    <Icon name="arrowRight" size={16} className="flex-none text-faint" />
                  </a>
                </div>
              ) : (
                <p className="m-0 px-4 py-4 type-meta text-muted-foreground">Type a company&apos;s name. Misspelt is fine.</p>
              )}
            </motion.form>
          </div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
