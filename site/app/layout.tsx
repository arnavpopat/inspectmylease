/**
 * The page shell.
 *
 * Figtree is loaded through next/font, which self-hosts it and emits the
 * @font-face rules at build time — no request to Google on first paint, and
 * no flash of a fallback face. `--font` is the variable globals.css already
 * uses, so the stylesheet did not have to change to get its font back.
 *
 * ClerkProvider wraps everything only when there is a key to wrap it with.
 * Without one the site still runs, signed out, because nothing about reading
 * a lease ever required an account.
 */
import type { Metadata } from "next";
import { Figtree } from "next/font/google";
import { ClerkProvider } from "@clerk/nextjs";
import { baseUrl } from "../../lib/origin";
import { clerkEnabled } from "@/lib/clerk";
import { Chrome } from "./components/Chrome";
import "./globals.css";

const figtree = Figtree({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  display: "swap",
  variable: "--font-figtree",
});

export const metadata: Metadata = {
  metadataBase: new URL(baseUrl()),
  title: "Inspect My Lease",
  description: "Upload your lease and get a plain-English check of anything that could cost you money.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // Clerk's rule: the provider goes INSIDE <body>, not around <html>.
  const inside = (
    <>
      <Chrome />
      {children}
    </>
  );

  return (
    <html lang="en" className={figtree.variable}>
      <body>{clerkEnabled() ? <ClerkProvider>{inside}</ClerkProvider> : inside}</body>
    </html>
  );
}
