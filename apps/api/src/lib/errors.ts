export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly body?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const notFound = (what = "Resource") => new HttpError(404, "not_found", `${what} not found`);
export const unauthorized = () => new HttpError(401, "unauthorized", "Sign in required");
export const forbidden = (msg = "Forbidden") => new HttpError(403, "forbidden", msg);
export const badRequest = (msg: string, details?: unknown) =>
  new HttpError(400, "bad_request", msg, details === undefined ? undefined : { details });
export const conflict = (current: unknown) =>
  new HttpError(409, "version_conflict", "This record was changed elsewhere. Review the latest version.", {
    current,
  });
