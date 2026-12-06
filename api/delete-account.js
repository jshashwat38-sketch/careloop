'use strict';

const { createClient } = require('@supabase/supabase-js');
const { parseRequestBody } = require('./_gemini');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getSupabaseServerConfig() {
  const url = (process.env.SUPABASE_URL || 'https://kvwrwbdfuiltikxfkzqi.supabase.co').trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return { url, serviceKey };
}

async function deleteHouseholdStoragePrefix(admin, bucket, householdId) {
  try {
    const paths = [];
    async function walk(prefix) {
      const { data: items, error } = await admin.storage.from(bucket).list(prefix, { limit: 1000 });
      if (error || !Array.isArray(items) || !items.length) return;
      for (const item of items) {
        if (!item || !item.name) continue;
        const full = `${prefix}/${item.name}`;
        if (item.id === null) {
          await walk(full);
        } else {
          paths.push(full);
        }
      }
    }
    await walk(householdId);
    for (let i = 0; i < paths.length; i += 100) {
      await admin.storage.from(bucket).remove(paths.slice(i, i + 100));
    }
  } catch (e) {}
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const authHeader = (req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  const match = String(authHeader).match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : '';
  if (!token) {
    return res.status(401).json({ ok: false, error: 'Missing session token' });
  }

  const { url, serviceKey } = getSupabaseServerConfig();
  if (!serviceKey) {
    return res.status(500).json({ ok: false, error: 'Account deletion is not configured on the server' });
  }
  if (serviceKey.startsWith('sb_publishable_')) {
    return res.status(500).json({
      ok: false,
      error: 'SUPABASE_SERVICE_ROLE_KEY is set to a publishable key. Use the Secret key (sb_secret_...) or Legacy service_role key from Supabase Settings -> API Keys.'
    });
  }

  const parsed = parseRequestBody(req);
  if (!parsed.ok) {
    return res.status(parsed.status).json({ ok: false, error: parsed.error });
  }

  try {
    const admin = createClient(url, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false }
    });

    const { data: userData, error: userErr } = await admin.auth.getUser(token);
    if (userErr || !userData || !userData.user || !userData.user.id) {
      const msg = (userErr && userErr.message) || '';
      if (/bearer token|api key|not allowed/i.test(msg)) {
        return res.status(500).json({ ok: false, error: 'Server SUPABASE_SERVICE_ROLE_KEY is invalid for admin auth: ' + msg });
      }
      return res.status(401).json({ ok: false, error: 'Invalid or expired session' });
    }

    const userId = userData.user.id;
    if (parsed.body && parsed.body.preflight === true) {
      const { error: adminCheckErr } = await admin.auth.admin.getUserById(userId);
      if (adminCheckErr) {
        return res.status(500).json({
          ok: false,
          error: 'Server SUPABASE_SERVICE_ROLE_KEY lacks admin permission: ' + adminCheckErr.message
        });
      }
      return res.status(200).json({ ok: true, ready: true });
    }
    const candidateHids = Array.isArray(parsed.body?.deleted_household_ids)
      ? parsed.body.deleted_household_ids.filter((id) => typeof id === 'string' && UUID_RE.test(id))
      : [];

    for (const hid of candidateHids) {
      const { data: existingHh, error: hhCheckErr } = await admin
        .from('households')
        .select('id')
        .eq('id', hid)
        .maybeSingle();
      if (!hhCheckErr && !existingHh) {
        await deleteHouseholdStoragePrefix(admin, 'dose-videos', hid);
        await deleteHouseholdStoragePrefix(admin, 'prescriptions', hid);
      }
    }

    const { error: delErr } = await admin.auth.admin.deleteUser(userId);
    if (delErr) {
      console.error('[delete-account] Auth user removal failed:', delErr.message);
      return res.status(500).json({ ok: false, error: 'Could not delete account' });
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[delete-account] Exception:', (err && err.message) || 'Unknown error');
    return res.status(500).json({ ok: false, error: 'Server error' });
  }
};
