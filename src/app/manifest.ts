import type { MetadataRoute } from "next";

// The web app manifest: the home-screen icon and colours (design/logo/README.md). The icons are the Wings W on the
// dark ground; the maskable one keeps the symbol inside the launcher's safe circle.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Wingman",
    short_name: "Wingman",
    description: "Swipe right. A governed agent applies for you.",
    start_url: "/feed",
    display: "standalone",
    background_color: "#11100e",
    theme_color: "#11100e",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icon-512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
