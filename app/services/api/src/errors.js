// Errors whose code and message are safe to show to a client. Everything else
// becomes a generic 500 (SC-X.7).
export class ApiError extends Error {
  constructor(status, code, message, options) {
    super(message, options);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export const badRequest = () => new ApiError(400, "bad_request", "The request is not valid.");
export const unauthorized = () => new ApiError(401, "unauthorized", "Sign in to continue.");
export const mfaRequired = () => new ApiError(401, "mfa_required", "Confirm it's you with your authenticator app.");
export const notFound = () => new ApiError(404, "not_found", "Not found.");
export const conflict = (code, message) => new ApiError(409, code, message);
export const rateLimited = () => new ApiError(429, "rate_limited", "Too many requests. Try again later.");
export const unavailable = (cause) =>
  new ApiError(503, "unavailable", "The service is temporarily unavailable.", { cause });
