import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";

// The share card (owner, 12 Dec): what X, LinkedIn, WhatsApp, Slack and the rest show for a link to the site. The
// logo, the hero's headline, one plain line, and the app itself on a phone. Built once at build time from files in
// public/ and design/logo/, so nothing is fetched when someone shares a link.

export const OG_SIZE = { width: 1200, height: 630 };
export const OG_ALT = "Wingman: swipe right on a job and Wingman fills in the company's form and sends it.";

const INK = "#121110";
const CREAM = "#eeebe4";
const ORANGE = "#e07443";
const MUTED = "#a8a39a";

async function dataUrl(path: string, type: string) {
  const bytes = await readFile(join(process.cwd(), path));
  return `data:${type};base64,${bytes.toString("base64")}`;
}

/** Schibsted Grotesk, the site's face, as TTF from Google Fonts (TTF is what it serves a client with no user agent). */
async function brandFont(weight: number): Promise<ArrayBuffer | null> {
  try {
    const css = await fetch(`https://fonts.googleapis.com/css2?family=Schibsted+Grotesk:wght@${weight}`).then((response) => response.text());
    const url = css.match(/src: url\((.+?)\) format\('(?:opentype|truetype)'\)/)?.[1];
    if (!url) return null;
    return await fetch(url).then((response) => response.arrayBuffer());
  } catch {
    // No network at build: the card falls back to the default face rather than failing the build.
    return null;
  }
}

export async function ogCard() {
  const [logo, phone, semibold, medium] = await Promise.all([
    dataUrl("design/logo/wingman-logo-on-dark@4x.png", "image/png"),
    dataUrl("public/landing/phone-swipe.jpg", "image/jpeg"),
    brandFont(600),
    brandFont(500),
  ]);
  const fonts = [
    ...(semibold ? [{ name: "Schibsted Grotesk", data: semibold, weight: 600 as const, style: "normal" as const }] : []),
    ...(medium ? [{ name: "Schibsted Grotesk", data: medium, weight: 500 as const, style: "normal" as const }] : []),
  ];

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: INK, color: CREAM, fontFamily: "Schibsted Grotesk", padding: "64px 0 0 72px", position: "relative", overflow: "hidden" }}>
        <div style={{ display: "flex", flexDirection: "column", width: 680 }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- ImageResponse draws plain img elements */}
          <img src={logo} width={248} height={70} alt="" />
          <div style={{ display: "flex", flexDirection: "column", marginTop: 48, fontSize: 70, fontWeight: 600, lineHeight: 1.02, letterSpacing: "-0.03em" }}>
            <div style={{ display: "flex" }}>Swipe right.</div>
            <div style={{ display: "flex" }}>
              I&nbsp;<span style={{ color: ORANGE }}>send</span>&nbsp;the
            </div>
            <div style={{ display: "flex" }}>application.</div>
          </div>
          <div style={{ display: "flex", marginTop: 26, fontSize: 28, fontWeight: 500, lineHeight: 1.3, color: MUTED, width: 600 }}>
            I fill each company&apos;s own job form, every field, and press Submit.
          </div>
          <div style={{ display: "flex", alignItems: "center", marginTop: "auto", marginBottom: 52, fontSize: 24, fontWeight: 600, color: CREAM }}>
            <div style={{ display: "flex", width: 12, height: 12, borderRadius: 6, background: ORANGE, marginRight: 14 }} />
            fuckjobboards.mom
          </div>
        </div>
        {/* The app on a phone, cut off by the card's bottom edge, as on the landing. */}
        <div style={{ position: "absolute", right: 96, top: 72, width: 330, height: 714, display: "flex", borderRadius: 52, background: "#2a2723", padding: 12 }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- ImageResponse draws plain img elements */}
          <img src={phone} width={306} height={662} alt="" style={{ borderRadius: 42, objectFit: "cover" }} />
        </div>
      </div>
    ),
    { ...OG_SIZE, fonts: fonts.length ? fonts : undefined },
  );
}
