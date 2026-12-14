// Catálogo depurado: únicamente artículos compartidos de limpieza y equipamiento del baño.
// Cero artículos de uso personal y cero artículos fuera del baño.

import { ICONIFY_DATA } from './iconData.js';

export const PRODUCT_CATEGORIES = [
  {
    id: 'quimicos',
    label: 'Químicos y líquidos',
    shortLabel: 'Químicos',
    bg: '#E2EEE8',
    fg: '#1E4435',
    border: '#2A5C48',
  },
  {
    id: 'utensilios',
    label: 'Utensilios de limpieza',
    shortLabel: 'Utensilios',
    bg: '#F5E7C4',
    fg: '#5A3800',
    border: '#9A6300',
  },
  {
    id: 'bano',
    label: 'Equipamiento del baño',
    shortLabel: 'Baño',
    bg: '#F7E7E2',
    fg: '#7D2816',
    border: '#A83E28',
  },
];

// Compatibilidad con categorías anteriores guardadas en localStorage/Firestore
const LEGACY_CATEGORY_MAP = {
  trapos: 'utensilios',
  escobas: 'utensilios',
  bolsas: 'utensilios',
  hogar: 'bano',
};

export function normalizeCategoryId(categoryId) {
  if (PRODUCT_CATEGORIES.some((c) => c.id === categoryId)) return categoryId;
  return LEGACY_CATEGORY_MAP[categoryId] || 'quimicos';
}

export function getCategoryMeta(categoryId) {
  const norm = normalizeCategoryId(categoryId);
  return PRODUCT_CATEGORIES.find((c) => c.id === norm) || PRODUCT_CATEGORIES[0];
}

export function normalizeText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

// Exactamente los 24 artículos compartidos permitidos
export const HOUSEHOLD_ICONS = [
  // Químicos y líquidos (7)
  { id: 'bleach', label: 'Lejía', category: 'quimicos', keywords: ['lejia', 'cloro', 'clorox', 'blanqueador'] },
  { id: 'detergent', label: 'Detergente', category: 'quimicos', keywords: ['detergente', 'liquido', 'polvo', 'ace', 'sapolio', 'ariel'] },
  { id: 'disinfectant', label: 'Desinfectante / Pino', category: 'quimicos', keywords: ['desinfectante', 'pino', 'pinosol', 'poett', 'kreso', 'piso'] },
  { id: 'spray', label: 'Limpiavidrios', category: 'quimicos', keywords: ['limpiavidrios', 'limpia vidrios', 'vidrio', 'espejo', 'spray'] },
  { id: 'quitasarro', label: 'Quitasarro / Ácido', category: 'quimicos', keywords: ['quitasarro', 'acido', 'muriatico', 'sarro', 'harpic'] },
  { id: 'airfreshener', label: 'Aromatizante spray', category: 'quimicos', keywords: ['aromatizante', 'ambientador', 'aerosol', 'glade', 'olor', 'spray', 'liquido'] },
  { id: 'solid_freshener', label: 'Pastilla aromatizante', category: 'quimicos', keywords: ['pastilla', 'solida', 'solido', 'aromatizante solido', 'inodoro', 'wc', 'canasta', 'pato', 'bloque', 'ambientador solido'] },

  // Utensilios de limpieza (10)
  { id: 'cloth', label: 'Trapo de piso', category: 'utensilios', keywords: ['trapo', 'piso', 'jerga', 'pano', 'microfibra', 'franela'] },
  { id: 'sponge', label: 'Esponja', category: 'utensilios', keywords: ['esponja', 'fregar', 'bano', 'fibra'] },
  { id: 'broom', label: 'Escoba', category: 'utensilios', keywords: ['escoba', 'barrer', 'cerdas', 'piso'] },
  { id: 'dustpan', label: 'Recogedor', category: 'utensilios', keywords: ['recogedor', 'pala', 'barrer'] },
  { id: 'mop', label: 'Trapeador', category: 'utensilios', keywords: ['trapeador', 'mopa', 'trapear', 'mechudo'] },
  { id: 'bucket', label: 'Balde', category: 'utensilios', keywords: ['balde', 'cubeta', 'escurridor', 'agua', 'tina'] },
  { id: 'gloves', label: 'Guantes de limpieza', category: 'utensilios', keywords: ['guantes', 'guante', 'hule', 'jebe', 'latex'] },
  { id: 'toilet_brush', label: 'Cepillo de inodoro', category: 'utensilios', keywords: ['cepillo', 'inodoro', 'escobilla', 'wc'] },
  { id: 'plunger', label: 'Desatorador', category: 'utensilios', keywords: ['desatorador', 'sopapa', 'chupa', 'destapador', 'desague'] },
  { id: 'trash_bag', label: 'Bolsas de basura', category: 'utensilios', keywords: ['bolsa', 'bolsas', 'basura', 'negra', 'azul', 'tacho'] },

  // Equipamiento del baño (7)
  { id: 'light_bulb', label: 'Foco / Bombilla', category: 'bano', keywords: ['foco', 'bombilla', 'led', 'luz', 'lampara'] },
  { id: 'shower_curtain', label: 'Cortina de baño', category: 'bano', keywords: ['cortina', 'ducha', 'bano', 'argollas', 'tubo'] },
  { id: 'shelf', label: 'Estante / Repisa', category: 'bano', keywords: ['estante', 'repisa', 'esquinero', 'organizador', 'bano'] },
  { id: 'mirror', label: 'Espejo', category: 'bano', keywords: ['espejo', 'lavatorio', 'pared', 'bano'] },
  { id: 'rug', label: 'Tapete / Alfombra', category: 'bano', keywords: ['tapete', 'alfombra', 'piso', 'bano', 'antideslizante'] },
  { id: 'trash_bin', label: 'Tacho de basura', category: 'bano', keywords: ['tacho', 'basura', 'papelera', 'pedal', 'bote', 'bano'] },
  { id: 'hook', label: 'Perchero / Ganchos', category: 'bano', keywords: ['perchero', 'gancho', 'ganchos', 'colgador', 'adhesivo', 'bano'] },
];

