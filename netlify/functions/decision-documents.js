const { getDecisionDocuments } = require('../lib/decision-source');

exports.handler = async event => {
  try {
    if (event.httpMethod !== 'POST') return { statusCode: 405, body: JSON.stringify({ error: 'Chỉ chấp nhận POST.' }) };
    const body = JSON.parse(event.body || '{}'), ids = body.ids;
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 3 || ids.some(id => !/^[a-z0-9-]+-\d{4,}$/i.test(String(id)))) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Chọn tối đa 3 quyết định hợp lệ để phân tích.' }) };
    }
    const result = await getDecisionDocuments(ids.map(String));
    return { statusCode: 200, headers: { 'cache-control': 'no-store' }, body: JSON.stringify(result) };
  } catch (error) {
    return { statusCode: 502, headers: { 'cache-control': 'no-store' }, body: JSON.stringify({ error: error.message || 'Không tải được tài liệu quyết định.' }) };
  }
};
