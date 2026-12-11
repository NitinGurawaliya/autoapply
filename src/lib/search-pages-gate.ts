/**
 * The search pages (`/search...`, Phase Q) are public. On in development and off in production until the switch-on:
 * SEARCH_PAGES=1 switches them on, SEARCH_PAGES=0 off, anywhere (as COMPANY_PAGES does for the company pages).
 */
export function searchPagesEnabled() {
  if (process.env.SEARCH_PAGES === "1") return true;
  if (process.env.SEARCH_PAGES === "0") return false;
  return process.env.NODE_ENV !== "production";
}
