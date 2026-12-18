#!/usr/bin/env node
/**
 * Сборка коллекции: data/*.json → index.html, pages/*.html
 *
 * Запуск: node tools/build.mjs [--quiet]
 * Зависимостей нет, только встроенные модули Node.
 *
 * Страницы генерируются целиком из данных: руками их не правим — перезапишутся.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const QUIET = process.argv.includes('--quiet');

const readJson = (rel) => JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));

const taxonomy = readJson('data/taxonomy.json');
const sitesDoc = readJson('data/sites.json');
const paletteDoc = existsSync(join(ROOT, 'data', 'palette.json'))
  ? readJson('data/palette.json')
  : { images: {} };

const sites = sitesDoc.sites;

/* ============================================================
   Утилиты
   ============================================================ */

const esc = (value) => String(value == null ? '' : value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const index = (list) => new Map(list.map((item) => [item.id, item]));
const CATS = index(taxonomy.categories);
const AUD = index(taxonomy.audiences);
const TYPES = index(taxonomy.site_types);
const STYLES = index(taxonomy.styles);
const TECHS = index(taxonomy.techniques);
const LANGS = index(taxonomy.languages);
const MODES = index(taxonomy.palette_modes);

const SUBS = new Map();
for (const category of taxonomy.categories) {
  for (const sub of category.subs) SUBS.set(sub.id, { ...sub, parent: category.id, parentTitle: category.title });
}

const titles = (map, ids) => (ids || []).map((id) => (map.get(id) || { title: id }).title);
const title = (map, id) => (map.get(id) || { title: id }).title;

const HUE_TITLES = {
  red: 'Красный', orange: 'Оранжевый', yellow: 'Жёлтый',
  green: 'Зелёный', blue: 'Синий', purple: 'Фиолетовый', mono: 'Нейтральный'
};

const HUE_SWATCHES = {
  red: '#D42A1F', orange: '#D97706', yellow: '#C9A227',
  green: '#1B6B3A', blue: '#1A4FBF', purple: '#6D28D9', mono: '#9A9A94'
};

const fmt = (value, digits = 1) => (value == null ? null : Number(value).toFixed(digits).replace(/\.0$/, ''));
const orDash = (value) => (value == null || value === '' ? '<span class="placeholder">не указано</span>' : esc(value));
const yesNo = (value) => (value === true ? 'да' : value === false ? 'нет' : '<span class="placeholder">не измерено</span>');
const joinOr = (list, fallback = '<span class="placeholder">не указано</span>') =>
  (list && list.length ? list.map(esc).join(', ') : fallback);

/* Дата добавления: YYYY-MM-DD → ДД.ММ.ГГГГ */
const fmtDate = (value) => {
  if (!value) return '<span class="placeholder">не указано</span>';
  const m = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? esc(`${m[3]}.${m[2]}.${m[1]}`) : esc(value);
};

/* Короткая фраза для карточек: в данных лежит description_short,
   старые записи без него показывают первое предложение длинного описания. */
const shortDescription = (site) => {
  const short = String(site.description_short || '').trim();
  return short || String(site.description_own || '').split('.')[0];
};

/* Полный текст «Что это» для вида «Список»: своё описание и слова владельца. */
const fullDescription = (site) => [site.description_own, site.description_user]
  .map((part) => String(part || '').trim())
  .filter(Boolean)
  .join(' ');

function plural(n, forms) {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return forms[1];
  return forms[2];
}

function slugify(value) {
  const map = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
  return value.toLowerCase().replace(/[а-яё]/g, (ch) => map[ch] || ch)
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/* ============================================================
   Сортировка значений фильтров
   ============================================================ */

const startsLatin = (value) => /^[A-Za-z]/.test(String(value || '').trim());
const collator = new Intl.Collator('ru', { sensitivity: 'base' });

/* По алфавиту; названия, начинающиеся с латиницы, — в конце (или в начале, если latinLast=false) */
function sortFacetValues(values, latinLast) {
  return values.slice().sort((a, b) => {
    const la = startsLatin(a.title);
    const lb = startsLatin(b.title);
    if (la !== lb) return latinLast ? (la ? 1 : -1) : (la ? -1 : 1);
    return collator.compare(a.title, b.title);
  });
}

/* Технологии: значение не должно начинаться с символа —
   «@react-three/drei» → «React (@react-three/drei)»; имена без @ не трогаем */
function displayTechName(name) {
  const value = String(name);
  if (!value.startsWith('@')) return value;
  return value.replace(/@([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)/g, (match, scope, pkg) => {
    const label = scope.split('-')[0];
    return label.charAt(0).toUpperCase() + label.slice(1) + ` (@${scope}/${pkg})`;
  });
}

/* Фильтр «Технологии»: версии и описательные хвосты не должны плодить
   отдельные пункты. «Astro v6.1.6» и «Astro» — один пункт, «GSAP со
   ScrollTrigger» — тоже GSAP. На странице сайта при этом остаются полные
   названия с версиями и плагинами, это только ключ фильтра. */
function techFilterName(name) {
  let value = String(name || '').trim();
  value = value.replace(/\s+v?\d+(?:\.\d+){1,3}(?:[-+][0-9A-Za-z.]+)?\b/gi, '');
  value = value.replace(/\s+r\d+\b/gi, '');
  value = value.replace(/\s*\([^)]*\)\s*$/g, '');

  const families = [
    [/^GSAP\b/i, 'GSAP'],
    [/^Next\.js\b/i, 'Next.js'],
    [/^next\/(?:font|image)\b/i, 'Next.js'],
    [/^Nuxt\b/i, 'Nuxt'],
    [/^React Three Fiber\b/i, 'React Three Fiber'],
    [/^@react-three\/(?:fiber|drei)\b/i, 'React Three Fiber'],
    [/^React\b/i, 'React'],
    [/^Vue\b/i, 'Vue'],
    [/^Astro\b/i, 'Astro'],
    [/^SvelteKit\b/i, 'SvelteKit'],
    [/^(Framer Motion|Motion)\b/i, 'Framer Motion'],
    [/^three\.js\b/i, 'three.js'],
    [/^Lenis\b/i, 'Lenis'],
    [/^Barba\.js\b/i, 'Barba.js'],
    [/^jQuery\b/i, 'jQuery'],
    [/^Tailwind\b/i, 'Tailwind CSS'],
    [/^Sanity\b/i, 'Sanity'],
    [/^Mux\b/i, 'Mux'],
    [/^Cloudflare\b/i, 'Cloudflare'],
    [/^Vercel\b/i, 'Vercel'],
    [/^Webflow\b/i, 'Webflow'],
    [/^(Headless WordPress|WordPress)\b/i, 'WordPress'],
    [/^Framer\b/i, 'Framer'],
    [/^Web Audio( API)?\b/i, 'Web Audio API'],
    [/^Plausible\b/i, 'Plausible'],
    [/^PostHog\b/i, 'PostHog'],
    [/^Google Tag Manager\b/i, 'Google Tag Manager'],
    [/^Google Analytics 4\b/i, 'Google Analytics 4'],
    [/^PlayCanvas\b/i, 'PlayCanvas'],
    [/^Rive\b/i, 'Rive'],
    [/^Spline\b/i, 'Spline'],
    [/^Unity\b/i, 'Unity'],
    [/^Vite\b/i, 'Vite'],
    [/^Turbopack\b/i, 'Turbopack'],
    [/^nginx\b/i, 'nginx'],
    [/^OpenResty\b/i, 'OpenResty'],
    [/^AWS EC2\b/i, 'AWS EC2'],
    [/^Google Fonts\b/i, 'Google Fonts']
  ];
  for (const [re, label] of families) if (re.test(value)) return label;

  value = value.split(/\s+(?:—|–|\+)\s+|\s+со\s+|\s+с\s+|\s+и\s+|\s+в\s+|\s+на\s+|\s+для\s+|\s+как\s+|\s+вместо\s+|,\s+/i)[0].trim();
  return value;
}

/* ============================================================
   Палитра
   ============================================================ */

function paletteFor(site) {
  const image = site.screenshot ? paletteDoc.images[site.screenshot] : null;
  const colors = (site.palette && site.palette.colors) || [];
  return {
    colors,
    mode: (site.palette && site.palette.mode) || (image && image.mode) || null,
    hue: (site.palette && site.palette.hue) || (image && image.hue) || null,
    width: image && image.width,
    height: image && image.height
  };
}

/* Понятное русское название цвета для палитры. */
function colorName(value) {
  const raw = String(value || '').replace('#', '').trim();
  if (!/^[0-9a-f]{3,8}$/i.test(raw)) return 'цвет';
  const hex = raw.length <= 4
    ? raw.slice(0, 3).split('').map((ch) => ch + ch).join('')
    : raw.slice(0, 6);
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (l > 0.96 && s < 0.35) return 'белый';
  if (l < 0.08) return 'чёрный';
  let h = 0;
  if (d !== 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
  }
  if (h >= 15 && h < 65 && l >= 0.6 && l < 0.92 && s < 0.45) return 'бежевый';
  if (s < 0.18) {
    if (l < 0.25) return 'тёмно-серый';
    if (l < 0.7) return 'серый';
    if (l < 0.9) return 'светло-серый';
    return 'почти белый';
  }
  if (h >= 40 && h < 70 && l < 0.35) return 'тёмно-оливковый';
  let base = 'красный';
  if (h < 15) base = 'красный';
  else if (h < 42) base = 'оранжевый';
  else if (h < 55) base = 'жёлтый';
  else if (h < 75) base = 'салатовый';
  else if (h < 160) base = 'зелёный';
  else if (h < 182) base = 'бирюзовый';
  else if (h < 202) base = 'голубой';
  else if (h < 250) base = 'синий';
  else if (h < 292) base = 'фиолетовый';
  else if (h < 330) base = 'пурпурный';
  else base = 'розовый';
  if (l < 0.36) return 'тёмно-' + base;
  if (l > 0.93) return 'светло-' + base;
  return base;
}

function swatches(colors, size) {
  if (!colors.length) return '';
  return `<span class="swatches${size === 'big' ? ' swatches--big' : ''}" aria-hidden="true">${
    colors.map((hex) => `<span class="swatch" style="background:${esc(hex)}"></span>`).join('')
  }</span>`;
}

function countryFacet(site) {
  const raw = String((site.facts && site.facts.country) || '').split(',')[0].trim();
  return raw ? { id: slugify(raw), title: raw } : { id: 'unknown', title: 'Не определено' };
}

/* Теги на странице сайта. Это ровно то, что человек видит в фильтрах каталога,
   но сгруппированное и в постоянном порядке: группа → свой серый оттенок.
   Порядок групп зафиксирован в брифе (AGENTS.md, «Требования брифа»); в
   data/sites.json отдельных полей для тегов нет — они выводятся из данных. */
const TAG_GROUPS = [
  'type', 'category', 'subcategory', 'audience', 'style',
  'mode', 'hue', 'technique', 'tech', 'lang', 'country'
];

function siteTags(site) {
  const palette = paletteFor(site);
  const country = countryFacet(site);
  const langs = (site.facts && site.facts.languages) || [];

  const techNames = [];
  const seenTech = new Set();
  for (const item of site.tech || []) {
    const name = techFilterName(item.name);
    // Как и в фильтре «Технологии»: только названия с латиницей, без дублей.
    if (!name || !/[A-Za-z]/.test(name)) continue;
    const id = slugify(name);
    if (seenTech.has(id)) continue;
    seenTech.add(id);
    techNames.push(displayTechName(name));
  }

  const byGroup = {
    type: site.site_type ? [title(TYPES, site.site_type)] : [],
    category: titles(CATS, site.categories || []),
    subcategory: titles(SUBS, site.subcategories || []),
    audience: titles(AUD, site.audience || []),
    style: titles(STYLES, site.styles || []),
    mode: palette.mode ? [`${title(MODES, palette.mode)} тема`] : [],
    hue: palette.hue ? [`${HUE_TITLES[palette.hue] || palette.hue} фон`] : [],
    technique: titles(TECHS, site.techniques || []),
    tech: techNames,
    lang: langs.includes('multi')
      ? ['Мультиязычный сайт']
      : titles(LANGS, langs).map((name) => `${name} язык`),
    country: country.id === 'unknown' ? [] : [country.title]
  };

  /* У «Темы палитры» и «Цвета фона» чип красится по значению, а не по группе:
     тёмная тема — чёрная, светлая — светло-серая, цветная — фиолетовый градиент;
     фон — в названный цвет (жёлтый фон жёлтый и т. д.). Поэтому тегу нужен kind. */
  const kinds = {
    mode: palette.mode,
    hue: palette.hue
  };

  return TAG_GROUPS.flatMap((group) => (byGroup[group] || []).map((label) => ({
    group,
    label,
    kind: kinds[group] || null
  })));
}

function searchIndex(site) {
  const parts = [
    site.name, site.domain, site.url, site.slot,
    site.description_own, site.description_user,
    (site.observations || []).join(' '),
    titles(CATS, site.categories).join(' '),
    titles(SUBS, site.subcategories).join(' '),
    titles(AUD, site.audience).join(' '),
    title(TYPES, site.site_type),
    titles(STYLES, site.styles).join(' '),
    titles(TECHS, site.techniques).join(' '),
    (site.tech || []).map((t) => t.name).join(' '),
    titles(LANGS, (site.facts && site.facts.languages) || []).join(' '),
    site.facts ? [site.facts.country, site.facts.author].join(' ') : '',
    site.notes || ''
  ];
  return parts.filter(Boolean).join(' · ').replace(/\s+/g, ' ').trim();
}

/* ============================================================
   Общие части разметки
   ============================================================ */

function header(prefix) {
  return `<header class="header">
  <div class="container header__inner">
    <a class="header__logo" href="${prefix}/index.html" aria-label="Коллекция сайтов — на главную">
      <img src="${prefix}/assets/logo.svg" alt="Коллекция сайтов" width="430" height="86" fetchpriority="high">
    </a>
  </div>
</header>`;
}

function footer() {
  return `<footer class="footer">
  <div class="container">
    <p>${sites.length} ${plural(sites.length, ['сайт', 'сайта', 'сайтов'])} в подборке · Личная коллекция Артёма Хмелёва</p>
  </div>
</footer>`;
}

function pageShell({ prefix, title: pageTitle, description, body, bodyClass }) {
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(pageTitle)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#FFFFFF">
<link rel="icon" href="${prefix}/assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${prefix}/assets/style.css">
<link rel="stylesheet" href="${prefix}/assets/fontawesome.css">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(pageTitle)}">
<meta property="og:description" content="${esc(description)}">
<script>document.documentElement.classList.add('js');</script>
</head>
<body${bodyClass ? ` class="${esc(bodyClass)}"` : ''}>
<a class="skip-link" href="#main">Перейти к содержимому</a>
${header(prefix)}
<main id="main">
${body}
</main>
${footer()}
<script src="${prefix}/assets/app.js"></script>
</body>
</html>
`;
}

/* ============================================================
   Каталог: карточки и фасеты
   ============================================================ */

function linkStateBadge(site) {
  if (site.link_state === 'dead') return '<span class="card__state card__state--dead">Недействующий сайт</span>';
  if (site.link_state === 'moved') return '<span class="card__state card__state--moved">Сайт переехал</span>';
  return '';
}

function card(site) {
  const palette = paletteFor(site);
  const href = `pages/${site.slot}-${site.slug}.html`;
  const shot = site.screenshot;

  const media = shot
    ? `<a class="card__media" href="${href}" tabindex="-1" aria-hidden="true">
        <img src="screens/${esc(shot)}" alt="" width="${palette.width || 1600}" height="${palette.height || 1000}" loading="lazy" decoding="async">
      </a>`
    : `<span class="card__media card__media--empty">Скриншот ещё не добавлен в screens/</span>`;

  const country = countryFacet(site);
  const facetValues = {
    cat: (site.categories || []).join(' '),
    sub: (site.subcategories || []).join(' '),
    aud: (site.audience || []).join(' '),
    type: site.site_type || '',
    style: (site.styles || []).join(' '),
    tech: (site.techniques || []).join(' '),
    stack: [...new Set((site.tech || []).map((t) => slugify(techFilterName(t.name))).filter(Boolean))].join(' '),
    lang: (site.facts && site.facts.languages ? site.facts.languages : []).join(' '),
    country: country.id,
    mode: palette.mode || '',
    hue: palette.hue || '',
    link: site.link_state === 'alive' ? 'active' : 'inactive'
  };

  const attrs = Object.entries(facetValues)
    .map(([key, value]) => `data-${key}="${esc(value)}"`)
    .join('\n      ');

  return `<article class="card"
      ${attrs}
      data-slot="${esc(site.slot)}"
      data-name="${esc(site.name)}"
      data-search="${esc(searchIndex(site))}">
    ${media}
    <div class="card__body">
      <div class="card__top">
        <span class="card__slot">${esc(site.slot)}</span>
        <h3 class="card__title"><a href="${href}">${esc(site.name)}</a></h3>
        ${linkStateBadge(site)}
      </div>
      <p class="card__desc card__desc--short">${esc(shortDescription(site))}</p>
      <p class="card__desc card__desc--long">${esc(fullDescription(site))}</p>
      <div class="card__foot">
        ${swatches(palette.colors)}
        <a class="card__open" href="${esc(site.url)}" target="_blank" rel="noopener noreferrer">Открыть сайт ↗</a>
      </div>
    </div>
  </article>`;
}

const FACET_ICONS = {
  cat: 'fa-layer-group',
  sub: 'fa-sitemap',
  aud: 'fa-users',
  type: 'fa-window-maximize',
  style: 'fa-palette',
  tech: 'fa-magic',
  stack: 'fa-code',
  mode: 'fa-adjust',
  hue: 'fa-tint',
  lang: 'fa-language',
  country: 'fa-globe',
  link: 'fa-link'
};

/* Иконка каждому приёму: подбирается вручную, по смыслу приёма */
const TECHNIQUE_ICONS = {
  'scroll-telling': 'fas fa-scroll',
  'sticky-sections': 'fas fa-thumbtack',
  parallax: 'fas fa-layer-group',
  'horizontal-scroll': 'fas fa-arrows-alt-h',
  webgl3d: 'fas fa-cube',
  'custom-cursor': 'fas fa-mouse-pointer',
  preloader: 'fas fa-spinner',
  'page-transitions': 'fas fa-exchange-alt',
  sound: 'fas fa-volume-up',
  'video-bg': 'fas fa-video',
  'type-animation': 'fas fa-keyboard',
  'broken-grid': 'fas fa-th',
  game: 'fas fa-gamepad',
  'drag-interaction': 'fas fa-arrows-alt',
  marquee: 'fas fa-infinity',
  'micro-interactions': 'fas fa-bolt',
  'dark-default': 'fas fa-moon',
  generative: 'fas fa-random',
  'chat-ui': 'fas fa-comments',
  'illustration-hand': 'fas fa-pencil-alt',
  'data-viz': 'fas fa-chart-bar',
  'click-reveal': 'fas fa-eye',
  'shader-text': 'fas fa-magic',
  'vector-animation': 'fas fa-film'
};

/* Служебные записи в списке технологий без собственной иконки */
const TECH_ICON_EXACT = {
  'не подтверждено': 'fas fa-question-circle',
  'чего нет': 'fas fa-ban',
  'библиотек анимации нет': 'fas fa-ban',
  'разрешено политикой, но не подтверждено запросами': 'fas fa-question-circle',
  'внешние сервисы': 'fas fa-puzzle-piece',
  'видео и шрифты': 'fas fa-video'
};

/* Правила иконок для технологий: первое совпадение побеждает.
   Бренды Font Awesome — где есть настоящий логотип, иначе образ по смыслу. */
const TECH_ICON_RULES = [
  [/sentry/i, 'fas fa-bug'],
  [/yoast|seo|sitemap|json-ld|schema\.org|микроразметка|машиночитаем|\bjson\b/i, 'fas fa-tags'],
  [/elementor/i, 'fab fa-elementor'],
  [/wordpress|wpgraphql|wpforms|wp-beginner|woocommerce|w3 total cache/i, 'fab fa-wordpress'],
  [/shopify/i, 'fab fa-shopify'],
  [/sass|scss\b/i, 'fab fa-sass'],
  [/css3\b|css\b|css-маски|css-пружина|токены в css|css variables|css-перемен/i, 'fab fa-css3'],
  [/html5\b|\bhtml\b|html, css/i, 'fab fa-html5'],
  [/изображени|lazysizes|ленив/i, 'fas fa-image'],
  [/шрифт|шрифты|гарнитур|глиф|typeface|\bfonts?\b|\bfont\b|geist|\binter\b|switzer|suisse|söhne|soehne|self-hosted|самохост|webfont|web font|season mix|proxima|oracle|woodland|america|neue|grotesk|sans\b|mono\b/i, 'fas fa-font'],
  [/иконки|icons|phosphor|material symbols/i, 'fas fa-icons'],
  [/бандл|сборка сжаты|сжатых ассетов/i, 'fas fa-box-open'],
  [/рукописн|без фреймворка|свои стили/i, 'fas fa-file-code'],
  [/react-three|three\.js|threejs|\bthree\b|webgl|glsl|\bogl\b|gltf|draco|ktx2|meshopt|postprocessing|шейдер|сплаты|splat/i, 'fas fa-cube'],
  [/framer motion|motion \(/i, 'fab fa-react'],
  [/react|next\.js|next\/|\bnext\b|turbopack/i, 'fab fa-react'],
  [/vue|nuxt|pinia|vue-router/i, 'fab fa-vuejs'],
  [/angular/i, 'fab fa-angular'],
  [/svelte/i, 'fas fa-bolt'],
  [/astro/i, 'fas fa-rocket'],
  [/vite|rolldown/i, 'fas fa-bolt'],
  [/tailwind/i, 'fas fa-wind'],
  [/figma/i, 'fab fa-figma'],
  [/dribbble/i, 'fab fa-dribbble'],
  [/sketch\b/i, 'fab fa-sketch'],
  [/unity/i, 'fas fa-gamepad'],
  [/matter\.js|physics/i, 'fas fa-atom'],
  [/blender|spline|playcanvas|pixi|canvas/i, 'fas fa-cubes'],
  [/lottie|rive/i, 'fas fa-film'],
  [/gsap|\bmotion\b|requestanimationframe|intersectionobserver|анимаци/i, 'fas fa-bolt'],
  [/lenis|scrolltrigger|scroll\b|swiper|embla|barba|pace\.js|taxi\.js|locomotive|скролл|инерцион/i, 'fas fa-arrows-alt-v'],
  [/vimeo/i, 'fab fa-vimeo-v'],
  [/video|mux|hls\.js|\bhls\b|av1|h\.264|hevc|\bmp4\b|livekit|видео/i, 'fas fa-video'],
  [/audio|sound|howler|web audio|звук|аудио/i, 'fas fa-volume-up'],
  [/аналитика|analytics|ga4|google analytics|gtm|google tag|plausible|posthog|mixpanel|clarity|umami|goatcounter|datadog|hotjar|vwo|fathom/i, 'fas fa-chart-line'],
  [/cookie|consent|onetrust|osano|cookiebot|vanilla-cookieconsent/i, 'fas fa-cookie'],
  [/pixel|пиксель|viral|affiliate|маркетинг/i, 'fas fa-bullhorn'],
  [/okendo|judge\.me|отзыв|review/i, 'fas fa-star'],
  [/klaviyo|mailchimp|email/i, 'fas fa-envelope-open-text'],
  [/cal\.com/i, 'fas fa-calendar-check'],
  [/gorgias|zendesk|support/i, 'fas fa-headset'],
  [/intercom|hubspot|chat|whatsapp|telegram|мессенджер/i, 'fas fa-comments'],
  [/algolia|elasticsearch|search\b|поиск/i, 'fas fa-search'],
  [/framer|webflow|tilda|сайт-конструктор/i, 'fas fa-pencil-ruler'],
  [/mapbox|google maps|places|карт/i, 'fas fa-map-marked-alt'],
  [/graphql|apollo/i, 'fas fa-project-diagram'],
  [/supabase|postgres|database|\bredis\b|\bsql\b|basehub/i, 'fas fa-database'],
  [/cms|sanity|contentful|prismic|datocms|storyblok|craft cms|surface cms/i, 'fas fa-database'],
  [/firebase/i, 'fas fa-fire'],
  [/aws|\bs3\b|cloudfront|\bec2\b|amazon/i, 'fab fa-aws'],
  [/digitalocean|digital ocean/i, 'fab fa-digital-ocean'],
  [/vercel|netlify|bunny|imgix|cloudinary|cdnjs|cloudflare|google cloud|\bcdn\b/i, 'fas fa-cloud'],
  [/nginx|apache|openresty|litespeed|hostinger|bluehost|хостинг|hosting|\bserver\b/i, 'fas fa-server'],
  [/обновлен|update/i, 'fas fa-sync-alt'],
  [/stripe|paddle|lemon|rewardful|polar|подписк|оплат|subscription|credit/i, 'fas fa-credit-card'],
  [/formspree|typeform|uppy|filepond|form|форм/i, 'fas fa-clipboard-list'],
  [/clerk|recaptcha|captcha|auth/i, 'fas fa-user-shield'],
  [/pwa|service worker/i, 'fas fa-mobile-alt'],
  [/view transitions/i, 'fas fa-exchange-alt'],
  [/webhook|rest api|\bapi\b/i, 'fas fa-plug'],
  [/svg|vector\b/i, 'fas fa-vector-square'],
  [/shoelace|web components|declarative shadow dom|base ui|design system|дизайн-систем/i, 'fas fa-th-large'],
  [/openai|gpt|llm|machine learning|ии|агент|yuka/i, 'fas fa-robot'],
  [/безопасност|security|hsts/i, 'fas fa-shield-alt'],
  [/жидкост|navier|fluid/i, 'fas fa-water'],
  [/токены|токен|\(тема\)/i, 'fas fa-palette'],
  [/рендер/i, 'fas fa-desktop'],
  [/router/i, 'fas fa-route'],
  [/node\.js|nodejs|\bnode\b|\bnpm\b/i, 'fab fa-node-js'],
  [/javascript|\bjs\b|jquery|typescript/i, 'fab fa-js'],
  [/python/i, 'fab fa-python'],
  [/\bphp\b/i, 'fab fa-php'],
  [/\bjava\b/i, 'fab fa-java'],
  [/ruby|rails/i, 'fas fa-gem'],
  [/laravel/i, 'fab fa-laravel'],
  [/drupal/i, 'fab fa-drupal'],
  [/joomla/i, 'fab fa-joomla'],
  [/magento/i, 'fab fa-magento'],
  [/typo3/i, 'fab fa-typo3'],
  [/tweakpane/i, 'fas fa-sliders-h'],
  [/fern\b|документац|docs\b/i, 'fas fa-book-open'],
  [/shiki|syntax/i, 'fas fa-code'],
  [/github/i, 'fab fa-github'],
  [/\bgit\b/i, 'fab fa-git'],
  [/slack/i, 'fab fa-slack']
];

function techniqueIcon(id) {
  return TECHNIQUE_ICONS[id] || 'fas fa-magic';
}

function techIcon(name) {
  const key = String(name).trim().toLowerCase();
  if (TECH_ICON_EXACT[key]) return TECH_ICON_EXACT[key];
  for (const [pattern, icon] of TECH_ICON_RULES) {
    if (pattern.test(name)) return icon;
  }
  return 'fas fa-microchip';
}

function facetGroup({ group, title: groupTitle, values }) {
  const icon = FACET_ICONS[group] || 'fa-filter';
  const items = values
    .map((value) => `<label class="check${value.swatch ? ' check--swatch' : ''}">
          <input type="checkbox" data-group="${group}" data-group-title="${esc(groupTitle)}" data-label="${esc(value.title)}" value="${esc(value.id)}">
          <span${value.swatch ? ` style="--dot:${esc(value.swatch)}"` : ''}>${esc(value.title)}</span>
          <span class="facet__count">${value.count}</span>
        </label>`)
    .join('\n        ');

  if (!items) return '';
  return `<details class="facet">
      <summary><i class="fas ${icon} fa-fw facet__icon" aria-hidden="true"></i><span>${esc(groupTitle)}</span></summary>
      <div class="facet__body">
        <div class="facet__list">
          ${items}
        </div>
      </div>
    </details>`;
}

function countBy(predicate) {
  return sites.filter(predicate).length;
}

function buildFacets() {
  const usedCats = taxonomy.categories.filter((c) => countBy((s) => (s.categories || []).includes(c.id)));
  const usedSubs = [...SUBS.values()].filter((sub) => countBy((s) => (s.subcategories || []).includes(sub.id)));
  const usedAud = taxonomy.audiences.filter((a) => countBy((s) => (s.audience || []).includes(a.id)));
  const usedTypes = taxonomy.site_types.filter((t) => countBy((s) => s.site_type === t.id));
  const usedStyles = taxonomy.styles.filter((st) => countBy((s) => (s.styles || []).includes(st.id)));
  const usedTechs = taxonomy.techniques.filter((t) => countBy((s) => (s.techniques || []).includes(t.id)));
  const usedLangs = taxonomy.languages.filter((l) => countBy((s) => (s.facts && s.facts.languages || []).includes(l.id)));

  const stackMap = new Map();
  for (const site of sites) {
    const seen = new Set();
    for (const item of site.tech || []) {
      const name = techFilterName(item.name);
      /* В фильтр идут только названия технологий: русские описательные
         заметки вроде «Чего нет» или «Собственный бандл» — не фильтр. */
      if (!name || !/[A-Za-z]/.test(name)) continue;
      const id = slugify(name);
      if (!stackMap.has(id)) stackMap.set(id, { id, title: displayTechName(name), count: 0 });
      if (!seen.has(id)) {
        stackMap.get(id).count += 1;
        seen.add(id);
      }
    }
  }
  const usedStack = [...stackMap.values()];

  const modeMap = new Map();
  const hueMap = new Map();
  const countryMap = new Map();
  for (const site of sites) {
    const palette = paletteFor(site);
    if (palette.mode) modeMap.set(palette.mode, (modeMap.get(palette.mode) || 0) + 1);
    if (palette.hue) hueMap.set(palette.hue, (hueMap.get(palette.hue) || 0) + 1);
    const country = countryFacet(site);
    const entry = countryMap.get(country.id) || { ...country, count: 0 };
    entry.count += 1;
    countryMap.set(country.id, entry);
  }

  const groups = [
    { group: 'cat', title: 'Категория', values: sortFacetValues(usedCats.map((c) => ({ id: c.id, title: c.title, count: countBy((s) => (s.categories || []).includes(c.id)) })), true) },
    { group: 'sub', title: 'Подкатегория', values: sortFacetValues(usedSubs.map((sub) => ({ id: sub.id, title: sub.title, count: countBy((s) => (s.subcategories || []).includes(sub.id)) })), true) },
    { group: 'aud', title: 'Для кого', values: sortFacetValues(usedAud.map((a) => ({ id: a.id, title: a.title, count: countBy((s) => (s.audience || []).includes(a.id)) })), true) },
    { group: 'type', title: 'Тип сайта', values: sortFacetValues(usedTypes.map((t) => ({ id: t.id, title: t.title, count: countBy((s) => s.site_type === t.id) })), true) },
    { group: 'style', title: 'Визуальный стиль', values: sortFacetValues(usedStyles.map((st) => ({ id: st.id, title: st.title, count: countBy((s) => (s.styles || []).includes(st.id)) })), true) },
    { group: 'tech', title: 'Приёмы', values: sortFacetValues(usedTechs.map((t) => ({ id: t.id, title: t.title, count: countBy((s) => (s.techniques || []).includes(t.id)) })), true) },
    { group: 'stack', title: 'Технологии', values: sortFacetValues(usedStack, false) },
    { group: 'mode', title: 'Тема палитры', values: sortFacetValues(taxonomy.palette_modes.filter((m) => modeMap.has(m.id)).map((m) => ({ id: m.id, title: m.title, count: modeMap.get(m.id) })), true) },
    { group: 'hue', title: 'Цвет фона', values: sortFacetValues(Object.entries(HUE_TITLES).filter(([id]) => hueMap.has(id)).map(([id, label]) => ({ id, title: label, count: hueMap.get(id), swatch: HUE_SWATCHES[id] })), true) },
    { group: 'lang', title: 'Язык сайта', values: sortFacetValues(usedLangs.map((l) => ({ id: l.id, title: l.title, count: countBy((s) => (s.facts && s.facts.languages || []).includes(l.id)) })), true) }
  ];

  const countries = sortFacetValues([...countryMap.values()], true);
  const unknownCountry = countries.find((country) => country.id === 'unknown');
  groups.push({
    group: 'country',
    title: 'Страна',
    values: unknownCountry ? [...countries.filter((country) => country.id !== 'unknown'), unknownCountry] : countries
  });

  const activeCount = sites.filter((site) => site.link_state === 'alive').length;
  groups.push({
    group: 'link',
    title: 'Актуальность сайта',
    values: [
      { id: 'active', title: 'Действующий', count: activeCount },
      { id: 'inactive', title: 'Недействующий', count: sites.length - activeCount }
    ]
  });

  return groups.filter((group) => group.values.length);
}

/* ============================================================
   index.html
   ============================================================ */

function renderCatalog() {
  const facets = buildFacets()
    .map((group) => facetGroup(group))
    .filter(Boolean)
    .join('\n      ');

  /* По умолчанию каталог открывается с конца коллекции: свежие сайты сверху */
  const cards = sites
    .slice()
    .sort((a, b) => b.slot.localeCompare(a.slot))
    .map(card)
    .join('\n    ');

  const body = `<section class="hero container">
  <h1 class="visually-hidden">Коллекция сайтов — каталог понравившихся сайтов</h1>
  <p class="hero__text">Личная коллекция сайтов, которые запомнились: каждый — со своей страницей-разбором,
  где видно, что это, чем интересен, кто и на чём сделал. Ищите по категории, стилю, приёму, технологии
  или палитре, сочетайте фильтры и делитесь ссылкой на подборку.</p>
</section>

<section class="section section--tight container" aria-label="Поиск и фильтры">
  <div class="toolbar" role="search">
    <div class="search">
      <label class="search__label" for="q">Поиск по коллекции</label>
      <div class="search__row">
        <input class="search__input" id="q" type="search" autocomplete="off"
               placeholder="Название, домен, описание, приём, технология…">
        <button class="btn btn--ghost" type="button" id="copy-link"><i class="fas fa-copy fa-fw" aria-hidden="true"></i><span class="btn__label">Скопировать подборку</span></button>
        <button class="btn btn--ghost" type="button" id="reset"><i class="fas fa-undo fa-fw" aria-hidden="true"></i><span class="btn__label">Сбросить всё</span></button>
      </div>
    </div>
    <div class="toolbar__row">
      <div class="field">
        <label class="field__label" for="sort">Сортировка</label>
        <select id="sort">
          <option value="slot-desc" selected>По номеру с конца</option>
          <option value="slot">По номеру</option>
          <option value="name">По названию</option>
        </select>
      </div>
      <div class="field">
        <span class="field__label" id="view-label">Вид</span>
        <span class="viewswitch" role="group" aria-labelledby="view-label">
          <button class="btn btn--ghost btn--small" type="button" data-view="cards" aria-pressed="true">Карточки</button>
          <button class="btn btn--ghost btn--small" type="button" data-view="list" aria-pressed="false">Список</button>
        </span>
      </div>
      <p class="small muted toolbar__hint">Быстро: <kbd>/</kbd> — в поиск, <kbd>Esc</kbd> — очистить</p>
    </div>
  </div>

  <div class="layout">
    <aside class="facets" aria-label="Фильтры">
      <div class="facets__head">
        <h2 style="margin:0;font-size:var(--fs-h3)">Фильтры</h2>
        <span class="small muted">${sites.length} ${plural(sites.length, ['сайт', 'сайта', 'сайтов'])}</span>
      </div>
      ${facets}
    </aside>

    <div>
      <div class="chips" id="chips"></div>
      <div class="resultbar">
        <p class="resultbar__count" id="result-count" aria-live="polite" style="margin:0">${sites.length} ${plural(sites.length, ['сайт', 'сайта', 'сайтов'])} из ${sites.length}</p>
      </div>

      <div class="grid" id="grid">
    ${cards}
      </div>

      <div class="empty" id="empty" hidden>
        <h3>Ничего не нашлось</h3>
        <p>По запросу <span id="empty-query"></span> в коллекции пусто. Попробуйте убрать часть фильтров
        или поискать по домену — например, <code>basement</code>.</p>
        <button class="btn btn--accent" type="button" id="empty-reset">Сбросить фильтры</button>
      </div>
    </div>
  </div>
</section>
${feedbackSection()}`;

  return pageShell({
    prefix: '.',
    title: 'Коллекция сайтов — каталог референсов',
    description: `Личная коллекция сайтов с разбором каждого: ${sites.length} сайтов, поиск по категориям, стилям, приёмам, технологиям и палитрам, отдельная страница на каждый сайт.`,
    bodyClass: 'page--catalog',
    body
  });
}

/* ============================================================
   pages/*.html
   ============================================================ */

/* Постоянная секция перед футером: контакты автора коллекции */
function feedbackSection() {
  return `<section class="feedback" aria-label="Связаться с автором коллекции">
  <div class="container">
    <h2 class="feedback__name">Артём Хмелёв</h2>
    <p class="feedback__about">Веб-дизайн, разработка сайтов и сопровождение бизнеса онлайн: от прототипа до запуска и ведения соцсетей</p>
    <p class="feedback__contacts">
      <a href="mailto:artem0203@yandex.ru"><i class="fas fa-envelope fa-fw" aria-hidden="true"></i>artem0203@yandex.ru</a>
    </p>
  </div>
</section>`;
}

function renderSite(site) {
  const palette = paletteFor(site);
  const facts = site.facts || {};
  const notes = site.notes || '';
  const prefix = '..';

  const shot = site.screenshot
    ? `<figure class="shot">
      <img src="../screens/${esc(site.screenshot)}" alt="Скриншот главной страницы ${esc(site.name)}"
           width="${palette.width || 1600}" height="${palette.height || 1000}" decoding="async" fetchpriority="high">
    </figure>`
    : `<div class="shot--missing">Скриншот ещё не добавлен в <code>screens/</code>.<br>Положите файл <code>${esc(site.slot)}.webp</code> и пересоберите страницы.</div>`;

  /* «Что это» — единый текст: своё описание и описание владельца коллекции */
  const intro = [site.description_own, site.description_user]
    .map((part) => String(part || '').trim())
    .filter(Boolean)
    .join(' ');

  const langs = titles(LANGS, facts.languages || []);

  const paletteRows = palette.colors.map((hex) => {
    const value = String(hex).toUpperCase();
    return `<li class="palette-row">
          <span class="swatch" style="background:${esc(value)}" aria-hidden="true"></span>
          <code>${esc(value)}</code> — ${esc(colorName(value))}
        </li>`;
  }).join('\n        ');

  const paletteBlock = palette.colors.length
    ? `<div class="swatches swatches--big" aria-hidden="true">${palette.colors.map((hex) => `<span class="swatch" style="background:${esc(hex)}"></span>`).join('')}</div>
       <p class="palette-actions"><button class="btn btn--ghost btn--small" type="button" data-copy-palette="${esc(palette.colors.map((hex) => String(hex).toUpperCase()).join(', '))}">Скопировать палитру</button></p>
       <ul class="palette-list">
        ${paletteRows}
       </ul>
       <dl class="specs" style="margin-top:var(--space-2)">
         <div><dt>Режим</dt><dd>${palette.mode ? esc(title(MODES, palette.mode)) : '<span class="placeholder">не измерено</span>'}</dd></div>
         <div><dt>Цвет фона</dt><dd>${palette.hue ? esc(HUE_TITLES[palette.hue] || palette.hue) : '<span class="placeholder">не измерено</span>'}</dd></div>
       </dl>`
    : '<p class="placeholder">палитра не измерена</p>';

  const body = `<nav class="breadcrumbs container container--narrow" aria-label="Хлебные крошки">
  <ol>
    <li><a href="../index.html">Главная</a></li>
    <li>${esc(site.name)}</li>
  </ol>
</nav>

<article class="container container--narrow">
  <header class="site-head">
    <h1>${esc(site.name)}</h1>
    <ul class="taglist">
      ${siteTags(site).map((tag) => `<li><span class="tag tag--g-${tag.group}${tag.kind ? ` tag--${tag.group}-${esc(tag.kind)}` : ''}">${esc(tag.label)}</span></li>`).join('\n      ')}
      <li><span class="tag tag--status ${site.link_state === 'alive' ? 'tag--active' : 'tag--inactive'}">${site.link_state === 'alive' ? 'Действующий сайт' : 'Недействующий сайт'}</span></li>
    </ul>
    <p class="site-head__url"><a href="${esc(site.url)}" target="_blank" rel="noopener noreferrer">${esc(site.url)}</a></p>
  </header>

  ${shot}

  <div class="site-intro">
    <section class="site-section">
      <h2>Что это</h2>
      <p>${esc(intro)}</p>
    </section>

    <section class="site-section">
      <h2>Что смотреть в первую очередь</h2>
      <p>${notes ? esc(notes) : '<span class="placeholder">заметок пока нет</span>'}</p>
    </section>
  </div>

  ${(site.techniques || []).length ? `<section class="site-section site-section--techniques">
    <h2>Приёмы</h2>
    <ul class="tech-list">
      ${site.techniques.map((id) => `<li><i class="${techniqueIcon(id)} fa-fw" aria-hidden="true"></i><strong>${esc(title(TECHS, id))}</strong></li>`).join('')}
    </ul>
  </section>` : ''}

  ${site.observations && site.observations.length ? `<section class="site-section site-section--observations">
    <h2>Интересные факты</h2>
    <ol>${site.observations.map((item) => `<li>${esc(item)}</li>`).join('')}</ol>
  </section>` : ''}

  <div class="site-cards">
    <section class="panel">
      <h2>Паспорт</h2>
      <dl class="specs">
        <div><dt>Домен</dt><dd class="mono">${esc(site.domain)}</dd></div>
        <div><dt>Тип сайта</dt><dd>${esc(title(TYPES, site.site_type))}</dd></div>
        <div><dt>Категории</dt><dd>${joinOr(titles(CATS, site.categories))}</dd></div>
        <div><dt>Подкатегории</dt><dd>${joinOr(titles(SUBS, site.subcategories))}</dd></div>
        <div><dt>Для кого</dt><dd>${joinOr(titles(AUD, site.audience))}</dd></div>
        <div><dt>Стиль</dt><dd>${joinOr(titles(STYLES, site.styles))}</dd></div>
        <div><dt>Язык</dt><dd>${joinOr(langs)}</dd></div>
        <div><dt>Страна</dt><dd>${orDash(facts.country)}</dd></div>
        <div><dt>Автор</dt><dd>${orDash(facts.author)}</dd></div>
        <div><dt>Год</dt><dd>${orDash(facts.year)}</dd></div>
        <div><dt>Добавлен в коллекцию</dt><dd>${fmtDate(site.added)}</dd></div>
      </dl>
    </section>

    <section class="panel">
      <h2>Палитра</h2>
      ${paletteBlock}
    </section>
  </div>

  ${(site.tech || []).length ? `<section class="site-section site-section--tech">
    <h2>Технологии</h2>
    <ul class="tech-list">
      ${site.tech.map((item) => `<li><i class="${techIcon(item.name)} fa-fw" aria-hidden="true"></i><strong>${esc(displayTechName(item.name))}</strong></li>`).join('')}
    </ul>
  </section>` : ''}
</article>

${feedbackSection()}`;

  return pageShell({
    prefix,
    title: `${site.name} — сайт в коллекции`,
    description: shortDescription(site).slice(0, 150),
    body
  });
}

/* ============================================================
   Запись
   ============================================================ */

mkdirSync(join(ROOT, 'pages'), { recursive: true });

const written = [];
const write = (rel, content) => {
  writeFileSync(join(ROOT, rel), content, 'utf8');
  written.push(rel);
};

write('index.html', renderCatalog());

for (const site of sites) {
  write(`pages/${site.slot}-${site.slug}.html`, renderSite(site));
}

if (!QUIET) {
  console.log('Собрано страниц: ' + written.length + ' (' + sites.length + ' сайтов + каталог)');
}
