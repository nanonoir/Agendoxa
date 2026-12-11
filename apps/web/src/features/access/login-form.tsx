"use client";

import type { SessionView } from "@agendoxa/shared";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import {
  signInBrowser,
  signOutBrowser,
  type SignInResult,
} from "@/lib/api/session-client";
import { formatRetryAfter, sessionDestination } from "./format-retry-after";
import { useSessionRecheckOnFocus } from "./use-session-recheck";

const inputClassName =
  "min-h-11 w-full rounded-md border border-border bg-background px-3 py-2 text-foreground outline-focus disabled:opacity-60";

export type LoginInitialNotice = "expired" | "unavailable";

function renderOutcomeMessage(outcome: SignInResult): {
  tone: "error" | "warning";
  text: string;
} | null {
  switch (outcome.kind) {
    case "invalid_credentials":
      return {
        tone: "error",
        text: "El correo electrónico o la contraseña no son válidos.",
      };
    case "origin_not_allowed":
      return {
        tone: "error",
        text: "El acceso fue rechazado por el origen de la solicitud antes de verificar tus credenciales.",
      };
    case "rate_limited":
      return {
        tone: "warning",
        text: `Demasiados intentos de inicio de sesión. Esperá ${formatRetryAfter(outcome.retryAfterSeconds)} antes de volver a intentarlo.`,
      };
    case "unavailable":
      return {
        tone: "warning",
        text: "El servicio de sesión no está disponible en este momento. Esto no invalida tus credenciales ni cierra una sesión existente. Intentá nuevamente en unos instantes.",
      };
    case "uncertain_no_session":
      return {
        tone: "warning",
        text: "No pudimos confirmar el intento anterior y no hay una sesión activa. Podés intentar iniciar sesión nuevamente.",
      };
    case "validation":
      return outcome.message ? { tone: "error", text: outcome.message } : null;
    default:
      return null;
  }
}

export function LoginForm({
  initialNotice,
}: {
  initialNotice?: LoginInitialNotice;
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<SignInResult | null>(null);
  const [uncertainSession, setUncertainSession] = useState<SessionView | null>(
    null,
  );
  const [signOutMessage, setSignOutMessage] = useState<string | null>(null);

  // A session opened in another tab: re-render on the server, which redirects
  // exactly as on first load. Never presented as the result of this attempt.
  useSessionRecheckOnFocus(
    "unauthenticated",
    () => router.refresh(),
    !pending && !uncertainSession,
  );

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    setPending(true);
    setSignOutMessage(null);
    setUncertainSession(null);

    // Do not trim or normalize the password: API-DM-06 checks exact UTF-8 bytes.
    const result = await signInBrowser(email.trim(), password);
    setPending(false);

    if (result.kind === "authenticated") {
      setPassword("");
      router.replace(sessionDestination(result.session));
      router.refresh();
      return;
    }

    if (result.kind === "uncertain_active_session") {
      setPassword("");
      setUncertainSession(result.session);
      setOutcome(result);
      return;
    }

    setOutcome(result);
  }

  async function handleSignOutUncertainSession() {
    if (!uncertainSession || pending) return;
    setPending(true);
    const result = await signOutBrowser(uncertainSession.csrfToken);
    setPending(false);

    if (result.kind === "signed_out" || result.kind === "already_signed_out") {
      setUncertainSession(null);
      setOutcome(null);
      setSignOutMessage(
        "Sesión cerrada. Podés iniciar sesión con otra cuenta.",
      );
      router.refresh();
      return;
    }

    setSignOutMessage(
      "No pudimos cerrar la sesión actual en este momento. Reintentá más tarde.",
    );
  }

  const fieldErrors =
    outcome?.kind === "validation" ? outcome.fieldErrors : undefined;
  const feedback = outcome ? renderOutcomeMessage(outcome) : null;

  return (
    <div className="animate-enter space-y-5 rounded-xl border border-border bg-surface p-5 sm:p-6">
      {initialNotice === "expired" && !outcome ? (
        <div
          role="status"
          className="rounded-lg border border-border bg-background px-4 py-3 text-sm text-foreground"
        >
          Tu sesión venció o fue cerrada. Iniciá sesión nuevamente para entrar
          al CRM.
        </div>
      ) : null}

      {initialNotice === "unavailable" && !outcome ? (
        <div
          role="alert"
          className="rounded-lg border border-border bg-background px-4 py-3 text-sm text-foreground"
        >
          No pudimos verificar si ya tenés una sesión activa porque el servicio
          no está disponible temporalmente.
        </div>
      ) : null}

      {uncertainSession ? (
        <section
          aria-live="polite"
          className="space-y-3 rounded-lg border border-accent bg-background p-4 text-sm"
        >
          <p className="font-semibold text-foreground">
            Hay una sesión activa para {uncertainSession.user.fullName} (
            <span className="font-mono">{uncertainSession.user.email}</span>).
          </p>
          <p className="text-muted">
            No pudimos confirmar si el último intento de acceso completó; esta
            es la identidad activa consultada al servidor.
          </p>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                router.replace(sessionDestination(uncertainSession));
                router.refresh();
              }}
              className="press min-h-11 rounded-md bg-accent px-4 text-sm font-semibold text-background disabled:opacity-60"
            >
              Continuar con esta sesión
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={handleSignOutUncertainSession}
              className="press min-h-11 rounded-md border border-border bg-surface px-4 text-sm font-medium text-foreground disabled:opacity-60"
            >
              Cerrar sesión
            </button>
          </div>
          {signOutMessage ? (
            <p role="status" className="text-muted">
              {signOutMessage}
            </p>
          ) : null}
        </section>
      ) : null}

      {signOutMessage && !uncertainSession ? (
        <p role="status" className="text-sm text-muted">
          {signOutMessage}
        </p>
      ) : null}

      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <fieldset disabled={pending} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="login-email"
              className="block text-sm font-medium text-foreground"
            >
              Correo electrónico
            </label>
            <input
              id="login-email"
              name="email"
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-invalid={fieldErrors?.email ? true : undefined}
              aria-describedby={
                fieldErrors?.email ? "login-email-error" : undefined
              }
              className={inputClassName}
            />
            {fieldErrors?.email ? (
              <p
                id="login-email-error"
                role="alert"
                className="text-sm text-status-no-show"
              >
                {fieldErrors.email}
              </p>
            ) : null}
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="login-password"
              className="block text-sm font-medium text-foreground"
            >
              Contraseña
            </label>
            <input
              id="login-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-invalid={fieldErrors?.password ? true : undefined}
              aria-describedby={
                fieldErrors?.password ? "login-password-error" : undefined
              }
              className={inputClassName}
            />
            {fieldErrors?.password ? (
              <p
                id="login-password-error"
                role="alert"
                className="text-sm text-status-no-show"
              >
                {fieldErrors.password}
              </p>
            ) : null}
          </div>
        </fieldset>

        {feedback ? (
          <p
            role="alert"
            className={`rounded-lg border border-border bg-background px-3 py-2.5 text-sm ${
              feedback.tone === "error"
                ? "text-status-no-show"
                : "text-foreground"
            }`}
          >
            {feedback.text}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={pending}
          className="press min-h-11 w-full rounded-md bg-accent px-4 text-sm font-semibold text-background disabled:opacity-60"
        >
          {pending ? "Ingresando…" : "Iniciar sesión"}
        </button>
      </form>
    </div>
  );
}
