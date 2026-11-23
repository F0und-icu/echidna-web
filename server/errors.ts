export class Conflict extends Error { readonly statusCode = 409; }
export class BadRequest extends Error { readonly statusCode = 400; }

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
