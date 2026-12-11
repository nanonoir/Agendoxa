import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Fonts come from the @fontsource packages (OFL) and are served by
// next/font/local, so `next build` downloads nothing (DOC-02 D6). Only the
// latin subset, which covers Spanish, and only the weights in use. next/font
// needs literal options, hence the repeated paths.

// Text face: regular, font-medium and font-semibold.
const bricolage = localFont({
  src: [
    {
      path: "../../node_modules/@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-400-normal.woff2",
      weight: "400",
    },
    {
      path: "../../node_modules/@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-500-normal.woff2",
      weight: "500",
    },
    {
      path: "../../node_modules/@fontsource/bricolage-grotesque/files/bricolage-grotesque-latin-600-normal.woff2",
      weight: "600",
    },
  ],
  variable: "--font-bricolage",
});

// Hours and figures.
const dmMono = localFont({
  src: [
    {
      path: "../../node_modules/@fontsource/dm-mono/files/dm-mono-latin-400-normal.woff2",
      weight: "400",
    },
    {
      path: "../../node_modules/@fontsource/dm-mono/files/dm-mono-latin-500-normal.woff2",
      weight: "500",
    },
  ],
  variable: "--font-dm-mono",
});

export const metadata: Metadata = {
  title: "Agendoxa",
  description: "Turnos y atención a clientes para tu negocio.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="es"
      className={`${bricolage.variable} ${dmMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
