'use strict';

const { find1mg } = require('./_gemini');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }
  try {
    const out = await find1mg(req.body || {});
    return res.status(out.status).json(out.payload);
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
};