export const CHORE_ICONS = {
  bano: { iconKey: 'shower', bg: '#F7E7E2', fg: '#872E1B' },
  basura: { iconKey: 'trash_bag', bg: '#E2EEE8', fg: '#1E4435' },
};

export function getIconById(iconId) {
  return HOUSEHOLD_ICONS.find((i) => i.id === iconId) || HOUSEHOLD_ICONS[0];
}

export function renderIconSvg(iconId, sizeClass = 'w-6 h-6') {
  const data = ICONIFY_DATA[iconId] || ICONIFY_DATA.bleach;
  return `<svg viewBox="${data.viewBox}" class="${sizeClass} shrink-0" aria-hidden="true">${data.body}</svg>`;
}

export function renderIconBadgeHtml(iconId, categoryId = null, sizeClass = 'w-11 h-11') {
  const icon = getIconById(iconId);
  const cat = getCategoryMeta(categoryId || icon.category);
  const innerSize = sizeClass.includes('w-6')
    ? 'w-4 h-4'
    : sizeClass.includes('w-8')
      ? 'w-6 h-6'
      : 'w-8 h-8';
  return `
    <span
      class="${sizeClass} rounded-[var(--radius-control)] border-[1.5px] inline-flex items-center justify-center shrink-0 shadow-[1.5px_1.5px_0px_#1E1B16]"
      style="background-color: ${cat.bg}; color: ${cat.fg}; border-color: #1E1B16;"
      title="${icon.label}"
    >
      ${renderIconSvg(icon.id, innerSize)}
    </span>
  `;
}

// Marco visual destacado (mitad 50% de la tarjeta de producto) con ícono grande, nítido y centrado
export function renderProductHeroIconHtml(iconId, categoryId = null) {
  const icon = getIconById(iconId);
  const cat = getCategoryMeta(categoryId || icon.category);
  return `
    <div
      class="w-full h-full min-h-[156px] sm:min-h-[180px] rounded-[var(--radius-control)] border-2 border-ink flex items-center justify-center p-2.5 sm:p-3.5 shadow-[2px_2px_0px_#1E1B16]"
      style="background-color: ${cat.bg}; color: ${cat.fg};"
      title="${icon.label}"
    >
      ${renderIconSvg(icon.id, 'w-24 h-24 sm:w-28 sm:h-28')}
    </div>
  `;
}

