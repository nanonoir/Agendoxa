"use client";

import { useEffect } from "react";

export function LandingMenu() {
  useEffect(() => {
    const menu = document.querySelector<HTMLDialogElement>("#landing-menu");
    const opener =
      document.querySelector<HTMLButtonElement>("[data-menu-open]");
    if (!menu || !opener) return;

    const open = () => menu.showModal();
    const closeOnSelection = (event: MouseEvent) => {
      if ((event.target as Element).closest("button, a")) menu.close();
    };
    const closeOnDesktop = () => {
      if (menu.open && !opener.offsetWidth) menu.close();
    };

    opener.addEventListener("click", open);
    menu.addEventListener("click", closeOnSelection);
    window.addEventListener("resize", closeOnDesktop);
    return () => {
      opener.removeEventListener("click", open);
      menu.removeEventListener("click", closeOnSelection);
      window.removeEventListener("resize", closeOnDesktop);
    };
  }, []);

  return null;
}
