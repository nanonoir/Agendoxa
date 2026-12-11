import { SESSION_COOKIE_PROFILES } from '@agendoxa/shared';
import type { IdentityConfig } from '../modules/identity/index.js';

/**
 * Runtime settings of the CRM session routes and the private catalog (IAM-03
 * delivery 4). Off unless `IDENTITY_HTTP_ENABLED=true`; when on, the origin and
 * the cookie profile have no default and any invalid value stops startup. The
 * bounds below are fixed and uncalibrated for the target runtime: they keep
 * work bounded, they are not a capacity claim. Client IP is never read, so the
 * supplementary IP limit of the design is not part of this cut.
 */
const BOUNDS = {
  bcrypt: { concurrency: 2, queueSize: 8, waitMs: 5_000 },
  admission: { maxKeys: 1_000, maxInflight: 16, maxWaitMs: 5_000 },
  incidents: { maxPending: 16, timeoutMs: 2_000 },
} as const;

/**
 * Reads the identity composition from the environment. `null` means disabled.
 * Messages name variables, never values.
 */
export function readIdentityRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): IdentityConfig | null {
  const enabled = env.IDENTITY_HTTP_ENABLED;
  if (enabled === undefined || enabled === '' || enabled === 'false') {
    return null;
  }
  if (enabled !== 'true') {
    throw new Error('IDENTITY_HTTP_ENABLED must be true or false');
  }

  const profile = env.IDENTITY_COOKIE_PROFILE;
  if (
    profile === undefined ||
    !Object.hasOwn(SESSION_COOKIE_PROFILES, profile)
  ) {
    throw new Error('IDENTITY_COOKIE_PROFILE must be http or https');
  }
  const cookieProfile = profile as keyof typeof SESSION_COOKIE_PROFILES;

  // Anything but an explicit local environment is treated as production-like.
  const local = env.NODE_ENV === 'development' || env.NODE_ENV === 'test';
  if (cookieProfile === 'http' && !local) {
    throw new Error(
      'IDENTITY_COOKIE_PROFILE=http is only allowed when NODE_ENV is development or test',
    );
  }

  const publicOrigin = env.IDENTITY_PUBLIC_ORIGIN;
  if (
    publicOrigin === undefined ||
    !URL.canParse(publicOrigin) ||
    new URL(publicOrigin).origin !== publicOrigin ||
    new URL(publicOrigin).protocol !== `${cookieProfile}:`
  ) {
    throw new Error(
      'IDENTITY_PUBLIC_ORIGIN must be an exact origin (scheme and host, no path) matching IDENTITY_COOKIE_PROFILE',
    );
  }

  return {
    bcrypt: { ...BOUNDS.bcrypt },
    admission: { ...BOUNDS.admission },
    incidents: { ...BOUNDS.incidents },
    http: { publicOrigin, cookieProfile },
  };
}
