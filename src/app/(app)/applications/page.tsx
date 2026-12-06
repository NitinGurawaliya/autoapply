// The list itself is in the layout (layout.tsx). This is what sits beside it on a large screen until an application
// is picked; on a phone the shell does not show it.
export default function ApplicationsPage() {
  return (
    <div className="flex min-h-[60dvh] flex-col items-center justify-center gap-1 px-6 text-center">
      <h2 className="m-0 type-section">Pick an application</h2>
      <p className="m-0 type-body text-muted-foreground">What was sent, and what happened, shows here.</p>
    </div>
  );
}
