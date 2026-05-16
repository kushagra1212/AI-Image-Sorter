import axios from 'axios';
const API_BASE = 'http://localhost:3001/api';
export const api = {
  getHealth: () => axios.get(`${API_BASE}/health`),
  getStatus: () => axios.get(`${API_BASE}/status`),
  startSort: (data) => axios.post(`${API_BASE}/start-sort`, data),
};
