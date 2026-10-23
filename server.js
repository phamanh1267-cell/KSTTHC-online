const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = __dirname;
const SOURCE_URL = 'https://ninhbinh.gov.vn/Cong-bo-tthc-nam-2026';
const PORT = Number(process.env.PORT) || 8787;
const MAX_PDF_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_PDF_BYTES = 12 * 1024 * 1024;
let cachedFeed = null;
let cachedAt = 0;

function decodeHtml(value) {
  return value
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/\s+/g, ' ')
    .trim();
}

function plainText(value) {
  return decodeHtml(value.replace(/<[^>]*>/g, ''));
}

function extractCurrentYearArticles(html, year) {
  const categories = [...html.matchAll(/<div\b[^>]*class=["'][^"']*\bArticleCatName\b[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<ul\b[^>]*class=["'][^"']*\bArticleOfCat\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/gi)];
  if (!categories.length) {
    const list = html.match(/<ul\b[^>]*class=["'][^"']*\bArticleList\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i);
    if (list) categories.push([null, `Năm ${year}`, list[1]]);
  }
  const items = [];
  for (const category of categories) {
    if (!new RegExp(`\\b${year}\\b`).test(plainText(category[1]))) continue;
    for (const match of category[2].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const block = match[1];
      const titleMatch = block.match(/<h2\b[^>]*class=["'][^"']*\bTitle\b[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h2>/i);
      if (!titleMatch) continue;
      const url = new URL(decodeHtml(titleMatch[1]), 'https://ninhbinh.gov.vn').href;
      const title = plainText(titleMatch[2]);
      const id = new URL(url).pathname.replace(/\/$/, '').split('/').pop();
      const dateMatch = title.match(/ngày\s+(\d{1,2}[/-]\d{1,2}[/-]\d{4})/i);
      if (id && title) items.push({ id, title, url, date: dateMatch?.[1] || '' });
    }
  }
  return [...new Map(items.map(item => [item.id, item])).values()];
}

async function getDecisionFeed() {
  if (cachedFeed && Date.now() - cachedAt < 60_000) return cachedFeed;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(SOURCE_URL, {
      signal: controller.signal,
      headers: { 'user-agent': process.env.SOURCE_USER_AGENT || 'KSTTHC-Decision-Monitor/1.0' }
    });
    if (!response.ok) throw new Error(`Trang nguồn trả mã HTTP ${response.status}`);
    const html = await response.text();
    const year = new Date().getFullYear();
    const items = extractCurrentYearArticles(html, year);
    if (!items.length) throw new Error('Không tìm thấy danh sách quyết định của năm hiện tại; cấu trúc trang nguồn có thể đã thay đổi.');
    cachedFeed = { source: SOURCE_URL, year, checkedAt: new Date().toISOString(), items };
    cachedAt = Date.now();
    return cachedFeed;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchTimed(url, timeoutMs = 20_000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal, headers: { 'user-agent': process.env.SOURCE_USER_AGENT || 'KSTTHC-Decision-Monitor/1.0' } });
  } finally {
    clearTimeout(timeout);
  }
}

async function getDecisionDocuments(ids) {
  const feed = await getDecisionFeed();
  const known = new Map(feed.items.map(item => [item.id, item]));
  const selected = [...new Set(ids)].map(id => known.get(id)).filter(Boolean);
  if (!selected.length) throw new Error('Không tìm thấy quyết định đã chọn trong danh sách nguồn hiện tại.');
  const documents = [];
  let totalBytes = 0;
  for (const decision of selected.slice(0, 3)) {
    const pageResponse = await fetchTimed(decision.url);
    if (!pageResponse.ok) throw new Error(`Không tải được trang quyết định ${decision.id} (HTTP ${pageResponse.status}).`);
    const page = await pageResponse.text();
    const links = [...page.matchAll(/<a\b([^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi)]
      .map(match => {
        try {
          const url = new URL(decodeHtml(match[2]), decision.url);
          const allowedHost = url.hostname === 'ninhbinh.gov.vn' || url.hostname.endsWith('.vnpt.vn');
          return allowedHost && url.pathname.toLowerCase().endsWith('.pdf')
            ? { url: url.href, name: plainText(match[3]) || decodeURIComponent(url.pathname.split('/').pop()) }
            : null;
        } catch { return null; }
      }).filter(Boolean);
    const attachments = [];
    const skipped = [];
    for (const link of links) {
      if (attachments.length >= 3 || totalBytes >= MAX_TOTAL_PDF_BYTES) break;
      const pdfResponse = await fetchTimed(link.url, 30_000);
      if (!pdfResponse.ok) continue;
      const declaredLength = Number(pdfResponse.headers.get('content-length')) || 0;
      if (declaredLength > MAX_PDF_BYTES || totalBytes + declaredLength > MAX_TOTAL_PDF_BYTES) {
        skipped.push(`${link.name}: vượt giới hạn dung lượng`);
        continue;
      }
      const bytes = Buffer.from(await pdfResponse.arrayBuffer());
      if (bytes.length > MAX_PDF_BYTES || totalBytes + bytes.length > MAX_TOTAL_PDF_BYTES) {
        skipped.push(`${link.name}: vượt giới hạn dung lượng`);
        continue;
      }
      if (bytes.subarray(0, 5).toString() !== '%PDF-') continue;
      totalBytes += bytes.length;
      attachments.push({ name: link.name, url: link.url, mimeType: 'application/pdf', data: bytes.toString('base64'), size: bytes.length });
    }
    documents.push({ id: decision.id, title: decision.title, url: decision.url, attachments, skipped });
  }
  return { documents, limits: { maxDecisions: 3, maxPdfPerFile: MAX_PDF_BYTES, maxTotalPdf: MAX_TOTAL_PDF_BYTES } };
}

async function readJsonBody(request, limit = 10_000) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > limit) throw new Error('Yêu cầu quá lớn.');
  }
  return JSON.parse(body || '{}');
}

const server = http.createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://localhost').pathname;
  if (request.method === 'GET' && pathname === '/api/decision-feed') {
    try {
      const feed = await getDecisionFeed();
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify(feed));
    } catch (error) {
      response.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ error: error.message }));
    }
    return;
  }

  if (request.method === 'POST' && pathname === '/api/decision-documents') {
    try {
      const body = await readJsonBody(request);
      if (!Array.isArray(body.ids) || body.ids.length > 3 || body.ids.some(id => !/^[a-z0-9-]+-\d{4,}$/i.test(String(id)))) {
        throw new Error('Chọn tối đa 3 quyết định hợp lệ để phân tích.');
      }
      const result = await getDecisionDocuments(body.ids.map(String));
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify(result));
    } catch (error) {
      response.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      response.end(JSON.stringify({ error: error.message }));
    }
    return;
  }

  if (request.method !== 'GET' || !['/', '/index.html'].includes(pathname)) {
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }
  fs.readFile(path.join(ROOT, 'index.html'), (error, content) => {
    if (error) {
      response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('Unable to load index.html');
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
    response.end(content);
  });
});

if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`KSTTHC decision monitor: http://127.0.0.1:${PORT}`);
  });
}

module.exports = { getDecisionFeed, getDecisionDocuments };
