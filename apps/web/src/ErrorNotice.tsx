import { RequestError } from "./api/http.ts";

export function ErrorNotice({ error }: { error: unknown }) {
  return (
    <div className="notice error" role="alert">
      {error instanceof RequestError ? error.error.message : "The API could not be reached. Is it running?"}
    </div>
  );
}

export const isConflict = (error: unknown): error is RequestError =>
  error instanceof RequestError && error.error.code === "version_conflict";
