/*
 * Собирает палитры сайтов из их CSS, а не из скриншотов.
 *
 * Что делает:
 * 1. Забирает HTML сайта, его <style> и подключённые таблицы стилей.
 * 2. Находит цветовые CSS-переменные и цвета, реально используемые в правилах.
 * 3. Оставляет основные цвета (фон, текст, бренд/акцент и самые используемые),
 *    без теней, рамок, оверлеев и полупрозрачных служебных слоёв.
 * 4. Если переменных с цветами нет — берёт частые цвета из правил CSS.
 *
 * Запуск:
 *   node tools/palette-css.mjs                 — обновить data/sites.json
 *   node tools/palette-css.mjs --dry-run       — только отчёт
 *   node tools/palette-css.mjs --only=001,002  — выбранные слоты
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SITES = join(ROOT, 'data', 'sites.json');
const DRY = process.argv.includes('--dry-run');
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
const CONCURRENCY = 4;
const CSS_LIMIT = 8;
const CSS_MAX_BYTES = 2_500_000;
const TIMEOUT = 5000;

const sitesDoc = JSON.parse(readFileSync(SITES, 'utf8'));
const sites = sitesDoc.sites.filter((s) => !ONLY.length || ONLY.includes(s.slot));

const EXCLUDE_NAME = /(shadow|ring|border|outline|divider|overlay|selection|placeholder|caret|scrollbar|prose|skeleton|tooltip|disabled|hover|focus|active|visited|error|warning|success|danger|info|gradient|code|kbd|mark|highlight|backdrop|glass|mask|noise|tw-)/i;
const BG_NAME = /(background|bg|surface|paper|base|canvas)/i;
const TEXT_NAME = /(foreground|text|ink|body)/i;
const BRAND_NAME = /(primary|brand|accent|secondary)/i;

const cache = new Map();
const CACHE_DIR = join(ROOT, '.tmp', 'palette-css-cache');

async function fetchText(url, timeout = TIMEOUT, curlTimeout = 20) {
  if (cache.has(url)) return cache.get(url);
  const p = (async () => {
    mkdirSync(CACHE_DIR, { recursive: true });
    const cacheFile = join(CACHE_DIR, createHash('sha1').update(url).digest('hex') + '.txt');
    if (existsSync(cacheFile)) {
      const text = readFileSync(cacheFile, 'utf8');
      if (text) return text;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    let text = '';
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        redirect: 'follow',
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36', 'accept-encoding': 'gzip, deflate, br' }
      });
      if (res.ok) text = await res.text();
    } catch {
      /* Некоторые сайты не отдают ответ Node-fetch, но открываются curl. */
    } finally {
      clearTimeout(timer);
    }
    if (!text) {
      text = await new Promise((resolve) => {
        execFile('curl.exe', [
          '-4', '-L', '--compressed', '--max-time', String(curlTimeout), '-s',
          '-A', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36',
          url
        ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }, (_error, stdout) => {
          /* Даже при таймауте curl успевает отдать начало страницы или CSS. */
          resolve(stdout || '');
        });
      });
    }
    if (text) writeFileSync(cacheFile, text, 'utf8');
    return text;
  })();
  cache.set(url, p);
  return p;
}

function hex2(n) {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase();
}

function hslToHex(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h / 60) % 2 - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return '#' + hex2((r + m) * 255) + hex2((g + m) * 255) + hex2((b + m) * 255);
}

