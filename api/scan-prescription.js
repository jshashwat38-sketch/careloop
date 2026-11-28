'use strict';

const { scanPrescription } = require('./_gemini');

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }
  try {
    const out = await scanPrescription(req.body || {});
    return res.status(out.status).json(out.payload);
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
};
