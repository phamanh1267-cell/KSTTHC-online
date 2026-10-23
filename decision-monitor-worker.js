const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { getDecisionFeed, getDecisionDocuments } = require('./server');
const { loadEnv, makeApi } = require('./cloud-lib');

const execFileAsync = promisify(execFile);
const STATE_PATH = path.join(__dirname, 'decision-monitor-state.json');
const LOG_PATH = path.join(__dirname, 'decision-monitor.log');
const INTERVAL_MS = 30 * 60 * 1000;
const KEEP_DOCS = 20;       // chỉ giữ văn bản PDF của 20 quyết định gần nhất trên máy chủ (tiết kiệm dung lượng miễn phí)
const MAX_NEW_DOCS = 3;     // mỗi chu kỳ tải tối đa 3 quyết định chưa có

let api = null;
try { api = makeApi(loadEnv()); }
catch (error) { console.log(`[cảnh báo] ${error.message} Worker vẫn chạy nhưng KHÔNG đẩy dữ liệu lên máy chủ đám mây.`); }

function log(message) {
  const line = `[${new Date().toLocaleString('vi-VN')}] ${message}`;
  console.log(line);
  fs.appendFileSync(LOG_PATH, `${line}\n`, 'utf8');
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
    return { knownIds: [], baselineReady: false };
  }
}

function saveState(state) {
  const temporaryPath = `${STATE_PATH}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(temporaryPath, STATE_PATH);
}

async function notifyWindows(items) {
  const titles = items.slice(0, 4).map(item => `${item.title}\n${item.url}`).join('\n\n');
  const message = `KSTTHC: Có ${items.length} quyết định mới trên cổng tỉnh.\n\n${titles}`.slice(0, 1700);
  try {
    await execFileAsync('msg.exe', ['*', '/time:45', message], { windowsHide: true, timeout: 5000 });
  } catch (error) {
    log(`Không hiện được thông báo Windows (${error.message}); xem danh sách tại ${LOG_PATH}`);
  }
}


// Đẩy danh sách quyết định + văn bản PDF lên Supabase để trang web trên mạng đọc được.
// (Trang web đặt ở nước ngoài không truy cập được cổng ninhbinh.gov.vn, nên máy này làm cầu nối.)
async function syncCloud(feed) {
  if (!api) return;
  const merge = { Prefer: 'resolution=merge-duplicates' };
  await api('POST', 'monitor?on_conflict=key', { key: 'decision_feed', value: feed, updated_at: new Date().toISOString() }, merge);

  const have = new Set((await api('GET', 'decision_docs?select=id')).data.map(row => row.id));
  const wanted = (feed.items || []).slice(0, 8).filter(item => !have.has(item.id)).slice(0, MAX_NEW_DOCS);
  for (const item of wanted) {
    try {
      const { documents } = await getDecisionDocuments([item.id]);
      const doc = documents[0];
      await api('POST', 'decision_docs?on_conflict=id', {
        id: doc.id, title: doc.title, url: doc.url,
        data: { attachments: doc.attachments, skipped: doc.skipped }, fetched_at: new Date().toISOString()
      }, merge);
      log(`Đã đẩy lên máy chủ ${doc.attachments.length} PDF của quyết định ${doc.id}.`);
    } catch (error) {
      log(`Chưa tải được văn bản của ${item.id}: ${error.message} (sẽ thử lại ở chu kỳ sau)`);
    }
  }
  const old = (await api('GET', `decision_docs?select=id&order=fetched_at.desc&offset=${KEEP_DOCS}&limit=200`)).data;
  for (const row of old) await api('DELETE', `decision_docs?id=eq.${encodeURIComponent(row.id)}`);
}

async function checkOnce() {
  try {
    const feed = await getDecisionFeed();
    try { await syncCloud(feed); }
    catch (cloudError) { log(`Không đẩy được dữ liệu lên máy chủ đám mây: ${cloudError.message}`); }
    const state = readState();
    const items = Array.isArray(feed.items) ? feed.items : [];
    if (!state.baselineReady) {
      saveState({ baselineReady: true, knownIds: items.map(item => item.id), lastChecked: feed.checkedAt });
      log(`Đã tạo mốc theo dõi ${items.length} quyết định; các mục cũ không bị báo là mới.`);
      return;
    }

    const known = new Set(state.knownIds || []);
    const newItems = items.filter(item => !known.has(item.id));
    saveState({
      baselineReady: true,
      knownIds: [...new Set([...items.map(item => item.id), ...known])].slice(0, 1000),
      lastChecked: feed.checkedAt
    });
    if (!newItems.length) {
      log(`Đã rà ${items.length} quyết định; chưa có mục mới.`);
      return;
    }
    log(`Phát hiện ${newItems.length} quyết định mới:\n${newItems.map(item => `- ${item.title} | ${item.url}`).join('\n')}`);
    await notifyWindows(newItems);
  } catch (error) {
    log(`Rà soát thất bại: ${error.message}`);
  }
}

log('Worker theo dõi quyết định đã khởi động; chu kỳ 30 phút.');
checkOnce();
setInterval(checkOnce, INTERVAL_MS);
