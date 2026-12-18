const API_BASE = '/api/mentor';

async function request(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.detail || `Request failed (${res.status})`);
  }
  return data;
}

export const mentorApi = {
  getPayments: (params = {}) => {
    const qs = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') qs.append(k, String(v));
    });
    const qStr = qs.toString();
    return request(`/payments/${qStr ? `?${qStr}` : ''}`);
  },
  createPayment: (payload) =>
    request('/payments/', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getMentorNames: () => request('/names/'),
};
