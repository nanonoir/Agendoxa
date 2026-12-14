"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";
import { FloppyDiskIcon } from "@phosphor-icons/react/dist/ssr/FloppyDisk";
import { CrmAlert, FieldError, fieldProps } from "@/components/crm-alert";
import { useFormValidation } from "@/components/use-form-validation";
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
  const { errors: clientErrors, onSubmit, clear } = useFormValidation();
  const serverErrors =
    !edited && result?.kind === "validation" ? result.errors : undefined;
  const errors = { ...serverErrors, ...clientErrors };

  return (
    <form
      action={save}
      noValidate
      onSubmit={onSubmit}
      aria-busy={pending}
      onInput={clear}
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
            data-required-message="Ingresá el nombre del negocio."
            maxLength={120}
            value={name}
            onChange={(event) => setName(event.target.value)}
            {...fieldProps("business-name", errors.name)}
            className={`${inputStyle} min-h-11`}
          />
          <FieldError forId="business-name">{errors.name}</FieldError>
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
            {...fieldProps(
              "business-branding",
              errors.branding,
              "branding-hint",
            )}
            className={inputStyle}
          />
          <p id="branding-hint" className="text-sm text-muted">
            Dejá este campo vacío para quitar la marca.
          </p>
          <FieldError forId="business-branding">{errors.branding}</FieldError>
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
      </div>
      {!pending && !edited && result?.kind === "saved" && !dirty ? (
        <CrmAlert variant="success">
          <p>Cambios guardados.</p>
        </CrmAlert>
      ) : null}
      {!pending && !edited && result?.kind === "error" ? (
        <CrmAlert>
          <p>{result.message}</p>
        </CrmAlert>
      ) : null}
    </form>
  );
}
