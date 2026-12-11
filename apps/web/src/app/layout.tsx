import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "WebPilot AI — Visual Studio",
  description: "Visual website customization backed by GitHub Pull Requests"
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, fontFamily: "system-ui, -apple-system, sans-serif", background: "#f8fafc", color: "#0f172a" }}>
        {children}
      </body>
    </html>
  );
}
