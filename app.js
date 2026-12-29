(() => {
  'use strict';

  const WIKI_API = 'https://eqlwiki.com/api.php';
  const WIKI_BASE = 'https://eqlwiki.com/';
  const P99_BASE = 'https://www.p99.funcamp.net/';
  const LUCY_BASE = 'https://lucy.allakhazam.com/item.html?id=';
  // Optional: set to your deployed Cloudflare Worker URL (e.g. 'https://eql-inventory-proxy.<subdomain>.workers.dev')
  // Leave blank to auto-detect local mode (/local-api) when running start-local.bat.
  const PROXY_BASE_URL = '';
  const CACHE_DB_NAME = 'eql_inventory_cleaner_cache_v8';
  const CACHE_STORE = 'wiki_items';
  const CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
  const STORAGE_LAST_INV = 'eql_last_inventory_v1';

  const TAG_ORDER = [
    'Epic', 'Possible BIS', 'Sky', 'Race', 'Tradeskill', 'Quest', 'Effect', 'Reagents', 'Spell',
    'Key', 'Container', 'Food/Drink', 'Void Fragment', 'Mote', 'Weapon', 'Equipment',
    'Sell', 'Unknown', 'Pending',
  ];

  function tagCssClass(tag) {
    return String(tag || '').replace(/[^a-zA-Z0-9]+/g, '-');
  }

  const state = {
    refData: window.EQL_REFERENCE_DATA || { sky: {}, epic: {}, race: {}, tradeskill: {}, counts: {} },
    fileHandle: null,
    fileName: '',
    charName: '',
    serverName: '',
    loadedAt: null,
    rawRows: [],          // Parsed inventory rows
    wikiCache: new Map(), // normalizedKey -> { found, canonicalTitle, quests[], tradeskills[], effects[], fetchedAt }
    filterTag: 'ALL',
    filterLocation: 'ALL',
    searchQuery: '',
    viewMode: 'flat',
    sortKey: 'location',
    sortDir: 'asc',
    scanning: false,
    scanPaused: false,
    scanAbort: false,
    proxyBaseUrl: '',
    p99FallbackEnabled: false,
    lucyFallbackEnabled: false,
  };

  // DOM Elements
  const el = {
    refStatusPill: document.getElementById('refStatusPill'),
    cacheStatusPill: document.getElementById('cacheStatusPill'),
    clearCacheBtn: document.getElementById('clearCacheBtn'),
    dropZone: document.getElementById('dropZone'),
    linkFileBtn: document.getElementById('linkFileBtn'),
    refreshFileBtn: document.getElementById('refreshFileBtn'),
    fileInput: document.getElementById('fileInput'),
    charInfo: document.getElementById('charInfo'),
    pauseScanBtn: document.getElementById('pauseScanBtn'),
    rescanBtn: document.getElementById('rescanBtn'),
    progressWrap: document.getElementById('progressWrap'),
    progressBarFill: document.getElementById('progressBarFill'),
    progressText: document.getElementById('progressText'),
    summaryGrid: document.getElementById('summaryGrid'),
    searchInput: document.getElementById('searchInput'),
    locationSelect: document.getElementById('locationSelect'),
    tagSelect: document.getElementById('tagSelect'),
    viewModeSelect: document.getElementById('viewModeSelect'),
    exportCsvBtn: document.getElementById('exportCsvBtn'),
    visibleCountText: document.getElementById('visibleCountText'),
    emptyState: document.getElementById('emptyState'),
    flatTableWrap: document.getElementById('flatTableWrap'),
    tableBody: document.getElementById('tableBody'),
    groupedWrap: document.getElementById('groupedWrap'),
    itemDialog: document.getElementById('itemDialog'),
    dlgTitle: document.getElementById('dlgTitle'),
    dlgSubtitle: document.getElementById('dlgSubtitle'),
    dlgBody: document.getElementById('dlgBody'),
    dlgCloseBtn: document.getElementById('dlgCloseBtn'),
  };

  /* ---------------- Normalization Helpers ---------------- */

  function stripItemDecorators(name) {
    if (!name) return '';
    return String(name)
      .trim()
      .replace(/\s+\+\d+$/, '')                 // Treat +N items as base item
      .replace(/\s*\(Exaltation\)\s*$/i, '')    // Normalize Exaltation augs to base item for lookup
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeItemName(name) {
    return stripItemDecorators(name).replace(/[`’‘]/g, "'");
  }

  function getWikiLookupName(name) {
    const rawBase = stripItemDecorators(name);
    // Strip "Spell: " or "Song: " prefix for wiki page lookup (e.g. "Spell: Death Pact" -> "Death Pact")
    return rawBase.replace(/^(?:Spell|Song):\s+/i, '').trim();
  }

  function normalizeKey(name) {
    return normalizeItemName(name).toLowerCase();
  }

  function locationBucket(loc) {
    if (!loc) return 'Other';
    const base = loc.split('-')[0].trim();
    if (/^General\s*\d+/i.test(base)) return 'Bags';
    if (/^Bank\s*\d+/i.test(base)) return 'Bank';
    if (/^SharedBank/i.test(base)) return 'Shared Bank';
    if (/^Hoard/i.test(base)) return "Dragon's Hoard";
    if (/^Personal/i.test(base)) return 'Tradeskill Depot';
    if (/^Equipment/i.test(base)) return 'Equipment';
    if (/^Augmentation/i.test(base)) return 'Augmentation';
    if (/^Activated/i.test(base)) return 'Activated';
    if (/^KeyRing/i.test(base)) return 'KeyRing';
    return 'Equipped';
  }

  function formatLocation(loc, isExaltation) {
    if (!loc) return '';
    const raw = loc.trim();

    // General <N>-Slot<M>-Slot<Aug> (exaltation slotted in bag item)
    let m = raw.match(/^General\s*(\d+)-Slot\s*(\d+)-Slot\s*\d+$/i);
    if (m) return `Bag ${m[1]} - Slot ${m[2]} (Exaltation)`;

    // General <N>-Slot<M> -> Bag <N> - Slot <M>
    m = raw.match(/^General\s*(\d+)-Slot\s*(\d+)$/i);
    if (m) return `Bag ${m[1]} - Slot ${m[2]}`;

    // General <N> -> Bag <N>
    m = raw.match(/^General\s*(\d+)$/i);
    if (m) return `Bag ${m[1]}`;

    // Bank<N>-Slot<M>-Slot<Aug> (exaltation slotted in banked item)
    m = raw.match(/^Bank\s*(\d+)-Slot\s*(\d+)-Slot\s*\d+$/i);
    if (m) return `Bank ${m[1]} - Slot ${m[2]} (Exaltation)`;

    // Bank<N>-Slot<M> -> Bank <N> - Slot <M>
    m = raw.match(/^Bank\s*(\d+)-Slot\s*(\d+)$/i);
    if (m) return `Bank ${m[1]} - Slot ${m[2]}`;

    // Bank<N> -> Bank <N>
    m = raw.match(/^Bank\s*(\d+)$/i);
    if (m) return `Bank ${m[1]}`;

    // SharedBank<N>-Slot<M> -> Shared Bank <N> - Slot <M>
    m = raw.match(/^SharedBank\s*(\d+)-Slot\s*(\d+)$/i);
    if (m) return `Shared Bank ${m[1]} - Slot ${m[2]}`;

    m = raw.match(/^SharedBank\s*(\d+)$/i);
    if (m) return `Shared Bank ${m[1]}`;

    // Personal-Depot<N> -> Tradeskill <N>
    m = raw.match(/^Personal-Depot\s*(\d+)$/i);
    if (m) return `Tradeskill ${m[1]}`;

    // Hoard <N> -> Dragon's Hoard <N>
    m = raw.match(/^Hoard\s*(\d+)$/i);
    if (m) return `Dragon's Hoard ${m[1]}`;

    // Equipped aug/exaltation slot e.g. Head-Slot7, Primary-Slot10 -> Equipped - Head (Exaltation)
    m = raw.match(/^([A-Za-z ]+)-Slot\s*(\d+)$/i);
    if (m) {
      const slotName = m[1].trim();
      return isExaltation ? `Equipped - ${slotName} (Exaltation)` : `Equipped - ${slotName} - Slot ${m[2]}`;
    }

    // Standard equipped gear slots (Head, Chest, Primary, Ear, etc.) -> Equipped - <Slot>
    const bucket = locationBucket(raw);
    if (bucket === 'Equipped') {
      return isExaltation ? `Equipped - ${raw} (Exaltation)` : `Equipped - ${raw}`;
    }

    return raw;
  }

  function formatGroupName(row) {
    if (row.bucket === 'Equipped') return 'Equipped';
    if (row.bucket === 'Tradeskill Depot') return 'Tradeskill Depot';
    if (row.bucket === "Dragon's Hoard") return "Dragon's Hoard";
    const m = row.displayLocation.match(/^(Bag \d+|Bank \d+|Shared Bank \d+)/);
    if (m) return m[1];
    return row.bucket;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /* ---------------- IndexedDB Cache ---------------- */

  function openCacheDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(CACHE_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(CACHE_STORE)) {
          db.createObjectStore(CACHE_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function loadAllCache() {
    try {
      const db = await openCacheDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(CACHE_STORE, 'readonly');
        const store = tx.objectStore(CACHE_STORE);
        const req = store.getAll();
        req.onsuccess = () => {
          const now = Date.now();
          for (const rec of req.result || []) {
            if (rec && rec.key && now - (rec.fetchedAt || 0) < CACHE_TTL_MS) {
              state.wikiCache.set(rec.key, rec);
            }
          }
          resolve();
        };
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.warn('IndexedDB unavailable:', err);
    }
  }

  async function saveCacheRecord(record) {
    state.wikiCache.set(record.key, record);
    try {
      const db = await openCacheDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(CACHE_STORE, 'readwrite');
        tx.objectStore(CACHE_STORE).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (err) {
      console.warn('Failed to write cache record:', err);
    }
  }

  async function clearWikiCache() {
    state.wikiCache.clear();
    try {
      const db = await openCacheDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(CACHE_STORE, 'readwrite');
        tx.objectStore(CACHE_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (err) {
      console.warn('Failed to clear cache:', err);
    }
    updateMetaPills();
    renderAll();
  }

  /* ---------------- Inventory Parser ---------------- */

  function parseInventoryText(text, fileName) {
    const lines = text.split(/\r?\n/);
    const rows = [];
    // Identify bag/container parent locations (e.g. "General 1" when "General 1-Slot1" exists)
    const bagParentLocs = new Set();
    for (let i = 0; i < lines.length; i++) {
      const loc = (lines[i].split('\t')[0] || '').trim();
      const slotMatch = loc.match(/^((?:General\s*\d+|Bank\s*\d+|SharedBank\s*\d+))-Slot\d+$/i);
      if (slotMatch) bagParentLocs.add(slotMatch[1].toLowerCase());
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trimEnd();
      if (!line) continue;
      const cols = line.split('\t');
      if (i === 0 && cols[0] === 'Location' && cols[1] === 'Name') continue;
      if (cols.length < 3) continue;
      const location = (cols[0] || '').trim();
      const name = (cols[1] || '').trim();
      const id = Number.parseInt(cols[2], 10) || 0;
      const count = cols.length >= 4 && cols[3].trim() !== '' ? (Number.parseInt(cols[3], 10) || 0) : 1;
      const slots = cols.length >= 5 ? (Number.parseInt(cols[4], 10) || 0) : 0;

      if (!name || name === 'Empty' || id === 0) continue;

      const baseName = normalizeItemName(name);
      const wikiLookupName = getWikiLookupName(name);
      const key = baseName.toLowerCase();
      const isExaltation = /\(Exaltation\)\s*$/i.test(name);
      const isSpell = /^(?:Spell|Song):\s+/i.test(baseName);
      rows.push({
        idx: rows.length,
        location,
        displayLocation: formatLocation(location, isExaltation),
        bucket: locationBucket(location),
        name,
        baseName,
        wikiLookupName,
        key,
        id,
        count,
        slots,
        isUpgraded: /\s+\+\d+$/.test(name),
        isExaltation,
        isSpell,
        isBagParent: bagParentLocs.has(location.toLowerCase()),
        isDepotItem: /^Personal-Depot/i.test(location),
      });
    }

    // Parse character and server from filename e.g. Character_server-Inventory.txt
    const match = (fileName || '').match(/^([^_]+)_([^-]+)-Inventory\.txt$/i);
    state.fileName = fileName || 'Imported Inventory';
    state.charName = match ? match[1] : (fileName || 'Unknown');
    state.serverName = match ? match[2] : '';
    state.loadedAt = new Date().toISOString();
    state.rawRows = rows;

    // Persist last inventory per-browser (localStorage)
    try {
      localStorage.setItem(STORAGE_LAST_INV, JSON.stringify({
        fileName: state.fileName,
        charName: state.charName,
        serverName: state.serverName,
        loadedAt: state.loadedAt,
        text,
      }));
    } catch (_) {
      // Ignore quota errors
    }

    populateLocationFilter();
    updateCharInfo();
    el.rescanBtn.disabled = rows.length === 0;
    el.exportCsvBtn.disabled = rows.length === 0;
    renderAll();
    startWikiScan();
  }

  /* ---------------- Evaluation Engine ---------------- */

  function evaluateRow(row) {
    const ref = state.refData;
    const wiki = state.wikiCache.get(row.key);

    const tags = [];
    const details = [];

    const epicHits = ref.epic?.[row.key] || [];
    if (epicHits.length) {
      tags.push('Epic');
      details.push(`Epic: ${epicHits.slice(0, 3).join(', ')}${epicHits.length > 3 ? ` (+${epicHits.length - 3})` : ''}`);
    }

    const skyHits = ref.sky?.[row.key] || [];
    if (skyHits.length) {
      tags.push('Sky');
      details.push(`Sky: ${skyHits.slice(0, 2).join(', ')}${skyHits.length > 2 ? ` (+${skyHits.length - 2})` : ''}`);
    }

    const raceHits = ref.race?.[row.key] || [];
    if (raceHits.length) {
      tags.push('Race');
      details.push(`Race Unlock: ${raceHits.join(', ')}`);
    }

    const tsGuideHits = ref.tradeskill?.[row.key] || [];
    const wikiTsHits = wiki?.tradeskills || [];
    const depotHits = row.isDepotItem ? ['Personal Tradeskill Depot'] : [];
    if (tsGuideHits.length || wikiTsHits.length || depotHits.length) {
      tags.push('Tradeskill');
      const combined = [...new Set([...tsGuideHits, ...wikiTsHits, ...depotHits])];
      details.push(`Tradeskill: ${combined.slice(0, 3).join(', ')}${combined.length > 3 ? ` (+${combined.length - 3})` : ''}`);
    }

    const wikiQuests = wiki?.quests || [];
    if (wikiQuests.length) {
      tags.push('Quest');
      const srcLabel = wiki?.source === 'p99' ? ' (P99)' : '';
      details.push(`Quests${srcLabel}: ${wikiQuests.slice(0, 3).join(', ')}${wikiQuests.length > 3 ? ` (+${wikiQuests.length - 3})` : ''}`);
    }

    const wikiEffects = wiki?.effects || [];
    if (wikiEffects.length) {
      tags.push('Effect');
      const srcLabel = wiki?.source === 'p99' ? ' (P99)' : '';
      details.push(`Effect${srcLabel}: ${wikiEffects.slice(0, 2).join('; ')}`);
    }

    const wikiReagents = wiki?.reagents || [];
    if (wikiReagents.length) {
      tags.push('Reagents');
      const srcLabel = wiki?.source === 'p99' ? ' (P99)' : '';
      details.push(`Reagent${srcLabel}: ${wikiReagents.slice(0, 2).join('; ')}`);
    }

    if (row.isSpell) {
      tags.push('Spell');
      details.push('Spell / Song Scroll');
    }

    // Category tags: Key, Container, Food/Drink, Void Fragment, Mote
    const isKey = row.bucket === 'KeyRing' || /\b(?:Key|Keyring)\b/i.test(row.baseName) || Boolean(wiki?.isKey);
    if (isKey) {
      tags.push('Key');
      details.push(row.bucket === 'KeyRing' ? 'KeyRing item' : 'Key');
    }

    const isContainer = row.isBagParent || Boolean(wiki?.isContainer);
    if (isContainer) {
      tags.push('Container');
      details.push(row.isBagParent ? 'Equipped/Bank Bag Container' : 'Container');
    }

    const isFoodDrink = Boolean(wiki?.isFoodDrink);
    if (isFoodDrink) {
      tags.push('Food/Drink');
      details.push(wiki?.foodDrinkNote || 'Food / Drink');
    }

    if (/\bVoid Fragment\b/i.test(row.baseName)) {
      tags.push('Void Fragment');
      details.push('Void Fragment');
    }

    if (/\bMotes?\b/i.test(row.baseName)) {
      tags.push('Mote');
      details.push('Mote');
    }

    // Separate Weapons (has Ratio = DMG / Delay) from other Equipment; flag Possible BIS if Ratio > 0.8
    const hasRatio = Boolean(wiki?.weaponRatio && wiki.weaponRatio > 0);
    if (hasRatio) {
      const ratioStr = wiki.weaponRatio.toFixed(3);
      if (wiki.weaponRatio > 0.8) {
        tags.push('Possible BIS');
        details.push(`Possible BIS (Ratio ${ratioStr} > 0.8)`);
      }
      tags.push('Weapon');
      details.push(`Weapon: DMG ${wiki.weaponDmg} / Delay ${wiki.weaponDelay} (Ratio ${ratioStr})`);
    } else if (!isContainer && (wiki?.isEquipment || wiki?.isBardInstrument || row.bucket === 'Equipment' || row.bucket === 'Equipped')) {
      tags.push('Equipment');
      details.push(wiki?.isBardInstrument ? 'Bard Instrument' : 'Equipment');
    }

    if (tags.length === 0) {
      if (!wiki) {
        tags.push('Pending');
      } else if (wiki.found) {
        tags.push('Sell');
      } else {
        tags.push('Unknown');
      }
    }

    return {
      ...row,
      tags,
      details,
      wiki: wiki || null,
      epicHits,
      skyHits,
      raceHits,
      tsGuideHits,
    };
  }

  /* ---------------- EQLWiki Live Lookup Engine ---------------- */

  async function batchQueryWikiTitles(titles) {
    const url = new URL(WIKI_API);
    url.searchParams.set('action', 'query');
    url.searchParams.set('titles', titles.join('|'));
    url.searchParams.set('redirects', '1');
    url.searchParams.set('format', 'json');
    url.searchParams.set('origin', '*');

    const resp = await fetch(url.toString());
    if (!resp.ok) throw new Error(`Wiki batch query HTTP ${resp.status}`);
    return resp.json();
  }

  async function fetchWikiPageDetails(canonicalTitle) {
    const url = new URL(WIKI_API);
    url.searchParams.set('action', 'parse');
    url.searchParams.set('page', canonicalTitle);
    url.searchParams.set('prop', 'text|wikitext|categories');
    url.searchParams.set('format', 'json');
    url.searchParams.set('origin', '*');

    const resp = await fetch(url.toString());
    if (!resp.ok) throw new Error(`Wiki parse HTTP ${resp.status}`);
    const data = await resp.json();
    if (data.error || !data.parse) {
      return { found: false, canonicalTitle, quests: [], tradeskills: [], effects: [], reagents: [] };
    }

    const html = data.parse.text?.['*'] || '';
    const wikitext = data.parse.wikitext?.['*'] || '';
    const categories = (data.parse.categories || []).map(c => (c['*'] || '').replace(/_/g, ' '));

    const doc = new DOMParser().parseFromString(html, 'text/html');

    // Helper: extract non-empty links from a section heading id (e.g. Related_quests, Tradeskill_recipes)
    function extractSectionLinks(headingId) {
      const target = doc.getElementById(headingId);
      if (!target) return [];
      const headingWrap = target.closest('.mw-heading') || target.closest('h2, h3') || target;
      const items = [];
      let sib = headingWrap.nextElementSibling;
      while (
        sib &&
        !sib.classList.contains('mw-heading') &&
        !/^H[1-3]$/.test(sib.tagName) &&
        sib.id !== 'catlinks' &&
        !sib.classList.contains('catlinks') &&
        !sib.classList.contains('printfooter')
      ) {
        if (!sib.classList.contains('esec') && !sib.querySelector('.esec')) {
          for (const a of sib.querySelectorAll('a')) {
            const href = a.getAttribute('href') || '';
            if (href.startsWith('/Category:') || href.startsWith('/Special:')) continue;
            const label = (a.textContent || '').trim();
            if (label && !items.includes(label)) items.push(label);
          }
        }
        sib = sib.nextElementSibling;
      }
      return items;
    }

    const quests = extractSectionLinks('Related_quests');
    const tradeskills = extractSectionLinks('Tradeskill_recipes');

    // Supplement tradeskills & quests from wiki categories (e.g. "Baking Ingredient", "Tradeskill Containers", "Quest Items")
    for (const cat of categories) {
      if ((/Ingredient$/i.test(cat) || /Tradeskill/i.test(cat)) && !tradeskills.includes(cat)) {
        tradeskills.push(cat);
      }
      if (/^Quest Items?$/i.test(cat) && quests.length === 0) {
        quests.push(cat);
      }
    }

    // Check statsblock for QUEST ITEM / Quest / TRADESKILL / Container / Food & Drink flags
    const statsMatch = wikitext.match(/\|\s*statsblock\s*=\s*([\s\S]*?)(?:\n\s*\||\}\})/);
    const statsText = statsMatch ? statsMatch[1] : '';
    const statsLines = statsText.split(/<br\s*\/?>|\r?\n/i).map(s => s.replace(/<[^>]+>/g, '').trim()).filter(Boolean);

    if (statsLines.some(l => /\bQUEST ITEM\b/i.test(l) || /^Quest$/i.test(l) || /^Quest\s*,/i.test(l) || /,\s*Quest$/i.test(l))) {
      if (!quests.includes('Quest Item flag')) quests.push('Quest Item flag');
    }
    if (statsLines.some(l => /\bTRADESKILL\b/i.test(l) || /used in tradeskills/i.test(l))) {
      if (!tradeskills.includes('Tradeskill Item flag')) tradeskills.push('Tradeskill Item flag');
    }

    const plainLines = (doc.body?.textContent || '').split(/\r?\n/);
    const isKey = categories.some(c => /^Keys$/i.test(c));
    const isContainer = categories.some(c => /Containers?$/i.test(c)) || /Capacity:\s*\d+/i.test(statsText);
    const foodRegex = /This is a (?:meal|snack|banquet|feast|drink|whistle wetter|refreshing drink|miraculous|hearty|filling)/i;
    const foodLine =
      statsLines.find(l => foodRegex.test(l)) ||
      plainLines.map(l => l.replace(/\s+/g, ' ').trim()).find(l => foodRegex.test(l) && l.length <= 160);
    const isFoodDrink = Boolean(foodLine) || categories.some(c => /^(?:Food|Drink|Alcohol)$/i.test(c));
    const foodDrinkNote = foodLine || (categories.find(c => /^(?:Food|Drink|Alcohol)$/i.test(c)) || '');

    // Weapon DMG / Atk Delay -> Ratio, and non-weapon Equipment detection
    const dmgMatch = statsText.match(/\bDMG:\s*(\d+)/i);
    const delayMatch = statsText.match(/Atk\s*Delay:\s*(\d+)/i);
    const weaponDmg = dmgMatch ? Number.parseInt(dmgMatch[1], 10) : 0;
    const weaponDelay = delayMatch ? Number.parseInt(delayMatch[1], 10) : 0;
    const weaponRatio = (weaponDmg > 0 && weaponDelay > 0) ? (weaponDmg / weaponDelay) : 0;
    const hasEquipSlot = /\bSlot:\s*[A-Z]/i.test(statsText) && !/\bSlot:\s*AMMO\b/i.test(statsText);
    const isBardInstrument = categories.some(c => /^Bard Instruments?$/i.test(c));
    const isEquipment = weaponRatio === 0 && !isContainer && (hasEquipSlot || isBardInstrument || categories.some(c => /Equipment$/i.test(c)));

    // Extract Focus, Worn, and Clicky effects
    const effects = [];

    // 1) Focus Effect from template field |focus_effect = ...
    const focusMatch = wikitext.match(/\|\s*focus_effect\s*=\s*([^\n|}]+)/i);
    if (focusMatch) {
      const val = focusMatch[1].replace(/\[\[([^|\]]+)(?:\|[^\]]+)?\]\]/g, '$1').trim();
      if (val && !/^none$/i.test(val)) {
        effects.push(`Focus: ${val}`);
      }
    }

    // 2) Effect lines from statsblock (Worn, Clicky / Must Equip / Any Slot, etc.)
    const effRegex = /Effect:\s*([^\n]+)/gi;
    let m;
    while ((m = effRegex.exec(wikitext)) !== null) {
      const cleaned = m[1]
        .split(/<br\s*\/?>/i)[0]
        .replace(/<[^>]+>/g, '')
        .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$2')
        .replace(/\[\[([^\]]+)\]\]/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
      if (cleaned && !effects.includes(cleaned)) {
        effects.push(cleaned);
      }
    }

    // 3) Fallback effect categories (includes Focus Items, Worn Effects, Clickies)
    if (effects.length === 0) {
      for (const cat of categories) {
        if (/Worn Effects|Clickies|Focus (?:Effect|Item)s?/i.test(cat)) {
          effects.push(cat);
        }
      }
    }

    // 4) Spell Reagents (e.g. "Used as a reagent for Enduring Breath", "Reagent for Symbol spells", "reagent for the spell Levitate")
    const reagents = [];
    for (const rawLine of plainLines) {
      const line = rawLine.replace(/\s+/g, ' ').trim();
      if (/\breagent\s+for\b/i.test(line) && line.length <= 220 && !reagents.includes(line)) {
        reagents.push(line);
      }
    }
    if (reagents.length === 0) {
      for (const cat of categories) {
        if (/Reagents?$/i.test(cat)) reagents.push(cat);
      }
    }

    return {
      found: true,
      source: 'eqlwiki',
      canonicalTitle: data.parse.title || canonicalTitle,
      quests,
      tradeskills,
      effects,
      reagents,
      isKey,
      isContainer,
      isFoodDrink,
      foodDrinkNote,
      weaponDmg,
      weaponDelay,
      weaponRatio,
      isEquipment,
      isBardInstrument,
    };
  }

  async function fetchP99PageDetails(itemName) {
    if (!state.proxyBaseUrl) return { found: false, source: 'p99', p99Checked: true, canonicalTitle: itemName, quests: [], tradeskills: [], effects: [], reagents: [] };
    const resp = await fetch(`${state.proxyBaseUrl}/p99?page=${encodeURIComponent(itemName)}`);
    if (!resp.ok) return { found: false, source: 'p99', p99Checked: true, canonicalTitle: itemName, quests: [], tradeskills: [], effects: [], reagents: [] };
    const data = await resp.json();
    if (!data.found || !data.html) {
      return { found: false, source: 'p99', p99Checked: true, canonicalTitle: itemName, quests: [], tradeskills: [], effects: [], reagents: [] };
    }

    const doc = new DOMParser().parseFromString(data.html, 'text/html');
    // Check if MediaWiki returned a "noarticletext" page
    if (doc.querySelector('.noarticletext')) {
      return { found: false, source: 'p99', p99Checked: true, canonicalTitle: itemName, quests: [], tradeskills: [], effects: [], reagents: [] };
    }

    function extractSectionLinks(headingId) {
      const target = doc.getElementById(headingId);
      if (!target) return [];
      const headingWrap = target.closest('.mw-heading') || target.closest('h2, h3') || target;
      const items = [];
      let sib = headingWrap.nextElementSibling;
      while (
        sib &&
        !sib.classList.contains('mw-heading') &&
        !/^H[1-3]$/.test(sib.tagName) &&
        sib.id !== 'catlinks' &&
        !sib.classList.contains('catlinks') &&
        !sib.classList.contains('printfooter')
      ) {
        if (!sib.classList.contains('esec') && !sib.querySelector('.esec')) {
          for (const a of sib.querySelectorAll('a')) {
            const href = a.getAttribute('href') || '';
            if (href.startsWith('/Category:') || href.startsWith('/Special:')) continue;
            const label = (a.textContent || '').trim();
            if (label && !items.includes(label)) items.push(label);
          }
        }
        sib = sib.nextElementSibling;
      }
      return items;
    }

    const quests = extractSectionLinks('Related_quests');
    const tradeskills = extractSectionLinks('Tradeskill_recipes');

    // Also inspect P99 categories (#catlinks) for Tradeskill Containers / Ingredients / Quest Items / Effects
    const p99Categories = [...doc.querySelectorAll('#catlinks a, .catlinks a')]
      .map(a => (a.textContent || '').trim())
      .filter(Boolean);
    for (const cat of p99Categories) {
      if ((/Ingredient$/i.test(cat) || /Tradeskill/i.test(cat)) && !tradeskills.includes(cat)) {
        tradeskills.push(cat);
      }
      if (/^Quest Items?$/i.test(cat) && quests.length === 0) {
        quests.push(cat);
      }
    }

    // Extract Effect, Reagent, Quest/Tradeskill/Container/Food flags from P99 page text
    const effects = [];
    const reagents = [];
    let p99IsContainer = p99Categories.some(c => /Containers?$/i.test(c));
    let p99IsKey = p99Categories.some(c => /^Keys$/i.test(c));
    let p99FoodNote = p99Categories.find(c => /^(?:Food|Drink|Alcohol)$/i.test(c)) || '';
    let p99Dmg = 0;
    let p99Delay = 0;
    let p99HasEquipSlot = false;
    const contentEl = doc.getElementById('mw-content-text') || doc.body;
    const textLines = (contentEl.innerText || contentEl.textContent || '').split(/\r?\n/);
    for (const rawLine of textLines) {
      const line = rawLine.replace(/\s+/g, ' ').trim();
      const m = line.match(/Effect:\s*(.+)/i);
      if (m) {
        const cleaned = m[1].trim();
        if (cleaned && !effects.includes(cleaned)) effects.push(cleaned);
      }
      if (/\breagent\s+for\b/i.test(line) && line.length <= 220 && !reagents.includes(line)) {
        reagents.push(line);
      }
      if (/\bQUEST ITEM\b/.test(line) || /^Quest$/i.test(line)) {
        if (!quests.includes('Quest Item flag')) quests.push('Quest Item flag');
      }
      if (/used in tradeskills/i.test(line)) {
        if (!tradeskills.includes('Tradeskill Item flag')) tradeskills.push('Tradeskill Item flag');
      }
      if (/Capacity:\s*\d+/i.test(line)) p99IsContainer = true;
      if (!p99FoodNote && /This is a (?:meal|snack|banquet|feast|drink|whistle wetter|refreshing drink|miraculous)/i.test(line)) {
        p99FoodNote = line;
      }
      if (!p99Dmg) {
        const dm = line.match(/\bDMG:\s*(\d+)/i);
        if (dm) p99Dmg = Number.parseInt(dm[1], 10);
      }
      if (!p99Delay) {
        const dlm = line.match(/Atk\s*Delay:\s*(\d+)/i);
        if (dlm) p99Delay = Number.parseInt(dlm[1], 10);
      }
      if (/\bSlot:\s*[A-Z]/i.test(line) && !/\bSlot:\s*AMMO\b/i.test(line)) p99HasEquipSlot = true;
    }
    const p99Ratio = (p99Dmg > 0 && p99Delay > 0) ? (p99Dmg / p99Delay) : 0;
    const p99IsEquipment = p99Ratio === 0 && !p99IsContainer && (p99HasEquipSlot || p99Categories.some(c => /Equipment$/i.test(c)));
    if (effects.length === 0) {
      for (const cat of p99Categories) {
        if (/Worn Effects|Clickies|Focus (?:Effect|Item)s?/i.test(cat) && !effects.includes(cat)) {
          effects.push(cat);
        }
      }
    }
    if (reagents.length === 0) {
      for (const cat of p99Categories) {
        if (/Reagents?$/i.test(cat) && !reagents.includes(cat)) reagents.push(cat);
      }
    }

    const titleEl = doc.getElementById('firstHeading');
    const canonicalTitle = (titleEl?.textContent || itemName).trim();

    return {
      found: true,
      source: 'p99',
      p99Checked: true,
      canonicalTitle,
      quests,
      tradeskills,
      effects,
      reagents,
      isKey: p99IsKey,
      isContainer: p99IsContainer,
      isFoodDrink: Boolean(p99FoodNote),
      foodDrinkNote: p99FoodNote,
      weaponDmg: p99Dmg,
      weaponDelay: p99Delay,
      weaponRatio: p99Ratio,
      isEquipment: p99IsEquipment,
    };
  }

  async function fetchLucyFlags(itemId) {
    if (!itemId || !state.lucyFallbackEnabled || !state.proxyBaseUrl) return null;
    try {
      const resp = await fetch(`${state.proxyBaseUrl}/lucy?id=${encodeURIComponent(itemId)}`);
      if (!resp.ok) return null;
      return await resp.json();
    } catch (_) {
      return null;
    }
  }

  function hasStaticRefHit(key) {
    const ref = state.refData;
    return Boolean(
      ref.epic?.[key]?.length ||
      ref.sky?.[key]?.length ||
      ref.race?.[key]?.length ||
      ref.tradeskill?.[key]?.length
    );
  }

  function needsP99CrossRef(key, rec) {
    if ((!state.p99FallbackEnabled && !state.lucyFallbackEnabled) || !rec || rec.p99Checked) return false;
    // Cross-reference if not found on eqlwiki OR if it would currently be marked "Sell" (no hits anywhere)
    if (!rec.found) return true;
    const hasWikiHit = Boolean(
      rec.quests?.length || rec.tradeskills?.length || rec.effects?.length || rec.reagents?.length ||
      rec.isKey || rec.isContainer || rec.isFoodDrink || (rec.weaponRatio && rec.weaponRatio > 0) || rec.isEquipment
    );
    return !hasWikiHit && !hasStaticRefHit(key);
  }

  function mergeWithP99(existing, p99, lucy) {
    const base = existing && existing.found ? existing : (p99 || { found: false, quests: [], tradeskills: [], effects: [], reagents: [] });
    const quests = [...new Set([...(existing?.quests || []), ...(p99?.quests || [])])];
    const tradeskills = [...new Set([...(existing?.tradeskills || []), ...(p99?.tradeskills || [])])];
    const effects = [...new Set([...(existing?.effects || []), ...(p99?.effects || [])])];
    const reagents = [...new Set([...(existing?.reagents || []), ...(p99?.reagents || [])])];
    let isKey = Boolean(existing?.isKey || p99?.isKey);
    let isContainer = Boolean(existing?.isContainer || p99?.isContainer);
    let isFoodDrink = Boolean(existing?.isFoodDrink || p99?.isFoodDrink);
    const foodDrinkNote = existing?.foodDrinkNote || p99?.foodDrinkNote || '';
    let weaponDmg = existing?.weaponDmg || p99?.weaponDmg || 0;
    let weaponDelay = existing?.weaponDelay || p99?.weaponDelay || 0;
    let isEquipment = Boolean(existing?.isEquipment || p99?.isEquipment);

    if (lucy?.found) {
      if (Array.isArray(lucy.allakhazamQuests) && lucy.allakhazamQuests.length) {
        for (const qn of lucy.allakhazamQuests) {
          if (qn && !quests.includes(qn)) quests.push(qn);
        }
      } else if (lucy.questFlag && !quests.includes('Quest Item (Allakhazam/Lucy)')) {
        quests.push('Quest Item (Allakhazam/Lucy)');
      }
      if (lucy.tradeskillFlag && !tradeskills.includes('Used in Tradeskills (Allakhazam/Lucy)')) {
        tradeskills.push('Used in Tradeskills (Allakhazam/Lucy)');
      }
      if (lucy.containerFlag) isContainer = true;
      if (lucy.foodDrinkFlag) isFoodDrink = true;
      if (!weaponDmg && lucy.weaponDmg) weaponDmg = lucy.weaponDmg;
      if (!weaponDelay && lucy.weaponDelay) weaponDelay = lucy.weaponDelay;
      if (lucy.hasEquipSlot) isEquipment = true;
    }

    const weaponRatio = (weaponDmg > 0 && weaponDelay > 0) ? (weaponDmg / weaponDelay) : (existing?.weaponRatio || p99?.weaponRatio || 0);
    if (weaponRatio > 0 || isContainer) isEquipment = false;

    const p99Added =
      quests.length > (existing?.quests?.length || 0) ||
      tradeskills.length > (existing?.tradeskills?.length || 0) ||
      effects.length > (existing?.effects?.length || 0) ||
      reagents.length > (existing?.reagents?.length || 0) ||
      (isContainer && !existing?.isContainer) ||
      (isFoodDrink && !existing?.isFoodDrink) ||
      (weaponRatio > 0 && !(existing?.weaponRatio > 0)) ||
      (isEquipment && !existing?.isEquipment);

    return {
      ...base,
      found: Boolean(existing?.found || p99?.found || lucy?.found),
      source: p99Added ? (existing?.found ? 'eqlwiki+p99' : 'p99') : (existing?.source || base.source || 'eqlwiki'),
      p99Checked: true,
      p99Added,
      quests,
      tradeskills,
      effects,
      reagents,
      isKey,
      isContainer,
      isFoodDrink,
      foodDrinkNote,
      weaponDmg,
      weaponDelay,
      weaponRatio,
      isEquipment,
      allakhazamUrl: lucy?.allakhazamUrl || existing?.allakhazamUrl || '',
      fetchedAt: Date.now(),
    };
  }

  async function startWikiScan() {
    if (state.scanning) {
      state.scanAbort = true;
      await new Promise(r => setTimeout(r, 250));
    }

    // Map normalized key -> first seen EQ item ID (for Lucy fallback)
    const idByKey = new Map();
    for (const row of state.rawRows) {
      if (row.id > 0 && !idByKey.has(row.key)) idByKey.set(row.key, row.id);
    }

    // Collect unique uncached items AND previously cached Unknown/Sell items needing P99/Lucy cross-reference
    // Store { primary: wikiLookupName (preserves backticks & strips Spell:), alt: apostrophe-normalized }
    const uniqueMap = new Map();
    const p99Queue = [];
    const p99QueuedKeys = new Set();

    function enqueueP99(key, itemName) {
      if (!p99QueuedKeys.has(key)) {
        p99QueuedKeys.add(key);
        p99Queue.push({ key, itemName, itemId: idByKey.get(key) || 0 });
      }
    }

    for (const row of state.rawRows) {
      const cached = state.wikiCache.get(row.key);
      if (!cached && !uniqueMap.has(row.key)) {
        const alt = row.wikiLookupName.replace(/[`’‘]/g, "'");
        uniqueMap.set(row.key, { primary: row.wikiLookupName, alt: alt !== row.wikiLookupName ? alt : '' });
      } else if (needsP99CrossRef(row.key, cached) && !uniqueMap.has(row.key)) {
        enqueueP99(row.key, row.wikiLookupName);
      }
    }

    const missingKeys = [...uniqueMap.keys()];
    if (missingKeys.length === 0 && p99Queue.length === 0) {
      el.progressWrap.hidden = true;
      el.pauseScanBtn.hidden = true;
      return;
    }

    state.scanning = true;
    state.scanPaused = false;
    state.scanAbort = false;
    el.progressWrap.hidden = false;
    el.pauseScanBtn.hidden = false;
    el.pauseScanBtn.textContent = 'Pause Wiki Scan';

    let total = missingKeys.length + p99Queue.length;
    let completed = 0;

    function updateProgress(msg) {
      const pct = total > 0 ? Math.round((completed / total) * 100) : 100;
      el.progressBarFill.style.width = `${pct}%`;
      el.progressBarFill.parentElement.setAttribute('aria-valuenow', String(pct));
      el.progressText.textContent = msg;
    }

    try {
      // Phase 1: Batch existence check (25 items per request, querying both backtick and apostrophe spellings if different)
      updateProgress(`Checking ${total} unique items on eqlwiki.com…`);
      const existingToParse = []; // { key, canonicalTitle, itemName }
      const BATCH_SIZE = 25;

      for (let i = 0; i < missingKeys.length; i += BATCH_SIZE) {
        if (state.scanAbort) return;
        while (state.scanPaused && !state.scanAbort) {
          await new Promise(r => setTimeout(r, 200));
        }

        const batchKeys = missingKeys.slice(i, i + BATCH_SIZE);
        const batchTitles = [];
        for (const k of batchKeys) {
          const entry = uniqueMap.get(k);
          batchTitles.push(entry.primary);
          if (entry.alt) batchTitles.push(entry.alt);
        }
        const res = await batchQueryWikiTitles(batchTitles);

        // Build normalization + redirect maps
        const normMap = new Map();
        for (const n of res.query?.normalized || []) normMap.set(n.from, n.to);
        const redirMap = new Map();
        for (const r of res.query?.redirects || []) redirMap.set(r.from, r.to);

        const pagesByTitle = new Map();
        for (const p of Object.values(res.query?.pages || {})) {
          pagesByTitle.set(p.title, p);
        }

        function resolveCandidate(title) {
          if (!title) return null;
          let resolved = normMap.get(title) || title;
          let hops = 0;
          while (redirMap.has(resolved) && hops < 5) {
            resolved = redirMap.get(resolved);
            hops++;
          }
          const pg = pagesByTitle.get(resolved);
          return (pg && pg.missing === undefined) ? pg : null;
        }

        for (const k of batchKeys) {
          const entry = uniqueMap.get(k);
          const page = resolveCandidate(entry.primary) || resolveCandidate(entry.alt);
          if (!page) {
            if (state.p99FallbackEnabled || state.lucyFallbackEnabled) {
              enqueueP99(k, entry.primary);
            } else {
              // Not found on eqlwiki
              await saveCacheRecord({
                key: k,
                found: false,
                source: 'eqlwiki',
                p99Checked: false,
                canonicalTitle: entry.primary,
                quests: [],
                tradeskills: [],
                effects: [],
                reagents: [],
                fetchedAt: Date.now(),
              });
              completed++;
            }
          } else {
            existingToParse.push({ key: k, canonicalTitle: page.title, itemName: entry.primary });
          }
        }
        updateProgress(`Existence check: ${Math.min(i + BATCH_SIZE, total)} / ${total} checked (${existingToParse.length} wiki pages to parse)…`);
        updateMetaPills();
        renderAll();
      }

      // Phase 2: Parse existing pages politely (concurrency = 3)
      const CONCURRENCY = 3;
      let cursor = 0;
      let renderThrottle = 0;

      async function worker() {
        while (cursor < existingToParse.length && !state.scanAbort) {
          while (state.scanPaused && !state.scanAbort) {
            await new Promise(r => setTimeout(r, 200));
          }
          const job = existingToParse[cursor++];
          if (!job) break;
          try {
            const parsed = await fetchWikiPageDetails(job.canonicalTitle);
            const rec = {
              key: job.key,
              ...parsed,
              p99Checked: false,
              fetchedAt: Date.now(),
            };
            await saveCacheRecord(rec);
            if (needsP99CrossRef(job.key, rec)) {
              enqueueP99(job.key, job.itemName || job.canonicalTitle);
              total++;
            }
          } catch (err) {
            console.warn(`Wiki parse failed for ${job.canonicalTitle}:`, err);
          }
          completed++;
          updateProgress(`Scanning eqlwiki.com: ${completed} / ${total} unique items (${state.wikiCache.size} cached)`);
          renderThrottle++;
          if (renderThrottle % 5 === 0 || completed === total) {
            updateMetaPills();
            renderAll();
          }
          await new Promise(r => setTimeout(r, 120));
        }
      }

      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

      // Phase 3: Local P99 Wiki + Lucy cross-reference for Unknown items AND Sell candidates
      if ((state.p99FallbackEnabled || state.lucyFallbackEnabled) && p99Queue.length > 0 && !state.scanAbort) {
        let p99Cursor = 0;
        async function p99Worker() {
          while (p99Cursor < p99Queue.length && !state.scanAbort) {
            while (state.scanPaused && !state.scanAbort) {
              await new Promise(r => setTimeout(r, 200));
            }
            const job = p99Queue[p99Cursor++];
            if (!job) break;
            try {
              const p99Data = state.p99FallbackEnabled ? await fetchP99PageDetails(job.itemName) : null;
              const existing = state.wikiCache.get(job.key);
              const preMerged = mergeWithP99(existing, p99Data, null);
              const stillEmpty = !preMerged.quests?.length && !preMerged.tradeskills?.length && !preMerged.effects?.length && !preMerged.reagents?.length && !preMerged.isContainer && !preMerged.isFoodDrink;
              const lucyData = (stillEmpty && state.lucyFallbackEnabled && job.itemId) ? await fetchLucyFlags(job.itemId) : null;
              const merged = mergeWithP99(existing, p99Data, lucyData);
              await saveCacheRecord({ key: job.key, ...merged });
            } catch (err) {
              console.warn(`P99/Lucy cross-reference failed for ${job.itemName}:`, err);
            }
            completed++;
            updateProgress(`Cross-referencing P99 & Lucy: ${completed} / ${total} checks`);
            updateMetaPills();
            renderAll();
            await new Promise(r => setTimeout(r, 150));
          }
        }
        await Promise.all(Array.from({ length: 2 }, () => p99Worker()));
      }
    } catch (err) {
      el.progressText.textContent = `Wiki scan paused due to network error: ${err.message}. Click "Re-scan Uncached" to retry.`;
    } finally {
      state.scanning = false;
      el.pauseScanBtn.hidden = true;
      updateMetaPills();
      renderAll();
      if (!state.scanAbort && completed >= total) {
        updateProgress(`Wiki scan complete — ${total} items indexed and cached locally.`);
        setTimeout(() => {
          if (!state.scanning) el.progressWrap.hidden = true;
        }, 3500);
      }
    }
  }

  /* ---------------- UI Rendering ---------------- */

  function updateMetaPills() {
    const c = state.refData.counts || {};
    const gen = state.refData.generatedAt ? new Date(state.refData.generatedAt).toLocaleDateString() : 'unknown';
    el.refStatusPill.textContent = `Ref snapshot (${gen}): ${c.epic || 0} Epic · ${c.sky || 0} Sky · ${c.race || 0} Race · ${c.tradeskill || 0} TS`;
    const fallbackLabel = (state.p99FallbackEnabled && state.lucyFallbackEnabled)
      ? ' · P99 + Lucy active'
      : (state.p99FallbackEnabled ? ' · P99 fallback active' : '');
    el.cacheStatusPill.textContent = `Wiki cache: ${state.wikiCache.size} items${fallbackLabel}`;
  }

  function updateCharInfo() {
    if (!state.rawRows.length) {
      el.charInfo.innerHTML = 'No inventory loaded yet. Link or drop your <code>*-Inventory.txt</code> file to begin.';
      return;
    }
    const serverPart = state.serverName ? ` (${escapeHtml(state.serverName)})` : '';
    const linkedBadge = state.fileHandle ? ' · <em>Linked for 1-click refresh</em>' : '';
    const when = state.loadedAt ? new Date(state.loadedAt).toLocaleTimeString() : '';
    el.charInfo.innerHTML = `Loaded <strong>${escapeHtml(state.charName)}</strong>${serverPart} — ${state.rawRows.length} items from <code>${escapeHtml(state.fileName)}</code> at ${escapeHtml(when)}${linkedBadge}`;
  }

  function populateLocationFilter() {
    const buckets = new Set(state.rawRows.map(r => r.bucket));
    const ordered = ['Equipped', 'Bags', 'Bank', 'Shared Bank', 'Tradeskill Depot', "Dragon's Hoard", 'Equipment', 'Augmentation', 'Activated', 'KeyRing', 'Other']
      .filter(b => buckets.has(b));
    el.locationSelect.innerHTML = '<option value="ALL">All Locations</option>' +
      ordered.map(b => `<option value="${escapeHtml(b)}">${escapeHtml(b)}</option>`).join('');
    if (!buckets.has(state.filterLocation)) state.filterLocation = 'ALL';
    el.locationSelect.value = state.filterLocation;
  }

  function getFilteredEvaluatedRows() {
    const evaluated = state.rawRows.map(evaluateRow);

    // Update summary counts across ALL rows (before tag filter)
    const counts = {
      total: evaluated.length, Epic: 0, 'Possible BIS': 0, Sky: 0, Race: 0, Tradeskill: 0, Quest: 0, Effect: 0, Reagents: 0, Spell: 0,
      Key: 0, Container: 0, 'Food/Drink': 0, 'Void Fragment': 0, Mote: 0, Weapon: 0, Equipment: 0, Sell: 0, Unknown: 0,
    };
    for (const r of evaluated) {
      for (const t of r.tags) {
        if (counts[t] !== undefined) counts[t]++;
      }
    }
    document.getElementById('statTotal').textContent = counts.total;
    document.getElementById('statEpic').textContent = counts.Epic;
    document.getElementById('statPossibleBis').textContent = counts['Possible BIS'];
    document.getElementById('statSky').textContent = counts.Sky;
    document.getElementById('statRace').textContent = counts.Race;
    document.getElementById('statTradeskill').textContent = counts.Tradeskill;
    document.getElementById('statQuest').textContent = counts.Quest;
    document.getElementById('statEffect').textContent = counts.Effect;
    document.getElementById('statReagents').textContent = counts.Reagents;
    document.getElementById('statSpell').textContent = counts.Spell;
    document.getElementById('statKey').textContent = counts.Key;
    document.getElementById('statContainer').textContent = counts.Container;
    document.getElementById('statFoodDrink').textContent = counts['Food/Drink'];
    document.getElementById('statVoidFragment').textContent = counts['Void Fragment'];
    document.getElementById('statMote').textContent = counts.Mote;
    document.getElementById('statWeapon').textContent = counts.Weapon;
    document.getElementById('statEquipment').textContent = counts.Equipment;
    document.getElementById('statSell').textContent = counts.Sell;
    document.getElementById('statUnknown').textContent = counts.Unknown;

    const q = state.searchQuery.trim().toLowerCase();

    const filtered = evaluated.filter(r => {
      if (state.filterLocation !== 'ALL' && r.bucket !== state.filterLocation) return false;
      if (state.filterTag === 'KEEP') {
        if (r.tags.includes('Sell') || r.tags.includes('Unknown') || r.tags.includes('Pending')) return false;
      } else if (state.filterTag !== 'ALL') {
        if (!r.tags.includes(state.filterTag)) return false;
      }
      if (q) {
        const hay = `${r.name} ${r.baseName} ${r.id} ${r.location} ${r.displayLocation} ${r.tags.join(' ')} ${r.details.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    // Sort
    const dir = state.sortDir === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      switch (state.sortKey) {
        case 'name': return a.name.localeCompare(b.name) * dir;
        case 'count': return (a.count - b.count) * dir;
        case 'tags': {
          const ai = TAG_ORDER.indexOf(a.tags[0]);
          const bi = TAG_ORDER.indexOf(b.tags[0]);
          return (ai - bi) * dir || a.name.localeCompare(b.name);
        }
        case 'location':
        default:
          return a.displayLocation.localeCompare(b.displayLocation, undefined, { numeric: true }) * dir || a.idx - b.idx;
      }
    });

    return filtered;
  }

  function renderRowHtml(r) {
    const slug = encodeURIComponent((r.wiki?.canonicalTitle || r.wikiLookupName).replace(/ /g, '_'));
    const itemUrl = (r.wiki?.source === 'p99' ? P99_BASE : WIKI_BASE) + slug;
    const normBadges = [];
    if (r.isUpgraded) normBadges.push('<span class="norm-note" title="Evaluated as base item without +N">base lookup</span>');
    if (r.isExaltation) normBadges.push('<span class="norm-note">Exaltation</span>');
    if (r.wiki?.found && (r.wiki?.source === 'p99' || r.wiki?.p99Added)) {
      normBadges.push('<span class="norm-note" title="Cross-referenced via p99.funcamp.net">P99</span>');
    }

    const tagsHtml = r.tags.map(t => `<span class="tag-pill ${escapeHtml(tagCssClass(t))}">${escapeHtml(t === 'Pending' ? 'Scanning…' : t)}</span>`).join('');

    let detailsHtml = '';
    if (r.details.length) {
      detailsHtml = escapeHtml(r.details.join(' · '));
    } else if (r.tags.includes('Sell')) {
      const p99Url = P99_BASE + encodeURIComponent(r.baseName.replace(/ /g, '_'));
      const lucyUrl = LUCY_BASE + encodeURIComponent(r.id);
      const via = r.wiki?.p99Checked
        ? ' (cross-referenced on EQLWiki + P99 + Lucy)'
        : ` — <a href="${p99Url}" target="_blank" rel="noopener" onclick="event.stopPropagation()">P99</a> · <a href="${lucyUrl}" target="_blank" rel="noopener" onclick="event.stopPropagation()">Lucy</a>`;
      detailsHtml = `No keep tags found${via}`;
    } else if (r.tags.includes('Unknown')) {
      const qEnc = encodeURIComponent(r.baseName);
      const p99Url = P99_BASE + encodeURIComponent(r.baseName.replace(/ /g, '_'));
      const lucyUrl = LUCY_BASE + encodeURIComponent(r.id);
      detailsHtml = `Not found on eqlwiki or eqlegendstools.
        <div class="quick-links">
          <a href="${WIKI_BASE}index.php?search=${qEnc}" target="_blank" rel="noopener" onclick="event.stopPropagation()">EQLWiki Search</a>
          <a href="${p99Url}" target="_blank" rel="noopener" onclick="event.stopPropagation()">P99 Wiki</a>
          <a href="${lucyUrl}" target="_blank" rel="noopener" onclick="event.stopPropagation()">Lucy (ID)</a>
          <a href="https://everquest.allakhazam.com/search.html?q=${qEnc}" target="_blank" rel="noopener" onclick="event.stopPropagation()">Allakhazam</a>
          <a href="https://www.google.com/search?q=EverQuest+${qEnc}" target="_blank" rel="noopener" onclick="event.stopPropagation()">Google</a>
        </div>`;
    } else {
      detailsHtml = 'Queued for eqlwiki.com lookup…';
    }

    return `<tr data-row-idx="${r.idx}">
      <td class="loc-cell">${escapeHtml(r.displayLocation)}</td>
      <td>
        <a class="item-name-main" href="${itemUrl}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${escapeHtml(r.name)}</a>
        ${normBadges.join('')}
      </td>
      <td class="num">${r.count}</td>
      <td><div class="tags-cell">${tagsHtml}</div></td>
      <td class="details-cell">${detailsHtml}</td>
    </tr>`;
  }

  function renderAll() {
    if (!state.rawRows.length) {
      el.emptyState.hidden = false;
      el.flatTableWrap.hidden = true;
      el.groupedWrap.hidden = true;
      el.visibleCountText.textContent = 'Showing 0 items';
      return;
    }

    el.emptyState.hidden = true;
    const rows = getFilteredEvaluatedRows();
    el.visibleCountText.textContent = `Showing ${rows.length} of ${state.rawRows.length} items`;

    // Update sort indicators
    document.querySelectorAll('.inv-table th.sortable').forEach(th => {
      th.classList.remove('sort-asc', 'sort-desc');
      if (th.dataset.sort === state.sortKey) {
        th.classList.add(state.sortDir === 'asc' ? 'sort-asc' : 'sort-desc');
      }
    });

    if (state.viewMode === 'flat') {
      el.flatTableWrap.hidden = false;
      el.groupedWrap.hidden = true;
      el.tableBody.innerHTML = rows.map(renderRowHtml).join('');
    } else {
      el.flatTableWrap.hidden = true;
      el.groupedWrap.hidden = false;
      const groups = new Map();
      for (const r of rows) {
        const container = formatGroupName(r);
        if (!groups.has(container)) groups.set(container, []);
        groups.get(container).push(r);
      }
      el.groupedWrap.innerHTML = [...groups.entries()].map(([grpName, grpRows]) => {
        const sellCount = grpRows.filter(x => x.tags.includes('Sell')).length;
        return `<details class="loc-group" open>
          <summary>
            <span>${escapeHtml(grpName)}</span>
            <span class="group-summary-counts">${grpRows.length} ${grpRows.length === 1 ? 'item' : 'items'}${sellCount ? ` · ${sellCount} Sell` : ''}</span>
          </summary>
          <div class="table-wrap" style="border:0;border-radius:0;">
            <table class="inv-table">
              <thead>
                <tr>
                  <th>Location</th>
                  <th>Item Name</th>
                  <th class="num">Qty</th>
                  <th>Tags</th>
                  <th>Details / Why</th>
                </tr>
              </thead>
              <tbody>${grpRows.map(renderRowHtml).join('')}</tbody>
            </table>
          </div>
        </details>`;
      }).join('');
    }
  }

  /* ---------------- Item Detail Dialog ---------------- */

  function openItemDialog(rowIdx) {
    const raw = state.rawRows[rowIdx];
    if (!raw) return;
    const r = evaluateRow(raw);

    el.dlgTitle.textContent = r.name;
    el.dlgSubtitle.textContent = `Location: ${r.displayLocation} · Qty: ${r.count}${r.baseName !== r.name ? ` · Evaluated as: "${r.baseName}"` : ''}`;

    const sections = [];
    sections.push(`<div class="dlg-section">
      <h3>Assigned Tags</h3>
      <div class="tags-cell">${r.tags.map(t => `<span class="tag-pill ${escapeHtml(tagCssClass(t))}">${escapeHtml(t)}</span>`).join('')}</div>
    </div>`);

    if (r.wiki?.weaponRatio > 0) {
      const ratioStr = r.wiki.weaponRatio.toFixed(3);
      sections.push(`<div class="dlg-section"><h3>Weapon Stats</h3><ul><li>DMG: ${r.wiki.weaponDmg} · Atk Delay: ${r.wiki.weaponDelay} · Ratio: <strong>${ratioStr}</strong>${r.wiki.weaponRatio > 0.8 ? ' (Possible BIS &gt; 0.8)' : ''}</li></ul></div>`);
    }
    if (r.epicHits.length) {
      sections.push(`<div class="dlg-section"><h3>Epic Quests (eqlegendstools.com)</h3><ul>${r.epicHits.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`);
    }
    if (r.skyHits.length) {
      sections.push(`<div class="dlg-section"><h3>Plane of Sky (eqlegendstools.com)</h3><ul>${r.skyHits.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`);
    }
    if (r.raceHits.length) {
      sections.push(`<div class="dlg-section"><h3>Race Unlocks (eqlegendstools.com)</h3><ul>${r.raceHits.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`);
    }
    const allTs = [...new Set([...r.tsGuideHits, ...(r.wiki?.tradeskills || [])])];
    if (allTs.length) {
      sections.push(`<div class="dlg-section"><h3>Tradeskills</h3><ul>${allTs.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`);
    }
    if (r.wiki?.quests?.length) {
      sections.push(`<div class="dlg-section"><h3>Related Quests (eqlwiki.com)</h3><ul>${r.wiki.quests.map(x => `<li><a href="${WIKI_BASE}${encodeURIComponent(x.replace(/ /g, '_'))}" target="_blank" rel="noopener">${escapeHtml(x)}</a></li>`).join('')}</ul></div>`);
    }
    if (r.wiki?.effects?.length) {
      sections.push(`<div class="dlg-section"><h3>Effects / Focus (eqlwiki.com)</h3><ul>${r.wiki.effects.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`);
    }
    if (r.wiki?.reagents?.length) {
      sections.push(`<div class="dlg-section"><h3>Spell Reagents</h3><ul>${r.wiki.reagents.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`);
    }

    const qEnc = encodeURIComponent(r.wikiLookupName);
    const slug = encodeURIComponent((r.wiki?.canonicalTitle || r.wikiLookupName).replace(/ /g, '_'));
    const wikiUrl = WIKI_BASE + slug;
    const p99Url = P99_BASE + encodeURIComponent(r.wikiLookupName.replace(/ /g, '_'));
    const lucyUrl = LUCY_BASE + encodeURIComponent(r.id);
    const azDirectLink = r.wiki?.allakhazamUrl
      ? `<a class="btn btn-secondary btn-sm" href="${escapeHtml(r.wiki.allakhazamUrl)}" target="_blank" rel="noopener">Allakhazam (Exact)</a>`
      : `<a class="btn btn-secondary btn-sm" href="https://everquest.allakhazam.com/search.html?q=${qEnc}" target="_blank" rel="noopener">Allakhazam</a>`;
    sections.push(`<div class="dlg-section">
      <h3>External Links</h3>
      <div class="dlg-links">
        <a class="btn btn-secondary btn-sm" href="${wikiUrl}" target="_blank" rel="noopener">Open on EQLWiki</a>
        <a class="btn btn-secondary btn-sm" href="${p99Url}" target="_blank" rel="noopener">Open on P99 Wiki</a>
        <a class="btn btn-secondary btn-sm" href="${lucyUrl}" target="_blank" rel="noopener">Lucy (ID ${r.id})</a>
        ${azDirectLink}
        <a class="btn btn-secondary btn-sm" href="${WIKI_BASE}index.php?search=${qEnc}" target="_blank" rel="noopener">Search EQLWiki</a>
        <a class="btn btn-secondary btn-sm" href="https://www.google.com/search?q=EverQuest+${qEnc}" target="_blank" rel="noopener">Google</a>
      </div>
    </div>`);

    el.dlgBody.innerHTML = sections.join('');
    el.itemDialog.showModal();
  }

  /* ---------------- CSV Export ---------------- */

  function exportFilteredCsv() {
    const rows = getFilteredEvaluatedRows();
    const header = ['Location', 'Bucket', 'Name', 'EvaluatedName', 'ID', 'Count', 'Tags', 'Details'];
    const csvEscape = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [header.join(',')];
    for (const r of rows) {
      lines.push([
        r.displayLocation,
        r.bucket,
        r.name,
        r.baseName,
        r.id,
        r.count,
        r.tags.join('; '),
        r.details.join(' | '),
      ].map(csvEscape).join(','));
    }
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${state.charName || 'inventory'}-advisor-${state.filterTag.toLowerCase()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ---------------- File Loading (Link + Import + Drop) ---------------- */

  async function readFileObject(file) {
    const text = await file.text();
    parseInventoryText(text, file.name);
  }

  async function linkFileWithPicker() {
    if (!window.showOpenFilePicker) {
      alert('Your browser does not support File System Access linking (available in Chrome/Edge on localhost or HTTPS). Use "Import .txt File" or drag & drop instead.');
      return;
    }
    try {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: [{ description: 'EverQuest Inventory File', accept: { 'text/plain': ['.txt'] } }],
      });
      state.fileHandle = handle;
      el.refreshFileBtn.disabled = false;
      const file = await handle.getFile();
      await readFileObject(file);
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('File link failed:', err);
      }
    }
  }

  async function refreshLinkedFile() {
    if (!state.fileHandle) return;
    try {
      const file = await state.fileHandle.getFile();
      await readFileObject(file);
    } catch (err) {
      alert(`Could not re-read linked file: ${err.message}. Try clicking "Link Inventory File" again.`);
    }
  }

  /* ---------------- Event Listeners ---------------- */

  el.linkFileBtn.addEventListener('click', linkFileWithPicker);
  el.refreshFileBtn.addEventListener('click', refreshLinkedFile);

  el.fileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) {
      state.fileHandle = null;
      el.refreshFileBtn.disabled = true;
      await readFileObject(file);
      el.fileInput.value = '';
    }
  });

  // Drag & drop
  ['dragenter', 'dragover'].forEach(evt => {
    el.dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      el.dropZone.classList.add('drag-over');
    });
  });
  ['dragleave', 'drop'].forEach(evt => {
    el.dropZone.addEventListener(evt, (e) => {
      e.preventDefault();
      el.dropZone.classList.remove('drag-over');
    });
  });
  el.dropZone.addEventListener('drop', async (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      state.fileHandle = null;
      el.refreshFileBtn.disabled = true;
      await readFileObject(file);
    }
  });

  el.clearCacheBtn.addEventListener('click', () => {
    if (confirm('Clear all locally cached eqlwiki.com item lookups?')) {
      clearWikiCache();
    }
  });

  el.pauseScanBtn.addEventListener('click', () => {
    state.scanPaused = !state.scanPaused;
    el.pauseScanBtn.textContent = state.scanPaused ? 'Resume Wiki Scan' : 'Pause Wiki Scan';
  });

  el.rescanBtn.addEventListener('click', () => startWikiScan());

  // Stat cards click -> filter tag
  el.summaryGrid.addEventListener('click', (e) => {
    const card = e.target.closest('.stat-card');
    if (!card) return;
    const tag = card.dataset.tagFilter;
    state.filterTag = tag;
    el.tagSelect.value = tag;
    document.querySelectorAll('.stat-card').forEach(c => c.classList.toggle('active', c === card));
    renderAll();
  });

  el.tagSelect.addEventListener('change', () => {
    state.filterTag = el.tagSelect.value;
    document.querySelectorAll('.stat-card').forEach(c => c.classList.toggle('active', c.dataset.tagFilter === state.filterTag));
    renderAll();
  });

  el.locationSelect.addEventListener('change', () => {
    state.filterLocation = el.locationSelect.value;
    renderAll();
  });

  el.viewModeSelect.addEventListener('change', () => {
    state.viewMode = el.viewModeSelect.value;
    renderAll();
  });

  el.searchInput.addEventListener('input', () => {
    state.searchQuery = el.searchInput.value;
    renderAll();
  });

  el.exportCsvBtn.addEventListener('click', exportFilteredCsv);

  // Table header sorting
  document.querySelectorAll('.inv-table th.sortable').forEach(th => {
    th.addEventListener('click', () => {
      const key = th.dataset.sort;
      if (state.sortKey === key) {
        state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sortKey = key;
        state.sortDir = 'asc';
      }
      renderAll();
    });
  });

  // Row click -> detail dialog
  document.getElementById('resultsSection').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-row-idx]');
    if (!tr) return;
    openItemDialog(Number(tr.dataset.rowIdx));
  });

  el.dlgCloseBtn.addEventListener('click', () => el.itemDialog.close());
  el.itemDialog.addEventListener('click', (e) => {
    if (e.target === el.itemDialog) el.itemDialog.close();
  });

  /* ---------------- Boot ---------------- */

  async function init() {
    if (!window.showOpenFilePicker) {
      el.linkFileBtn.title = 'One-click file linking requires Chrome/Edge on localhost or HTTPS';
    }
    // Detect proxy backend: 1) ?proxy= URL param, 2) configured PROXY_BASE_URL (Cloudflare Worker), 3) local start-local.ps1 (/local-api)
    const urlProxy = new URLSearchParams(window.location.search).get('proxy') || '';
    const candidateBases = [
      urlProxy.replace(/\/+$/, ''),
      PROXY_BASE_URL.replace(/\/+$/, ''),
      '/local-api',
    ].filter(Boolean);

    for (const base of candidateBases) {
      try {
        const capResp = await fetch(`${base}/capabilities`, { cache: 'no-store' });
        if (capResp.ok) {
          const caps = await capResp.json();
          if (caps?.p99Fallback || caps?.lucyFallback) {
            state.proxyBaseUrl = base;
            state.p99FallbackEnabled = Boolean(caps?.p99Fallback);
            state.lucyFallbackEnabled = Boolean(caps?.lucyFallback);
            break;
          }
        }
      } catch (_) {
        // Try next candidate
      }
    }

    updateMetaPills();
    await loadAllCache();
    updateMetaPills();

    // Restore last loaded inventory from localStorage if present
    try {
      const saved = localStorage.getItem(STORAGE_LAST_INV);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.text) {
          parseInventoryText(parsed.text, parsed.fileName);
        }
      }
    } catch (_) {
      // Ignore corrupt storage
    }
  }

  init();
})();
