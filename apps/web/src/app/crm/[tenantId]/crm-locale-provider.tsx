"use client";

import type { ReactNode } from "react";
import { I18nProvider } from "react-aria-components";

// react-aria-components' I18nProvider uses React context, so it must live in a
// Client Component; the Server Component CRM layout renders this wrapper.
export function CrmLocaleProvider({ children }: { children: ReactNode }) {
  return <I18nProvider locale="es-AR">{children}</I18nProvider>;
}
