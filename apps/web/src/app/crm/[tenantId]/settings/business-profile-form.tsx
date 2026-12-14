"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";
import { FloppyDiskIcon } from "@phosphor-icons/react/dist/ssr/FloppyDisk";
import { ConfirmDialog } from "../ConfirmDialog";
import type { BusinessProfile } from "@/lib/api/mock-business-profile";
import { buildProfileUpdate } from "@/lib/api/profile-request";
import { writeProfileFromBrowser, type ProfileOutcome } from "./profile-client";
import type { ProfileSaveResult } from "./save-business-profile";

const inputStyle = "crm-field disabled:opacity-70";

export function BusinessProfileForm({
  profile,
  saveProfileAction,
  expectedUserId = null,
}: {
  profile: BusinessProfile;
  saveProfileAction: (fields: FormData) => Promise<ProfileSaveResult>;
  /** Real mode: the user verified at render time; null selects the mock action. */
  expectedUserId?: string | null;
}) {
  const router = useRouter();
  const [edited, setEdited] = useState(false);
  const [saved, setSaved] = useState(profile);
  const [name, setName] = useState(profile.name);
  const [branding, setBranding] = useState(profile.branding ?? "");
  const nameChanged = name !== saved.name;
  const brandingChanged = branding !== (saved.branding ?? "");
  const dirty = nameChanged || brandingChanged;

  const [result, save, pending] = useActionState<
    ProfileSaveResult | null,
    FormData
  >(async (_, fields) => {
    if (!nameChanged) fields.delete("name");
    if (!brandingChanged) fields.delete("branding");
    let next: ProfileOutcome;
    if (expectedUserId === null) {
      next = await saveProfileAction(fields);
    } else {
      const built = buildProfileUpdate(fields);
      if (!built.ok) {
        next =
          "errors" in built
            ? { kind: "validation", errors: built.errors }
            : { kind: "error", message: "No hay cambios para guardar." };
      } else {
        next = await writeProfileFromBrowser(
          profile.id,
          expectedUserId,
          built.update,
        );
      }
    }
    if (next.kind === "error" && "signedOut" in next && next.signedOut) {
      router.replace("/login?reason=expired");
    }
    if (next.kind === "saved") {
      setSaved(next.profile);
      setName(next.profile.name);
      setBranding(next.profile.branding ?? "");
    }
    setEdited(false);
    return next;
  }, null);
  const errors =
    !edited && result?.kind === "validation" ? result.errors : undefined;

  return (
    <form
      action={save}
      aria-busy={pending}
      onChange={() => setEdited(true)}
      className="min-w-0 space-y-5"
    >
      <fieldset disabled={pending} className="space-y-4">
        <div className="space-y-1">
          <label className="block text-sm font-medium" htmlFor="business-name">
            Nombre del negocio
          </label>
          <input
            id="business-name"
            name="name"
            required
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={errors?.name ? true : undefined}
            aria-describedby={errors?.name ? "business-name-error" : undefined}
            className={`${inputStyle} min-h-11`}
          />
          {errors?.name ? (
            <p id="business-name-error" role="alert" className="text-sm">
              {errors.name}
            </p>
          ) : null}
        </div>
        <div className="space-y-1">
          <label
            className="block text-sm font-medium"
            htmlFor="business-branding"
          >
            Marca
          </label>
          <textarea
            id="business-branding"
            name="branding"
            rows={3}
            maxLength={2000}
            value={branding}
            onChange={(event) => setBranding(event.target.value)}
            aria-invalid={errors?.branding ? true : undefined}
            aria-describedby={
              errors?.branding ? "business-branding-error" : "branding-hint"
            }
            className={inputStyle}
          />
          <p id="branding-hint" className="text-sm text-muted">
            Dejá este campo vacío para quitar la marca.
          </p>
          {errors?.branding ? (
            <p id="business-branding-error" role="alert" className="text-sm">
              {errors.branding}
            </p>
          ) : null}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={pending || !dirty}
          className="crm-button primary"
        >
          <FloppyDiskIcon size={20} aria-hidden />
          {pending ? "Guardando…" : "Guardar cambios"}
        </button>
        {dirty && !pending && (
          <>
            <ConfirmDialog
              trigger="Descartar"
              title="¿Descartar los cambios?"
              description="Se recuperarán el nombre y la marca guardados del negocio."
              confirm="Descartar cambios"
              onConfirm={() => {
                setName(saved.name);
                setBranding(saved.branding ?? "");
                setEdited(true);
                document.getElementById("business-name")?.focus();
              }}
            />
            <p role="status" className="text-sm text-accent">
              Cambios sin guardar
            </p>
          </>
        )}
        {pending ? (
          <p role="status" className="text-sm text-muted">
            Guardando el perfil.
          </p>
        ) : null}
        {!pending && !edited && result?.kind === "saved" && !dirty ? (
          <p role="status" className="text-sm">
            Cambios guardados.
          </p>
        ) : null}
        {!pending && !edited && result?.kind === "error" ? (
          <p role="alert" className="text-sm">
            {result.message}
          </p>
        ) : null}
      </div>
    </form>
  );
}
