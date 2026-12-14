"use client";

import { useState, type ComponentProps, type ReactNode } from "react";
import { CrmNav } from "./crm-nav";

export function CrmShell({
  initialTheme,
  nav,
  children,
}: {
  initialTheme: "system" | "light" | "dark";
  nav: Omit<ComponentProps<typeof CrmNav>, "onToggleTheme">;
  children: ReactNode;
}) {
  // Render the cookie value on both passes. CSS resolves "system" before paint.
  const [theme, setTheme] = useState(initialTheme);

  function toggleTheme() {
    const dark =
      theme === "dark" ||
      (theme === "system" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches);
    const nextTheme = dark ? "light" : "dark";
    setTheme(nextTheme);
    document.cookie = `crm-theme=${nextTheme}; Path=/crm; Max-Age=31536000; SameSite=Lax`;
  }

  return (
    <div
      data-crm-theme={theme}
      className="flex flex-1 flex-col bg-background text-foreground"
    >
      <CrmNav {...nav} onToggleTheme={toggleTheme} />
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 pt-8 pb-28 lg:pb-12 lg:has-data-crm-wide:max-w-none lg:has-data-crm-wide:px-8">
        {children}
      </main>
    </div>
  );
}
