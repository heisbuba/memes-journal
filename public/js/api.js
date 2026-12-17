// Calls the API; throws "offline", "locked" or the server's error
export async function requestApi(path, { method = "GET", body } = {}) {
  const isFile = body instanceof Blob;
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: body ? { "Content-Type": isFile ? body.type : "application/json" } : {},
      body: isFile || !body ? body : JSON.stringify(body)
    });
  } catch {
    throw new Error("offline");
  }
  if (response.status == 401) throw new Error("locked");
  const result = await response.json().catch(() => null);
  if (!response.ok || result == null) throw new Error(result?.error || "HTTP " + response.status);
  return result;
}

// Ends the session on the server
export const lockSession = () => fetch("/api/login", { method: "DELETE" });
