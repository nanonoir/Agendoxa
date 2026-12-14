"use client";

import { useCallback, useState, type FormEvent } from "react";

// Spanish client-side validation for forms that opt out of the browser's own
// bubbles (`noValidate`). It reads the same constraints the markup already
// declares (required, maxLength, min, max, pattern, type) through the
// Constraint Validation API, so no browser text ever reaches the person, and
// reports them under each field. The server still validates again.

export type FieldErrors = Record<string, string>;

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const isControl = (element: Element): element is Control =>
  element instanceof HTMLInputElement ||
  element instanceof HTMLTextAreaElement ||
  element instanceof HTMLSelectElement;

/** The Spanish message for a control that is not valid, or null if it is. */
export function controlMessage(control: Control): string | null {
  if (!control.willValidate) return null;
  const custom = control.dataset;
  const isText =
    control instanceof HTMLTextAreaElement ||
    (control instanceof HTMLInputElement &&
      !["checkbox", "radio", "file", "hidden"].includes(control.type));
  // Required text made only of spaces counts as empty: the server trims it.
  const empty = control.required && isText && control.value.trim().length === 0;
  const { validity } = control;
  if (validity.valid && !empty) return null;

  if (validity.valueMissing || empty) {
    if (custom.requiredMessage) return custom.requiredMessage;
    if (control instanceof HTMLInputElement && control.type === "checkbox")
      return "Marcá esta casilla para continuar.";
    if (control instanceof HTMLInputElement && control.type === "radio")
      return "Elegí una opción.";
    if (control instanceof HTMLSelectElement) return "Elegí una opción.";
    return "Completá este campo.";
  }
  if (validity.typeMismatch) {
    return control instanceof HTMLInputElement && control.type === "email"
      ? "Ingresá un correo electrónico válido."
      : "Ingresá un valor válido.";
  }
  if (validity.patternMismatch)
    return custom.patternMessage ?? "El formato no es válido.";
  if (validity.tooShort && !(control instanceof HTMLSelectElement))
    return `Escribí al menos ${control.minLength} caracteres.`;
  if (validity.tooLong && !(control instanceof HTMLSelectElement))
    return `Podés escribir hasta ${control.maxLength} caracteres.`;
  if (validity.badInput) return "Ingresá un número válido.";
  if (validity.stepMismatch) return "Ingresá un número entero.";
  if (control instanceof HTMLInputElement) {
    if (validity.rangeUnderflow)
      return `Ingresá un valor de ${control.min} o más.`;
    if (validity.rangeOverflow)
      return `Ingresá un valor de ${control.max} o menos.`;
  }
  return "Revisá este campo.";
}

/** Focus the field named `key` (a control name or id), or its first control. */
export function focusField(form: HTMLFormElement, key: string) {
  const escapedKey = CSS.escape(key);
  const byId = form.querySelector<HTMLElement>(`#${escapedKey}`);
  const named = Array.from(
    form.querySelectorAll(`[name="${escapedKey}"]`),
  ).find(
    (element): element is HTMLElement =>
      element instanceof HTMLElement &&
      !(element instanceof HTMLInputElement && element.type === "hidden"),
  );
  const target = byId ?? named;
  if (!target) return;
  if (target.matches("input, textarea, select, button, [tabindex]")) {
    target.focus();
    return;
  }
  target
    .querySelector<HTMLElement>(
      "input:not([type=hidden]), button, [role=spinbutton], textarea, select",
    )
    ?.focus();
}

/** Every invalid control of the form, by name (or id), first message only. */
export function formErrors(form: HTMLFormElement): FieldErrors {
  const errors: FieldErrors = {};
  for (const element of Array.from(form.elements)) {
    if (!isControl(element)) continue;
    const key = element.name || element.id;
    if (!key || errors[key]) continue;
    const message = controlMessage(element);
    if (message) errors[key] = message;
  }
  return errors;
}

/**
 * Field errors with the Spanish rules above plus anything the caller adds.
 *
 *   const { errors, onSubmit, clear } = useFormValidation();
 *   <form noValidate onSubmit={onSubmit} onInput={clear} action={...}>
 *
 * `onSubmit` stops the submission (and React's form action) while a field is
 * invalid, shows each message and focuses the first invalid field. Pass `extra`
 * to add checks the markup cannot express; return a map of control name to
 * message.
 */
export function useFormValidation(
  extra?: (form: HTMLFormElement) => FieldErrors,
) {
  const [errors, setErrors] = useState<FieldErrors>({});

  const validate = useCallback(
    (form: HTMLFormElement): boolean => {
      const found = { ...formErrors(form), ...extra?.(form) };
      setErrors(found);
      const first = Object.keys(found)[0];
      // Focus follows document order, not insertion order.
      const ordered = Array.from(form.elements)
        .filter(isControl)
        .map((element) => element.name || element.id)
        .find((key) => key && found[key]);
      if (first) focusField(form, ordered ?? first);
      return first === undefined;
    },
    [extra],
  );

  const onSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      if (!validate(event.currentTarget)) event.preventDefault();
    },
    [validate],
  );

  // Editing a field retires its message at once.
  const clear = useCallback((event: FormEvent<HTMLElement>) => {
    const target = event.target;
    if (!(target instanceof Element) || !isControl(target)) return;
    const key = target.name || target.id;
    setErrors((current) => {
      if (!key || !(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }, []);

  return { errors, setErrors, validate, onSubmit, clear };
}
