"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { CrmAlert } from "@/components/crm-alert";
import {
  revokeOtherSessionsBrowser,
  signOutBrowser,
} from "@/lib/api/session-client";
import { formatRetryAfter } from "./format-retry-after";
import { useSessionRecheckOnFocus } from "./use-session-recheck";

type RevokeStatus =
  | { kind: "ok"; message: string }
  | { kind: "error"; message: string }
  | { kind: "uncertain"; message: string };

/**
 * Account session actions: sign out of the current session (`DELETE /session`)
 * and close all other sessions (`POST /session/revoke-others`, CU-17 A8).
 * Works with 0, 1, or N memberships; CSRF token stays in memory only.
 */
export function SessionControls({
  csrfToken,
  compact = false,
}: {
  csrfToken: string;
  compact?: boolean;
}) {
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const [showRevokeForm, setShowRevokeForm] = useState(false);
  const [password, setPassword] = useState("");
  const [revoking, setRevoking] = useState(false);
  const [revokeStatus, setRevokeStatus] = useState<RevokeStatus | null>(null);

  // Another tab signed out or the session expired: leave the private CRM.
  // A temporary failure of the recheck never counts as logout.
  useSessionRecheckOnFocus("authenticated", () => {
    router.replace("/login?reason=expired");
    router.refresh();
  });

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);
    setSignOutError(null);

    const result = await signOutBrowser(csrfToken);
    setSigningOut(false);

    if (result.kind === "signed_out" || result.kind === "already_signed_out") {
      router.replace("/login");
      router.refresh();
      return;
    }

    if (result.kind === "forbidden") {
      setSignOutError(
        "No pudimos validar la solicitud de cierre de sesión. Recargá la página e intentá nuevamente.",
      );
      return;
    }

    setSignOutError(
      "No pudimos cerrar la sesión en este momento. Tu sesión sigue abierta hasta que el servicio confirme el cierre.",
    );
  }

  async function handleRevokeOthers(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (revoking) return;

    setRevoking(true);
    setRevokeStatus(null);

    const result = await revokeOtherSessionsBrowser(password, csrfToken);
    setRevoking(false);
    // Always clear the current password after each submission; never replay.
    setPassword("");

    switch (result.kind) {
      case "revoked":
        setRevokeStatus({
          kind: "ok",
          message:
            "Se cerraron todas tus otras sesiones. Esta sesión continúa activa.",
        });
        return;
      case "validation":
        setRevokeStatus({ kind: "error", message: result.message });
        return;
      case "session_expired":
        router.replace("/login?reason=expired");
        router.refresh();
        return;
      case "reauthentication_failed":
        setRevokeStatus({
          kind: "error",
          message:
            "La contraseña actual no es correcta. Tu sesión actual sigue activa.",
        });
        return;
      case "forbidden":
        setRevokeStatus({
          kind: "error",
          message:
            "No pudimos validar la solicitud. Recargá la página e intentá nuevamente.",
        });
        return;
      case "rate_limited":
        setRevokeStatus({
          kind: "error",
          message: `Demasiados intentos de confirmación. Esperá ${formatRetryAfter(result.retryAfterSeconds)} antes de volver a intentarlo.`,
        });
        return;
      case "uncertain":
        setRevokeStatus({
          kind: "uncertain",
          message:
            "No pudimos confirmar si tus otras sesiones se cerraron. Tu sesión actual sigue activa. Si querés volver a intentarlo, confirmá nuevamente con tu contraseña actual.",
        });
        return;
    }
  }

  return (
    <div className={compact ? "flex flex-col items-end gap-2" : "space-y-3"}>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setShowRevokeForm((open) => !open);
            setRevokeStatus(null);
            setPassword("");
          }}
          aria-expanded={showRevokeForm}
          className="press min-h-11 rounded-md border border-border bg-surface px-3 text-sm font-medium text-foreground hover:border-accent"
        >
          Cerrar otras sesiones
        </button>
        <button
          type="button"
          disabled={signingOut}
          onClick={handleSignOut}
          className="press min-h-11 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:border-accent disabled:opacity-60"
        >
          {signingOut ? "Cerrando…" : "Cerrar sesión"}
        </button>
      </div>

      {signOutError ? (
        <CrmAlert className="max-w-md text-left">
          <p>{signOutError}</p>
        </CrmAlert>
      ) : null}

      {showRevokeForm ? (
        <form
          onSubmit={handleRevokeOthers}
          noValidate
          className="animate-enter w-full max-w-md space-y-3 rounded-lg border border-border bg-surface p-4 text-left"
        >
          <p className="text-sm text-muted">
            Cierra el acceso en todos los demás dispositivos y pestañas con
            otras sesiones. Esta sesión se mantiene abierta.
          </p>
          <div className="space-y-1">
            <label
              htmlFor="revoke-others-password"
              className="block text-sm font-medium text-foreground"
            >
              Contraseña actual
            </label>
            <input
              id="revoke-others-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              disabled={revoking}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="min-h-11 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground outline-focus disabled:opacity-60"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={revoking}
              className="press min-h-11 rounded-md bg-accent px-4 text-sm font-semibold text-background disabled:opacity-60"
            >
              {revoking ? "Confirmando…" : "Confirmar cierre"}
            </button>
            <button
              type="button"
              disabled={revoking}
              onClick={() => {
                setShowRevokeForm(false);
                setPassword("");
                setRevokeStatus(null);
              }}
              className="press min-h-11 rounded-md border border-border px-3 text-sm font-medium text-muted hover:text-foreground"
            >
              Cancelar
            </button>
          </div>
          {revokeStatus ? (
            <CrmAlert
              variant={
                revokeStatus.kind === "ok"
                  ? "success"
                  : revokeStatus.kind === "error"
                    ? "error"
                    : "warning"
              }
            >
              <p>{revokeStatus.message}</p>
            </CrmAlert>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
