import { notFound } from "next/navigation";
import { NavPreview } from "./preview";

// The floating nav proposal (owner, 12 Dec) at both sizes, before it replaces DesktopNav and TabBar. Not in production.
export default function DevNavPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <NavPreview />;
}
