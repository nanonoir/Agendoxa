"use client";

import type { Resource, Service } from "@agendoxa/shared";
import { startTransition, useActionState, useState } from "react";
import { CrmSelect } from "../../CrmSelect";
import type { CatalogAction, CatalogActionResult } from "./catalog-actions";
import { MultiSelect } from "./MultiSelect";

function nextIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `cfg02-${crypto.randomUUID()}`;
  }
  return `cfg02-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

function useSyncedDraft<T>(persisted: T, revision: string) {
  const [lastRevision, setLastRevision] = useState(revision);
  const [draft, setDraft] = useState(() => persisted);
  if (revision !== lastRevision) {
    setLastRevision(revision);
    setDraft(() => persisted);
  }
  return [draft, setDraft] as const;
}

export function ServiceForm({
  action,
  initial,
  submitLabel,
}: {
  action: CatalogAction;
  initial?: Service;
  submitLabel: string;
}) {
  const creating = initial === undefined;
  const revision = initial
    ? `${initial.id}:${initial.name}:${initial.description ?? ""}:${initial.durationMinutes}:${initial.price}`
    : "create";

  const [name, setName] = useSyncedDraft(initial?.name ?? "", revision);
  const [description, setDescription] = useSyncedDraft(
    initial?.description ?? "",
    revision,
  );
  const [durationMinutes, setDurationMinutes] = useSyncedDraft(
    initial ? String(initial.durationMinutes) : "30",
    revision,
  );
  const [price, setPrice] = useSyncedDraft(initial?.price ?? "", revision);
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    creating ? nextIdempotencyKey() : "",
  );

  const [result, submit, pending] = useActionState<
    CatalogActionResult | null,
    FormData
  >(async (previous, formData) => {
    const next = await action(previous, formData);
    if (next.kind === "ok" && creating) {
      setName("");
      setDescription("");
      setDurationMinutes("30");
      setPrice("");
      setIdempotencyKey(nextIdempotencyKey());
    }
    return next;
  }, null);

  const fieldErrors = result?.kind === "error" ? result.fieldErrors : undefined;
  const idPrefix = initial ? `service-${initial.id}` : "service-new";

  return (
    <form action={submit} noValidate className="space-y-3">
      {creating ? (
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      ) : null}
      <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1 sm:col-span-2">
          <label
            htmlFor={`${idPrefix}-name`}
            className="block text-sm font-medium text-foreground"
          >
            Nombre del servicio
          </label>
          <input
            id={`${idPrefix}-name`}
            name="name"
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={fieldErrors?.name ? true : undefined}
            aria-describedby={
              fieldErrors?.name ? `${idPrefix}-name-error` : undefined
            }
            placeholder="Ej.: Corte clásico o Corte y barba"
            className="crm-field"
          />
          {fieldErrors?.name ? (
            <p
              id={`${idPrefix}-name-error`}
              role="alert"
              className="text-sm text-status-no-show"
            >
              {fieldErrors.name}
            </p>
          ) : null}
        </div>

        <div className="space-y-1">
          <label
            htmlFor={`${idPrefix}-duration`}
            className="block text-sm font-medium text-foreground"
          >
            Duración (minutos)
          </label>
          <input
            id={`${idPrefix}-duration`}
            name="durationMinutes"
            type="number"
            inputMode="numeric"
            min={1}
            max={1440}
            required
            value={durationMinutes}
            onChange={(event) => setDurationMinutes(event.target.value)}
            aria-invalid={fieldErrors?.durationMinutes ? true : undefined}
            aria-describedby={
              fieldErrors?.durationMinutes
                ? `${idPrefix}-duration-error`
                : undefined
            }
            className="crm-field font-mono"
          />
          {fieldErrors?.durationMinutes ? (
            <p
              id={`${idPrefix}-duration-error`}
              role="alert"
              className="text-sm text-status-no-show"
            >
              {fieldErrors.durationMinutes}
            </p>
          ) : null}
        </div>

        <div className="space-y-1">
          <label
            htmlFor={`${idPrefix}-price`}
            className="block text-sm font-medium text-foreground"
          >
            Precio
          </label>
          <input
            id={`${idPrefix}-price`}
            name="price"
            inputMode="decimal"
            required
            value={price}
            onChange={(event) => setPrice(event.target.value)}
            aria-invalid={fieldErrors?.price ? true : undefined}
            aria-describedby={
              fieldErrors?.price ? `${idPrefix}-price-error` : undefined
            }
            placeholder="7500.00"
            className="crm-field font-mono"
          />
          {fieldErrors?.price ? (
            <p
              id={`${idPrefix}-price-error`}
              role="alert"
              className="text-sm text-status-no-show"
            >
              {fieldErrors.price}
            </p>
          ) : null}
        </div>

        <div className="space-y-1 sm:col-span-2">
          <label
            htmlFor={`${idPrefix}-description`}
            className="block text-sm font-medium text-foreground"
          >
            Descripción (opcional)
          </label>
          <textarea
            id={`${idPrefix}-description`}
            name="description"
            rows={2}
            maxLength={2000}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            aria-invalid={fieldErrors?.description ? true : undefined}
            aria-describedby={
              fieldErrors?.description
                ? `${idPrefix}-description-error`
                : undefined
            }
            className="crm-field"
          />
          {fieldErrors?.description ? (
            <p
              id={`${idPrefix}-description-error`}
              role="alert"
              className="text-sm text-status-no-show"
            >
              {fieldErrors.description}
            </p>
          ) : null}
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className="crm-button primary">
          {pending ? "Guardando…" : submitLabel}
        </button>
        {result ? (
          <p
            role={result.kind === "ok" ? "status" : "alert"}
            className={`text-sm ${
              result.kind === "error"
                ? "text-status-no-show"
                : "text-foreground"
            }`}
          >
            {result.message}
          </p>
        ) : null}
      </div>
    </form>
  );
}

export function ResourceForm({
  action,
  initial,
  submitLabel,
}: {
  action: CatalogAction;
  initial?: Resource;
  submitLabel: string;
}) {
  const creating = initial === undefined;
  const revision = initial
    ? `${initial.id}:${initial.name}:${initial.preferenceOrder ?? ""}`
    : "create";

  const [name, setName] = useSyncedDraft(initial?.name ?? "", revision);
  const [kind, setKind] = useState<"PROFESSIONAL" | "PHYSICAL">(
    initial?.kind ?? "PROFESSIONAL",
  );
  const [preferenceOrder, setPreferenceOrder] = useSyncedDraft(
    initial?.preferenceOrder !== null && initial?.preferenceOrder !== undefined
      ? String(initial.preferenceOrder)
      : "",
    revision,
  );
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    creating ? nextIdempotencyKey() : "",
  );

  const [result, submit, pending] = useActionState<
    CatalogActionResult | null,
    FormData
  >(async (previous, formData) => {
    const next = await action(previous, formData);
    if (next.kind === "ok" && creating) {
      setName("");
      setKind("PROFESSIONAL");
      setPreferenceOrder("");
      setIdempotencyKey(nextIdempotencyKey());
    }
    return next;
  }, null);

  const fieldErrors = result?.kind === "error" ? result.fieldErrors : undefined;
  const idPrefix = initial ? `resource-${initial.id}` : "resource-new";

  return (
    <form
      action={submit}
      // Submitting by hand skips React's automatic form reset, which would push
      // the select's initial value back over the draft.
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => submit(data));
      }}
      noValidate
      className="space-y-3"
    >
      {creating ? (
        <input type="hidden" name="idempotencyKey" value={idempotencyKey} />
      ) : null}
      <fieldset disabled={pending} className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1 sm:col-span-2">
          <label
            htmlFor={`${idPrefix}-name`}
            className="block text-sm font-medium text-foreground"
          >
            Nombre del recurso
          </label>
          <input
            id={`${idPrefix}-name`}
            name="name"
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={fieldErrors?.name ? true : undefined}
            aria-describedby={
              fieldErrors?.name ? `${idPrefix}-name-error` : undefined
            }
            placeholder="Ej.: Martín o Cancha 1"
            className="crm-field"
          />
          {fieldErrors?.name ? (
            <p
              id={`${idPrefix}-name-error`}
              role="alert"
              className="text-sm text-status-no-show"
            >
              {fieldErrors.name}
            </p>
          ) : null}
        </div>

        {creating ? (
          <div className="space-y-1">
            <span className="block text-sm font-medium text-foreground">
              Tipo de recurso
            </span>
            <CrmSelect
              id={`${idPrefix}-kind`}
              name="kind"
              label="Tipo de recurso"
              value={kind}
              disabled={pending}
              onValueChange={(value) =>
                setKind(value as "PROFESSIONAL" | "PHYSICAL")
              }
              options={[
                { value: "PROFESSIONAL", label: "Profesional" },
                { value: "PHYSICAL", label: "Espacio físico" },
              ]}
            />
            {fieldErrors?.kind ? (
              <p role="alert" className="text-sm text-status-no-show">
                {fieldErrors.kind}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="space-y-1">
          <label
            htmlFor={`${idPrefix}-order`}
            className="block text-sm font-medium text-foreground"
          >
            Orden de preferencia (opcional)
          </label>
          <input
            id={`${idPrefix}-order`}
            name="preferenceOrder"
            type="number"
            inputMode="numeric"
            min={0}
            value={preferenceOrder}
            onChange={(event) => setPreferenceOrder(event.target.value)}
            aria-invalid={fieldErrors?.preferenceOrder ? true : undefined}
            aria-describedby={
              fieldErrors?.preferenceOrder
                ? `${idPrefix}-order-error`
                : undefined
            }
            placeholder="Sin orden"
            className="crm-field font-mono"
          />
          {fieldErrors?.preferenceOrder ? (
            <p
              id={`${idPrefix}-order-error`}
              role="alert"
              className="text-sm text-status-no-show"
            >
              {fieldErrors.preferenceOrder}
            </p>
          ) : null}
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={pending} className="crm-button primary">
          {pending ? "Guardando…" : submitLabel}
        </button>
        {result ? (
          <p
            role={result.kind === "ok" ? "status" : "alert"}
            className={`text-sm ${
              result.kind === "error"
                ? "text-status-no-show"
                : "text-foreground"
            }`}
          >
            {result.message}
          </p>
        ) : null}
      </div>
    </form>
  );
}

export function ToggleActiveForm({
  action,
  isActive,
  entityLabel,
  name,
}: {
  action: CatalogAction;
  isActive: boolean;
  entityLabel: string;
  name: string;
}) {
  const [result, submit, pending] = useActionState(action, null);
  const label = `${entityLabel} activo`;
  return (
    <form action={submit} className="space-y-1">
      <input
        type="hidden"
        name="nextActive"
        value={isActive ? "false" : "true"}
      />
      <button
        type="submit"
        role="switch"
        aria-checked={isActive}
        aria-label={`${label}: ${name}`}
        aria-disabled={pending || undefined}
        onClick={(event) => {
          if (pending) event.preventDefault();
        }}
        className="crm-switch"
      >
        <span className="crm-switch-track" aria-hidden />
        <span className="text-sm first-letter:uppercase">
          {pending ? "Actualizando…" : label}
        </span>
      </button>
      {result ? (
        <p
          role={result.kind === "ok" ? "status" : "alert"}
          className={`text-sm ${
            result.kind === "error" ? "text-status-no-show" : "text-foreground"
          }`}
        >
          {result.message}
        </p>
      ) : null}
    </form>
  );
}

/** One change is one link or unlink request, through the existing actions. */
export function CompatibilityForm({
  serviceName,
  resources,
  linkedIds,
  linkAction,
  unlinkAction,
}: {
  serviceName: string;
  resources: Resource[];
  linkedIds: string[];
  linkAction: CatalogAction;
  unlinkAction: CatalogAction;
}) {
  const [result, dispatch, pending] = useActionState<
    CatalogActionResult | null,
    { resourceId: string; link: boolean }
  >(async (previous, { resourceId, link }) => {
    const formData = new FormData();
    formData.set("resourceId", resourceId);
    return (link ? linkAction : unlinkAction)(previous, formData);
  }, null);

  return (
    <div className="space-y-2">
      <MultiSelect
        label={`Recursos compatibles con ${serviceName}`}
        emptyText="Sin recursos vinculados."
        busy={pending}
        value={linkedIds}
        options={resources.map((resource) => ({
          value: resource.id,
          label: resource.name,
          hint: `${
            resource.kind === "PROFESSIONAL" ? "Profesional" : "Espacio físico"
          } · ${resource.isActive ? "Activo" : "Inactivo"}`,
        }))}
        onToggle={(resourceId, link) =>
          startTransition(() => dispatch({ resourceId, link }))
        }
      />
      {pending ? (
        <p role="status" className="text-sm text-muted">
          Guardando…
        </p>
      ) : result ? (
        <p
          role={result.kind === "ok" ? "status" : "alert"}
          className={`text-sm ${
            result.kind === "error" ? "text-status-no-show" : "text-foreground"
          }`}
        >
          {result.message}
        </p>
      ) : null}
    </div>
  );
}