export function renderChoreIconBadgeHtml(choreType, sizeClass = 'w-8 h-8') {
  const meta = CHORE_ICONS[choreType] || CHORE_ICONS.bano;
  const innerSize = sizeClass.includes('w-6') ? 'w-4 h-4' : 'w-5 h-5';
  return `
    <span
      class="${sizeClass} rounded-[var(--radius-control)] border-[1.5px] border-ink inline-flex items-center justify-center shrink-0"
      style="background-color: ${meta.bg}; color: ${meta.fg};"
      aria-hidden="true"
    >
      ${renderIconSvg(meta.iconKey, innerSize)}
    </span>
  `;
}

// Lista estricta y depurada de los 24 artículos compartidos permitidos
export const PRODUCT_SUGGESTIONS = [
  // Químicos y líquidos
  { name: 'Lejía', category: 'quimicos', icon: 'bleach', kind: 'consumible', keywords: ['cloro', 'clorox', 'blanqueador'] },
  { name: 'Detergente', category: 'quimicos', icon: 'detergent', kind: 'consumible', keywords: ['liquido', 'polvo', 'ace', 'sapolio', 'ariel'] },
  { name: 'Desinfectante / Pino', category: 'quimicos', icon: 'disinfectant', kind: 'consumible', keywords: ['pino', 'pinosol', 'poett', 'kreso', 'piso'] },
  { name: 'Limpiavidrios', category: 'quimicos', icon: 'spray', kind: 'consumible', keywords: ['limpia vidrios', 'vidrio', 'espejo', 'spray'] },
  { name: 'Quitasarro / Ácido muriático', category: 'quimicos', icon: 'quitasarro', kind: 'consumible', keywords: ['quitasarro', 'acido', 'muriatico', 'sarro', 'harpic'] },
  { name: 'Aromatizante de baño (spray)', category: 'quimicos', icon: 'airfreshener', kind: 'consumible', keywords: ['aromatizante', 'ambientador', 'aerosol', 'glade', 'olor', 'spray', 'liquido'] },
  { name: 'Pastilla aromatizante (sólida)', category: 'quimicos', icon: 'solid_freshener', kind: 'implemento', keywords: ['pastilla', 'solida', 'solido', 'aromatizante solido', 'inodoro', 'wc', 'canasta', 'pato', 'bloque', 'ambientador solido'] },

  // Utensilios de limpieza
  { name: 'Trapo de piso', category: 'utensilios', icon: 'cloth', kind: 'implemento', keywords: ['trapo', 'jerga', 'pano', 'microfibra', 'franela'] },
  { name: 'Esponja', category: 'utensilios', icon: 'sponge', kind: 'implemento', keywords: ['esponja', 'bano', 'fregar', 'fibra'] },
  { name: 'Escoba', category: 'utensilios', icon: 'broom', kind: 'implemento', keywords: ['barrer', 'cerdas', 'piso'] },
  { name: 'Recogedor', category: 'utensilios', icon: 'dustpan', kind: 'implemento', keywords: ['pala', 'barrer'] },
  { name: 'Trapeador', category: 'utensilios', icon: 'mop', kind: 'implemento', keywords: ['mopa', 'trapear', 'mechudo'] },
  { name: 'Balde', category: 'utensilios', icon: 'bucket', kind: 'implemento', keywords: ['cubeta', 'escurridor', 'agua'] },
  { name: 'Guantes de limpieza', category: 'utensilios', icon: 'gloves', kind: 'implemento', keywords: ['guante', 'guantes', 'hule', 'jebe', 'latex'] },
  { name: 'Cepillo de inodoro (escobilla)', category: 'utensilios', icon: 'toilet_brush', kind: 'implemento', keywords: ['cepillo', 'inodoro', 'escobilla', 'wc'] },
  { name: 'Desatorador', category: 'utensilios', icon: 'plunger', kind: 'implemento', keywords: ['sopapa', 'chupa', 'destapador', 'desague'] },
  { name: 'Bolsas de basura', category: 'utensilios', icon: 'trash_bag', kind: 'consumible', keywords: ['bolsa', 'bolsas', 'basura', 'negra', 'azul', 'tacho'] },

  // Equipamiento del baño
  { name: 'Foco / Bombilla', category: 'bano', icon: 'light_bulb', kind: 'consumible', keywords: ['foco', 'bombilla', 'led', 'luz', 'lampara'] },
  { name: 'Cortina de baño', category: 'bano', icon: 'shower_curtain', kind: 'implemento', keywords: ['cortina', 'ducha', 'bano', 'argollas', 'tubo'] },
  { name: 'Estante / Repisa de baño', category: 'bano', icon: 'shelf', kind: 'implemento', keywords: ['estante', 'repisa', 'esquinero', 'organizador'] },
  { name: 'Espejo', category: 'bano', icon: 'mirror', kind: 'implemento', keywords: ['espejo', 'lavatorio', 'pared'] },
  { name: 'Tapete / Alfombra de baño', category: 'bano', icon: 'rug', kind: 'implemento', keywords: ['tapete', 'alfombra', 'piso', 'bano', 'antideslizante'] },
  { name: 'Tacho de basura', category: 'bano', icon: 'trash_bin', kind: 'implemento', keywords: ['tacho', 'basura', 'papelera', 'pedal', 'bote'] },
  { name: 'Perchero / Ganchos', category: 'bano', icon: 'hook', kind: 'implemento', keywords: ['perchero', 'gancho', 'ganchos', 'colgador', 'adhesivo'] },
];

