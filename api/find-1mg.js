'use strict';

const { find1mg } = require('./_gemini');
const { runSecuredAiEndpoint } = require('./_auth');

module.exports = async function handler(req, res) {
  return runSecuredAiEndpoint(req, res, {
    endpoint: 'find-1mg',
    validateBody(body) {
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (!name) {
        return { status: 400, payload: { ok: false, error: 'Missing medicine name' } };
      }
      return null;
    },
    execute: find1mg
  });
};
