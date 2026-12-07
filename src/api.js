// Cliente HTTP da API local (proxy do Vite em /api)
const BASE = '/api';

async function request(path, options = {}) {
    const res = await fetch(BASE + path, {
        headers: { Accept: 'application/json', ...(options.headers || {}) },
        ...options
    });

    const contentType = res.headers.get('content-type') || '';
    const body = contentType.includes('application/json') ? await res.json() : await res.text();

    if (!res.ok) {
        const message = (body && body.error) || `Erro HTTP ${res.status}`;
        throw new Error(message);
    }
    return body;
}

export const api = {
    health: () => request('/health'),
    getState: () => request('/state'),
    saveState: (payload) => request('/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    }),
    clearHistory: () => request('/history', { method: 'DELETE' }),
    backupUrl: () => `${BASE}/backup`,
    csvUrl: () => `${BASE}/operations.csv`
};
