'use strict';

const { createClient } = require('@supabase/supabase-js');
const { getGeminiConfig, parseRequestBody } = require('./_gemini');

const DAILY_AI_LIMIT = 20;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getSupabaseAuthConfig() {
  const url = (process.env.SUPABASE_URL || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || '').trim();
  return { url, anonKey };
}

function extractBearerToken(req) {
  const authHeader = (req && req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  const match = String(authHeader).match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

async function verifyAiRequestUser(req) {
  const token = extractBearerToken(req);
  if (!token) {
    return { ok: false, status: 401, payload: { ok: false, error: 'Authentication required. Please sign in.' } };
  }

  const { url, anonKey } = getSupabaseAuthConfig();
  if (!url || !anonKey) {
    return {
      ok: false,
      status: 500,
      payload: { ok: false, error: 'Server authentication is not configured (missing SUPABASE_URL or SUPABASE_ANON_KEY).' }
    };
  }

  const sb = createClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { Authorization: `Bearer ${token}` } }
  });

  const { data, error } = await sb.auth.getUser(token);
  if (error || !data || !data.user || !data.user.id) {
    return {
      ok: false,
      status: 401,
      payload: { ok: false, error: 'Your session is invalid or expired. Please sign in again.' }
    };
  }

  return { ok: true, user: data.user, sb };
}

async function checkAndRecordAiRateLimit({ sb, userId, householdId, endpoint }) {
  const dayStartIso = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
  const { count, error: countErr } = await sb
    .from('ai_calls')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId)
    .gte('created_at', dayStartIso);

  if (countErr) {
    console.error(`[${endpoint}] Failed to check AI rate limit:`, countErr.message);
    return {
      ok: false,
      status: 500,
      payload: { ok: false, error: 'Could not verify daily AI usage limit.' }
    };
  }

  if ((count || 0) >= DAILY_AI_LIMIT) {
    return {
      ok: false,
      status: 429,
      payload: {
        ok: false,
        error: `Daily AI limit reached (${DAILY_AI_LIMIT} requests per day). Please try again tomorrow or enter details manually.`
      }
    };
  }

  const validHid = typeof householdId === 'string' && UUID_RE.test(householdId) ? householdId : null;
  let { error: insErr } = await sb
    .from('ai_calls')
    .insert({ user_id: userId, household_id: validHid, endpoint });

  if (insErr && validHid) {
    const retry = await sb
      .from('ai_calls')
      .insert({ user_id: userId, household_id: null, endpoint });
    insErr = retry.error;
  }

  if (insErr) {
    console.error(`[${endpoint}] Failed to record AI usage:`, insErr.message);
    return {
      ok: false,
      status: 500,
      payload: { ok: false, error: 'Could not record AI usage.' }
    };
  }

  return { ok: true };
}

async function runSecuredAiEndpoint(req, res, { endpoint, validateBody, execute }) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  try {
    const authRes = await verifyAiRequestUser(req);
    if (!authRes.ok) {
      return res.status(authRes.status).json(authRes.payload);
    }

    const parsed = parseRequestBody(req);
    if (!parsed.ok) {
      return res.status(parsed.status).json({ ok: false, error: parsed.error });
    }

    if (!getGeminiConfig().apiKey) {
      return res.status(500).json({ ok: false, error: 'AI key not configured on server' });
    }

    if (typeof validateBody === 'function') {
      const validationErr = validateBody(parsed.body);
      if (validationErr) {
        return res.status(validationErr.status).json(validationErr.payload);
      }
    }

    const limitRes = await checkAndRecordAiRateLimit({
      sb: authRes.sb,
      userId: authRes.user.id,
      householdId: parsed.body?.household_id,
      endpoint
    });
    if (!limitRes.ok) {
      return res.status(limitRes.status).json(limitRes.payload);
    }

    const out = await execute(parsed.body);
    return res.status(out.status).json(out.payload);
  } catch (err) {
    console.error(`[${endpoint}] Server error:`, (err && err.message) || 'Unknown error');
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
}

module.exports = {
  DAILY_AI_LIMIT,
  runSecuredAiEndpoint,
  verifyAiRequestUser,
  checkAndRecordAiRateLimit
};
