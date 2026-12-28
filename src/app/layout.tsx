import type { Metadata } from "next";
import { Spline_Sans, Spline_Sans_Mono } from "next/font/google";
import "./globals.css";
import Header from "@/components/shell/Header";
import ThemeProvider from "@/components/ThemeProvider";
import { Toaster } from "@/components/ui/sonner";

const splineSans = Spline_Sans({
  variable: "--font-spline-sans",
  subsets: ["latin"],
});

const splineSansMono = Spline_Sans_Mono({
  variable: "--font-spline-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "CodeReview AI - AI-Powered Code Analysis",
  description:
    "Get instant AI-powered feedback on your code. Identify bugs, security issues, performance problems, and get refactoring suggestions.",
  keywords: ["code review", "AI", "code analysis", "bugs", "security", "performance", "Claude"],
  openGraph: {
    title: "CodeReview AI",
    description: "Instant, structured AI code reviews powered by Claude.",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // The font variables belong on <html>: the theme tokens there refer to them, and dialogs and menus render outside
    // the page's own tree. next-themes adds its class before hydration, hence suppressHydrationWarning.
    <html
      lang="en"
      className={`${splineSans.variable} ${splineSansMono.variable}`}
      suppressHydrationWarning
    >
      <body className="flex min-h-dvh flex-col antialiased">
        <ThemeProvider>
          <a
            href="#main"
            className="fixed top-1.5 left-2 z-(--z-toast) -translate-y-16 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground focus:translate-y-0"
          >
            Skip to content
          </a>
          <Header />
          {/* The page's own layout sits in here; min-w-0 keeps long code from widening the page. */}
          <main id="main" tabIndex={-1} className="min-w-0 flex-1 outline-none">
            {children}
          </main>
          <Toaster position="bottom-right" />
        </ThemeProvider>
      </body>
    </html>
  );
}
