import axios from 'axios';
const API_BASE = 'http://localhost:3001/api';
export const api = {
  getHealth: () => axios.get(`${API_BASE}/health`),
  getStatus: () => axios.get(`${API_BASE}/status`),
  getRuns: () => axios.get(`${API_BASE}/runs`),
  getRun: (id) => axios.get(`${API_BASE}/runs/${id}`),
  getRunItems: (id, since = 0, limit = 500) =>
    axios.get(`${API_BASE}/runs/${id}/items`, { params: { since, limit } }),
  startSort: (data) => axios.post(`${API_BASE}/start-sort`, data),

  // run control
  runControl: (id, action) =>
    axios.post(`${API_BASE}/runs/${id}/control`, { action }),

  // destination cleanup
  deleteItem: (id, i) => axios.delete(`${API_BASE}/runs/${id}/items/${i}`),
  recategorizeItem: (id, i, category) =>
    axios.post(`${API_BASE}/runs/${id}/items/${i}/recategorize`, { category }),
  deleteRunOutput: (id) => axios.delete(`${API_BASE}/runs/${id}/output`),
  wipeDestination: (path) =>
    axios.delete(`${API_BASE}/destination`, { data: { path } }),
};
