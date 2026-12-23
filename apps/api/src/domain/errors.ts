export type ErrorKind = "invalid" | "not_found" | "conflict" | "rejected";

/**
 * An expected refusal. Routes turn the kind into a status code and agent tools
 * turn it into a structured tool error. Anything else is an unexpected failure.
 */
export class DomainError extends Error {
  readonly kind: ErrorKind;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(kind: ErrorKind, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "DomainError";
    this.kind = kind;
    this.code = code;
    this.details = details;
  }
}

/** Also used for another restaurant's ids, so the two cases look identical. */
export const notFound = (what: string) =>
  new DomainError("not_found", `${what}_not_found`, `No such ${what.replaceAll("_", " ")}.`);
