const API_BASE = ''; // Uses Vite proxy in development or direct host in production

export const authStorage = {
  getToken() {
    return localStorage.getItem('school_auth_token') || '';
  },
  setToken(token, ttlSeconds = 0) {
    if (token) {
      localStorage.setItem('school_auth_token', token);
      if (ttlSeconds > 0) {
        localStorage.setItem('school_auth_expires_at', String(Date.now() + ttlSeconds * 1000));
      }
    } else {
      localStorage.removeItem('school_auth_token');
      localStorage.removeItem('school_auth_expires_at');
    }
  },
  isSessionExpired() {
    const exp = Number(localStorage.getItem('school_auth_expires_at') || '0');
    return exp > 0 && Date.now() >= exp;
  },
  getUser() {
    try {
      const u = localStorage.getItem('school_auth_user');
      return u ? JSON.parse(u) : null;
    } catch {
      return null;
    }
  },
  setUser(user) {
    if (user) localStorage.setItem('school_auth_user', JSON.stringify(user));
    else localStorage.removeItem('school_auth_user');
  },
  clear() {
    localStorage.removeItem('school_auth_token');
    localStorage.removeItem('school_auth_user');
    localStorage.removeItem('school_auth_expires_at');
  },
};

function getAuthHeaders(headers = {}) {
  const token = authStorage.getToken();
  if (token) {
    return {
      ...headers,
      Authorization: `Bearer ${token}`,
    };
  }
  return headers;
}

async function handleResponse(response) {
  if (response.status === 401) {
    // If token invalid, allow app to handle login state
  }
  if (!response.ok) {
    let errorDetail = `HTTP Error ${response.status}: ${response.statusText}`;
    try {
      const errorJson = await response.json();
      if (errorJson.detail) {
        errorDetail = typeof errorJson.detail === 'string' ? errorJson.detail : JSON.stringify(errorJson.detail);
      }
    } catch {
      // ignore json parse error
    }
    const err = new Error(errorDetail);
    err.status = response.status;
    throw err;
  }
  if (response.status === 204) {
    return {};
  }
  return response.json();
}

let _classesCache = null;
let _feeClassesCache = null;
let _templatesCache = null;

