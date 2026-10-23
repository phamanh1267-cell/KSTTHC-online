const { getDecisionFeed } = require('../lib/decision-source');

exports.handler = async () => {
  try {
    const feed = await getDecisionFeed();
    return { statusCode: 200, headers: { 'cache-control': 'no-store' }, body: JSON.stringify(feed) };
  } catch (error) {
    return { statusCode: 502, headers: { 'cache-control': 'no-store' }, body: JSON.stringify({ error: error.message || 'Không lấy được danh sách quyết định.' }) };
  }
};
