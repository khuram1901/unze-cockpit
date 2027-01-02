import type { Metadata, Viewport } from "next";
import { Source_Sans_3, Inter, Inter_Tight, IBM_Plex_Mono } from "next/font/google";
import "./globals.css";
import ThemeProvider from "./lib/ThemeProvider";
import DomesticStaffFence from "./lib/DomesticStaffFence";

const sourceSans = Source_Sans_3({
  variable: "--font-source-sans",
  subsets: ["latin"],
});

// Inter and Inter Tight are variable fonts — omitting `weight` loads the
// full 100–900 axis so every CSS font-weight works without an explicit array.
// IBM Plex Mono is not a variable font; single weight string avoids the
// Turbopack "queries have exactly one entry" error with weight arrays.
const inter = Inter({
  variable: "--font-sans",
  subsets: ["latin"],
  display: "swap",
});

const interTight = Inter_Tight({
  variable: "--font-display",
  subsets: ["latin"],
  display: "swap",
});

const ibmPlexMono = IBM_Plex_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
  display: "swap",
  weight: "400",
});

export const metadata: Metadata = {
  title: "Unze Group Dashboard",
  description: "Unze Group operations and finance dashboard",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Unze Group Dashboard",
  },
};

export const viewport: Viewport = {
  themeColor: "#0F1720",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en-GB" className={`${sourceSans.variable} ${inter.variable} ${interTight.variable} ${ibmPlexMono.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <link rel="apple-touch-icon" href="/icon-192.svg" />
      </head>
      <body
        className="min-h-full flex flex-col"
        style={{
          fontFamily: "var(--font-source-sans), system-ui, sans-serif",
          backgroundColor: "var(--bg-page, #f4f6f9)",
          color: "var(--text-primary, #0f172a)",
          margin: 0,
        }}
      >
        <DomesticStaffFence />
        <ThemeProvider>
          {children}
        </ThemeProvider>
        <script
          dangerouslySetInnerHTML={{
            __html: `
              if ('serviceWorker' in navigator) {
                navigator.serviceWorker.register('/sw.js').catch(() => {});
              }
            `,
          }}
        />
      </body>
    </html>
  );
}
