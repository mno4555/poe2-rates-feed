#!/usr/bin/env node
/**
 * Fetches live Path of Exile 2 currency & crafting material rates from poe.ninja
 * and writes them in Exalted Orb units to rates.json.
 *
 * Automatically selects the active non-hardcore Challenge League if available,
 * otherwise falls back to Standard.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const OUTPUT_FILE = path.join(ROOT_DIR, 'rates.json');

const HEADERS = {
  'User-Agent': 'poe2-rates-feed/1.0 (+https://github.com/mno4555/poe2-rates-feed)',
  Accept: 'application/json'
};

const CATEGORIES = ['Currency', 'Ritual', 'Essences', 'SoulCores', 'Runes', 'Abyss'];

const FALLBACK_RATES = {
  transmute: 0.01,
  augment: 0.01,
  regal: 2.7,
  exalt: 1,
  greater_exalt: 64,
  perfect_exalt: 718.4,
  chaos: 208.8,
  annul: 158.4,
  divine: 832.3,
  vaal: 7.1,
  artificer: 7.5,
  quality_mat: 1.9,
  rune_basic: 4,
  soul_core: 1107,
  essence: 15,
  perfect_essence: 1590,
  desecration: 153,
  fracture: 22497,
  runeforge: 85,
  omen_sinistral_exalt: 703,
  omen_dextral_exalt: 341,
  omen_greater_exalt: 174,
  omen_sinistral_crystallisation: 949,
  omen_dextral_crystallisation: 531,
  omen_sinistral_erasure: 86726,
  omen_dextral_erasure: 76896,
  omen_whittling: 43596,
  omen_sinistral_annul: 88973,
  omen_dextral_annul: 66692,
  omen_greater_annul: 240
};

async function fetchJson(url) {
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

function roundRate(val) {
  if (!Number.isFinite(val) || val <= 0) return null;
  if (val >= 1000) return Math.round(val);
  if (val >= 10) return Math.round(val * 10) / 10;
  if (val >= 0.1) return Math.round(val * 100) / 100;
  return Math.max(0.01, Math.round(val * 100) / 100);
}

function median(values) {
  const nums = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  return nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
}

function average(values) {
  const nums = values.filter((v) => Number.isFinite(v) && v > 0);
  if (!nums.length) return null;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function computeExaltPerPrimary(overview) {
  const core = overview?.core;
  if (!core) return null;
  if (core.primary === 'exalted') return 1;
  if (core.rates && Number.isFinite(core.rates.exalted) && core.rates.exalted > 0) {
    return core.rates.exalted;
  }
  const exLine = (overview.lines || []).find((l) => l.id === 'exalted');
  if (exLine && Number.isFinite(exLine.primaryValue) && exLine.primaryValue > 0) {
    return 1 / exLine.primaryValue;
  }
  return null;
}

function buildPriceMap(overview, fallbackExPerPrimary) {
  const exPerPrimary = computeExaltPerPrimary(overview) || fallbackExPerPrimary;
  const map = new Map();
  if (!exPerPrimary || !Array.isArray(overview?.lines)) return { map, exPerPrimary };
  for (const line of overview.lines) {
    if (line?.id && Number.isFinite(line.primaryValue) && line.primaryValue > 0) {
      map.set(line.id, line.primaryValue * exPerPrimary);
    }
  }
  return { map, exPerPrimary };
}

async function selectActiveLeague() {
  const state = await fetchJson('https://poe.ninja/poe2/api/data/index-state');
  const leagues = Array.isArray(state?.economyLeagues) ? state.economyLeagues : [];

  // Prefer the active non-hardcore, non-private Challenge League (e.g., PoE2 1.0 league)
  const challenge = leagues.find(
    (l) => l && !l.hardcore && !l.isPrivate && l.name && l.name.toLowerCase() !== 'standard'
  );
  if (challenge) {
    return {
      name: challenge.name,
      displayName: challenge.displayName || challenge.name,
      isChallenge: true
    };
  }

  const standard = leagues.find((l) => l && l.name && l.name.toLowerCase() === 'standard');
  return {
    name: standard?.name || 'Standard',
    displayName: standard?.displayName || 'Standard',
    isChallenge: false
  };
}

async function loadPreviousRates() {
  try {
    const raw = await fs.readFile(OUTPUT_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.rates && typeof parsed.rates === 'object') {
      return { ...FALLBACK_RATES, ...parsed.rates };
    }
  } catch {
    // First run or missing file
  }
  return { ...FALLBACK_RATES };
}

async function main() {
  const prevRates = await loadPreviousRates();
  const league = await selectActiveLeague();
  console.log(`Selected PoE2 league: ${league.name} (challenge=${league.isChallenge})`);

  const overviews = {};
  for (const type of CATEGORIES) {
    const url = `https://poe.ninja/poe2/api/economy/exchange/current/overview?league=${encodeURIComponent(league.name)}&type=${encodeURIComponent(type)}`;
    try {
      overviews[type] = await fetchJson(url);
    } catch (err) {
      console.warn(`Warning: failed to fetch ${type}: ${err.message}`);
      overviews[type] = null;
    }
  }

  const currencyParsed = buildPriceMap(overviews.Currency, null);
  const exPerPrimary = currencyParsed.exPerPrimary;
  if (!exPerPrimary) {
    throw new Error('Could not determine Exalted Orb conversion rate from poe.ninja Currency overview.');
  }

  const cur = currencyParsed.map;
  const rit = buildPriceMap(overviews.Ritual, exPerPrimary).map;
  const ess = buildPriceMap(overviews.Essences, exPerPrimary).map;
  const sc = buildPriceMap(overviews.SoulCores, exPerPrimary).map;
  const run = buildPriceMap(overviews.Runes, exPerPrimary).map;
  const aby = buildPriceMap(overviews.Abyss, exPerPrimary).map;

  const pick = (val, key) => {
    const rounded = roundRate(val);
    return rounded !== null ? rounded : prevRates[key];
  };

  // Aggregate representative crafting material baskets
  const qualityMat = average([cur.get('scrap'), cur.get('whetstone')]);

  const basicRuneCandidates = ['iron-rune', 'storm-rune', 'body-rune', 'desert-rune', 'glacial-rune']
    .map((id) => run.get(id))
    .filter(Boolean);
  const runeBasic = run.get('iron-rune') || median(basicRuneCandidates);

  const soulCoreValues = [...sc.entries()]
    .filter(([id, v]) => id.startsWith('soul-core-') && v >= 1)
    .map(([, v]) => v);
  const soulCore = median(soulCoreValues);

  const CHASE_ESSENCES = new Set([
    'essence-of-horror',
    'essence-of-delirium',
    'essence-of-hysteria',
    'essence-of-insanity',
    'essence-of-the-breach',
    'essence-of-the-abyss'
  ]);
  const standardEssenceValues = [...ess.entries()]
    .filter(([id, v]) => id.startsWith('essence-of-') && !CHASE_ESSENCES.has(id) && v > 0)
    .map(([, v]) => v);
  const essence = median(standardEssenceValues);

  const perfectEssenceValues = [...ess.entries()]
    .filter(([id, v]) => id.startsWith('perfect-essence-') && v > 0)
    .map(([, v]) => v);
  const perfectEssence = median(perfectEssenceValues);

  const preservedBones = ['preserved-jawbone', 'preserved-rib', 'preserved-collarbone', 'preserved-vertebrae']
    .map((id) => aby.get(id))
    .filter(Boolean);
  const desecration = median(preservedBones);

  const divineEx = pick(cur.get('divine'), 'divine');
  const runeforgeEst = Math.max(10, divineEx * 0.1);

  const rates = {
    transmute: pick(cur.get('transmute'), 'transmute'),
    augment: pick(cur.get('aug'), 'augment'),
    regal: pick(cur.get('regal'), 'regal'),
    exalt: 1,
    greater_exalt: pick(cur.get('greater-exalted-orb'), 'greater_exalt'),
    perfect_exalt: pick(cur.get('perfect-exalted-orb'), 'perfect_exalt'),
    chaos: pick(cur.get('chaos'), 'chaos'),
    annul: pick(cur.get('annul'), 'annul'),
    divine: divineEx,
    vaal: pick(cur.get('vaal'), 'vaal'),
    artificer: pick(cur.get('artificers'), 'artificer'),
    quality_mat: pick(qualityMat, 'quality_mat'),
    rune_basic: pick(runeBasic, 'rune_basic'),
    soul_core: pick(soulCore, 'soul_core'),
    essence: pick(essence, 'essence'),
    perfect_essence: pick(perfectEssence, 'perfect_essence'),
    desecration: pick(desecration, 'desecration'),
    fracture: pick(cur.get('fracturing-orb'), 'fracture'),
    runeforge: pick(runeforgeEst ?? Math.max(10, divineEx * 0.1), 'runeforge'),
    omen_sinistral_exalt: pick(rit.get('omen-of-sinistral-exaltation'), 'omen_sinistral_exalt'),
    omen_dextral_exalt: pick(rit.get('omen-of-dextral-exaltation'), 'omen_dextral_exalt'),
    omen_greater_exalt: pick(rit.get('omen-of-greater-exaltation'), 'omen_greater_exalt'),
    omen_sinistral_crystallisation: pick(rit.get('omen-of-sinistral-crystallisation'), 'omen_sinistral_crystallisation'),
    omen_dextral_crystallisation: pick(rit.get('omen-of-dextral-crystallisation'), 'omen_dextral_crystallisation'),
    omen_sinistral_erasure: pick(rit.get('omen-of-sinistral-erasure'), 'omen_sinistral_erasure'),
    omen_dextral_erasure: pick(rit.get('omen-of-dextral-erasure'), 'omen_dextral_erasure'),
    omen_whittling: pick(rit.get('omen-of-whittling'), 'omen_whittling'),
    omen_sinistral_annul: pick(rit.get('omen-of-sinistral-annulment'), 'omen_sinistral_annul'),
    omen_dextral_annul: pick(rit.get('omen-of-dextral-annulment'), 'omen_dextral_annul'),
    omen_greater_annul: pick(rit.get('omen-of-greater-annulment'), 'omen_greater_annul')
  };

  const payload = {
    schemaVersion: 1,
    source: 'poe.ninja',
    league: league.name,
    leagueDisplayName: league.displayName,
    isChallengeLeague: league.isChallenge,
    updatedAt: new Date().toISOString(),
    intervalMinutes: 30,
    divineEx: rates.divine,
    rates
  };

  await fs.writeFile(OUTPUT_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  console.log(`Updated rates.json for ${league.name} (1 Div = ${rates.divine} Ex)`);
}

main().catch((err) => {
  console.error('Failed to update PoE2 rates:', err);
  process.exit(1);
});