function parseColor(value) {
  const v = String(value || '').trim();
  const hex = v.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hex) {
    const raw = hex[1].toLowerCase();
    if (raw.length === 4) {
      if (parseInt(raw[3] + raw[3], 16) < 128) return null;
      return ('#' + raw.slice(0, 3).split('').map((ch) => ch + ch).join('')).toUpperCase();
    }
    if (raw.length === 8) {
      if (parseInt(raw.slice(6, 8), 16) < 128) return null;
      return '#' + raw.slice(0, 6).toUpperCase();
    }
    if (raw.length === 3) return ('#' + raw.split('').map((ch) => ch + ch).join('')).toUpperCase();
    return '#' + raw.toUpperCase();
  }
  const rgb = v.match(/^rgba?\(([^)]+)\)$/i);
  if (rgb) {
    const parts = rgb[1].split(/[,\s/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const alpha = parts[3] === undefined ? 1 : (parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]));
    if (!(alpha >= 0.5)) return null;
    const channel = (part) => part.endsWith('%') ? parseFloat(part) / 100 * 255 : parseFloat(part);
    if (parts.slice(0, 3).some((x) => Number.isNaN(channel(x)))) return null;
    return '#' + hex2(channel(parts[0])) + hex2(channel(parts[1])) + hex2(channel(parts[2]));
  }
  const hsl = v.match(/^hsla?\(([^)]+)\)$/i);
  if (hsl) {
    const parts = hsl[1].split(/[,\s/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const alpha = parts[3] === undefined ? 1 : (parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]));
    if (!(alpha >= 0.5)) return null;
    const h = parseFloat(parts[0]);
    const s = parseFloat(parts[1]) / 100;
    const l = parseFloat(parts[2]) / 100;
    if ([h, s, l].some(Number.isNaN)) return null;
    return hslToHex(h, s, l);
  }
  return null;
}

function parseHslTriplet(value) {
  const parts = String(value || '').trim().split(/[,\s]+/).filter(Boolean);
  if (parts.length < 3) return null;
  const h = parseFloat(parts[0]);
  const s = parseFloat(parts[1]) / 100;
  const l = parseFloat(parts[2]) / 100;
  if ([h, s, l].some(Number.isNaN)) return null;
  return hslToHex(h, s, l);
}

function hueFamily(hex) {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (s < 0.25) return null;
  let h = 0;
  if (max === r) h = 60 * (((g - b) / d) % 6);
  else if (max === g) h = 60 * ((b - r) / d + 2);
  else h = 60 * ((r - g) / d + 4);
  if (h < 0) h += 360;
  if (h < 15) return 'red';
  if (h < 42) return 'orange';
  if (h < 68) return 'yellow';
  if (h < 160) return 'green';
  if (h < 182) return 'turquoise';
  if (h < 202) return 'lightblue';
  if (h < 250) return 'blue';
  if (h < 292) return 'purple';
  if (h < 330) return 'magenta';
  return 'pink';
}

