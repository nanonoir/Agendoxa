"use client";

import { CaretDownIcon } from "@phosphor-icons/react/dist/ssr/CaretDown";
import { XIcon } from "@phosphor-icons/react/dist/ssr/X";
import { useId, useRef, useState } from "react";

export type MultiSelectOption = {
  value: string;
  label: string;
  hint?: string;
};

/**
 * Controlled multiple selection: removable tags plus a disclosure with native
 * checkboxes. Each gesture reports one change. While `busy`, changes are
 * ignored instead of disabling the controls, so keyboard focus is not lost.
 */
export function MultiSelect({
  label,
  options,
  value,
  onToggle,
  busy = false,
  emptyText = "Sin elementos seleccionados.",
}: {
  label: string;
  options: MultiSelectOption[];
  value: string[];
  onToggle: (value: string, selected: boolean) => void;
  busy?: boolean;
  emptyText?: string;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const summary = useRef<HTMLElement>(null);
  const selected = new Set(value);
  const needle = query.trim().toLocaleLowerCase("es");
  const visible = options.filter((option) =>
    option.label.toLocaleLowerCase("es").includes(needle),
  );
  const toggle = (option: string, next: boolean) => {
    if (!busy) onToggle(option, next);
  };

  return (
    <div
      role="group"
      aria-labelledby={id}
      aria-busy={busy}
      className="min-w-0 space-y-2"
    >
      <p id={id} className="wrap-anywhere text-sm font-medium">
        {label}
      </p>
      {value.length > 0 ? (
        <ul className="flex flex-wrap gap-2">
          {options
            .filter((option) => selected.has(option.value))
            .map((option) => (
              <li key={option.value} className="min-w-0 max-w-full">
                <button
                  type="button"
                  className="crm-button max-w-full"
                  aria-label={`Quitar ${option.label}`}
                  aria-disabled={busy || undefined}
                  onClick={() => {
                    if (busy) return;
                    // The tag unmounts, so focus moves to a stable control.
                    summary.current?.focus();
                    toggle(option.value, false);
                  }}
                >
                  <span className="wrap-anywhere min-w-0 text-left">
                    {option.label}
                  </span>
                  <XIcon size={16} aria-hidden />
                </button>
              </li>
            ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">{emptyText}</p>
      )}
      <details
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !event.currentTarget.open) return;
          event.currentTarget.open = false;
          summary.current?.focus();
        }}
      >
        <summary ref={summary} className="crm-button">
          Elegir recursos
          <CaretDownIcon size={16} aria-hidden />
        </summary>
        <div className="mt-2 space-y-2 rounded-[10px] border border-border bg-surface p-2">
          {options.length > 6 ? (
            <input
              type="search"
              aria-label={`Buscar en ${label}`}
              placeholder="Buscar…"
              className="crm-field"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          ) : null}
          <ul className="max-h-64 space-y-1 overflow-y-auto p-1">
            {visible.map((option) => (
              <li key={option.value}>
                <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md px-2 text-sm">
                  <input
                    type="checkbox"
                    checked={selected.has(option.value)}
                    aria-disabled={busy || undefined}
                    onChange={(event) =>
                      toggle(option.value, event.target.checked)
                    }
                  />
                  <span className="min-w-0">
                    <span className="wrap-anywhere block">{option.label}</span>
                    {option.hint ? (
                      <span className="block text-xs text-muted">
                        {option.hint}
                      </span>
                    ) : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {visible.length === 0 ? (
            <p role="status" className="text-sm text-muted">
              Sin resultados.
            </p>
          ) : null}
        </div>
      </details>
    </div>
  );
}
