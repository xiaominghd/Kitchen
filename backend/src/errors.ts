export class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

export function httpError(status: number, message: string, code: string): HttpError {
  return new HttpError(status, message, code);
}

export function isHttpError(error: unknown): error is HttpError {
  return error instanceof HttpError;
}

export function errorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return '';
}

export function errorName(error: unknown): string {
  if (error instanceof Error) return error.name;
  return '';
}
