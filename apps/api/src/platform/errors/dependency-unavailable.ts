/**
 * A required dependency did not answer, and the outcome may be unknown. The
 * problem renderer reports `503 external_dependency` without a reason.
 * Raise it only for failures an owner has classified, never for any error.
 */
export class DependencyUnavailableError extends Error {}
