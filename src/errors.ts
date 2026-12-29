/** Our side failed, so nothing was learned about the backup. Always leads to COULD NOT VERIFY. */
export class InfraError extends Error {
  override name = "InfraError";
}

/** Neither the primary nor the fallback model gave a usable answer. */
export class ModelUnavailableError extends Error {
  override name = "ModelUnavailableError";
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
