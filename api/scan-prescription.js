'use strict';

const { scanPrescription } = require('./_gemini');
const { runSecuredAiEndpoint } = require('./_auth');

module.exports = async function handler(req, res) {
  return runSecuredAiEndpoint(req, res, {
    endpoint: 'scan-prescription',
    validateBody(body) {
      const imageBase64 = typeof body?.image_base64 === 'string'
        ? body.image_base64.replace(/^data:[^;]+;base64,/, '')
        : '';
      if (!imageBase64) {
        return { status: 400, payload: { ok: false, error: 'Missing prescription image' } };
      }
      return null;
    },
    execute: scanPrescription
  });
};
