"use client";

import Image from "next/image";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import {
  connectionLabelLimit,
  type DemoQr,
  type WhatsAppConnection,
} from "@/lib/api/whatsapp-contract.mjs";
import type { WhatsAppAction, WhatsAppResult } from "./whatsapp-actions";

const input =
  "min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm";
const button =
  "min-h-11 rounded-md border border-border bg-background px-3 text-sm font-medium disabled:opacity-60";

type ResourceOption = { id: string; name: string };

function Feedback({ result }: { result: WhatsAppResult | null }) {
  return (
    result &&
    result.kind !== "qr" && (
      <p
        role={result.kind === "error" ? "alert" : "status"}
        className="text-sm"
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
}: {
  action: WhatsAppAction;
  label: string;
  children?: ReactNode;
  onSuccess?: () => void;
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
    <form action={submit} className="space-y-2">
      <fieldset disabled={pending} className="space-y-3">
        {children}
        <button type="submit" className={button}>
          {pending ? "Guardando…" : label}
        </button>
      </fieldset>
      <Feedback result={result} />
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
      <label className="grid gap-1 text-sm">
        Alcance
        <select
          name="scope"
          className={input}
          value={scope}
          onChange={(event) => setScope(event.target.value)}
        >
          <option value="GENERAL">General</option>
          <option value="RESOURCES">Restringida a recursos</option>
        </select>
      </label>
      {scope === "RESOURCES" && (
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm">Recursos de la conexión</legend>
          {resources.length === 0 && (
            <p className="text-sm text-muted">
              Sin recursos activos disponibles.
            </p>
          )}
          {resources.map(({ id, name }) => (
            <label key={id} className="flex min-h-8 items-center gap-2 text-sm">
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

export function PairingForm({
  action,
  demo,
}: {
  action: WhatsAppAction;
  demo: boolean;
}) {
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
    <form action={submit} className="space-y-2">
      <fieldset disabled={pending} className="space-y-3">
        <button type="submit" name="intent" value="qr" className={button}>
          {pending
            ? "Cargando…"
            : qr
              ? demo
                ? "Renovar QR de prueba"
                : "Renovar QR"
              : demo
                ? "Obtener QR de prueba"
                : "Obtener QR para vincular"}
        </button>
        {qr && (
          <div className="grid justify-items-start gap-2 rounded-md border border-border p-3">
            <p className="text-sm font-medium">
              {demo ? "Vinculación simulada" : "Escaneá con WhatsApp"}
            </p>
            <Image
              src={`data:image/png;base64,${qr.imageBase64}`}
              width={168}
              height={168}
              alt={demo ? "QR de prueba de WAHA" : "QR para vincular WhatsApp"}
              unoptimized
            />
            <p className="text-sm text-muted">
              {demo
                ? "El QR de prueba vence en un minuto y contiene texto de demostración."
                : "En el teléfono: WhatsApp › Dispositivos vinculados › Vincular un dispositivo. El QR vence pronto; después de escanearlo, actualizá los estados."}
            </p>
            <div className="flex flex-wrap gap-2">
              {demo && (
                <button
                  type="submit"
                  name="intent"
                  value="demo-link"
                  className={button}
                >
                  Simular vinculación
                </button>
              )}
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
