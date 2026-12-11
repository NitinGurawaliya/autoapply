import { cn } from "cn";
import type { ReceiptData } from "@/lib/receipt";
import styles from "./receipt.module.css";

// The receipt for a sent application (Phase D: D7 on the Sent screen, D8 at the top of a sent application; replaces
// L3). design/journey.html .bpass: from the user to the company, the role, the board's form, fields filled, fields the
// user typed, the reference; the stub has the Sent stamp, the time and a barcode. Server and client alike: no hooks.

const ZONE = "Asia/Kolkata";
// The barcode's bars: x, and every third one wide (design/journey.html).
const BARS = [0, 3, 5, 9, 11, 14, 18, 20, 23, 27, 29, 32, 36, 38];

function Cell({ label, value, wide, numeric }: { label: string; value: string | number; wide?: boolean; numeric?: boolean }) {
  return (
    <div className={cn("flex min-w-0 flex-col", wide && "col-span-2")}>
      <span className="text-xs leading-snug text-muted-foreground">{label}</span>
      <span className={cn("text-sm leading-tight font-semibold break-words", numeric && "tabular-nums")}>{value}</span>
    </div>
  );
}

export function Receipt({ receipt, className }: { receipt: ReceiptData; className?: string }) {
  const sent = new Date(receipt.sentAt);
  const time = sent.toLocaleTimeString("en-IN", { timeZone: ZONE, hour: "2-digit", minute: "2-digit", hour12: false });
  const day = sent.toLocaleDateString("en-IN", { timeZone: ZONE, day: "numeric", month: "short" });
  return (
    <section
      aria-label={`Receipt: sent to ${receipt.to} at ${time} on ${day}, reference ${receipt.reference}`}
      data-receipt=""
      className={cn(styles.pass, styles.rise, "w-full max-w-110 rounded-panel bg-surface text-left text-foreground shadow-lift", className)}
    >
      <div className="flex min-w-0 flex-col px-4 pt-4 pb-3.5">
        <div className="flex items-center justify-between gap-2.5 border-b border-line pb-3">
          <Cell label="From" value={receipt.from} />
          <span aria-hidden="true" className="flex-none text-brand-text">
            →
          </span>
          <div className="flex min-w-0 flex-col text-right">
            <span className="text-xs leading-snug text-muted-foreground">To</span>
            <span className="text-sm leading-tight font-semibold break-words">{receipt.to}</span>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-x-3 gap-y-2.5 pt-3">
          <Cell label="Role" value={receipt.role} wide />
          <Cell label="Form" value={receipt.form ?? "Their own site"} />
          <Cell label="Fields" value={receipt.fields} numeric />
          <Cell label="You typed" value={receipt.typed} numeric />
          <Cell label="Reference" value={receipt.reference} numeric />
        </div>
      </div>
      <div className={styles.stub}>
        <span className={styles.stamp}>Sent</span>
        <span className="flex flex-col items-center text-xs text-muted-foreground tabular-nums">
          <span>{time}</span>
          <span>{day}</span>
        </span>
        <svg width="40" height="22" viewBox="0 0 40 22" aria-hidden="true" className="text-foreground">
          {BARS.map((x, index) => (
            <rect key={x} x={x} width={index % 3 ? 1.4 : 2.4} height="22" fill="currentColor" />
          ))}
        </svg>
      </div>
    </section>
  );
}