function cssUrls(html, baseUrl) {
  const urls = [];
  for (const tag of html.matchAll(/<link\b[^>]*>/gi)) {
    const text = tag[0];
    if (!/\brel\s*=\s*["']?[^"'>]*stylesheet/i.test(text)) continue;
    const href = text.match(/\bhref\s*=\s*["']([^"']+)/i)?.[1];
    if (!href) continue;
    try { urls.push(new URL(href, baseUrl).href); } catch { /* ignore */ }
  }
  return [...new Set(urls)].slice(0, CSS_LIMIT);
}

function extractFromCss(css) {
  const varMap = new Map();
  for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+)/gi)) {
    varMap.set(m[1], m[2].trim());
  }
  const usage = new Map();
  for (const m of css.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)) {
    usage.set(m[1], (usage.get(m[1]) || 0) + 1);
  }
  const hslRefs = new Set([...css.matchAll(/hsla?\(\s*var\(\s*(--[a-z0-9-]+)/gi)].map((m) => m[1]));
  const rgbRefs = new Set([...css.matchAll(/rgba?\(\s*var\(\s*(--[a-z0-9-]+)/gi)].map((m) => m[1]));
  const varCandidates = [];
  for (const [name, rawValue] of varMap) {
    if (EXCLUDE_NAME.test(name)) continue;
    let value = rawValue;
    let color = parseColor(value);
    if (!color) {
      const fn = value.match(/^(hsla?|rgba?)\(\s*var\(\s*(--[a-z0-9-]+)/i);
      if (fn) {
        const token = varMap.get(fn[2]);
        if (token) {
          const direct = parseColor(token);
          color = direct || parseColor(`${fn[1]}(${token})`);
        }
      }
    }
    if (!color && hslRefs.has(name)) color = parseHslTriplet(rawValue);
    if (!color) {
      const ref = value.match(/^var\(\s*(--[a-z0-9-]+)/i);
      if (ref) color = parseColor(varMap.get(ref[1]) || '');
    }
    if (!color) continue;
    varCandidates.push({ name, color, usage: usage.get(name) || 0 });
  }

  const litCandidates = [];
  const literalPattern = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/gi;
  for (const m of css.matchAll(literalPattern)) {
    const color = parseColor(m[0]);
    if (color) litCandidates.push(color);
  }

  const chosen = [];
  const seen = new Set();
  const add = (color) => {
    if (!color || seen.has(color)) return;
    seen.add(color);
    chosen.push(color);
  };

  if (varCandidates.length) {
    const used = varCandidates.filter((item) => item.usage > 0);
    const byColor = new Map();
    for (const item of used.length ? used : varCandidates) {
      const role = BG_NAME.test(item.name) ? 0 : TEXT_NAME.test(item.name) ? 1 : BRAND_NAME.test(item.name) ? 2 : 3;
      const prev = byColor.get(item.color);
      if (!prev || role < prev.role || (role === prev.role && item.usage > prev.usage)) {
        byColor.set(item.color, { ...item, role });
      }
    }
    const sorted = [...byColor.values()].sort((a, b) => a.role - b.role || b.usage - a.usage);
    for (const item of sorted.slice(0, 8)) add(item.color);
    const chromatic = sorted
      .filter((item) => hueFamily(item.color))
      .sort((a, b) => b.usage - a.usage);
    for (const item of chromatic) {
      if (chosen.length >= 10) break;
      add(item.color);
      if (chosen.length >= 10) break;
    }
    /* Если в CSS есть только один-два цвета — оставляем их, а не добиваем палитру. */
  }

  if (chosen.length < 2 && litCandidates.length) {
    const counts = new Map();
    for (const color of litCandidates) counts.set(color, (counts.get(color) || 0) + 1);
    for (const [color] of [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) add(color);
  }

  return chosen;
}

async function paletteForSite(site) {
  const html = await fetchText(site.url, 10000, 60);
  if (!html) return { colors: [], error: 'HTML не получен' };
  /* Частично скачанная страница может оборваться до </style> — берём и такой блок. */
  const inlineCss = [...html.matchAll(/<style[^>]*>([\s\S]*?)(?:<\/style>|$)/gi)].map((m) => m[1]).join('\n');
  const links = cssUrls(html, site.url);
  let css = inlineCss;
  for (let i = 0; i < links.length; i += 3) {
    const chunk = links.slice(i, i + 3);
    const parts = await Promise.all(chunk.map((url) => fetchText(url, 5000, 12)));
    for (const part of parts) {
      if (css.length + part.length <= CSS_MAX_BYTES) css += '\n' + part;
    }
    if (css.length >= CSS_MAX_BYTES) break;
  }
  const colors = extractFromCss(css);
  return { colors, cssBytes: css.length, links: links.length };
}

async function runOne(site) {
  let result;
  try {
    result = await Promise.race([
      paletteForSite(site),
      new Promise((resolve) => setTimeout(() => resolve({ colors: [], error: 'таймаут сайта' }), 45000))
    ]);
  } catch (error) {
    result = { colors: [], error: String(error) };
  }
  return { site, result };
}

const queue = [...sites];
const results = [];
async function worker() {
  while (queue.length) {
    const site = queue.shift();
    let r;
    try {
      r = await runOne(site);
    } catch (error) {
      r = { site, result: { colors: [], error: String(error) } };
    }
    results.push(r);
    const colors = r.result.colors;
    console.log(`${r.site.slot} ${r.site.name}: ${colors.length} цвет(ов)${r.result.error ? ' — ' + r.result.error : ''}${colors.length ? ' — ' + colors.join(' ') : ''}`);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

if (!DRY) {
  const map = new Map(results.map((r) => [r.site.slot, r.result.colors]));
  for (const site of sitesDoc.sites) {
    if (!map.has(site.slot)) continue;
    const colors = map.get(site.slot);
    if (colors.length >= 1) site.palette.colors = colors;
    else if (site.palette && site.palette.colors) {
      /* Не теряем палитру, если CSS не отдался; такие сайты видны в отчёте. */
    }
  }
  writeFileSync(SITES, JSON.stringify(sitesDoc, null, 2) + '\n', 'utf8');
  mkdirSync(join(ROOT, '.tmp'), { recursive: true });
  writeFileSync(join(ROOT, '.tmp', 'css-palettes.json'), JSON.stringify(Object.fromEntries(map), null, 2) + '\n', 'utf8');
  console.log('\nОбновлено в data/sites.json. Отчёт: .tmp/css-palettes.json');
  process.exit(0);
}
process.exit(0);
