import { z } from "zod";
import { uuidSchema } from "./common.js";

// Contratos portables de la sesión CRM (API-DM-06 / API-DM-14). No hay
// endpoint, cookie real ni escritura en esta entrega. El cuerpo de
// `POST /session/revoke-others` reutiliza la contraseña de acceso.

/** Límite de bcrypt. Se mide en bytes UTF-8, sin recortar ni normalizar. */
export const SIGN_IN_PASSWORD_MAX_UTF8_BYTES = 72;

/** Vida absoluta. Usar la sesión no la extiende. */
export const SESSION_ABSOLUTE_LIFETIME_SECONDS = 30 * 24 * 60 * 60;

export const SESSION_COOKIE_PATH = "/";

/**
 * One installation selects one profile. HTTP development omits `Secure`;
 * HTTPS staging and production use the `__Host-` name and `Secure`.
 * Set and clear use this selector. Do not copy either name as a fallback.
 */
export const SESSION_COOKIE_PROFILES = {
  http: { name: "agendoxa_session", secure: false },
  https: { name: "__Host-agendoxa_session", secure: true },
} as const;

export type SessionCookieProfile = keyof typeof SESSION_COOKIE_PROFILES;

const SESSION_COOKIE_NAMES = [
  SESSION_COOKIE_PROFILES.http.name,
  SESSION_COOKIE_PROFILES.https.name,
] as const;

export const selectSessionCookie = (
  profile: SessionCookieProfile,
  maxAgeSeconds: number,
) => {
  const selected = SESSION_COOKIE_PROFILES[profile];
  return {
    name: selected.name,
    secure: selected.secure,
    httpOnly: true as const,
    sameSite: "Lax" as const,
    path: SESSION_COOKIE_PATH,
    maxAgeSeconds,
  };
};

export const SESSION_UNAUTHORIZED_REASONS = {
  invalidCredentials: "invalid_credentials",
  sessionRequired: "session_required",
} as const;

export const SESSION_FORBIDDEN_REASONS = {
  originNotAllowed: "origin_not_allowed",
  csrfTokenInvalid: "csrf_token_invalid",
  reauthenticationFailed: "reauthentication_failed",
} as const;

const utf8ByteLength = (value: string): number => {
  let bytes = 0;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code <= 0xffff) bytes += 3;
    else bytes += 4;
  }
  return bytes;
};

export const signInPasswordSchema = z
  .string()
  .min(1)
  .refine((value) => utf8ByteLength(value) <= SIGN_IN_PASSWORD_MAX_UTF8_BYTES, {
    error: "Must be at most 72 UTF-8 bytes",
  });

/** The one wire grammar for an account email: sign-in and account writes. */
export const accountEmailSchema = z.email().max(254);

/**
 * The one pilot canonical form: ASCII lower case across the whole address. Dots and
 * provider aliases stay. Account writes, lookup, uniqueness and login
 * admission all use it, so it must be applied to a validated address only.
 */
export const canonicalizeEmail = (email: string): string =>
  email.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

export const signInRequestSchema = z.strictObject({
  email: accountEmailSchema,
  password: signInPasswordSchema,
});

/** Solo `{ password }`. La misma regla de 72 bytes, sin recortar ni normalizar. */
export const revokeOtherSessionsRequestSchema = z.strictObject({
  password: signInPasswordSchema,
});

export const membershipSummarySchema = z.strictObject({
  membershipId: uuidSchema,
  tenantId: uuidSchema,
  tenantName: z.string(),
  tenantSlug: z.string(),
  roleName: z.string(),
});

export const sessionViewSchema = z.strictObject({
  user: z.strictObject({
    id: uuidSchema,
    email: z.email(),
    fullName: z.string(),
  }),
  memberships: z.array(membershipSummarySchema),
  csrfToken: z.string().min(1),
});

export const tenantContextViewSchema = z.strictObject({
  tenantId: uuidSchema,
  membershipId: uuidSchema,
  role: z.strictObject({
    id: uuidSchema,
    name: z.string(),
    systemKey: z.enum(["ADMIN", "STAFF"]).nullable(),
  }),
  permissions: z.array(z.string()),
});

const sessionCookieFields = {
  name: z.enum(SESSION_COOKIE_NAMES),
  httpOnly: z.literal(true),
  sameSite: z.literal("Lax"),
  path: z.literal(SESSION_COOKIE_PATH),
  secure: z.boolean(),
};

const matchesSelectedProfile = (cookie: {
  name: (typeof SESSION_COOKIE_NAMES)[number];
  secure: boolean;
}): boolean =>
  Object.values(SESSION_COOKIE_PROFILES).some(
    (profile) =>
      profile.name === cookie.name && profile.secure === cookie.secure,
  );

export const sessionSetCookieSchema = z
  .strictObject({
    ...sessionCookieFields,
    maxAgeSeconds: z.int().min(1).max(SESSION_ABSOLUTE_LIFETIME_SECONDS),
  })
  .refine(matchesSelectedProfile, {
    error: "Secure must match the selected cookie profile",
  });

export const sessionClearCookieSchema = z
  .strictObject({
    ...sessionCookieFields,
    maxAgeSeconds: z.literal(0),
  })
  .refine(matchesSelectedProfile, {
    error: "Secure must match the selected cookie profile",
  });

export type SignInRequest = z.infer<typeof signInRequestSchema>;
export type RevokeOtherSessionsRequest = z.infer<
  typeof revokeOtherSessionsRequestSchema
>;
export type MembershipSummary = z.infer<typeof membershipSummarySchema>;
export type SessionView = z.infer<typeof sessionViewSchema>;
export type TenantContextView = z.infer<typeof tenantContextViewSchema>;
export type SessionSetCookie = z.infer<typeof sessionSetCookieSchema>;
export type SessionClearCookie = z.infer<typeof sessionClearCookieSchema>;
