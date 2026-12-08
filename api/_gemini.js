'use strict';

const MAX_VERCEL_BODY_BYTES = 4.5 * 1024 * 1024; // 4.5 MB

function extractRobustJson(text) {
  if (!text || typeof text !== 'string') return null;
  let cleaned = text.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const first = cleaned.indexOf('{');
  const last = cleaned.lastIndexOf('}');
  if (first === -1 || last === -1 || last <= first) return null;
  const slice = cleaned.slice(first, last + 1);
  try {
    return JSON.parse(slice);
  } catch (e) {
    return null;
  }
}

function getGeminiConfig() {
  const rawKey = (process.env.GEMINI_API_KEY || '').trim();
  const apiKey = rawKey === 'your_key_here' ? '' : rawKey;
  const model = (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim() || 'gemini-2.5-flash';
  return { apiKey, model };
}

function getHealth() {
  const { apiKey, model } = getGeminiConfig();
  return {
    ok: true,
    hasKey: Boolean(apiKey),
    model
  };
}

function parseRequestBody(req) {
  const raw = req ? req.body : undefined;
  if (raw === undefined || raw === null) {
    return { ok: true, body: {} };
  }
  if (typeof raw === 'string') {
    if (Buffer.byteLength(raw, 'utf8') > MAX_VERCEL_BODY_BYTES) {
      return { ok: false, status: 413, error: 'Request too large (max 4.5 MB). Please use a smaller image.' };
    }
    try {
      return { ok: true, body: raw.trim() ? JSON.parse(raw) : {} };
    } catch (e) {
      return { ok: false, status: 400, error: 'Invalid JSON body' };
    }
  }
  if (typeof raw === 'object') {
    try {
      const size = Buffer.byteLength(JSON.stringify(raw), 'utf8');
      if (size > MAX_VERCEL_BODY_BYTES) {
        return { ok: false, status: 413, error: 'Request too large (max 4.5 MB). Please use a smaller image.' };
      }
    } catch (e) {}
    return { ok: true, body: raw };
  }
  return { ok: false, status: 400, error: 'Unsupported request body' };
}

function extractGeminiErrorDetail(errJson, fallbackText) {
  const msg = (errJson && errJson.error && errJson.error.message) || fallbackText || 'Unknown error';
  return String(msg).replace(/\s+/g, ' ').trim().slice(0, 200);
}

function extractCandidateText(data) {
  if (!data || typeof data !== 'object') {
    return { ok: false, detail: 'Empty response from AI service' };
  }
  if (data.promptFeedback && data.promptFeedback.blockReason) {
    return { ok: false, detail: `Blocked by safety filter (${data.promptFeedback.blockReason})`.slice(0, 200) };
  }
  const cand = Array.isArray(data.candidates) ? data.candidates[0] : null;
  if (!cand) {
    return { ok: false, detail: 'No candidates returned by AI service' };
  }
  const parts = cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
  const text = parts.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('').trim();
  if (!text) {
    const reason = cand.finishReason || 'EMPTY';
    return { ok: false, detail: `Empty AI response (finishReason: ${reason})`.slice(0, 200) };
  }
  return { ok: true, text };
}

// Try the main model first; if Google says it is busy (503), rate limited (429)
// or the model is unknown (404), try the backup models in order.
function getModelChain(primary) {
  const backups = (process.env.GEMINI_FALLBACK_MODELS || 'gemini-3.6-flash,gemini-3.5-flash-lite')
    .split(',').map((m) => m.trim()).filter(Boolean);
  const main = getGeminiConfig().model;
  const chain = [primary, main, ...backups];
  return chain.filter((m, i) => m && chain.indexOf(m) === i);
}

async function postGeminiWithFallback(primaryModel, apiKey, bodyObj, signal, tag, perAttemptMs = 9000) {
  const chain = getModelChain(primaryModel);
  let last = null;
  for (const m of chain) {
    if (signal && signal.aborted) break;
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`;
    // Each model gets its own short time limit, so a slow model leaves time for the next one.
    const attempt = new AbortController();
    const onOuterAbort = () => attempt.abort();
    if (signal) signal.addEventListener('abort', onOuterAbort);
    const timer = setTimeout(() => attempt.abort(), perAttemptMs);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        signal: attempt.signal,
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(bodyObj)
      });
      if (res.ok || ![429, 503, 404].includes(res.status)) {
        // Read the body inside the time limit, so a slow stream cannot hang the function.
        const text = await res.text();
        return { res: makeResponse(res, text), model: m };
      }
      const text = await res.text().catch(() => '');
      console.error(`[${tag}] ${m} returned ${res.status}, trying next model`);
      last = { res: makeResponse(res, text), model: m };
    } catch (err) {
      if (signal && signal.aborted) throw err;
      console.error(`[${tag}] ${m} timed out or failed (${err && err.name}), trying next model`);
      last = { res: makeResponse({ ok: false, status: 504 }, JSON.stringify({ error: { message: `${m} timed out` } })), model: m };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onOuterAbort);
    }
  }
  if (!last) {
    last = { res: makeResponse({ ok: false, status: 504 }, JSON.stringify({ error: { message: 'timeout' } })), model: primaryModel };
  }
  return last;
}

// Small response object with the same methods the callers use.
function makeResponse(res, text) {
  return {
    ok: res.ok,
    status: res.status,
    text: async () => text,
    json: async () => JSON.parse(text)
  };
}

function normalizePrescriptionDate(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s) return null;

  const makeIso = (y, m, d) => {
    if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  };

  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return makeIso(parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10));

  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) {
    const p1 = parseInt(m[1], 10);
    const p2 = parseInt(m[2], 10);
    let y = parseInt(m[3], 10);
    if (m[3].length === 2) y += 2000;
    const asDmy = makeIso(y, p2, p1);
    if (asDmy) return asDmy;
    return makeIso(y, p1, p2);
  }

  const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s,-]+([a-zA-Z]+)[\s,.-]+(\d{2}|\d{4})$/i);
  if (m) {
    const day = parseInt(m[1], 10);
    const mon = months[m[2].toLowerCase().slice(0, 4)] || months[m[2].toLowerCase().slice(0, 3)];
    let y = parseInt(m[3], 10);
    if (m[3].length === 2) y += 2000;
    if (mon) return makeIso(y, mon, day);
  }

  return null;
}

async function scanPrescription(body) {
  const { apiKey, model } = getGeminiConfig();
  if (!apiKey) {
    return { status: 500, payload: { ok: false, error: 'AI key not configured on server' } };
  }

  const imageBase64 = typeof body?.image_base64 === 'string'
    ? body.image_base64.replace(/^data:[^;]+;base64,/, '')
    : '';
  const mimeType = typeof body?.mime_type === 'string' && body.mime_type.startsWith('image/')
    ? body.mime_type
    : 'image/jpeg';

  if (!imageBase64) {
    return { status: 400, payload: { ok: false, error: 'Missing prescription image' } };
  }
  if (Buffer.byteLength(imageBase64, 'utf8') > MAX_VERCEL_BODY_BYTES) {
    return { status: 413, payload: { ok: false, error: 'Image too large (max 4.5 MB). Please try a smaller photo.' } };
  }

  const prompt = [
    'You are reading an Indian medical prescription (handwritten or printed).',
    'Read header fields if clearly visible:',
    '- doctor_name: doctor name or null if missing/illegible',
    '- rx_date: prescription date in YYYY-MM-DD format (accept Indian dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy, or dd MMM yyyy formats on the prescription and convert to YYYY-MM-DD). Use null if no date is visible or if you are not sure. Never guess.',
    'Extract only prescribed medicines. Ignore lab tests, vital signs, diagnoses, and general lifestyle advice.',
    'For each medicine read:',
    '- brand name (name)',
    '- generic_name if visible or clearly known from standard Indian formulation, else null',
    '- strength (e.g. 500mg, 50mcg, 5mg/5ml) or null',
    '- frequency_raw (exact written notation such as OD, BD, TDS, QID, HS, SOS, 1-0-1, 1-0-0, 0-0-1)',
    '- frequency_code mapped to one of OD, BD, TDS, QID, HS, SOS, OTHER, or null',
    '- pattern (e.g. 1-0-1) or null',
    '- food timing: "before", "after", "with", or null',
    '- duration_days as integer if specified (e.g. 5 days, 1 month = 30), else null',
    '- confidence score between 0 and 1 reflecting legibility',
    'Use null whenever a field is unreadable or uncertain. Never guess or fabricate medicines.'
  ].join('\n');

  const responseSchema = {
    type: 'OBJECT',
    properties: {
      doctor_name: { type: 'STRING', nullable: true },
      rx_date: { type: 'STRING', nullable: true },
      medicines: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            name: { type: 'STRING' },
            generic_name: { type: 'STRING', nullable: true },
            strength: { type: 'STRING', nullable: true },
            frequency_raw: { type: 'STRING', nullable: true },
            frequency_code: {
              type: 'STRING',
              enum: ['OD', 'BD', 'TDS', 'QID', 'HS', 'SOS', 'OTHER'],
              nullable: true
            },
            pattern: { type: 'STRING', nullable: true },
            food: {
              type: 'STRING',
              enum: ['before', 'after', 'with'],
              nullable: true
            },
            duration_days: { type: 'INTEGER', nullable: true },
            confidence: { type: 'NUMBER' }
          },
          required: ['name', 'confidence']
        }
      }
    },
    required: ['medicines']
  };

  try {
    const scanController = new AbortController();
    const scanTimer = setTimeout(() => scanController.abort(), 27000);
    let apiRes;
    try {
      const out = await postGeminiWithFallback(model, apiKey, {
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              { inline_data: { mime_type: mimeType, data: imageBase64 } }
            ]
          }
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema
        }
      }, scanController.signal, 'scan-prescription', 12000);
      apiRes = out.res;
    } finally {
      clearTimeout(scanTimer);
    }

    if (!apiRes.ok) {
      const errBodyText = await apiRes.text().catch(() => '');
      let errJson = null;
      try { errJson = JSON.parse(errBodyText); } catch (e) {}
      const detail = extractGeminiErrorDetail(errJson, errBodyText);
      console.error(`[scan-prescription] Gemini HTTP ${apiRes.status}: ${detail}`);
      return {
        status: 200,
        payload: { ok: false, error: 'AI service error', detail }
      };
    }

    const data = await apiRes.json();
    const extracted = extractCandidateText(data);
    if (!extracted.ok) {
      console.error(`[scan-prescription] Empty/blocked response: ${extracted.detail}`);
      return {
        status: 200,
        payload: { ok: false, error: 'AI service error', detail: extracted.detail }
      };
    }

    const parsed = JSON.parse(extracted.text);
    if (parsed && typeof parsed === 'object') {
      parsed.rx_date = normalizePrescriptionDate(parsed.rx_date);
    }
    return { status: 200, payload: { ok: true, result: parsed } };
  } catch (err) {
    const detail = String((err && err.message) || 'Parse failure').slice(0, 200);
    console.error(`[scan-prescription] Exception: ${detail}`);
    return { status: 200, payload: { ok: false, error: 'AI service error', detail } };
  }
}

async function find1mg(body) {
  const { apiKey, model: mainModel } = getGeminiConfig();
  // 1mg only needs a short text answer, so it can use a faster model (set GEMINI_FAST_MODEL on Vercel).
  const model = (process.env.GEMINI_FAST_MODEL || '').trim() || 'gemini-3.5-flash-lite';
  if (!apiKey) {
    return { status: 500, payload: { ok: false, error: 'AI key not configured on server' } };
  }

  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const genericName = typeof body?.generic_name === 'string' ? body.generic_name.trim() : '';
  const dose = typeof body?.dose === 'string' ? body.dose.trim() : '';

  if (!name) {
    return { status: 400, payload: { ok: false, error: 'Missing medicine name' } };
  }

  const fallbackQuery = `${name} ${dose}`.trim();
  const makeUrl = (q) => 'https://www.1mg.com/search/all?name=' + encodeURIComponent(q || fallbackQuery);
  const fallback = (reason, detail) => ({
    status: 200,
    payload: {
      ok: true,
      url: makeUrl(fallbackQuery),
      product_name: null,
      query: fallbackQuery,
      fallback: true,
      reason,
      detail
    }
  });

  // No google_search tool: the AI only builds the best 1mg search query.
  const prompt = [
    'You are an Indian pharmacy assistant. Given a medicine name, generic name and strength from a prescription,',
    "return the best search query to find this exact product on 1mg.com (brand name + strength + form, e.g. 'Glycomet 500 SR Tablet').",
    'If only the generic name is known, use generic name + strength + form. Do not invent brands.',
    `Name: ${name}`,
    genericName ? `Generic/Salt: ${genericName}` : '',
    dose ? `Strength/Dose: ${dose}` : ''
  ].filter(Boolean).join('\n');

  const responseSchema = {
    type: 'OBJECT',
    properties: {
      query: { type: 'STRING' },
      product_name_guess: { type: 'STRING', nullable: true },
      form: { type: 'STRING', enum: ['tablet', 'capsule', 'syrup', 'injection', 'other'], nullable: true }
    },
    required: ['query']
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 27000);
  try {
    const callGemini = (withThinking) => {
      const generationConfig = {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema
      };
      if (withThinking) generationConfig.thinkingConfig = { thinkingLevel: 'low' };
      return postGeminiWithFallback(model, apiKey, {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig
      }, controller.signal, 'find-1mg').then((out) => out.res);
    };
    let apiRes = await callGemini(true);
    if (apiRes.status === 400) {
      // Some models reject thinkingConfig: retry once without it.
      console.error('[find-1mg] 400 with thinkingConfig, retrying without it');
      apiRes = await callGemini(false);
    }

    if (!apiRes.ok) {
      const errBodyText = await apiRes.text().catch(() => '');
      let errJson = null;
      try { errJson = JSON.parse(errBodyText); } catch (e) {}
      const detail = extractGeminiErrorDetail(errJson, errBodyText);
      console.error(`[find-1mg] Gemini HTTP ${apiRes.status}: ${detail}`);
      return fallback('ai_error', detail);
    }

    const data = await apiRes.json();
    const extracted = extractCandidateText(data);
    if (!extracted.ok) {
      console.error(`[find-1mg] Empty/blocked response: ${extracted.detail}`);
      return fallback('ai_error', extracted.detail);
    }

    const parsed = extractRobustJson(extracted.text) || {};
    const query = (typeof parsed.query === 'string' && parsed.query.trim()) ? parsed.query.trim() : '';
    if (!query) {
      return fallback('no_query', 'AI returned no search query');
    }
    const guess = (typeof parsed.product_name_guess === 'string' && parsed.product_name_guess.trim())
      ? parsed.product_name_guess.trim()
      : null;

    return {
      status: 200,
      payload: {
        ok: true,
        url: makeUrl(query),
        product_name: guess,
        query,
        form: typeof parsed.form === 'string' ? parsed.form : null,
        fallback: false,
        mode: 'ai_query'
      }
    };
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    const detail = aborted ? 'timeout' : String((err && err.message) || 'Network/parse error').slice(0, 200);
    console.error(`[find-1mg] Exception: ${detail}`);
    return fallback('ai_error', detail);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  getGeminiConfig,
  getHealth,
  parseRequestBody,
  scanPrescription,
  find1mg
};
