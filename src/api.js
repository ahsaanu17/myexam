import { auth } from './firebase';

export async function getAuthHeader(forceRefresh = false) {
  const user = auth.currentUser;
  if (!user) throw new Error('Anda belum masuk. Silakan masuk terlebih dahulu.');
  const token = await user.getIdToken(forceRefresh);
  return { Authorization: `Bearer ${token}` };
}

export async function apiFetch(url, options = {}) {
  const { _retriedAuth, ...fetchOpts } = options;
  const headers = {
    ...(await getAuthHeader(Boolean(_retriedAuth))),
    ...(fetchOpts.headers || {}),
  };
  if (fetchOpts.body && !(fetchOpts.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(url, {
    ...fetchOpts,
    headers,
    body:
      fetchOpts.body && !(fetchOpts.body instanceof FormData) && typeof fetchOpts.body !== 'string'
        ? JSON.stringify(fetchOpts.body)
        : fetchOpts.body,
  });

  if (res.status === 401 && !_retriedAuth && auth.currentUser) {
    return apiFetch(url, { ...fetchOpts, _retriedAuth: true });
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json().catch(() => ({})) : await res.text();

  if (!res.ok) {
    const err = new Error(data?.error || data?.message || `Permintaan gagal (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export async function apiDownload(url, filename) {
  const headers = await getAuthHeader();
  const res = await fetch(url, { headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Gagal mengunduh berkas.');
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 5000);
}
