import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Prompt2App Enterprise Studio",
  description:
    "AI Codebase Customization Agent with Docker Sandbox Isolation, Hard PolicyGuard & AG-UI 1.0",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="vi" suppressHydrationWarning>
      <body
        suppressHydrationWarning
        className="antialiased bg-slate-950 text-slate-100"
      >
        {children}
      </body>
    </html>
  );
}
