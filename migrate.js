// Nạp dulieu.db (JSON) cũ lên Supabase. Chạy: node migrate.js [đường-dẫn/dulieu.db]
// An toàn khi chạy lại (ghi đè theo mã, không tạo trùng).
const fs = require('node:fs');
const crypto = require('node:crypto');
const { loadEnv, makeApi } = require('./cloud-lib');

(async () => {
  const file = process.argv[2] || 'dulieu.db';
  const api = makeApi(loadEnv());
  console.log(`Đang đọc ${file} ...`);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const data = raw.data || raw;
  const users = data.users || [], procedures = data.procedures || [], audit = data.auditLog || [], requests = data.requests || [];
  console.log(`Tìm thấy: ${users.length} tài khoản, ${procedures.length} TTHC, ${audit.length} dòng nhật ký, ${requests.length} yêu cầu hỗ trợ.`);
  if (!users.some(u => u.role === 'admin')) throw new Error('File không có tài khoản Admin nào; dừng để tránh khóa hệ thống.');

  // 1. Tài khoản: mật khẩu cũ (văn bản thô) được băm bcrypt ngay trên máy chủ; mọi người phải đổi mật khẩu khi đăng nhập lần đầu.
  const n = await api('POST', 'rpc/kstthc_import_users', { p_users: users, p_force_change: true });
  console.log(`✓ Đã nạp ${n.data} tài khoản (mật khẩu đã băm; yêu cầu đổi mật khẩu lần đầu).`);

  // 2. Thủ tục + tệp đính kèm
  let attCount = 0, attBytes = 0;
  const rows = [];
  for (const [i, p] of procedures.entries()) {
    const list = Array.isArray(p.attachments) && p.attachments.length ? p.attachments : (p.attachment ? [p.attachment] : []);
    await api('DELETE', `app_attachments?procedure_id=eq.${encodeURIComponent(p.id)}`);
    const meta = [];
    for (const a of list) {
      if (!a || !a.dataUrl) continue;
      const aid = crypto.randomUUID();
      await api('POST', 'app_attachments', {
        id: aid, procedure_id: p.id, name: a.name || 'tep', mime: a.type || '', size: a.size || 0, data: a.dataUrl
      }, { Prefer: 'resolution=merge-duplicates' });
      meta.push({ aid, name: a.name, type: a.type, size: a.size });
      attCount++; attBytes += a.dataUrl.length;
    }
    const { attachment, ...rest } = p;
    rows.push({ id: p.id, data: { ...rest, attachments: meta } });
    if ((i + 1) % 50 === 0) console.log(`  ... đã xử lý ${i + 1}/${procedures.length} TTHC`);
  }
  for (let i = 0; i < rows.length; i += 40) {
    await api('POST', 'app_procedures?on_conflict=id', rows.slice(i, i + 40), { Prefer: 'resolution=merge-duplicates' });
  }
  console.log(`✓ Đã nạp ${rows.length} TTHC và ${attCount} tệp đính kèm (${(attBytes / 1048576).toFixed(1)} MB).`);

  // 3. Nhật ký, yêu cầu hỗ trợ
  const auditRows = audit.map(e => ({ id: e.id || crypto.randomUUID(), at: e.at || new Date().toISOString(), actor: e.actor || '', username: e.username || '', summary: String(e.summary || '').slice(0, 6000) }));
  for (let i = 0; i < auditRows.length; i += 100) await api('POST', 'app_audit?on_conflict=id', auditRows.slice(i, i + 100), { Prefer: 'resolution=merge-duplicates' });
  const reqRows = requests.map(r => ({ id: r.id, user_id: r.userId, username: r.username, created_at: r.createdAt || new Date().toISOString(), done: !!r.done }));
  if (reqRows.length) await api('POST', 'app_requests?on_conflict=id', reqRows, { Prefer: 'resolution=merge-duplicates' });
  console.log(`✓ Đã nạp ${auditRows.length} dòng nhật ký, ${reqRows.length} yêu cầu.`);

  // 4. Đối chiếu số lượng
  const count = async t => Number((await api('GET', `${t}?select=id`, undefined, { Prefer: 'count=exact', Range: '0-0' })).headers.get('content-range').split('/')[1]);
  const got = { 'app_users': await count('app_users'), 'app_procedures': await count('app_procedures'), 'app_attachments': await count('app_attachments'), 'app_audit': await count('app_audit') };
  console.log('Số bản ghi trên máy chủ:', got);
  if (got.app_procedures < procedures.length) throw new Error('Số TTHC trên máy chủ ít hơn file gốc! Chạy lại lệnh này.');
  console.log('\nHOÀN TẤT. Hãy đăng nhập thử bằng tài khoản Admin cũ; hệ thống sẽ yêu cầu đổi mật khẩu.');
})().catch(e => { console.error('\nLỖI:', e.message); process.exit(1); });
