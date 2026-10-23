// Sao lưu TOÀN BỘ dữ liệu (kể cả tệp đính kèm) ra file JSON. Chạy: node backup.js
// File có chứa mã băm mật khẩu -> cất giữ kín. Khôi phục: node migrate.js <file>
const fs = require('node:fs');
const { loadEnv, makeApi } = require('./cloud-lib');

(async () => {
  const api = makeApi(loadEnv());
  async function all(table, order, select = '*') {
    const out = [];
    for (let off = 0; ; off += 200) {
      const r = await api('GET', `${table}?select=${select}&order=${order}&limit=200&offset=${off}`);
      out.push(...r.data); if (r.data.length < 200) return out;
    }
  }
  console.log('Đang tải dữ liệu từ máy chủ ...');
  const users = (await all('app_users', 'created_at.asc,id.asc')).map(u => ({ id: u.id, username: u.username, fullName: u.full_name, role: u.role, active: u.active, forceChange: u.force_change, passwordHash: u.password_hash }));
  const procs = await all('app_procedures', 'seq.asc');
  const atts = await all('app_attachments', 'created_at.asc,id.asc');
  const byProc = new Map();
  for (const a of atts) { if (!byProc.has(a.procedure_id)) byProc.set(a.procedure_id, []); byProc.get(a.procedure_id).push({ aid: a.id, name: a.name, type: a.mime, size: a.size, dataUrl: a.data }); }
  const procedures = procs.map(p => ({ ...p.data, attachments: byProc.get(p.id) || [] }));
  const auditLog = (await all('app_audit', 'at.desc')).map(a => ({ id: a.id, at: a.at, actor: a.actor, username: a.username, summary: a.summary }));
  const requests = (await all('app_requests', 'created_at.desc')).map(r => ({ id: r.id, userId: r.user_id, username: r.username, createdAt: r.created_at, done: r.done }));
  const name = `kstthc-sao-luu-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  fs.writeFileSync(name, JSON.stringify({ format: 'kstthc-database', schemaVersion: 3, updatedAt: new Date().toISOString(), data: { users, requests, procedures, auditLog } }));
  console.log(`✓ Đã lưu ${name}: ${users.length} tài khoản, ${procedures.length} TTHC, ${atts.length} tệp đính kèm, ${auditLog.length} dòng nhật ký (${(fs.statSync(name).size / 1048576).toFixed(1)} MB).`);
})().catch(e => { console.error('LỖI:', e.message); process.exit(1); });
