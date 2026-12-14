"use client";

import { MoonIcon } from "@phosphor-icons/react/dist/ssr/Moon";
import { SunIcon } from "@phosphor-icons/react/dist/ssr/Sun";
import { Button } from "react-aria-components";
import styles from "./landing.module.css";

// Kept in sync with the cookie read in app/page.tsx.
const LANDING_THEME_COOKIE = "landing-theme";

// Both labels render; CSS shows only the one for the effective theme, so the
// server markup never depends on the visitor's system preference.
export function ThemeToggle() {
  return (
    <Button
      className={styles.themeToggle}
      data-theme-toggle
      onPress={() => {
        const root = document.querySelector<HTMLElement>(
          "[data-landing-theme]",
        );
        if (!root) return;
        const dark =
          root.dataset.landingTheme === "dark" ||
          (root.dataset.landingTheme === "system" &&
            window.matchMedia("(prefers-color-scheme: dark)").matches);
        const next = dark ? "light" : "dark";
        root.dataset.landingTheme = next;
        document.cookie = `${LANDING_THEME_COOKIE}=${next}; Path=/; Max-Age=31536000; SameSite=Lax`;
      }}
    >
      <span className={styles.themeToDark}>
        <MoonIcon size={20} weight="bold" aria-hidden="true" />
        <span className={styles.srOnly}>Cambiar a tema oscuro</span>
      </span>
      <span className={styles.themeToLight}>
        <SunIcon size={20} weight="bold" aria-hidden="true" />
        <span className={styles.srOnly}>Cambiar a tema claro</span>
      </span>
    </Button>
  );
}