export const api = {
  // Authentication
  async login(email, password) {
    const res = await fetch(`${API_BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = await handleResponse(res);
    if (data.token) {
      authStorage.setToken(data.token, data.session_ttl_seconds || 0);
      authStorage.setUser(data.user);
    }
    return data;
  },

  async verify2FA(challengeToken, otpCode) {
    const res = await fetch(`${API_BASE}/api/auth/verify-2fa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge_token: challengeToken, otp_code: otpCode }),
    });
    const data = await handleResponse(res);
    if (data.token) {
      authStorage.setToken(data.token, data.session_ttl_seconds || 0);
      authStorage.setUser(data.user);
    }
    return data;
  },

  async resend2FA(challengeToken) {
    const res = await fetch(`${API_BASE}/api/auth/resend-2fa`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ challenge_token: challengeToken }),
    });
    return handleResponse(res);
  },

  async getMe() {
    const res = await fetch(`${API_BASE}/api/auth/me`, {
      headers: getAuthHeaders(),
    });
    return handleResponse(res);
  },

  async logout() {
    try {
      await fetch(`${API_BASE}/api/auth/logout`, {
        method: 'POST',
        headers: getAuthHeaders(),
      });
    } catch (_) {}
    authStorage.clear();
  },

  // Health
  async getHealth() {
    const res = await fetch(`${API_BASE}/health`, {
      headers: getAuthHeaders(),
    });
    return handleResponse(res);
  },

  // Dashboard Stats
  async getDashboardStats() {
    const res = await fetch(`${API_BASE}/api/dashboard/stats`);
    return handleResponse(res);
  },

  // Classes
  async getClasses(forceRefresh = false) {
    if (!forceRefresh && _classesCache) {
      return _classesCache;
    }
    const res = await fetch(`${API_BASE}/api/classes`);
    const data = await handleResponse(res);
    _classesCache = data;
    return data;
  },

  clearClassCache() {
    _classesCache = null;
  },

  async getClass(id) {
    const res = await fetch(`${API_BASE}/api/classes/${id}`);
    return handleResponse(res);
  },

  async createClass(data) {
    _classesCache = null;
    const res = await fetch(`${API_BASE}/api/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async updateClass(id, data) {
    _classesCache = null;
    const res = await fetch(`${API_BASE}/api/classes/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async deleteClass(id) {
    _classesCache = null;
    const res = await fetch(`${API_BASE}/api/classes/${id}`, {
      method: 'DELETE',
    });
    return handleResponse(res);
  },

  // Students
  async getStudents(params) {
    const url = new URL(`${window.location.origin}/api/students`);
    if (params?.class_ids !== undefined && params?.class_ids !== null) {
      const cStr = Array.isArray(params.class_ids) ? params.class_ids.join(',') : params.class_ids.toString();
      url.searchParams.append('class_ids', cStr);
    } else if (params?.class_id !== undefined && params?.class_id !== null) {
      url.searchParams.append('class_id', params.class_id.toString());
    }
    if (params?.search) {
      url.searchParams.append('search', params.search);
    }
    if (params?.opt_in !== undefined && params?.opt_in !== null) {
      url.searchParams.append('opt_in', params.opt_in.toString());
    }
    if (params?.fees_filter) {
      url.searchParams.append('fees_filter', params.fees_filter);
    }
    if (params?.page) {
      url.searchParams.append('page', params.page.toString());
    }
    if (params?.page_size) {
      url.searchParams.append('page_size', params.page_size.toString());
    }

    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async getStudent(id) {
    const res = await fetch(`${API_BASE}/api/students/${id}`);
    return handleResponse(res);
  },

  async createStudent(data) {
    const res = await fetch(`${API_BASE}/api/students`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async updateStudent(id, data) {
    const res = await fetch(`${API_BASE}/api/students/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async deleteStudent(id) {
    const res = await fetch(`${API_BASE}/api/students/${id}`, {
      method: 'DELETE',
    });
    return handleResponse(res);
  },

  async importStudents(formData) {
    const res = await fetch(`${API_BASE}/api/students/import-csv`, {
      method: 'POST',
      body: formData,
    });
    return handleResponse(res);
  },

  // Templates
  async getTemplates(forceRefresh = false) {
    if (!forceRefresh && _templatesCache) {
      return _templatesCache;
    }
    const res = await fetch(`${API_BASE}/api/templates`);
    const data = await handleResponse(res);
    _templatesCache = data;
    return data;
  },

  clearTemplatesCache() {
    _templatesCache = null;
  },

  async getTemplate(id) {
    const res = await fetch(`${API_BASE}/api/templates/${id}`);
    return handleResponse(res);
  },

  async syncTemplates() {
    _templatesCache = null;
    const res = await fetch(`${API_BASE}/api/templates/sync`, {
      method: 'POST',
    });
    return handleResponse(res);
  },

  async createTemplate(data) {
    _templatesCache = null;
    const res = await fetch(`${API_BASE}/api/templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async updateTemplate(id, data) {
    _templatesCache = null;
    const res = await fetch(`${API_BASE}/api/templates/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async deleteTemplate(id) {
    _templatesCache = null;
    const res = await fetch(`${API_BASE}/api/templates/${id}`, {
      method: 'DELETE',
    });
    return handleResponse(res);
  },

  // Media Upload
  async uploadMedia(file) {
    const formData = new FormData();
    formData.append('file', file);
    const res = await fetch(`${API_BASE}/api/media/upload`, {
      method: 'POST',
      body: formData,
    });
    return handleResponse(res);
  },

  // Campaigns
  async getCampaigns(params) {
    const url = new URL(`${window.location.origin}/api/campaigns`);
    if (params?.search) url.searchParams.append('search', params.search);
    if (params?.page) url.searchParams.append('page', params.page.toString());
    if (params?.page_size) url.searchParams.append('page_size', params.page_size.toString());
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async getCampaign(id) {
    const res = await fetch(`${API_BASE}/api/campaigns/${id}`);
    return handleResponse(res);
  },

  async createCampaign(data) {
    const res = await fetch(`${API_BASE}/api/campaigns`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async deleteCampaign(id) {
    const res = await fetch(`${API_BASE}/api/campaigns/${id}`, {
      method: 'DELETE',
    });
    return handleResponse(res);
  },

  async bulkDeleteCampaigns(data) {
    const res = await fetch(`${API_BASE}/api/campaigns/bulk-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  // Message Logs
  async getMessageLogs(params) {
    const url = new URL(`${window.location.origin}/api/message-logs`);
    if (params?.campaign_id) url.searchParams.append('campaign_id', params.campaign_id.toString());
    if (params?.student_id) url.searchParams.append('student_id', params.student_id.toString());
    if (params?.status && params.status !== 'ALL') url.searchParams.append('status', params.status);
    if (params?.search) url.searchParams.append('search', params.search);
    if (params?.date) url.searchParams.append('date', params.date);
    if (params?.from_date) url.searchParams.append('from_date', params.from_date);
    if (params?.to_date) url.searchParams.append('to_date', params.to_date);
    if (params?.before_date) url.searchParams.append('before_date', params.before_date);
    if (params?.response_date) url.searchParams.append('response_date', params.response_date);
    if (params?.unread_only) url.searchParams.append('unread_only', 'true');
    if (params?.page) url.searchParams.append('page', params.page.toString());
    if (params?.page_size) url.searchParams.append('page_size', params.page_size.toString());
    if (params?.limit) url.searchParams.append('limit', params.limit.toString());
    url.searchParams.append('_t', Date.now().toString());

    const res = await fetch(url.pathname + url.search, { cache: 'no-store' });
    return handleResponse(res);
  },

  async exportMessageLogs(params = {}) {
    const url = new URL(`${window.location.origin}/api/message-logs/export`);
    if (params.campaign_id && params.campaign_id !== 'ALL') url.searchParams.append('campaign_id', params.campaign_id.toString());
    if (params.status && params.status !== 'ALL') url.searchParams.append('status', params.status);
    if (params.date) url.searchParams.append('date', params.date);
    if (params.from_date) url.searchParams.append('from_date', params.from_date);
    if (params.to_date) url.searchParams.append('to_date', params.to_date);
    if (params.search) url.searchParams.append('search', params.search);
    if (params.ids && params.ids.length > 0) url.searchParams.append('ids', params.ids.join(','));

    const res = await fetch(url.pathname + url.search, {
      headers: getAuthHeaders(),
    });
    if (!res.ok) {
      throw new Error(`Export failed (${res.status}): ${res.statusText}`);
    }
    const blob = await res.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = downloadUrl;
    const contentDisposition = res.headers.get('Content-Disposition') || '';
    let filename = 'Message_Delivery_Logs.xlsx';
    const match = contentDisposition.match(/filename="?([^";]+)"?/);
    if (match && match[1]) filename = match[1];
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(downloadUrl);
  },

  async deleteMessageLog(id) {
    const res = await fetch(`${API_BASE}/api/message-logs/${id}`, {
      method: 'DELETE',
    });
    return handleResponse(res);
  },

  async bulkDeleteMessageLogs(data) {
    const res = await fetch(`${API_BASE}/api/message-logs/bulk-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  // Test Direct WhatsApp Message
  async sendTestMessage(data) {
    const res = await fetch(`${API_BASE}/api/messages/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  // WhatsApp Conversations
  async getConversations(params = {}) {
    const url = new URL(`${window.location.origin}/api/conversations`);
    if (params.search) url.searchParams.append('search', params.search);
    if (params.unread_only) url.searchParams.append('unread_only', 'true');
    if (params.replies_only) url.searchParams.append('replies_only', 'true');
    if (params.class_id) url.searchParams.append('class_id', params.class_id.toString());
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async getConversation(phoneOrStudentId, params = {}) {
    const url = new URL(`${window.location.origin}/api/conversations/${encodeURIComponent(phoneOrStudentId)}`);
    if (params.mark_read !== undefined) {
      url.searchParams.append('mark_read', params.mark_read ? 'true' : 'false');
    }
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async markConversationRead(phoneOrStudentId) {
    try {
      const res = await fetch(`${API_BASE}/api/conversations/${encodeURIComponent(phoneOrStudentId)}/read`, {
        method: 'POST',
      });
      return handleResponse(res);
    } catch (e) {
      console.warn('markConversationRead failed:', e);
      return null;
    }
  },

  async sendConversationMessage(data) {
    const res = await fetch(`${API_BASE}/api/conversations/send-message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  // Complaints & Feedback
  async getComplaintsFeedback(params = {}) {
    const url = new URL(`${API_BASE}/api/complaints-feedback`, window.location.origin);
    Object.keys(params).forEach(key => {
      if (params[key] !== undefined && params[key] !== null && params[key] !== '') {
        url.searchParams.append(key, params[key]);
      }
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async getComplaintsFeedbackStats() {
    const res = await fetch(`${API_BASE}/api/complaints-feedback/stats`);
    return handleResponse(res);
  },

  async updateComplaintFeedback(id, data) {
    const res = await fetch(`${API_BASE}/api/complaints-feedback/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async deleteComplaintFeedback(id) {
    const res = await fetch(`${API_BASE}/api/complaints-feedback/${id}`, {
      method: 'DELETE',
    });
    return handleResponse(res);
  },

  async getBotProfiles(params = {}) {
    const url = new URL(`${API_BASE}/api/bot/profiles`, window.location.origin);
    Object.keys(params).forEach(key => {
      if (params[key] !== undefined && params[key] !== null && params[key] !== '') {
        url.searchParams.append(key, params[key]);
      }
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  // ─── NEW FEE APP: Management Section ──────────────────────────────────────
  async getFeeSlabs(params = {}) {
    const url = new URL(`${API_BASE}/api/fees/management/slabs`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async createFeeSlab(data) {
    const res = await fetch(`${API_BASE}/api/fees/management/slabs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async updateFeeSlab(id, data) {
    const res = await fetch(`${API_BASE}/api/fees/management/slabs/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async deleteFeeSlab(id) {
    const res = await fetch(`${API_BASE}/api/fees/management/slabs/${id}`, {
      method: 'DELETE',
    });
    return handleResponse(res);
  },

  async postQuarterlyFees(data) {
    const res = await fetch(`${API_BASE}/api/fees/management/post-quarterly-fees/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async getJournalEntries(params = {}) {
    const url = new URL(`${API_BASE}/api/fees/management/journal-entries`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async getFeeAccounts(params = {}) {
    const url = new URL(`${API_BASE}/api/fees/management/accounts`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async getFeeAccountDetails(id, params = {}) {
    const url = new URL(`${API_BASE}/api/fees/management/accounts/${id}`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async getJournalEntries(params = {}) {
    const url = new URL(`${API_BASE}/api/fees/management/journal-entries`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async getJournalEntryDetails(id) {
    const res = await fetch(`${API_BASE}/api/fees/management/journal-entries/${id}`);
    return handleResponse(res);
  },

  async getFeeStudents(params = {}) {
    const url = new URL(`${API_BASE}/api/fees/management/students`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async createFeeStudent(data) {
    _feeClassesCache = null;
    const res = await fetch(`${API_BASE}/api/fees/management/students`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async importFeeStudents(fileOrFormData) {
    _feeClassesCache = null;
    let body;
    let headers = {};
    if (fileOrFormData instanceof FormData) {
      body = fileOrFormData;
    } else if (fileOrFormData instanceof File) {
      body = new FormData();
      body.append('file', fileOrFormData);
    } else {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(fileOrFormData);
    }
    const res = await fetch(`${API_BASE}/api/fees/management/students/import`, {
      method: 'POST',
      headers,
      body,
    });
    return handleResponse(res);
  },

  async updateFeeStudent(studentId, data) {
    _feeClassesCache = null;
    const res = await fetch(`${API_BASE}/api/fees/management/students/${studentId}/`, {
      method: 'PATCH',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async deleteFeeStudent(studentId) {
    _feeClassesCache = null;
    const res = await fetch(`${API_BASE}/api/fees/management/students/${studentId}`, {
      method: 'DELETE',
    });
    return handleResponse(res);
  },

  async bulkDeleteFeeStudents(studentIds) {
    _feeClassesCache = null;
    const res = await fetch(`${API_BASE}/api/fees/management/students/bulk-delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ student_ids: studentIds }),
    });
    return handleResponse(res);
  },

  async getFeeClasses(forceRefresh = false) {
    if (!forceRefresh && _feeClassesCache) {
      return _feeClassesCache;
    }
    const res = await fetch(`${API_BASE}/api/fees/management/classes`);
    const data = await handleResponse(res);
    _feeClassesCache = data;
    return data;
  },

  clearFeeClassesCache() {
    _feeClassesCache = null;
  },

  async createFeeClass(data) {
    _feeClassesCache = null;
    const res = await fetch(`${API_BASE}/api/fees/management/classes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async syncFeeClasses() {
    _feeClassesCache = null;
    const res = await fetch(`${API_BASE}/api/fees/management/classes/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    return handleResponse(res);
  },

  async deleteFeeClass(classId) {
    _feeClassesCache = null;
    const res = await fetch(`${API_BASE}/api/fees/management/classes/${classId}`, {
      method: 'DELETE',
    });
    return handleResponse(res);
  },

  async deleteJournalEntry(entryId) {
    const res = await fetch(`${API_BASE}/api/fees/management/journal-entries/${entryId}`, {
      method: 'DELETE',
    });
    return handleResponse(res);
  },

  async clearFeesSectionData(data) {
    _feeClassesCache = null;
    const res = await fetch(`${API_BASE}/api/fees/management/clear-section`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  // ─── NEW FEE APP: Operator Section ────────────────────────────────────────
  async getOperatorStudentFeeSummary(studentId, params = {}) {
    const url = new URL(`${API_BASE}/api/fees/operator/student-summary/${studentId}`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async sendCashPaymentOTP(data) {
    const res = await fetch(`${API_BASE}/api/fees/operator/send-otp/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async verifyPaymentOTP(data) {
    const res = await fetch(`${API_BASE}/api/fees/operator/verify-otp/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async getFeeReceiptCounter() {
    const res = await fetch(`${API_BASE}/api/fees/operator/receipt-counter/`);
    return handleResponse(res);
  },

  async checkFeeReceiptNumber(receiptNumber) {
    const q = encodeURIComponent(receiptNumber || '');
    const res = await fetch(`${API_BASE}/api/fees/operator/receipt-counter/check/?receipt_number=${q}`);
    return handleResponse(res);
  },

  async recordOfflinePayment(data) {
    const res = await fetch(`${API_BASE}/api/fees/operator/record-offline-payment/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async getFeeDefaulters(params = {}) {
    const url = new URL(`${API_BASE}/api/fees/operator/defaulters/`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async exportFeeDefaultersExcel(params = {}) {
    const url = new URL(`${API_BASE}/api/fees/operator/defaulters/export-excel/`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search, { headers: getAuthHeaders() });
    if (!res.ok) throw new Error(`Export failed (${res.status}): ${res.statusText}`);
    const blob = await res.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = downloadUrl;
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^";]+)"?/);
    a.download = (match && match[1]) ? match[1] : 'quarter_due_list.xlsx';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(downloadUrl);
  },

  async exportActivityParticipantsExcel(activityId, params = {}) {
    const url = new URL(`${API_BASE}/api/fees/management/activities/${activityId}/export-excel/`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search, { headers: getAuthHeaders() });
    if (!res.ok) throw new Error(`Export failed (${res.status}): ${res.statusText}`);
    const blob = await res.blob();
    const downloadUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = downloadUrl;
    const cd = res.headers.get('Content-Disposition') || '';
    const match = cd.match(/filename="?([^";]+)"?/);
    a.download = (match && match[1]) ? match[1] : 'activity_students.xlsx';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(downloadUrl);
  },

  async getStudentPassbook(studentId, params = {}) {
    const url = new URL(`${API_BASE}/api/fees/operator/student-passbook/${studentId}/`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  // ─── PHASE 2: Extracurricular Activities, 10% Discount, Cash Drawer ───────
  async getAnnualAdvanceDiscount(studentId, params = {}) {
    const url = new URL(`${API_BASE}/api/fees/operator/annual-discount/${studentId}`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async getActivityFees(academicYear = '2026-2027') {
    const res = await fetch(`${API_BASE}/api/fees/management/activities?academic_year=${encodeURIComponent(academicYear)}`);
    return handleResponse(res);
  },

  async createActivityFee(data) {
    const res = await fetch(`${API_BASE}/api/fees/management/activities`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async updateActivityFee(id, data) {
    const res = await fetch(`${API_BASE}/api/fees/management/activities/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async deleteActivityFee(id) {
    const res = await fetch(`${API_BASE}/api/fees/management/activities/${id}`, {
      method: 'DELETE',
    });
    return handleResponse(res);
  },

  async postActivityFee(id, data = {}) {
    const res = await fetch(`${API_BASE}/api/fees/management/activities/${id}/post`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async getCashDrawerSummary(params = {}) {
    const url = new URL(`${API_BASE}/api/fees/cash-drawer/summary`, window.location.origin);
    Object.keys(params).forEach(k => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') url.searchParams.append(k, params[k]);
    });
    const res = await fetch(url.pathname + url.search);
    return handleResponse(res);
  },

  async getBankDepositSlipConfig() {
    const res = await fetch(`${API_BASE}/api/fees/cash-drawer/bank-deposit-config`, {
      headers: getAuthHeaders(),
    });
    return handleResponse(res);
  },

  async getCashHandovers({ date, academic_year }) {
    const params = new URLSearchParams();
    if (date) params.set('date', date);
    if (academic_year) params.set('academic_year', academic_year);
    const res = await fetch(`${API_BASE}/api/fees/cash-drawer/handovers?${params.toString()}`, {
      headers: getAuthHeaders(),
    });
    return handleResponse(res);
  },

  async saveCashHandover({ closing_date, academic_year, destination, denominations }) {
    const res = await fetch(`${API_BASE}/api/fees/cash-drawer/handovers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ closing_date, academic_year, destination, denominations }),
    });
    return handleResponse(res);
  },

  async deleteCashHandover({ date, academic_year, destination }) {
    const params = new URLSearchParams();
    if (date) params.set('date', date);
    if (academic_year) params.set('academic_year', academic_year);
    if (destination) params.set('destination', destination);
    const res = await fetch(`${API_BASE}/api/fees/cash-drawer/handovers?${params.toString()}`, {
      method: 'DELETE',
      headers: getAuthHeaders(),
    });
    return handleResponse(res);
  },

  // ── Database Backup (Superadmin Authorized, In-Memory Token Only) ──
  async verifyBackupSuperadmin(email, password) {
    const res = await fetch(`${API_BASE}/api/backup/auth/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) {
      let msg = 'Invalid Superadmin credentials.';
      try {
        const errJson = await res.json();
        msg = errJson.error || errJson.detail || msg;
      } catch {
        // ignore parse errors
      }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return res.json();
  },

  async lockBackupAccess(backupToken) {
    const headers = getAuthHeaders();
    if (backupToken) {
      headers['X-Backup-Authorization'] = `Bearer ${backupToken}`;
    }
    const res = await fetch(`${API_BASE}/api/backup/auth/lock`, {
      method: 'POST',
      headers,
    });
    return handleResponse(res);
  },

  async getBackupStatus(backupToken) {
    const res = await fetch(`${API_BASE}/api/backup/status`, {
      headers: {
        ...getAuthHeaders(),
        'X-Backup-Authorization': `Bearer ${backupToken || ''}`,
      },
    });
    if (res.status === 401) {
      const err = new Error('Superadmin verification required or expired.');
      err.status = 401;
      throw err;
    }
    return handleResponse(res);
  },

  async createDatabaseBackup(backupToken) {
    const res = await fetch(`${API_BASE}/api/backup/create`, {
      method: 'POST',
      headers: {
        ...getAuthHeaders(),
        'X-Backup-Authorization': `Bearer ${backupToken || ''}`,
      },
    });
    if (res.status === 401) {
      const err = new Error('Superadmin verification required or expired.');
      err.status = 401;
      throw err;
    }
    return handleResponse(res);
  },

  async submitCashDrawerClosing(data) {
    const res = await fetch(`${API_BASE}/api/fees/cash-drawer/close`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async signCashDrawerClosing(id, data) {
    const res = await fetch(`${API_BASE}/api/fees/cash-drawer/${id}/sign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return handleResponse(res);
  },

  async getCashDrawerHistory(academicYear = '2026-2027') {
    const res = await fetch(`${API_BASE}/api/fees/cash-drawer/history?academic_year=${encodeURIComponent(academicYear)}`);
    return handleResponse(res);
  },

  async deleteCashDrawerClosing(closingId) {
    const res = await fetch(`${API_BASE}/api/fees/cash-drawer/${closingId}`, {
      method: 'DELETE',
    });
    return handleResponse(res);
  },

  async getFeeReceipts(params = {}) {
    const url = new URL(`${API_BASE}/api/fees/operator/receipts`, window.location.origin);
    Object.keys(params).forEach((k) => {
      if (params[k] !== undefined && params[k] !== null && params[k] !== '') {
        url.searchParams.append(k, params[k]);
      }
    });
    const res = await fetch(url.pathname + url.search, { headers: getAuthHeaders() });
    return handleResponse(res);
  },

  async getFeeReceiptDetail(sessionId) {
    const res = await fetch(`${API_BASE}/api/fees/operator/receipts/${encodeURIComponent(sessionId)}`, {
      headers: getAuthHeaders(),
    });
    return handleResponse(res);
  },
};

export default api;


