// Pinned WAHA/GOWS runtime identity and immutable container digests (MSG-03 #112, D1-A).
// Recorded per ADR-0002: single pinned version and GOWS engine with zero
// automatic provider or engine fallback.

export const WAHA_PROVIDER_ID = 'waha-gows' as const;
export const WAHA_PINNED_VERSION = '2026.11.1' as const;
export const WAHA_PINNED_ENGINE = 'GOWS' as const;

export interface WahaImagePin {
  readonly repository: 'devlikeapro/waha';
  readonly architecture: 'linux/amd64' | 'linux/arm64';
  readonly tag: string;
  readonly indexDigest: `sha256:${string}`;
  readonly manifestDigest: `sha256:${string}`;
  readonly immutableImageRef: string;
}

export const WAHA_IMAGE_PINS = Object.freeze({
  amd64: Object.freeze({
    repository: 'devlikeapro/waha',
    architecture: 'linux/amd64',
    tag: 'gows-2026.11.1',
    indexDigest:
      'sha256:21fe3a3be3f500764ab7705609ad045e147845726423e896a90f7ba4ca179b76',
    manifestDigest:
      'sha256:c1a5ec9829927917cac14cd368d1bd15aa935b33e78db251494b20dba3302c21',
    immutableImageRef:
      'devlikeapro/waha@sha256:21fe3a3be3f500764ab7705609ad045e147845726423e896a90f7ba4ca179b76',
  } satisfies WahaImagePin),
  arm64: Object.freeze({
    repository: 'devlikeapro/waha',
    architecture: 'linux/arm64',
    tag: 'gows-arm-2026.11.1',
    indexDigest:
      'sha256:748ea1b7d5d58fda52f1041a6e69c9d84fd8d491fdef055086b25b683e4df720',
    manifestDigest:
      'sha256:b29474ab937c09ac07089724336a85f58a14c2bb6177fc2c9031fab2c69ec347',
    immutableImageRef:
      'devlikeapro/waha@sha256:748ea1b7d5d58fda52f1041a6e69c9d84fd8d491fdef055086b25b683e4df720',
  } satisfies WahaImagePin),
});

/** Local development and qualification baseline runs on linux/amd64 (D1-A). */
export const WAHA_LOCAL_IMAGE_PIN: WahaImagePin = WAHA_IMAGE_PINS.amd64;
