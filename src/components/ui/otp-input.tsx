"use client";

import * as React from "react";
import { cn } from "cn";

type OtpInputProps = {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** Number of boxes. Greenhouse codes are 8 characters. */
  length?: number;
  label: string;
  disabled?: boolean;
  /** A code that was refused: the boxes take the error outline (Y12, design/sign-in-phone.html). */
  invalid?: boolean;
  /** Digits only: anything else typed or pasted is dropped (WhatsApp and SMS codes). Greenhouse codes stay text. */
  numeric?: boolean;
  /** The phone keyboard; "numeric" for digit codes. Defaults to "numeric" when `numeric` is set, else "text". */
  inputMode?: "text" | "numeric";
};

/**
 * The design's code boxes: one real input stretched invisibly over the boxes, so typing, pasting and the phone's
 * one-time-code autofill all work. Letters and digits are kept (Greenhouse codes mix both); spaces are dropped.
 */
export function OtpInput({ id, value, onChange, length = 6, label, disabled, invalid, numeric = false, inputMode }: OtpInputProps) {
  const chars = value.slice(0, length).split("");
  return (
    <div className="relative grid gap-2" style={{ gridTemplateColumns: `repeat(${length}, minmax(0, 1fr))` }}>
      {Array.from({ length }, (_, index) => {
        const active = index === chars.length && chars.length < length;
        return (
          <span
            key={index}
            aria-hidden="true"
            className={cn(
              "box-border flex h-14 items-center justify-center rounded-field border bg-background type-heading tabular-nums transition-colors duration-120 ease-calm",
              invalid ? "border-destructive" : active ? "border-foreground ring-1 ring-foreground" : chars[index] ? "border-line-strong" : "border-line",
            )}
          >
            {chars[index]?.toUpperCase() ?? ""}
          </span>
        );
      })}
      <input
        id={id}
        aria-label={label}
        autoComplete="one-time-code"
        inputMode={inputMode ?? (numeric ? "numeric" : "text")}
        autoCapitalize={numeric ? "off" : "characters"}
        spellCheck={false}
        value={value}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        onChange={(event) => {
          // No maxLength: a pasted code with spaces or dashes ("123 456") is cleaned first, then cut, so no digit is lost.
          const raw = numeric ? event.target.value.replace(/\D/g, "") : event.target.value.replace(/\s+/g, "");
          onChange(raw.slice(0, length));
        }}
        className="absolute inset-0 box-border size-full cursor-text border-0 text-base opacity-[0.01]"
      />
    </div>
  );
}
