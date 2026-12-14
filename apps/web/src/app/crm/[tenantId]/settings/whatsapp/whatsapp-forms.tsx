"use client";

import Image from "next/image";
import { QrCodeIcon } from "@phosphor-icons/react/dist/ssr/QrCode";
import { CheckIcon } from "@phosphor-icons/react/dist/ssr/Check";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import {
  connectionLabelLimit,
  type DemoQr,
  type WhatsAppConnection,
} from "@/lib/api/whatsapp-contract.mjs";
import type { WhatsAppAction, WhatsAppResult } from "./whatsapp-actions";

const input = "crm-field";
const button = "crm-button";

type ResourceOption = { id: string; name: string };

function Feedback({ result }: { result: WhatsAppResult | null }) {
  return (
    result &&
    result.kind !== "qr" && (
      <p
        role={result.kind === "error" ? "alert" : "status"}
        className={`text-sm font-medium ${result.kind === "error" ? "text-status-no-show" : "text-status-confirmed"}`}
      >
        {result.message}
      </p>
    )
  );
}

export function WhatsAppForm({
  action,
  label,
  children,
  onSuccess,
  checked,
  icon,
  variant = "",
}: {
  action: WhatsAppAction;
  label: string;
  children?: ReactNode;
  onSuccess?: () => void;
  checked?: boolean;
  icon?: ReactNode;
  variant?: "" | "primary" | "danger";
}) {
  const [result, submit, pending] = useActionState<
    WhatsAppResult | null,
    FormData
  >(async (previous, form) => {
    const next = await action(previous, form);
    if (next.kind === "ok") onSuccess?.();
    return next;
  }, null);

  return (
    <form action={submit} aria-busy={pending} className="min-w-0 space-y-2">
      <fieldset disabled={pending} className="space-y-3">
        {children}
        {checked === undefined ? (
          <button type="submit" className={`${button} ${variant}`}>
            {icon}
            {pending ? "Guardando…" : label}
          </button>
        ) : (
          <button
            type="submit"
            role="switch"
            aria-label={label}
            aria-checked={checked}
            className="crm-switch"
          >
            {pending ? "Guardando…" : checked ? "Activada" : "Desactivada"}
            <span className="crm-switch-track" aria-hidden />
          </button>
        )}
      </fieldset>
      {pending ? (
        <span role="status" className="sr-only">
          Guardando cambios
        </span>
      ) : (
        <Feedback result={result} />
      )}
    </form>
  );
}

function ConnectionFields({
  connection,
  resources,
}: {
  connection?: WhatsAppConnection;
  resources: ResourceOption[];
}) {
  const [label, setLabel] = useState(connection?.label ?? "");
  const [number, setNumber] = useState("");
  const [scope, setScope] = useState<string>(
    connection?.scope.kind ?? "GENERAL",
  );
  const [selected, setSelected] = useState(
    connection?.scope.kind === "RESOURCES" ? connection.scope.resourceIds : [],
  );
  return (
    <div className="space-y-3">
      <label className="grid gap-1 text-sm">
        Nombre de la conexión
        <input
          name="label"
          className={input}
          required
          maxLength={connectionLabelLimit}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
        />
      </label>
      {!connection && (
        <label className="grid gap-1 text-sm">
          Número internacional
          <input
            name="number"
            className={input}
            type="tel"
            placeholder="+12025550103"
            required
            value={number}
            onChange={(event) => setNumber(event.target.value)}
          />
        </label>
      )}
      <fieldset className="flex flex-wrap gap-2 text-sm">
        <legend className="mb-2">Alcance</legend>
        {["GENERAL", "RESOURCES"].map((value) => (
          <label key={value} className="crm-choice">
            <input
              type="radio"
              name="scope"
              value={value}
              checked={scope === value}
              onChange={() => setScope(value)}
            />
            {value === "GENERAL" ? "Todo el negocio" : "Elegir recursos"}
          </label>
        ))}
      </fieldset>
      {scope === "RESOURCES" && (
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm">Recursos de la conexión</legend>
          {resources.length === 0 && (
            <p className="text-sm text-muted">
              Sin recursos activos disponibles.
            </p>
          )}
          {resources.map(({ id, name }) => (
            <label key={id} className="crm-choice wrap-anywhere">
              <input
                type="checkbox"
                name="resourceIds"
                value={id}
                checked={selected.includes(id)}
                className="size-4 accent-accent"
                onChange={(event) =>
                  setSelected(
                    event.target.checked
                      ? [...selected, id]
                      : selected.filter((item) => item !== id),
                  )
                }
              />
              {name}
            </label>
          ))}
        </fieldset>
      )}
    </div>
  );
}

export function ConnectionForm({
  action,
  connection,
  resources,
}: {
  action: WhatsAppAction;
  connection?: WhatsAppConnection;
  resources: ResourceOption[];
}) {
  const [revision, setRevision] = useState(0);
  return (
    <WhatsAppForm
      action={action}
      label={connection ? "Guardar conexión" : "Crear conexión"}
      variant="primary"
      icon={<CheckIcon size={20} aria-hidden />}
      onSuccess={
        connection ? undefined : () => setRevision((value) => value + 1)
      }
    >
      <ConnectionFields
        key={
          connection
            ? JSON.stringify([connection.label, connection.scope])
            : revision
        }
        connection={connection}
        resources={resources}
      />
    </WhatsAppForm>
  );
}

export function PairingForm({ action }: { action: WhatsAppAction }) {
  const [qr, setQr] = useState<DemoQr | null>(null);
  const [expired, setExpired] = useState(false);
  const [result, submit, pending] = useActionState<
    WhatsAppResult | null,
    FormData
  >(async (previous, data) => {
    setQr(null);
    setExpired(false);
    const next = await action(previous, data);
    if (next.kind === "qr") setQr(next.qr);
    return next.kind === "qr" ? null : next;
  }, null);

  useEffect(() => {
    if (!qr) return;
    const timer = window.setTimeout(
      () => {
        setQr(null);
        setExpired(true);
      },
      Math.max(0, Date.parse(qr.expiresAt) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [qr]);

  return (
    <form
      action={submit}
      aria-busy={pending}
      className="min-w-0 space-y-2 has-[img]:w-full"
    >
      <fieldset disabled={pending} className="space-y-3">
        <button type="submit" name="intent" value="qr" className={button}>
          <QrCodeIcon size={20} aria-hidden />
          {pending
            ? "Cargando…"
            : qr
              ? "Renovar QR de prueba"
              : "Obtener QR de prueba"}
        </button>
        {qr && (
          <div
            className="grid justify-items-center gap-3 rounded-xl bg-background p-4 text-center"
            role="status"
          >
            <p className="text-sm font-medium">Vinculación simulada</p>
            <Image
              src={`data:image/png;base64,${qr.imageBase64}`}
              width={168}
              height={168}
              alt="QR de prueba de WAHA"
              unoptimized
            />
            <p className="text-sm text-muted">
              El QR de prueba vence en un minuto y contiene texto de
              demostración.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                name="intent"
                value="demo-link"
                className={button}
              >
                Simular vinculación
              </button>
              <button
                type="button"
                onClick={() => setQr(null)}
                className={button}
              >
                Cerrar QR
              </button>
            </div>
          </div>
        )}
      </fieldset>
      {expired && (
        <p role="status" className="text-sm">
          El QR venció. Podés solicitar uno nuevo.
        </p>
      )}
      <Feedback result={result} />
    </form>
  );
}
