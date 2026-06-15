/**
 * Extracts a user-friendly error message from an Axios/API error or falls back to a default.
 */
export function getApiErrorMessage(err: unknown, fallback: string): string {
  const axiosErr = err as { response?: { data?: { error?: string } }; message?: string } | null;
  return axiosErr?.response?.data?.error || axiosErr?.message || fallback;
}
