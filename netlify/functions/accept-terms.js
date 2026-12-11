// accept-terms.js
// Smart Stage PRO™  |  Terms of Service Acceptance Recorder

const https = require('https');

function supabaseQuery(method, table, body, queryParams = '') {
  return new Promise((resolve, reject) => {
    const urlStr = `${process.env.SUPABASE_URL}/rest/v1/${table}${queryParams}`;
    const url = new URL(urlStr);
    const bodyStr = body ? JSON.stringify(body) : null;
    const options = {
      hostname: url.hostname,
      path: url.pathname + url.search,
      method,
      headers: {
        'apikey':          process.env.SUPABASE_SERVICE_ROLE_KEY,
        'Authorization':   `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
        'Content-Type':    'application/json',
        'Prefer':          'return=representation',
        ...(bodyStr ? { 'Content-Length': Buffer.byteLength(bodyStr) } : {})
      }
    };
    const req = https.request(options, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        console.log('supabaseQuery response status:', res.statusCode);
        try { resolve({ status: res.statusCode, data: JSON.parse(data || '[]') }); }
        catch { resolve({ status: res.statusCode, data }); }
      });
    });
    req.on('error', (e) => { console.log('supabaseQuery error:', e.message); reject(e); });
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

function verifyJWT(authHeader) {
  return new Promise((resolve) => {
    if (!authHeader || !authHeader.startsWith('Bearer ')) { resolve(null); return; }
    const jwt = authHeader.split(' ')[1];
    const url = new URL(`${process.env.SUPABASE_URL}/auth/v1/user`);
    const options = {
      hostname: url.hostname,
      path:     url.pathname,
      method:   'GET',
      headers: {
        'apikey':        process.env.SUPABASE_SERVICE_ROLE_KEY,
        'Authorization': `Bearer ${jwt}`
      }
    };
    const req = https.request(options, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        console.log('verifyJWT status:', res.statusCode);
        try {
          const parsed = JSON.parse(data);
          resolve(res.statusCode === 200 && parsed.id ? parsed : null);
        } catch { resolve(null); }
      });
    });
    req.on('error', (e) => { console.log('verifyJWT error:', e.message); resolve(null); });
    req.end();
  });
}

exports.handler = async function(event) {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  const authUser = await verifyJWT(event.headers.authorization || event.headers.Authorization);
  if (!authUser) {
    console.log('verifyJWT failed — returning 401');
    return { statusCode: 401, body: JSON.stringify({ error: 'Unauthorized' }) };
  }

  console.log('Authenticated user:', authUser.id);

  let body;
  try { body = JSON.parse(event.body); }
  catch { return { statusCode: 400, body: JSON.stringify({ error: 'Invalid JSON' }) }; }

  // Version string from the ToS modal (index.html CURRENT_TERMS_VERSION).
  // Kept short and plain so nothing odd gets written into the record.
  const rawVersion = typeof body.termsVersion === 'string' ? body.termsVersion : '1.0';
  const termsVersion = /^[0-9A-Za-z.\-]{1,16}$/.test(rawVersion) ? rawVersion : '1.0';
  const userId = authUser.id;

  const clientIp =
    event.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
    event.headers['client-ip'] ||
    'unknown';

  // Terms accepted on the SIGNUP form (before email confirmation). The signup stored the accepted version and time in the
  // account's metadata; the server trusts only the metadata Supabase returned for the verified JWT, requires the version to
  // match what is being recorded, and uses the signup time as the acceptance time when it is plausible (not in the future,
  // not stale) — otherwise it records "now". No metadata match = no record, and the app falls back to the ToS modal.
  let acceptedAt = new Date().toISOString();
  if (body.fromSignup === true) {
    const meta = authUser.user_metadata || {};
    if (meta.terms_version !== termsVersion || !meta.terms_accepted_client_at) {
      return { statusCode: 403, body: JSON.stringify({ error: 'No Terms acceptance was recorded at signup' }) };
    }
    const signupTime = new Date(meta.terms_accepted_client_at);
    const ageMs = Date.now() - signupTime.getTime();
    if (!Number.isNaN(signupTime.getTime()) && ageMs > -5 * 60 * 1000 && ageMs < 30 * 24 * 60 * 60 * 1000) {
      acceptedAt = signupTime.toISOString();
    }
  }

  const result = await supabaseQuery(
    'PATCH',
    `users?id=eq.${userId}`,
    {
      terms_accepted_at:  acceptedAt,
      terms_version:      termsVersion,
      terms_accepted_ip:  clientIp
    }
  );

  console.log('PATCH result:', result.status);

  if (result.status !== 200 && result.status !== 204) {
    console.error('Supabase PATCH failed:', result.status, result.data);
    return { statusCode: 500, body: JSON.stringify({ error: 'Failed to record acceptance' }) };
  }

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accepted: true,
      userId,
      termsVersion,
      acceptedAt
    })
  };
};
