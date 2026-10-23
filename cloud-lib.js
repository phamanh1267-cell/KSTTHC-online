// Tiện ích dùng chung cho migrate.js, backup.js và decision-monitor-worker.js
// Đọc cấu hình từ file cloud.env (cùng thư mục) hoặc biến môi trường.
const fs = require('node:fs');
const path = require('node:path');

function loadEnv() {
  const file = path.join(__dirname, 'cloud.env');
  if (fs.existsSync(file)) {
    for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = raw.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/i);
      if (m && !m[1].startsWith('#') && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  const url = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_SECRET_KEY || '';
  if (!url || !key || /YOUR-/i.test(url + key)) {
    throw new Error('Thiếu cấu hình: tạo file cloud.env (xem cloud.env.example) có SUPABASE_URL và SUPABASE_SECRET_KEY.');
  }
  return { url, key };
}

function makeApi({ url, key }) {
  const base = { apikey: key, 'Content-Type': 'application/json' };
  if (key.startsWith('eyJ')) base.Authorization = `Bearer ${key}`;   // khóa kiểu JWT cũ (service_role)
  return async function api(method, pathAndQuery, body, headers = {}) {
    const res = await fetch(`${url}/rest/v1/${pathAndQuery}`, {
      method, headers: { ...base, ...headers }, body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${pathAndQuery.split('?')[0]} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
    return { data: text ? JSON.parse(text) : null, headers: res.headers };
  };
}

module.exports = { loadEnv, makeApi };
