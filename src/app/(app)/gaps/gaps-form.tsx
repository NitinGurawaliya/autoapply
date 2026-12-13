"use client";

import { forgetVisitedPages } from "@/lib/forget-pages";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldError, InputBox, NativeSelect, TextAreaBox } from "@/components/ui/field";
import { Icon } from "@/components/ui/icons";

type Gap = { key: string; label: string; type: string; options: string[] | null; jobs: number };

/** One row per missing fact; saving it stores the answer and triggers a rescan of the feed. */
export function GapsForm({ gaps }: { gaps: Gap[] }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);

  async function save(gap: Gap) {
    const answer = values[gap.key]?.trim();
    if (!answer) {
      setError((current) => ({ ...current, [gap.key]: "Enter an answer first." }));
      return;
    }
    setSaving(gap.key);
    setError((current) => ({ ...current, [gap.key]: "" }));
    // A network error is a failed save too: the button never stays on "Saving…".
    const response = await fetch("/api/gaps", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: gap.key, answer }),
    }).catch(() => null);
    setSaving(null);
    if (!response?.ok) {
      setError((current) => ({ ...current, [gap.key]: "Could not save that answer. Try again." }));
      return;
    }
    setSaved((current) => ({ ...current, [gap.key]: true }));
    await forgetVisitedPages();
  }

  return (
    <ul className="m-0 flex list-none flex-col gap-2.5 p-0 lg:gap-0">
      {gaps.map((gap) => (
        <li key={gap.key} className="box-border flex flex-col gap-3 rounded-panel bg-surface p-4 shadow-lift lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:gap-8 lg:rounded-none lg:border-t lg:border-line lg:bg-transparent lg:px-0 lg:shadow-none">
          <div className="flex flex-col gap-1">
            <p className="m-0 type-section font-semibold">{gap.label}</p>
            <p className="m-0 type-meta text-muted-foreground">
              Asked by {gap.jobs} {gap.jobs === 1 ? "job" : "jobs"} in your feed
            </p>
          </div>
          {saved[gap.key] ? (
            <p className="m-0 flex items-center gap-2 type-body font-semibold">
              <span aria-hidden="true" className="flex size-5.5 items-center justify-center rounded-full bg-inverse text-inverse-foreground">
                <Icon name="check" size={12} />
              </span>
              Saved. We will use it from now on.
            </p>
          ) : (
            <div className="flex flex-col gap-2.5 lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start">
              {gap.options && gap.options.length > 0 ? (
                <NativeSelect
                  aria-label={gap.label}
                  className="w-full"
                  value={values[gap.key] ?? ""}
                  onChange={(event) => setValues((current) => ({ ...current, [gap.key]: event.target.value }))}
                >
                  <option value="">Select</option>
                  {gap.options.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </NativeSelect>
              ) : gap.type === "textarea" || gap.type === "file" ? (
                // A file asked here is a cover letter: its text is sent as a PDF (modules/apply/letter.ts).
                <TextAreaBox aria-label={gap.label} value={values[gap.key] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [gap.key]: event.target.value }))} />
              ) : (
                <InputBox tone="soft" aria-label={gap.label} value={values[gap.key] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [gap.key]: event.target.value }))} />
              )}
              {error[gap.key] ? <FieldError className="lg:order-last lg:col-span-full">{error[gap.key]}</FieldError> : null}
              <Button type="button" variant="primary" size="row" className="w-full shadow-none" disabled={saving === gap.key} onClick={() => void save(gap)}>
                {saving === gap.key ? "Saving…" : "Save"}
              </Button>
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
