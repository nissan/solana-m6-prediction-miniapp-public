import type { Metadata } from "next";
import type { ReactNode } from "react";

import "@ui-sdk/core/web.css";
import "./globals.css";

export const metadata: Metadata = {
  title: "Prediction markets on devnet",
  description: "Browse PNP Exchange's parimutuel markets on Solana devnet, take a Yes or No side and redeem after settlement.",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
