/**
 * EQ Legends Inventory Advisor — Locked-Down Cloudflare Worker Proxy
 *
 * Strictly restricted to:
 *   - https://www.p99.funcamp.net/<page>
 *   - https://lucy.allakhazam.com/item.html?id=<numeric_id>
 *   - https://everquest.allakhazam.com/db/item.html?item=<numeric_id> (followed from Lucy)
 *
 * Allowed Origins: https://fyrwurm.github.io (and http://localhost:8765 for testing).
 */

const ALLOWED_ORIGINS = new Set([
  'https://fyrwurm.github.io',
  'http://localhost:8765',
]);

const UA = 'EQ-Legends-Inventory-Advisor/1.0';

function corsHeaders(origin) {
  const allowed = ALLOWED_ORIGINS.has(origin) ? origin : 'https://fyrwurm.github.io';
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
  };
}

function jsonResponse(obj, status, origin, maxAge = 3600) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': `public, max-age=${maxAge}`,
      ...corsHeaders(origin),
    },
  });
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

async function handleP99(url, origin) {
  const pageParam = (url.searchParams.get('page') || '').trim();
  if (!pageParam || pageParam.length > 150 || /[\r\n]/.test(pageParam) || pageParam.includes('..')) {
    return jsonResponse({ found: false, error: 'Invalid page' }, 400, origin, 60);
  }

  const slug = pageParam.replace(/ /g, '_');
  const encodedSlug = encodeURIComponent(slug).replace(/%2F/g, '/');
  const targetUrl = `https://www.p99.funcamp.net/${encodedSlug}`;

  try {
    const resp = await fetch(targetUrl, {
      headers: { 'User-Agent': UA },
      cf: { cacheEverything: true, cacheTtl: 86400 },
    });
    if (!resp.ok) {
      return jsonResponse({ found: false, url: targetUrl, html: '' }, 200, origin, 3600);
    }
    const html = await resp.text();
    return jsonResponse({ found: true, url: targetUrl, html }, 200, origin, 86400);
  } catch (err) {
    return jsonResponse({ found: false, url: targetUrl, html: '', error: String(err) }, 200, origin, 300);
  }
}

async function handleLucy(url, origin) {
  const idParam = (url.searchParams.get('id') || '').trim();
  if (!/^\d{1,8}$/.test(idParam)) {
    return jsonResponse({ found: false, error: 'Invalid item ID' }, 400, origin, 60);
  }

  const targetUrl = `https://lucy.allakhazam.com/item.html?id=${idParam}`;
  try {
    const resp = await fetch(targetUrl, {
      headers: { 'User-Agent': UA },
      cf: { cacheEverything: true, cacheTtl: 86400 },
    });
    if (!resp.ok) {
      return jsonResponse({ found: false, url: targetUrl }, 200, origin, 3600);
    }
    const html = await resp.text();

    let questFlag = /\bQUEST ITEM\b/.test(html);
    let tradeskillFlag = /This item can be used in tradeskills/i.test(html);
    const foodDrinkFlag = /This is a (?:meal|snack|banquet|feast|drink|whistle wetter|refreshing drink|miraculous|hearty|filling)/i.test(html);
    const containerFlag = /Capacity:\s*\d+/i.test(html);
    const dmgMatch = html.match(/\bDMG:\s*(\d+)/i);
    const delayMatch = html.match(/Atk\s*Delay:\s*(\d+)/i);
    const weaponDmg = dmgMatch ? parseInt(dmgMatch[1], 10) : 0;
    const weaponDelay = delayMatch ? parseInt(delayMatch[1], 10) : 0;
    const hasEquipSlot = /Slot:\s*[A-Z]/.test(html);

    let allakhazamUrl = '';
    const allakhazamQuests = [];
    const azMatch = html.match(/everquest\.allakhazam\.com\/db\/item\.html\?item=(\d+)/);
    if (azMatch) {
      allakhazamUrl = `https://everquest.allakhazam.com/db/item.html?item=${azMatch[1]}`;
      try {
        const azResp = await fetch(allakhazamUrl, {
          headers: { 'User-Agent': UA },
          cf: { cacheEverything: true, cacheTtl: 86400 },
        });
        if (azResp.ok) {
          const azHtml = await azResp.text();
          if (/This item is used in quests/i.test(azHtml)) {
            questFlag = true;
            const qRegex = /\/db\/quest(?:\.html\?quest=|\/)(\d+)[^>]*>([^<]+)</g;
            let qm;
            while ((qm = qRegex.exec(azHtml)) !== null && allakhazamQuests.length < 8) {
              const qName = decodeHtmlEntities(qm[2]).trim();
              if (qName && qName !== 'Quest Name' && !allakhazamQuests.includes(qName)) {
                allakhazamQuests.push(qName);
              }
            }
          }
          if (/This item can be used in tradeskills/i.test(azHtml)) {
            tradeskillFlag = true;
          }
        }
      } catch (_) {
        // Ignore Allakhazam follow-up failures
      }
    }

    return jsonResponse({
      found: true,
      url: targetUrl,
      allakhazamUrl,
      questFlag,
      allakhazamQuests,
      tradeskillFlag,
      foodDrinkFlag,
      containerFlag,
      weaponDmg,
      weaponDelay,
      hasEquipSlot,
    }, 200, origin, 86400);
  } catch (err) {
    return jsonResponse({ found: false, url: targetUrl, error: String(err) }, 200, origin, 300);
  }
}

export default {
  async fetch(request) {
    const origin = request.headers.get('Origin') || '';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    if (request.method !== 'GET') {
      return jsonResponse({ error: 'Method not allowed' }, 405, origin, 0);
    }

    // Enforce origin check for browser requests
    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return new Response('Forbidden origin', { status: 403 });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '');

    if (path === '/capabilities' || path === '/local-api/capabilities') {
      return jsonResponse({ p99Fallback: true, lucyFallback: true }, 200, origin, 3600);
    }
    if (path === '/p99' || path === '/local-api/p99') {
      return handleP99(url, origin);
    }
    if (path === '/lucy' || path === '/local-api/lucy') {
      return handleLucy(url, origin);
    }

    return jsonResponse({ error: 'Not found' }, 404, origin, 60);
  },
};
