import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SecPay — Payment Gateway & Analytics Console",
  description: "Cross-platform QR & UPI payment gateway with automated verification. Made by SoTaNik_AI.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
