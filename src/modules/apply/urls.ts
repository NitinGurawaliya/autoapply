import { boardOf } from "@/modules/jobs";

// The worker opens a browser on whatever address an application points at. Job feeds are outside input, so it only
// opens addresses that belong to the ATS the job claims to be on (or, for the mock form, this app's own page).

function appHosts() {
  const hosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
  try {
    if (process.env.APP_URL) hosts.add(new URL(process.env.APP_URL).hostname.toLowerCase());
  } catch {
    // An unparseable APP_URL adds nothing.
  }
  return hosts;
}

// This app's own mock forms: Greenhouse's, Naukri's job page with its chat drawer (K4b, app/mock/naukri), and Foundit's
// apply services (F5, app/mock/foundit), Hirist's two APIs for its direct apply (H3, app/mock/hirist), and LinkedIn's
// Easy Apply calls (L2, app/mock/linkedin).
const MOCK_PATHS = ["/mock/greenhouse", "/mock/naukri", "/mock/foundit", "/mock/hirist", "/mock/linkedin"];

/** The signed-in site a mock job stands in for (its address is the mock Naukri page, or the mock Foundit or Hirist services), or null. */
export function mockSiteOf(rawUrl: string): "naukri" | "foundit" | "hirist" | "linkedin" | null {
  try {
    const path = new URL(rawUrl).pathname.replace(/\/$/, "");
    return path === "/mock/naukri" ? "naukri" : path === "/mock/foundit" ? "foundit" : path === "/mock/hirist" ? "hirist" : path === "/mock/linkedin" ? "linkedin" : null;
  } catch {
    return null;
  }
}

export function formUrlAllowed(rawUrl: string, source: string) {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (source === "mock") {
    return (url.protocol === "http:" || url.protocol === "https:") && appHosts().has(url.hostname.toLowerCase()) && MOCK_PATHS.includes(url.pathname.replace(/\/$/, ""));
  }
  const pattern = boardOf(source)?.formHost;
  return !!pattern && url.protocol === "https:" && pattern.test(url.hostname) && (url.port === "" || url.port === "443");
}
