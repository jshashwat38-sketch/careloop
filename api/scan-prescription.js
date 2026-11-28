'use strict';

const { parseRequestBody, scanPrescription } = require('./_gemini');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }
  const parsed = parseRequestBody(req);
  if (!parsed.ok) {
    return res.status(parsed.status).json({ ok: false, error: parsed.error });
  }
  try {
    const out = await scanPrescription(parsed.body);
    return res.status(out.status).json(out.payload);
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
};
