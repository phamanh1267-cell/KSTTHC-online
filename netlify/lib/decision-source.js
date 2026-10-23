const SOURCE_URL = 'https://ninhbinh.gov.vn/Cong-bo-tthc-nam-2026';
const MAX_PDF_BYTES = 3 * 1024 * 1024;
const MAX_TOTAL_PDF_BYTES = 4 * 1024 * 1024;

function decodeHtml(value) {
  return String(value).replace(/&nbsp;|&#160;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/\s+/g, ' ').trim();
}

function plainText(value) { return decodeHtml(value.replace(/<[^>]*>/g, '')); }

async function fetchTimed(url, timeoutMs = 15_000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try { return await fetch(url, { signal: controller.signal, headers: { 'user-agent': 'KSTTHC-Netlify-Decision-Monitor/1.0' } }); }
  finally { clearTimeout(timeout); }
}

async function getDecisionFeed() {
  const response = await fetchTimed(SOURCE_URL);
  if (!response.ok) throw new Error(`Trang nguồn trả mã HTTP ${response.status}.`);
  const html = await response.text(), year = new Date().getFullYear();
  const categories = [...html.matchAll(/<div\b[^>]*class=["'][^"']*\bArticleCatName\b[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<ul\b[^>]*class=["'][^"']*\bArticleOfCat\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/gi)];
  if (!categories.length) {
    const list = html.match(/<ul\b[^>]*class=["'][^"']*\bArticleList\b[^"']*["'][^>]*>([\s\S]*?)<\/ul>/i);
    if (list) categories.push([null, `Năm ${year}`, list[1]]);
  }
  const items = [];
  for (const category of categories) {
    if (!new RegExp(`\\b${year}\\b`).test(plainText(category[1]))) continue;
    for (const match of category[2].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
      const titleMatch = match[1].match(/<h2\b[^>]*class=["'][^"']*\bTitle\b[^"']*["'][^>]*>[\s\S]*?<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>[\s\S]*?<\/h2>/i);
      if (!titleMatch) continue;
      const url = new URL(decodeHtml(titleMatch[1]), 'https://ninhbinh.gov.vn').href;
      if (new URL(url).hostname !== 'ninhbinh.gov.vn') continue;
      const title = plainText(titleMatch[2]), id = new URL(url).pathname.replace(/\/$/, '').split('/').pop();
      const date = title.match(/ngày\s+(\d{1,2}[/-]\d{1,2}[/-]\d{4})/i)?.[1] || '';
      if (id && title) items.push({ id, title, url, date });
    }
  }
  const unique = [...new Map(items.map(item => [item.id, item])).values()];
  if (!unique.length) throw new Error('Không tìm thấy quyết định năm hiện tại; cấu trúc trang nguồn có thể đã thay đổi.');
  return { source: SOURCE_URL, year, checkedAt: new Date().toISOString(), items: unique };
}

async function getDecisionDocuments(ids) {
  const feed = await getDecisionFeed(), known = new Map(feed.items.map(item => [item.id, item]));
  const selected = [...new Set(ids)].map(id => known.get(id)).filter(Boolean);
  if (!selected.length) throw new Error('Không tìm thấy quyết định đã chọn trong danh sách mới nhất. Hãy bấm “Rà soát ngay” rồi thử lại.');
  const documents = [];
  let totalBytes = 0;
  for (const decision of selected.slice(0, 3)) {
    const pageResponse = await fetchTimed(decision.url);
    if (!pageResponse.ok) throw new Error(`Không tải được trang quyết định ${decision.id} (HTTP ${pageResponse.status}).`);
    const page = await pageResponse.text();
    const links = [...page.matchAll(/<a\b([^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi)].map(match => {
      try {
        const url = new URL(decodeHtml(match[2]), decision.url), host = url.hostname;
        const allowed = host === 'ninhbinh.gov.vn' || host.endsWith('.ninhbinh.gov.vn') || host.endsWith('.vnpt.vn');
        return allowed && url.pathname.toLowerCase().endsWith('.pdf') ? { url: url.href, name: plainText(match[3]) || decodeURIComponent(url.pathname.split('/').pop()) } : null;
      } catch { return null; }
    }).filter(Boolean);
    const attachments = [], skipped = [];
    for (const link of links) {
      if (attachments.length >= 3 || totalBytes >= MAX_TOTAL_PDF_BYTES) break;
      const pdfResponse = await fetchTimed(link.url, 25_000);
      if (!pdfResponse.ok) continue;
      const declared = Number(pdfResponse.headers.get('content-length')) || 0;
      if (declared > MAX_PDF_BYTES || (declared && totalBytes + declared > MAX_TOTAL_PDF_BYTES)) { skipped.push(`${link.name}: vượt giới hạn Netlify`); continue; }
      const bytes = Buffer.from(await pdfResponse.arrayBuffer());
      if (bytes.length > MAX_PDF_BYTES || totalBytes + bytes.length > MAX_TOTAL_PDF_BYTES) { skipped.push(`${link.name}: vượt giới hạn Netlify`); continue; }
      if (bytes.subarray(0, 5).toString() !== '%PDF-') continue;
      totalBytes += bytes.length;
      attachments.push({ name: link.name, url: link.url, mimeType: 'application/pdf', data: bytes.toString('base64'), size: bytes.length });
    }
    documents.push({ id: decision.id, title: decision.title, url: decision.url, attachments, skipped });
  }
  return { documents, limits: { maxDecisions: 3, maxPdfPerFile: MAX_PDF_BYTES, maxTotalPdf: MAX_TOTAL_PDF_BYTES } };
}

module.exports = { getDecisionFeed, getDecisionDocuments };
