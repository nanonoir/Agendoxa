"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import type { InboxAction, InboxResult } from "./inbox-actions";

const REFRESH_MS = 10_000;

const button =
  "press inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-3 text-sm font-medium disabled:opacity-60";

function Feedback({ result }: { result: InboxResult | null }) {
  return (
    result && (
      <p
        role={result.kind === "error" ? "alert" : "status"}
        className="text-sm"
      >
        {result.message}
      </p>
    )
  );
}

/** New messages arrive while the tab is visible; typed text is kept. */
export function InboxRefresh() {
  const router = useRouter();
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [router]);
  return (
    <button type="button" onClick={() => router.refresh()} className={button}>
      Actualizar
    </button>
  );
}

export function ReplyForm({ action }: { action: InboxAction }) {
  const [text, setText] = useState("");
  // Kept while the outcome of the same text is unknown, so a retry or a
  // second click can never send it twice.
  const attempt = useRef<{ text: string; key: string } | null>(null);
  const [result, submit, pending] = useActionState<
    InboxResult | null,
    FormData
  >(async (_previous, form) => {
    if (attempt.current?.text !== text)
      attempt.current = { text, key: `crm-${crypto.randomUUID()}` };
    form.set("idempotencyKey", attempt.current.key);
    let next: InboxResult;
    try {
      next = await action(form);
    } catch {
      next = {
        kind: "error",
        message:
          "No pudimos confirmar el resultado. Reintentá sin cambiar el texto: no se duplica.",
        retrySameRequest: true,
      };
    }
    if (!next.retrySameRequest) attempt.current = null;
    if (next.clearDraft) setText("");
    return next;
  }, null);

  return (
    <form action={submit} className="space-y-2">
      <label className="grid gap-1 text-sm">
        Respuesta manual
        <textarea
          name="text"
          required
          rows={3}
          maxLength={4096}
          value={text}
          readOnly={pending}
          onChange={(event) => setText(event.target.value)}
          className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
        />
      </label>
      <button
        type="submit"
        disabled={pending}
        className="press inline-flex min-h-11 items-center rounded-md bg-accent px-4 text-sm font-semibold text-background disabled:opacity-60"
      >
        {pending ? "Enviando…" : "Enviar"}
      </button>
      <Feedback result={result} />
    </form>
  );
}

export function ControlForm({
  action,
  label,
  children,
}: {
  action: InboxAction;
  label: string;
  children?: React.ReactNode;
}) {
  const [result, submit, pending] = useActionState<
    InboxResult | null,
    FormData
  >((_previous, form) => action(form), null);
  return (
    <form action={submit} className="space-y-1">
      <div className="flex flex-wrap items-end gap-2">
        {children}
        <button type="submit" disabled={pending} className={button}>
          {pending ? "Guardando…" : label}
        </button>
      </div>
      <Feedback result={result} />
    </form>
  );
}