export function filterProductSuggestions(query) {
  const q = normalizeText(query);
  if (!q) return PRODUCT_SUGGESTIONS;
  return PRODUCT_SUGGESTIONS.map((s) => {
    const sn = normalizeText(s.name);
    let score = 0;
    if (sn.startsWith(q)) score = 10;
    else if (sn.includes(q)) score = 6;
    else if (s.keywords.some((k) => normalizeText(k).startsWith(q))) score = 3;
    else if (s.keywords.some((k) => normalizeText(k).includes(q))) score = 1;
    return { s, score };
  })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((item) => item.s);
}

export function filterIconsSmart({ query = '', category = null, showAll = false } = {}) {
  if (showAll) return HOUSEHOLD_ICONS;
  const q = normalizeText(query);
  const normCat = category ? normalizeCategoryId(category) : null;

  if (q.length >= 2) {
    const scored = HOUSEHOLD_ICONS.map((icon) => {
      let score = 0;
      const lbl = normalizeText(icon.label);
      if (lbl.startsWith(q)) score += 10;
      else if (lbl.includes(q)) score += 6;
      for (const kw of icon.keywords) {
        const nkw = normalizeText(kw);
        if (nkw === q) score += 12;
        else if (nkw.startsWith(q)) score += 7;
        else if (nkw.includes(q) || (q.length >= 3 && q.includes(nkw))) score += 4;
      }
      if (normCat && icon.category === normCat) score += 2;
      return { icon, score };
    })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);

    if (scored.length > 0) return scored.map((s) => s.icon);
  }

  if (normCat) {
    const byCat = HOUSEHOLD_ICONS.filter((i) => i.category === normCat);
    if (byCat.length) return byCat;
  }

  return HOUSEHOLD_ICONS;
}

export function suggestBestIcon({ query = '', category = 'quimicos' } = {}) {
  const normCat = normalizeCategoryId(category);
  const q = normalizeText(query);
  if (q.length >= 2) {
    const ranked = PRODUCT_SUGGESTIONS.map((s) => {
      const sn = normalizeText(s.name);
      let score = 0;
      if (sn.startsWith(q)) score = 10;
      else if (sn.includes(q)) score = 7;
      else if (s.keywords.some((k) => normalizeText(k).startsWith(q))) score = 4;
      else if (s.keywords.some((k) => normalizeText(k).includes(q))) score = 2;
      return { s, score };
    })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);

    if (ranked.length) {
      const top = ranked[0].s;
      return { icon: top.icon, category: top.category, kind: top.kind };
    }
    const filtered = filterIconsSmart({ query: q, category: normCat });
    if (filtered.length) {
      return { icon: filtered[0].id, category: filtered[0].category, kind: null };
    }
  }
  const byCat = HOUSEHOLD_ICONS.find((i) => i.category === normCat);
  return { icon: byCat ? byCat.id : 'bleach', category: normCat, kind: null };
}
