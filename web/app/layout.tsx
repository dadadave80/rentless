import type { Metadata } from "next";
import "./globals.css";
const description =
  "Follow an autonomous Hedera agent selling cloud prices and endowing its own compute.";
export const metadata: Metadata = {
  title: "Rentless — Compute that earns its rent",
  description,
  openGraph: { title: "Rentless", description, type: "website" },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip" href="#content">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
