'use strict';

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
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const model = (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim();
  return { apiKey, model };
}

async function scanPrescription(body) {
  const { apiKey, model } = getGeminiConfig();
  if (!apiKey || apiKey === 'your_key_here') {
    return { status: 200, payload: { ok: false, error: 'AI key not set' } };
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

  const prompt = [
    'You are reading an Indian medical prescription (handwritten or printed).',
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
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const apiRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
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
      })
    });

    if (!apiRes.ok) {
      return { status: 200, payload: { ok: false, error: 'Unable to read prescription right now. Please try again.' } };
    }

    const data = await apiRes.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    const parsed = JSON.parse(rawText);
    return { status: 200, payload: { ok: true, result: parsed } };
  } catch (err) {
    return { status: 200, payload: { ok: false, error: 'Could not interpret prescription image. Please try a clearer photo.' } };
  }
}

async function find1mg(body) {
  const { apiKey, model } = getGeminiConfig();
  if (!apiKey || apiKey === 'your_key_here') {
    return { status: 200, payload: { ok: false, error: 'AI key not set' } };
  }

  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const genericName = typeof body?.generic_name === 'string' ? body.generic_name.trim() : '';
  const dose = typeof body?.dose === 'string' ? body.dose.trim() : '';

  if (!name) {
    return { status: 400, payload: { ok: false, error: 'Missing medicine name' } };
  }

  const fallbackQuery = `${name} ${dose}`.trim();
  const prompt = [
    'Find the exact matching product page on www.1mg.com for the Indian medicine:',
    `Brand/Name: ${name}`,
    genericName ? `Generic/Salt: ${genericName}` : '',
    dose ? `Strength/Dose: ${dose}` : '',
    'Match the same brand, same strength, and same form (tablet/capsule/syrup).',
    'Reply ONLY with valid JSON (no markdown, no explanation): {"url": "...", "product_name": "...", "query": "..."}'
  ].filter(Boolean).join('\n');

  try {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const apiRes = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.1 }
      })
    });

    if (!apiRes.ok) {
      return {
        status: 200,
        payload: {
          ok: true,
          url: 'https://www.1mg.com/search/all?name=' + encodeURIComponent(fallbackQuery),
          product_name: null,
          query: fallbackQuery,
          fallback: true
        }
      };
    }

    const data = await apiRes.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    const parsed = extractRobustJson(rawText) || {};
    const rawUrl = typeof parsed.url === 'string' ? parsed.url.trim() : '';
    const query = (typeof parsed.query === 'string' && parsed.query.trim()) ? parsed.query.trim() : fallbackQuery;

    const isValid1mg = rawUrl.startsWith('https://www.1mg.com/drugs/') || rawUrl.startsWith('https://www.1mg.com/otc/');
    if (isValid1mg) {
      return {
        status: 200,
        payload: {
          ok: true,
          url: rawUrl,
          product_name: typeof parsed.product_name === 'string' ? parsed.product_name.trim() : null,
          query,
          fallback: false
        }
      };
    }

    return {
      status: 200,
      payload: {
        ok: true,
        url: 'https://www.1mg.com/search/all?name=' + encodeURIComponent(query),
        product_name: null,
        query,
        fallback: true
      }
    };
  } catch (err) {
    return {
      status: 200,
      payload: {
        ok: true,
        url: 'https://www.1mg.com/search/all?name=' + encodeURIComponent(fallbackQuery),
        product_name: null,
        query,
        fallback: true
      }
    };
  }
}

module.exports = { scanPrescription, find1mg };
