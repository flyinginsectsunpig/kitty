import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Served by the site itself. Only what's in a `frame` uses it; Wrapped keeps the computer's own font.
const jakarta = localFont({
  variable: "--font-jakarta",
  src: [
    { path: "../fonts/PlusJakartaSans-Regular.ttf", weight: "400" },
    { path: "../fonts/PlusJakartaSans-SemiBold.ttf", weight: "600" },
    { path: "../fonts/PlusJakartaSans-Bold.ttf", weight: "700" },
  ],
});

// Every page, whatever it asks for first: they show someone's own things, and the build has neither a person nor a ledger.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Kitty — split shared costs",
  description: "Free, unlimited expense splitting for friends, roommates and trips.",
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#ea580c" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={jakarta.variable}>
      <body className="min-h-dvh">{children}</body>
    </html>
  );
}
