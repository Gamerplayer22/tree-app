// Talks to the server. Every error comes back as a plain sentence for the screen.
export class ApiError extends Error {
  constructor(message, status, data = null) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

let onSignedOut = () => {};
export const whenSignedOut = (fn) => { onSignedOut = fn; };

async function call(method, path, body) {
  let res;
  const form = body instanceof FormData;
  try {
    res = await fetch(`/api/${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined || form ? { 'x-app': '1' } : { 'content-type': 'application/json', 'x-app': '1' },
      body: body === undefined || form ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('No connection. Check your signal and try again.', 0);
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) {
    if (res.status === 401 && path !== 'login' && path !== 'password' && path !== 'logout') onSignedOut();
    if (data?.mustChange) location.reload(); // the first-password screen shows on the next start
    throw new ApiError(data?.error || `The server had a problem (${res.status}). Try again.`, res.status, data);
  }
  return data;
}

export const api = {
  get: (path) => call('GET', path),
  post: (path, body = {}) => call('POST', path, body),
};
