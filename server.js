/**
 * SPP Pumps Extranet Proxy
 * ─────────────────────────────────────────────────────────────
 * Despliega en Railway, Render o Fly.io (plan gratuito funciona).
 * El portal llama: POST /spp-sync  { username, password, orderRefs }
 * Este servidor hace login en SPP, raspa el Order Status de cada OA
 * y devuelve: { "260901-20": { sppStatus, date, note }, ... }
 *
 * INSTALAR:  npm install express cors node-fetch cheerio
 * EJECUTAR:  node server.js
 * ─────────────────────────────────────────────────────────────
 */

const express  = require('express');
const cors     = require('cors');
const fetch    = require('node-fetch');
const cheerio  = require('cheerio');

const app  = express();
const PORT = process.env.PORT || 3000;

// CORS: solo permitir peticiones desde el dominio del portal publicado
const ALLOWED_ORIGINS = [
  'https://claude.ai',
  'https://artifact.claude.ai',
  process.env.PORTAL_ORIGIN || '*'   // Agrega tu dominio propio si lo tienes
];

app.use(cors({
  origin: (origin, cb) => {
    if(!origin || ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.some(o => origin.startsWith(o)))
      return cb(null, true);
    cb(new Error('CORS bloqueado: ' + origin));
  }
}));
app.use(express.json());

// ─── Rutas ───────────────────────────────────────────────────

app.get('/health', (req, res) => res.json({ ok: true, service: 'spp-proxy', ts: new Date().toISOString() }));

app.post('/spp-sync', async (req, res) => {
  const { username, password, orderRefs } = req.body;

  if(!username || !password || !Array.isArray(orderRefs)) {
    return res.status(400).json({ error: 'Faltan parametros: username, password, orderRefs (array)' });
  }

  try {
    const result = await syncSPP(username, password, orderRefs);
    res.json(result);
  } catch(e) {
    console.error('[SPP Sync Error]', e.message);
    res.status(502).json({ error: 'Error al conectar con SPP Pumps: ' + e.message });
  }
});

// ─── Lógica de scraping ──────────────────────────────────────

async function syncSPP(username, password, orderRefs) {
  const BASE = 'https://extranet.spppumpsusa.com';
  const jar  = {};   // cookie store simple

  // ── 1. GET login page (obtener CSRF token si existe) ──
  const loginPage = await fetch(`${BASE}/login/`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LogisticsPortal/1.0)' }
  });
  const loginHtml = await loginPage.text();
  const $lp       = cheerio.load(loginHtml);
  const csrfToken  = $lp('input[name="csrfmiddlewaretoken"]').val()
                  || $lp('input[name="_token"]').val()
                  || '';

  // Guardar cookies del GET
  storeCookies(jar, loginPage.headers.raw()['set-cookie'] || []);

  // ── 2. POST login ──
  const loginParams = new URLSearchParams({
    username, password,
    ...(csrfToken ? { csrfmiddlewaretoken: csrfToken } : {})
  });

  const loginResp = await fetch(`${BASE}/login/`, {
    method:   'POST',
    headers:  {
      'Content-Type':  'application/x-www-form-urlencoded',
      'User-Agent':    'Mozilla/5.0',
      'Referer':       `${BASE}/login/`,
      'Cookie':        buildCookieHeader(jar),
    },
    body:     loginParams.toString(),
    redirect: 'manual',
  });

  storeCookies(jar, loginResp.headers.raw()['set-cookie'] || []);

  // Seguir redirección manualmente
  const loginLocation = loginResp.headers.get('location');
  if(!loginLocation || loginLocation.includes('login')) {
    throw new Error('Credenciales incorrectas o SPP cambio su flujo de login');
  }

  // ── 3. Para cada OA, buscar el Order Status ──
  const results = {};

  for(const ref of orderRefs) {
    if(!ref) continue;
    try {
      results[ref] = await fetchOrderStatus(BASE, jar, ref);
    } catch(e) {
      console.warn(`[SPP] No se pudo obtener ${ref}:`, e.message);
      results[ref] = null;
    }
    // Pausa pequeña para no saturar el servidor de SPP
    await sleep(400);
  }

  return results;
}

async function fetchOrderStatus(BASE, jar, orderRef) {
  // SPP usa un buscador por numero de OA. Intentamos la URL directa primero.
  // Si tu cuenta de SPP usa una URL diferente, ajusta aqui.
  const searchUrl = `${BASE}/order-status/?search=${encodeURIComponent(orderRef)}`;

  const resp = await fetch(searchUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0',
      'Cookie':     buildCookieHeader(jar),
    }
  });

  if(!resp.ok) throw new Error(`HTTP ${resp.status} en ${searchUrl}`);

  const html = await resp.text();
  const $    = cheerio.load(html);

  // ── Parsear tabla de resultados de SPP ──
  // La estructura de SPP puede variar; ajustar los selectores si cambio.
  let sppStatus = null, sppDate = null, sppNote = '';

  // Buscar la fila que contenga nuestro numero de OA
  $('table tbody tr').each((_, row) => {
    const cols = $(row).find('td');
    const rowText = $(row).text();
    if(!rowText.includes(orderRef)) return;

    // Columnas tipicas en el extranet de SPP:
    // 0: Order#   1: OA/Ref   2: Status   3: Ship Date   4: Notes/Comments
    sppStatus = $(cols[2]).text().trim().toUpperCase() || null;
    sppDate   = $(cols[3]).text().trim() || null;
    sppNote   = $(cols[4]).text().trim() || '';
  });

  if(!sppStatus) {
    // Intentar busqueda alternativa en un formato diferente de SPP
    const statusEl = $('[data-ref="'+orderRef+'"]').find('.status');
    if(statusEl.length) sppStatus = statusEl.text().trim().toUpperCase();
  }

  // Normalizar fecha
  let isoDate = null;
  if(sppDate) {
    const d = new Date(sppDate);
    if(!isNaN(d)) isoDate = d.toISOString().split('T')[0];
  }
  if(!isoDate) isoDate = new Date().toISOString().split('T')[0];

  return {
    sppStatus: sppStatus || 'UNKNOWN',
    date:      isoDate,
    note:      sppNote || `Status consultado desde SPP Pumps Extranet (OA: ${orderRef})`
  };
}

// ─── Helpers de cookies ──────────────────────────────────────

function storeCookies(jar, setCookieHeaders) {
  for(const header of setCookieHeaders) {
    const parts = header.split(';')[0].split('=');
    if(parts.length >= 2) {
      const name  = parts[0].trim();
      const value = parts.slice(1).join('=').trim();
      jar[name]   = value;
    }
  }
}

function buildCookieHeader(jar) {
  return Object.entries(jar).map(([k,v]) => `${k}=${v}`).join('; ');
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

// ─── Start ───────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`SPP Proxy corriendo en puerto ${PORT}`);
  console.log(`Health check: http://localhost:${PORT}/health`);
  console.log(`Sync endpoint: POST http://localhost:${PORT}/spp-sync`);
});
