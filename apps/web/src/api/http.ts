export interface ApiError {
  code: string;
  message: string;
  details: Record<string, unknown>;
}

export class RequestError extends Error {
  readonly status: number;
  readonly error: ApiError;
  constructor(status: number, error: ApiError) {
    super(error.message);
    this.status = status;
    this.error = error;
  }
}

let token = "";
export const setToken = (value: string) => {
  token = value;
};

/** Used by every generated function. Any response that is not 2xx becomes a RequestError. */
export async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${token}`);
  const response = await fetch(url, { ...init, headers });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new RequestError(
      response.status,
      data?.error ?? { code: "unreachable", message: "The API did not answer. Is it running?", details: {} },
    );
  }
  return data as T;
}
