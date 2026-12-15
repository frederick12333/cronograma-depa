// Controlador principal del Tablero del Depa.
// - Flujo conectado en Productos y Yape: "Estado del baño" -> reflejo automático en "Falta comprar / Reponer" -> "Ya lo compré" -> Cuota Yape + reinicio a Nuevo / 100%.
// - Permisos estrictos por perfil activo en Cronograma y en "Ya yapeé".
// - Horario libre cada 30 min (sin escribir) con ubicación automática en su bloque.
// - Historial inmutable (solo lectura, sin botones de eliminar).
// - Catálogo depurado de 23 artículos compartidos de limpieza y baño con íconos detallados a color.

import {
  DAYS,
  TASK_TYPES,
  WEAR_STATES,
  LOG_CATEGORIES,
  TIME_OPTIONS,
  normalizeWearState,
  needsRestock,
  isTrashDayAllowed,
  getTodayDayId,
  parseTimeToMinutes,
  formatMinutesToTime,
  findSlotForStartTime,
  getDefaultTimesForSlot,
  formatTaskTimeLabel,
} from './defaults.js';
import {
  subscribeAll,
  upsertDoc,
  deleteDocById,
  generateId,
  getSyncMode,
} from './firebase.js';
import {
  PRODUCT_CATEGORIES,
  HOUSEHOLD_ICONS,
  getCategoryMeta,
  normalizeCategoryId,
  renderIconSvg,
  renderIconBadgeHtml,
  renderProductHeroIconHtml,
  renderChoreIconBadgeHtml,
  filterProductSuggestions,
  filterIconsSmart,
  suggestBestIcon,
} from './iconCatalog.js';
import { renderAvatarInner, UI_ICONS } from './icons.js';

const SESSION_PROFILE_KEY = 'tablero_depa_active_profile_v2';
const ACTIVE_TAB_KEY = 'tablero_depa_active_tab_v2';
const ACTIVE_PROD_SUBTAB_KEY = 'tablero_depa_prod_subtab_v2';

// --- Utilidades seguras ---

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatSoles(amount) {
  const num = Number(amount);
  const safe = Number.isFinite(num) ? num : 0;
  return `S/ ${safe.toFixed(2)}`;
}

function normalizeYapeDigits(raw) {
  return String(raw ?? '').replace(/\D/g, '').slice(0, 9);
}

function formatYapeNumber(raw) {
  const digits = normalizeYapeDigits(raw);
  if (!digits) return '';
  return digits.replace(/(\d{3})(?=\d)/g, '$1 ');
}

async function copyTextToClipboard(text) {
  const value = String(text ?? '');
  if (!value) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Usa el respaldo con textarea si el navegador restringe Clipboard API
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function formatRelativeTime(ts) {
  if (!ts) return 'Ahora';
  const diffSec = Math.max(0, Math.floor((Date.now() - Number(ts)) / 1000));
  if (diffSec < 45) return 'hace un momento';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `hace ${diffMin} min`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `hace ${diffHr} h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return 'ayer';
  return `hace ${diffDay} días`;
}

function formatClock(ts) {
  if (!ts) return '';
  try {
    const d = new Date(Number(ts));
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const mo = String(d.getMonth() + 1).padStart(2, '0');
    return `${dd}/${mo} ${hh}:${mm}`;
  } catch {
    return '';
  }
}

function getStockColor(pct) {
  if (pct <= 20) return '#A83E28';
  if (pct <= 50) return '#9A6300';
  return '#2A5C48';
}

function getStockLabel(pct) {
  if (pct === 0) return 'Agotado';
  if (pct <= 20) return 'Por reponer';
  if (pct <= 50) return 'Medio';
  return 'Suficiente';
}

function getDayMeta(dayId) {
  return DAYS.find((d) => d.id === dayId) || DAYS[0];
}

function getWearMeta(wearId) {
  const norm = normalizeWearState(wearId);
  return WEAR_STATES.find((w) => w.id === norm) || WEAR_STATES[0];
}

function getInitialsSafe(name) {
  const clean = (name || '?').trim();
  return (
    clean
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part[0] || '')
      .join('')
      .toUpperCase() || '?'
  );
}

function resolveProductMeta(item) {
  const guessed = suggestBestIcon({
    query: item?.name || '',
    category: normalizeCategoryId(item?.category || 'quimicos'),
  });
  const iconValid = Boolean(item?.icon && HOUSEHOLD_ICONS.some((i) => i.id === item.icon));
  return {
    category: item?.category ? normalizeCategoryId(item.category) : guessed.category,
    icon: iconValid ? item.icon : guessed.icon,
  };
}

// --- Estado de sesión UI ---

const uiState = {
  loaded: false,
  syncStatus: 'connecting',
  syncError: '',
  data: {
    profiles: [],
    timeSlots: [],
    tasks: [],
    products: [],
    purchases: [],
    logs: [],
  },
  activeProfileId: null,
  activeTab: 'cronograma',
  productSubtab: 'estado', // 'estado' | 'yape'
  manageProfiles: false,
  dragTaskMode: 'bano',
  invCategoryFilter: 'todas',
  yapeFilter: 'todas',
  logCategory: 'todos',
  logActor: 'todos',
  logSearch: '',
  dragPayload: null,
  lastStampedTaskId: null,
  // Estado para los pickers de íconos en modales
  productModal: { showAllIcons: false, manualIcon: false, sugIdx: -1 },
  otherModal: { showAllIcons: false, manualIcon: false, sugIdx: -1 },
};

let unsubscribeSync = null;
let confirmResolver = null;
let lastFocusedBeforeModal = null;

// --- Helpers de datos ---

function getProfilesSorted() {
  return [...uiState.data.profiles].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

function getSlotsSorted() {
  return [...uiState.data.timeSlots].sort((a, b) => {
    const ao = typeof a.order === 'number' ? a.order : 999;
    const bo = typeof b.order === 'number' ? b.order : 999;
    if (ao !== bo) return ao - bo;
    return String(a.range || '').localeCompare(String(b.range || ''));
  });
}

function getProfileById(id) {
  return uiState.data.profiles.find((p) => p.id === id) || null;
}

function getSlotById(id) {
  return uiState.data.timeSlots.find((s) => s.id === id) || null;
}

function getActiveProfile() {
  if (!uiState.activeProfileId) return null;
  return getProfileById(uiState.activeProfileId);
}

function getPurchaseShareInfo(purchase) {
  const total = Number(purchase.totalPrice) || 0;
  const splitCount = Math.max(1, Number(purchase.splitCount) || 1);
  const perPerson = total / splitCount;
  const participants =
    Array.isArray(purchase.participantIds) && purchase.participantIds.length
      ? purchase.participantIds.filter((id) => getProfileById(id))
      : getProfilesSorted().map((p) => p.id);
  const paidIds = Array.isArray(purchase.paidIds)
    ? [...new Set(purchase.paidIds.filter((id) => getProfileById(id)))]
    : [];
  const unpaidIds = participants.filter((id) => !paidIds.includes(id));
  const targetCount = Math.max(splitCount, participants.length || 0);
  const paidCount = paidIds.length;
  const pendingCount = Math.max(0, targetCount - paidCount);
  const pendingAmount = pendingCount * perPerson;
  const isSettled = pendingCount === 0 && targetCount > 0;
  return {
    total,
    splitCount,
    perPerson,
    participants,
    paidIds,
    unpaidIds,
    targetCount,
    paidCount,
    pendingCount,
    pendingAmount,
    isSettled,
  };
}

async function recordLog(category, message, explicitActor = null) {
  const actor = explicitActor || getActiveProfile();
  const entry = {
    category,
    actorId: actor ? actor.id : 'system',
    actorName: actor ? actor.name : 'Sistema del depa',
    message,
    createdAt: Date.now(),
  };
  try {
    await upsertDoc('logs', generateId('log'), entry);
  } catch (err) {
    console.warn('No se pudo registrar en el historial:', err);
  }
}

// --- Toast de notificaciones ---

function showToast(message, variant = 'info', duration = 3600) {
  const region = document.getElementById('toast-region');
  if (!region) return;

  const toast = document.createElement('div');
  const styles = {
    info: 'bg-ink text-card border-ink',
    success: 'bg-sage text-white border-ink',
    error: 'bg-terra text-white border-ink',
    warning: 'bg-ochre-tint text-ink border-ink',
  };
  const iconHtml =
    variant === 'success'
      ? UI_ICONS.check
      : variant === 'error'
        ? UI_ICONS.ban
        : variant === 'warning'
          ? UI_ICONS.alert
          : UI_ICONS.clock;

  toast.className = `animate-toast pointer-events-auto max-w-sm w-full px-4 py-3 rounded-[var(--radius-control)] border-2 shadow-[3px_3px_0px_#1E1B16] flex items-start gap-2.5 text-sm font-semibold ${styles[variant] || styles.info}`;
  toast.setAttribute('role', variant === 'error' ? 'alert' : 'status');
  toast.innerHTML = `
    <span class="shrink-0 mt-0.5">${iconHtml}</span>
    <span class="flex-1 leading-snug">${escapeHtml(message)}</span>
    <button type="button" aria-label="Cerrar notificación" class="shrink-0 opacity-80 hover:opacity-100 -mr-1 p-0.5">
      ${UI_ICONS.close}
    </button>
  `;

  toast.querySelector('button')?.addEventListener('click', () => toast.remove());
  region.appendChild(toast);

  while (region.children.length > 3) {
    region.firstElementChild?.remove();
  }

  window.setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 180ms ease';
    window.setTimeout(() => toast.remove(), 200);
  }, duration);
}

// --- Diálogos seguros y doble confirmación obligatoria ---

function openDialog(dialogId) {
  const dialog = document.getElementById(dialogId);
  if (!dialog) return;
  lastFocusedBeforeModal = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
}

function closeDialog(dialogId) {
  const dialog = document.getElementById(dialogId);
  if (!dialog) return;
  if (typeof dialog.close === 'function') {
    if (dialog.open) dialog.close();
  } else {
    dialog.removeAttribute('open');
  }
  if (lastFocusedBeforeModal && document.body.contains(lastFocusedBeforeModal)) {
    lastFocusedBeforeModal.focus();
  }
}

function requestConfirm({
  title = 'Confirmar eliminación',
  itemName = 'este elemento',
  description = null,
  confirmLabel = 'Sí, eliminar',
}) {
  const dialog = document.getElementById('confirm-modal');
  const titleEl = document.getElementById('confirm-modal-title');
  const descEl = document.getElementById('confirm-modal-desc');
  const acceptLabel = document.getElementById('confirm-accept-label');
  const cancelBtn = document.getElementById('confirm-cancel-btn');

  if (!dialog || !titleEl || !descEl || !acceptLabel) {
    return Promise.resolve(false);
  }

  titleEl.textContent = title;
  descEl.textContent =
    description ||
    `¿Estás seguro de eliminar "${itemName}"? Esta acción no se puede deshacer.`;
  acceptLabel.textContent = confirmLabel;

  return new Promise((resolve) => {
    confirmResolver = resolve;
    openDialog('confirm-modal');
    window.setTimeout(() => cancelBtn?.focus(), 20);
  });
}

function resolveConfirm(result) {
  const r = confirmResolver;
  confirmResolver = null;
  closeDialog('confirm-modal');
  if (typeof r === 'function') r(result);
}

// --- Avatares y ficha propia arrastrable ---

function buildAvatarHtml(profile, sizeClasses = 'w-7 h-7 text-xs') {
  const bg = profile?.color || '#5A5347';
  const inner =
    profile?.icon && profile.icon !== 'initial'
      ? renderAvatarInner(profile)
      : escapeHtml(getInitialsSafe(profile?.name || '?'));
  return `<span class="${sizeClasses} rounded-md border-[1.5px] border-ink text-white font-bold inline-flex items-center justify-center shrink-0" style="background-color: ${escapeHtml(bg)};">${inner}</span>`;
}

function renderActiveProfileChip(containerId, contextLabel) {
  const container = document.getElementById(containerId);
  if (!container) return;

  const active = getActiveProfile();
  if (!active) {
    container.innerHTML = `<p class="text-xs text-ink-muted">Elige tu perfil primero para usar esta ficha.</p>`;
    return;
  }

  const labelText =
    contextLabel === 'schedule'
      ? `${active.name} (tú)`
      : `${active.name.split(' ')[0]} (tú)`;

  container.innerHTML = `
    <button
      type="button"
      draggable="true"
      data-drag-profile-id="${escapeHtml(active.id)}"
      data-drag-context="${escapeHtml(contextLabel)}"
      title="Arrastra tu ficha (${escapeHtml(active.name)})"
      class="roommate-chip min-h-[44px] pl-1.5 pr-3 py-1 rounded-[var(--radius-control)] border-2 border-ink bg-ochre-tint text-ink text-xs font-bold inline-flex items-center gap-2 shadow-[2px_2px_0px_#1E1B16] hover:-translate-y-0.5 max-w-full"
    >
      ${buildAvatarHtml(active, 'w-7 h-7 text-xs')}
      <span class="truncate max-w-[180px]">${escapeHtml(labelText)}</span>
      <span class="hidden sm:inline-flex">${UI_ICONS.grip}</span>
    </button>
  `;

  const chip = container.querySelector('[data-drag-profile-id]');
  if (!chip) return;

  chip.addEventListener('dragstart', (e) => {
    uiState.dragPayload = { kind: 'profile', profileId: active.id };
    chip.classList.add('is-dragging');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'copy';
      e.dataTransfer.setData('text/plain', JSON.stringify(uiState.dragPayload));
    }
    highlightDropTargetsForPayload(uiState.dragPayload);
  });

  chip.addEventListener('dragend', () => {
    chip.classList.remove('is-dragging');
    uiState.dragPayload = null;
    clearDropHighlights();
  });

  chip.addEventListener('click', () => {
    if (contextLabel === 'schedule') {
      openTaskModal({ type: uiState.dragTaskMode });
    } else {
      showToast(
        'Arrastra tu ficha hacia la zona "Ya yapeé" de una cuota o toca su botón "Ya yapeé".',
        'info',
        3000
      );
    }
  });
}

function getDropPayload(event) {
  if (uiState.dragPayload) return uiState.dragPayload;
  try {
    const raw = event.dataTransfer?.getData('text/plain');
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function getTaskTypeForDrop(payload) {
  if (!payload) return null;
  if (payload.kind === 'task') {
    const task = uiState.data.tasks.find((t) => t.id === payload.taskId);
    return task ? task.type : null;
  }
  if (payload.kind === 'profile') {
    return uiState.dragTaskMode;
  }
  return null;
}

function highlightDropTargetsForPayload(payload) {
  const type = getTaskTypeForDrop(payload);
  if (payload?.kind === 'profile' || payload?.kind === 'task') {
    document.querySelectorAll('[data-drop-day]').forEach((cell) => {
      const dayId = cell.getAttribute('data-drop-day');
      cell.classList.remove('drop-valid', 'drop-forbidden');
      if (type === 'basura' && !isTrashDayAllowed(dayId)) {
        cell.setAttribute('data-trash-blocked', 'true');
      } else {
        cell.removeAttribute('data-trash-blocked');
      }
    });
  }
  if (payload?.kind === 'profile') {
    document.querySelectorAll('[data-yape-drop-purchase]').forEach((zone) => {
      zone.classList.add('outline-dashed', 'outline-2', 'outline-yape/60');
    });
  }
}

function clearDropHighlights() {
  document.querySelectorAll('[data-drop-day]').forEach((cell) => {
    cell.classList.remove('drop-valid', 'drop-forbidden');
    cell.removeAttribute('data-trash-blocked');
  });
  document.querySelectorAll('[data-yape-drop-purchase]').forEach((zone) => {
    zone.classList.remove('yape-zone-active', 'outline-dashed', 'outline-2', 'outline-yape/60');
  });
}

// --- Estado de sincronización ---

function renderSyncStatus() {
  const status = !navigator.onLine && uiState.syncStatus === 'firestore'
    ? 'offline'
    : uiState.syncStatus;

  const meta = {
    connecting: { text: 'Conectando...', dot: 'bg-ochre', banner: null },
    firestore: { text: 'En vivo', dot: 'bg-sage', banner: null },
    local: { text: 'En vivo', dot: 'bg-sage', banner: null },
    offline: {
      text: 'Sin conexión',
      dot: 'bg-terra',
      banner: {
        cls: 'bg-ochre-tint border-ochre-border text-ink',
        text: 'Estás sin conexión a internet. Los cambios visibles se mantienen hasta que vuelva la red.',
        retry: true,
      },
    },
    error: {
      text: 'Sin conexión',
      dot: 'bg-terra',
      banner: {
        cls: 'bg-terra-tint border-terra text-terra-dark',
        text: 'No se pudo conectar en este momento. Revisa tu internet e intenta nuevamente.',
        retry: true,
      },
    },
  }[status] || { text: 'En vivo', dot: 'bg-sage', banner: null };

  const headerDot = document.getElementById('sync-status-dot');
  const headerLabel = document.getElementById('sync-status-label');
  const selDot = document.getElementById('selector-sync-dot');
  const selText = document.getElementById('selector-sync-text');

  if (headerDot) headerDot.className = `w-2 h-2 rounded-full shrink-0 ${meta.dot}`;
  if (headerLabel) headerLabel.textContent = meta.text;
  if (selDot) selDot.className = `w-2 h-2 rounded-full shrink-0 ${meta.dot}`;
  if (selText) selText.textContent = meta.text;

  const banner = document.getElementById('app-status-banner');
  const bannerBox = document.getElementById('app-status-banner-box');
  const bannerText = document.getElementById('app-status-banner-text');
  const retryBtn = document.getElementById('app-status-retry-btn');

  if (banner && bannerBox && bannerText && retryBtn) {
    if (meta.banner) {
      banner.hidden = false;
      bannerBox.className = `paper-panel px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${meta.banner.cls}`;
      bannerText.textContent = meta.banner.text;
      retryBtn.hidden = !meta.banner.retry;
    } else {
      banner.hidden = true;
    }
  }

  const selErrorBanner = document.getElementById('selector-error-banner');
  const selErrorText = document.getElementById('selector-error-text');
  if (selErrorBanner && selErrorText) {
    if (status === 'error') {
      selErrorBanner.hidden = false;
      selErrorText.textContent = 'No se pudo conectar en este momento. Revisa tu conexión e intenta de nuevo.';
    } else {
      selErrorBanner.hidden = true;
    }
  }

  const sampleNote = document.getElementById('selector-sample-note');
  if (sampleNote) {
    sampleNote.textContent = 'Todo se actualiza al instante para todos en el depa.';
  }
}

// --- Shell principal vs Selector Netflix ---

function renderShellVisibility() {
  const selector = document.getElementById('profile-selector-screen');
  const shell = document.getElementById('app-shell');
  const active = getActiveProfile();

  if (active) {
    selector?.classList.add('hidden');
    shell?.classList.remove('hidden');
    renderHeaderProfile(active);
  } else {
    selector?.classList.remove('hidden');
    shell?.classList.add('hidden');
  }
}

function renderHeaderProfile(profile) {
  const av = document.getElementById('header-avatar');
  const name = document.getElementById('header-profile-name');
  const short = document.getElementById('header-profile-short');
  const room = document.getElementById('header-profile-room');

  if (av) {
    av.style.backgroundColor = profile.color || '#A83E28';
    av.innerHTML =
      profile.icon && profile.icon !== 'initial'
        ? renderAvatarInner(profile)
        : escapeHtml(getInitialsSafe(profile.name));
  }
  if (name) name.textContent = profile.name;
  if (short) short.textContent = (profile.name || 'Perfil').split(' ')[0];
  if (room) room.textContent = profile.room || 'Departamento';
}

function renderNavBadges() {
  const pendingTasks = uiState.data.tasks.filter((t) => !t.completed).length;
  const restockCount = uiState.data.products.filter(needsRestock).length;
  const pendingYapes = uiState.data.purchases.filter((pu) => !getPurchaseShareInfo(pu).isSettled).length;
  const logsCount = uiState.data.logs.length;

  const bt = document.getElementById('badge-pending-tasks');
  const by = document.getElementById('badge-pending-yape');
  const bl = document.getElementById('badge-logs-count');
  const sbEstado = document.getElementById('subbadge-estado');
  const sbYape = document.getElementById('subbadge-yape');

  if (bt) bt.textContent = String(pendingTasks);
  if (by) by.textContent = String(restockCount + pendingYapes);
  if (bl) bl.textContent = String(logsCount);
  if (sbEstado) sbEstado.textContent = String(uiState.data.products.length);
  if (sbYape) sbYape.textContent = String(restockCount + pendingYapes);
}

function setActiveTab(tabId) {
  uiState.activeTab = tabId;
  try {
    sessionStorage.setItem(ACTIVE_TAB_KEY, tabId);
  } catch {
    // Ignorar
  }

  document.querySelectorAll('[data-tab]').forEach((btn) => {
    btn.setAttribute('aria-selected', btn.getAttribute('data-tab') === tabId ? 'true' : 'false');
  });

  for (const id of ['cronograma', 'productos', 'historial']) {
    const panel = document.getElementById(`panel-${id}`);
    if (panel) panel.hidden = id !== tabId;
  }
}

function setProductSubtab(subtabId) {
  uiState.productSubtab = subtabId === 'yape' ? 'yape' : 'estado';
  try {
    sessionStorage.setItem(ACTIVE_PROD_SUBTAB_KEY, uiState.productSubtab);
  } catch {
    // Ignorar
  }

  document.querySelectorAll('[data-prod-subtab]').forEach((btn) => {
    const active = btn.getAttribute('data-prod-subtab') === uiState.productSubtab;
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
    btn.className = active
      ? 'prod-subtab tactile-btn min-h-[48px] px-3.5 sm:px-5 py-2.5 border-2 border-ink bg-ink text-card shadow-[3px_3px_0px_#1E1B16] text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1.5 sm:gap-2'
      : 'prod-subtab tactile-btn min-h-[48px] px-3.5 sm:px-5 py-2.5 border-2 border-ink bg-card text-ink shadow-[3px_3px_0px_#1E1B16] hover:bg-paper-sunk text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1.5 sm:gap-2';
  });

  const pEstado = document.getElementById('subpanel-estado');
  const pYape = document.getElementById('subpanel-yape');
  if (pEstado) pEstado.hidden = uiState.productSubtab !== 'estado';
  if (pYape) pYape.hidden = uiState.productSubtab !== 'yape';
}

// --- Selector de Perfiles (Netflix) ---

function renderProfilesSelector() {
  const grid = document.getElementById('profiles-grid');
  if (!grid || !uiState.loaded) return;

  const profiles = getProfilesSorted();
  const manageBtn = document.getElementById('toggle-manage-profiles-btn');
  const manageBtnLabel = document.getElementById('manage-profiles-label');
  if (manageBtn) {
    manageBtn.hidden = profiles.length === 0;
    if (profiles.length === 0) uiState.manageProfiles = false;
  }
  if (manageBtnLabel) {
    manageBtnLabel.textContent = uiState.manageProfiles ? 'Listo, terminar edición' : 'Administrar perfiles';
  }

  const cards = profiles.map((p) => {
    const avatarInner =
      p.icon && p.icon !== 'initial'
        ? renderAvatarInner(p)
        : escapeHtml(getInitialsSafe(p.name));

    return `
      <div class="relative group">
        <button
          type="button"
          data-select-profile="${escapeHtml(p.id)}"
          class="tactile-tile w-full h-full min-h-[168px] sm:min-h-[196px] p-3.5 sm:p-5 bg-card flex flex-col items-center justify-center text-center gap-2.5 sm:gap-3 ${
            uiState.manageProfiles ? 'border-dashed border-terra' : ''
          }"
        >
          <span
            class="w-16 h-16 sm:w-24 sm:h-24 rounded-2xl border-2 border-ink text-white font-display font-bold text-2xl sm:text-4xl flex items-center justify-center shadow-[3px_3px_0px_#1E1B16] transition-transform group-hover:scale-[1.03]"
            style="background-color: ${escapeHtml(p.color || '#A83E28')};"
          >
            ${avatarInner}
          </span>
          <span class="min-w-0 w-full">
            <span class="block font-display font-bold text-base sm:text-lg text-ink leading-tight truncate" title="${escapeHtml(p.name)}">
              ${escapeHtml(p.name)}
            </span>
            <span class="block mt-1 text-[11px] sm:text-xs font-medium text-ink-muted truncate" title="${escapeHtml(p.room)}">
              ${escapeHtml(p.room || 'Departamento')}
            </span>
          </span>
          ${
            uiState.manageProfiles
              ? `<span class="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-ochre-tint text-ink border border-ink tabular-mono">Editar</span>`
              : ''
          }
        </button>

        ${
          uiState.manageProfiles
            ? `
              <button
                type="button"
                data-quick-delete-profile="${escapeHtml(p.id)}"
                aria-label="Eliminar perfil de ${escapeHtml(p.name)}"
                class="tactile-btn absolute -top-2 -right-2 w-10 h-10 bg-terra text-white inline-flex items-center justify-center"
              >
                ${UI_ICONS.trash}
              </button>
            `
            : ''
        }
      </div>
    `;
  });

  cards.push(`
    <button
      type="button"
      id="add-profile-card-btn"
      class="${
        profiles.length === 0
          ? 'col-span-2 sm:col-span-3 lg:col-span-4 max-w-sm w-full min-h-[210px] p-6 bg-card border-2 border-ink shadow-[4px_4px_0px_#1E1B16] hover:-translate-x-0.5 hover:-translate-y-0.5'
          : 'min-h-[168px] sm:min-h-[196px] p-3.5 sm:p-5 bg-paper/70 hover:bg-card border-2 border-dashed border-ink'
      } rounded-[var(--radius-card)] flex flex-col items-center justify-center text-center gap-3 transition-all group"
    >
      <span class="w-16 h-16 sm:w-24 sm:h-24 rounded-2xl border-2 ${
        profiles.length === 0 ? 'border-ink bg-terra-tint text-terra-dark' : 'border-dashed border-ink bg-paper-sunk text-ink'
      } flex items-center justify-center transition-transform group-hover:scale-105">
        <span class="scale-125 sm:scale-150">${UI_ICONS.plus}</span>
      </span>
      <span>
        <span class="block font-display font-bold text-lg sm:text-xl text-ink leading-tight">
          + Nuevo perfil
        </span>
        <span class="block mt-1 text-xs font-medium text-ink-muted">
          ${profiles.length === 0 ? 'Crea el primer perfil del departamento' : 'Sumarse al depa'}
        </span>
      </span>
    </button>
  `);

  grid.innerHTML = cards.join('');

  grid.querySelectorAll('[data-select-profile]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-select-profile');
      if (!id) return;
      if (uiState.manageProfiles) openProfileModal(id);
      else selectActiveProfile(id);
    });
  });

  grid.querySelectorAll('[data-quick-delete-profile]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-quick-delete-profile');
      if (id) confirmDeleteProfile(id);
    });
  });

  document.getElementById('add-profile-card-btn')?.addEventListener('click', () => {
    openProfileModal(null);
  });
}

function selectActiveProfile(profileId) {
  const profile = getProfileById(profileId);
  if (!profile) return;
  uiState.activeProfileId = profileId;
  uiState.manageProfiles = false;
  try {
    sessionStorage.setItem(SESSION_PROFILE_KEY, profileId);
  } catch {
    // Ignorar
  }
  renderAll();
  showToast(`Hola, ${profile.name.split(' ')[0]}. Ya estás en el tablero.`, 'success', 2600);
}

function updateProfilePreview() {
  const nameVal = document.getElementById('profile-name-input')?.value.trim() || '';
  const roomVal = document.getElementById('profile-room-input')?.value.trim() || '';
  const color =
    document.querySelector('input[name="profileColor"]:checked')?.value || '#A83E28';
  const icon =
    document.querySelector('input[name="profileIcon"]:checked')?.value || 'initial';

  const avatar = document.getElementById('profile-avatar-preview');
  const nameEl = document.getElementById('profile-name-preview');
  const roomEl = document.getElementById('profile-room-preview');

  if (avatar) {
    avatar.style.backgroundColor = color;
    avatar.innerHTML =
      icon !== 'initial'
        ? renderAvatarInner({ name: nameVal || '?', icon })
        : escapeHtml(getInitialsSafe(nameVal || '?'));
  }
  if (nameEl) nameEl.textContent = nameVal || 'Tu nombre';
  if (roomEl) roomEl.textContent = roomVal || 'Cuarto o piso';
}

function openProfileModal(profileId = null) {
  const title = document.getElementById('profile-modal-title');
  const idInput = document.getElementById('profile-id-input');
  const nameInput = document.getElementById('profile-name-input');
  const roomInput = document.getElementById('profile-room-input');
  const delBtn = document.getElementById('profile-delete-btn');
  document.getElementById('profile-name-error')?.classList.add('hidden');
  document.getElementById('profile-room-error')?.classList.add('hidden');

  if (profileId) {
    const p = getProfileById(profileId);
    if (!p) return;
    if (title) title.textContent = 'Editar perfil';
    if (idInput) idInput.value = p.id;
    if (nameInput) nameInput.value = p.name || '';
    if (roomInput) roomInput.value = p.room || '';
    const cr = document.querySelector(`input[name="profileColor"][value="${p.color}"]`);
    if (cr) cr.checked = true;
    const ir = document.querySelector(`input[name="profileIcon"][value="${p.icon || 'initial'}"]`);
    if (ir) ir.checked = true;
    if (delBtn) delBtn.hidden = false;
  } else {
    if (title) title.textContent = 'Nuevo perfil';
    if (idInput) idInput.value = '';
    if (nameInput) nameInput.value = '';
    if (roomInput) roomInput.value = '';
    const fc = document.querySelector('input[name="profileColor"]');
    if (fc) fc.checked = true;
    const fi = document.querySelector('input[name="profileIcon"][value="initial"]');
    if (fi) fi.checked = true;
    if (delBtn) delBtn.hidden = true;
  }

  updateProfilePreview();
  openDialog('profile-modal');
  window.setTimeout(() => nameInput?.focus(), 30);
}

async function handleProfileSubmit(e) {
  e.preventDefault();
  const idInput = document.getElementById('profile-id-input');
  const nameInput = document.getElementById('profile-name-input');
  const roomInput = document.getElementById('profile-room-input');
  const nameErr = document.getElementById('profile-name-error');
  const roomErr = document.getElementById('profile-room-error');
  const submitBtn = document.getElementById('profile-submit-btn');

  const name = nameInput?.value.trim() || '';
  const room = roomInput?.value.trim() || '';
  const color =
    document.querySelector('input[name="profileColor"]:checked')?.value || '#A83E28';
  const icon =
    document.querySelector('input[name="profileIcon"]:checked')?.value || 'initial';

  let valid = true;
  if (name.length < 2) {
    if (nameErr) {
      nameErr.textContent = 'Escribe al menos 2 caracteres para tu nombre o apodo.';
      nameErr.classList.remove('hidden');
    }
    valid = false;
  } else nameErr?.classList.add('hidden');

  if (room.length < 2) {
    if (roomErr) {
      roomErr.textContent = 'Indica el cuarto o piso (ej. Cuarto 2 · Piso 1).';
      roomErr.classList.remove('hidden');
    }
    valid = false;
  } else roomErr?.classList.add('hidden');
  if (!valid) return;

  const existingId = idInput?.value || '';
  const isEdit = Boolean(existingId);
  const id = existingId || generateId('p');
  const existing = existingId ? getProfileById(existingId) : null;

  if (submitBtn) submitBtn.disabled = true;
  try {
    await upsertDoc('profiles', id, {
      name,
      room,
      color,
      icon,
      createdAt: existing?.createdAt || Date.now(),
    });
    await recordLog(
      'perfiles',
      isEdit
        ? `actualizó el perfil de ${name} (${room}).`
        : `agregó al nuevo integrante ${name} (${room}).`,
      getActiveProfile() || { id, name }
    );
    closeDialog('profile-modal');
    showToast(isEdit ? 'Perfil actualizado.' : `${name} se unió al departamento.`, 'success');
  } catch (err) {
    console.error(err);
    showToast('No se pudo guardar el perfil. Intenta otra vez.', 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function confirmDeleteProfile(profileId) {
  const profile = getProfileById(profileId);
  if (!profile) return;

  const confirmed = await requestConfirm({
    title: 'Eliminar perfil',
    itemName: profile.name,
    description: `¿Estás seguro de eliminar el perfil "${profile.name}" (${profile.room})? Esta acción no se puede deshacer.`,
  });
  if (!confirmed) return;

  try {
    await deleteDocById('profiles', profileId);
    if (uiState.activeProfileId === profileId) {
      uiState.activeProfileId = null;
      try {
        sessionStorage.removeItem(SESSION_PROFILE_KEY);
      } catch {
        // Ignorar
      }
    }
    await recordLog('perfiles', `eliminó el perfil de ${profile.name}.`);
    closeDialog('profile-modal');
    showToast(`Perfil "${profile.name}" eliminado.`, 'info');
  } catch (err) {
    console.error(err);
    showToast('No se pudo eliminar el perfil.', 'error');
  }
}

// --- Módulo A: Cronograma Semanal (permisos estrictos + tabla deslizable) ---

function sortTasksByStartTime(tasks) {
  return [...tasks].sort((a, b) => {
    const am = parseTimeToMinutes(a.startTime) ?? 0;
    const bm = parseTimeToMinutes(b.startTime) ?? 0;
    if (am !== bm) return am - bm;
    return (a.createdAt || 0) - (b.createdAt || 0);
  });
}

function renderTaskCardHtml(task) {
  const typeMeta = TASK_TYPES[task.type] || TASK_TYPES.bano;
  const assignee = getProfileById(task.assigneeId);
  const slot = getSlotById(task.slotId);
  const timeLabel = formatTaskTimeLabel(task, slot);
  const isOwner = Boolean(uiState.activeProfileId && task.assigneeId === uiState.activeProfileId);
  const isJustStamped = uiState.lastStampedTaskId === task.id;
  const bgCls = task.completed
    ? 'bg-sage-tint border-sage'
    : typeMeta.id === 'basura'
      ? 'bg-card border-sage'
      : 'bg-card border-terra';

  return `
    <article
      draggable="${isOwner ? 'true' : 'false'}"
      ${isOwner ? `data-task-card="${escapeHtml(task.id)}"` : ''}
      class="rounded-[var(--radius-control)] border-[1.5px] ${bgCls} p-1.5 md:p-2 text-left shadow-[1.5px_1.5px_0px_#1E1B16] transition-transform ${
        isOwner ? 'cursor-grab active:cursor-grabbing' : 'cursor-default opacity-95'
      }"
    >
      <div class="flex flex-col md:flex-row md:items-start gap-1 md:gap-2">
        <div class="flex items-center justify-between gap-1 md:block shrink-0">
          ${renderChoreIconBadgeHtml(typeMeta.id, 'w-6 h-6 md:w-8 md:h-8')}
          ${
            task.completed
              ? `<span class="md:hidden ink-stamp text-sage-dark bg-card text-[9px] px-1 py-0 ${isJustStamped ? 'animate-stamp' : ''}">Listo</span>`
              : !isOwner
                ? `<span class="md:hidden text-[9px] font-bold uppercase tracking-tight text-ink-muted tabular-mono">Pend.</span>`
                : ''
          }
        </div>

        <div class="min-w-0 flex-1">
          <div class="flex items-start justify-between gap-1">
            <p class="text-[11px] md:text-xs font-bold text-ink leading-tight break-words ${task.completed ? 'line-through opacity-75' : ''}">
              <span class="md:hidden">${escapeHtml(typeMeta.shortLabel)}</span>
              <span class="hidden md:inline">${escapeHtml(typeMeta.label)}</span>
            </p>
            ${
              task.completed
                ? `<span class="hidden md:inline-flex ink-stamp text-sage-dark bg-card shrink-0 ${isJustStamped ? 'animate-stamp' : ''}">Listo</span>`
                : !isOwner
                  ? `<span class="hidden md:inline-flex text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-paper border border-rule text-ink-muted tabular-mono shrink-0">Pendiente</span>`
                  : ''
            }
          </div>

          ${
            timeLabel
              ? `<p class="mt-1 inline-block tabular-mono text-[9.5px] md:text-[10.5px] font-bold px-1 py-0.5 rounded bg-paper border border-ink/25 text-ink leading-none">${escapeHtml(timeLabel.replace(' - ', '-'))}</p>`
              : ''
          }

          <div class="mt-1 flex items-center gap-1 min-w-0">
            ${
              assignee
                ? `${buildAvatarHtml(assignee, 'w-4 h-4 md:w-5 md:h-5 text-[9px] md:text-[10px]')}<span class="text-[10px] md:text-[11px] font-semibold text-ink truncate">${escapeHtml(assignee.name.split(' ')[0])}${isOwner ? ' <span class="hidden md:inline">(tú)</span>' : ''}</span>`
                : `<span class="text-[10px] font-medium text-terra-dark">Sin dueño</span>`
            }
          </div>

          ${
            task.note
              ? `<p class="hidden md:block mt-1 text-[11px] text-ink-muted leading-snug break-words">${escapeHtml(task.note)}</p>`
              : ''
          }
        </div>
      </div>

      ${
        isOwner
          ? `
            <div class="mt-1.5 md:mt-2 pt-1.5 border-t border-ink/10 flex flex-col md:flex-row md:items-center justify-between gap-1">
              <button
                type="button"
                data-toggle-task="${escapeHtml(task.id)}"
                aria-label="${task.completed ? 'Reabrir tu tarea' : 'Marcar tu tarea como completada'}"
                class="min-h-[30px] md:min-h-[34px] w-full md:w-auto px-1.5 md:px-2 py-0.5 md:py-1 text-[10px] md:text-[11px] rounded border border-ink font-bold inline-flex items-center justify-center gap-1 transition-colors ${
                  task.completed
                    ? 'bg-sage text-white hover:bg-sage-dark'
                    : 'bg-paper text-ink hover:bg-sage-tint hover:text-sage-dark'
                }"
              >
                ${UI_ICONS.check}
                <span>${task.completed ? 'Hecha' : 'Listo'}</span>
              </button>

              <div class="grid grid-cols-2 md:flex items-center gap-1">
                <button
                  type="button"
                  data-edit-task="${escapeHtml(task.id)}"
                  aria-label="Editar ${escapeHtml(typeMeta.label)}"
                  class="min-h-[28px] md:min-h-[34px] md:min-w-[34px] rounded border border-rule bg-paper text-ink hover:border-ink inline-flex items-center justify-center"
                >
                  ${UI_ICONS.edit}
                </button>
                <button
                  type="button"
                  data-delete-task="${escapeHtml(task.id)}"
                  aria-label="Eliminar ${escapeHtml(typeMeta.label)}"
                  class="min-h-[28px] md:min-h-[34px] md:min-w-[34px] rounded border border-rule bg-paper text-terra-dark hover:border-terra hover:bg-terra-tint inline-flex items-center justify-center"
                >
                  ${UI_ICONS.trash}
                </button>
              </div>
            </div>
          `
          : `
            <div class="mt-1.5 pt-1 border-t border-ink/10 flex items-center gap-1 text-[9.5px] md:text-[10.5px] font-medium text-ink-muted">
              <span class="w-3 h-3 inline-flex items-center justify-center shrink-0">${UI_ICONS.lock}</span>
              <span class="truncate">${task.completed ? 'Completada' : 'Solo lectura'}</span>
            </div>
          `
      }
    </article>
  `;
}

function renderScheduleBoard() {
  renderActiveProfileChip('schedule-profile-chips', 'schedule');

  const todayId = getTodayDayId();
  document.querySelectorAll('[data-today-tag]').forEach((tag) => {
    tag.hidden = tag.getAttribute('data-today-tag') !== todayId;
  });
  document.querySelectorAll('[data-day-col-header]').forEach((th) => {
    th.classList.toggle('bg-ochre-tint/60', th.getAttribute('data-day-col-header') === todayId);
  });

  document.querySelectorAll('[data-drag-task-mode]').forEach((btn) => {
    const mode = btn.getAttribute('data-drag-task-mode');
    const active = mode === uiState.dragTaskMode;
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (mode === 'bano') {
      btn.className = `drag-mode-btn tactile-btn min-h-[44px] px-2.5 sm:px-3 py-1.5 text-xs font-bold inline-flex items-center justify-center gap-2 ${
        active ? 'bg-terra-tint text-terra-dark border-terra' : 'bg-paper text-ink'
      }`;
    } else {
      btn.className = `drag-mode-btn tactile-btn min-h-[44px] px-2.5 sm:px-3 py-1.5 text-xs font-bold inline-flex items-center justify-center gap-2 ${
        active ? 'bg-sage-tint text-sage-dark border-sage' : 'bg-paper text-ink'
      }`;
    }
  });

  const totalTasks = uiState.data.tasks.length;
  const doneTasks = uiState.data.tasks.filter((t) => t.completed).length;
  const totEl = document.getElementById('summary-total-tasks');
  const donEl = document.getElementById('summary-done-tasks');
  if (totEl) totEl.textContent = totalTasks === 0 ? 'Aún no hay tareas' : `${totalTasks} ${totalTasks === 1 ? 'turno asignado' : 'turnos asignados'}`;
  if (donEl) donEl.textContent = `${doneTasks} ${doneTasks === 1 ? 'completado' : 'completados'}`;

  const emptyTaskBanner = document.getElementById('schedule-empty-banner');
  if (emptyTaskBanner) {
    emptyTaskBanner.hidden = totalTasks > 0 || !uiState.loaded;
  }

  if (!uiState.loaded) return;

  const slots = getSlotsSorted();
  const tbody = document.getElementById('schedule-table-body');
  if (tbody) {
    if (!slots.length) {
      tbody.innerHTML = `
        <tr>
          <td colspan="8" class="p-10 text-center">
            <p class="font-display text-xl font-bold text-ink">Aún no hay intervalos horarios</p>
            <p class="mt-1 text-sm text-ink-muted">Agrega bloques como Mañana, Mediodía o Tarde para armar la tabla semanal.</p>
            <button type="button" id="empty-add-slot-btn" class="tactile-btn mt-4 min-h-[44px] px-4 py-2 bg-ink text-card text-sm font-bold inline-flex items-center gap-2">
              ${UI_ICONS.plus} Agregar primer intervalo
            </button>
          </td>
        </tr>
      `;
      document.getElementById('empty-add-slot-btn')?.addEventListener('click', () => openSlotModal(null));
    } else {
      tbody.innerHTML = slots
        .map((slot) => {
          const cells = DAYS.map((day) => {
            const cellTasks = sortTasksByStartTime(
              uiState.data.tasks.filter((t) => t.day === day.id && t.slotId === slot.id)
            );
            const isToday = day.id === todayId;
            return `
              <td
                data-drop-day="${escapeHtml(day.id)}"
                data-drop-slot="${escapeHtml(slot.id)}"
                class="schedule-day-snap align-top p-1 md:p-2 border-r border-rule last:border-r-0 min-h-[100px] ${
                  isToday ? 'bg-ochre-tint/20' : day.trashAllowed ? 'bg-sage-tint/15' : 'bg-card'
                } transition-colors"
              >
                <div class="flex flex-col gap-1.5 md:gap-2 min-h-[90px] md:min-h-[96px]">
                  ${cellTasks.map((t) => renderTaskCardHtml(t)).join('')}
                  <button
                    type="button"
                    data-cell-add-day="${escapeHtml(day.id)}"
                    data-cell-add-slot="${escapeHtml(slot.id)}"
                    aria-label="Asignar tu turno el ${escapeHtml(day.label)} en ${escapeHtml(slot.label)}"
                    class="mt-auto min-h-[32px] md:min-h-[34px] w-full rounded-[var(--radius-control)] border border-dashed border-rule-strong text-[10px] md:text-[11px] font-semibold text-ink-soft hover:text-ink hover:border-ink hover:bg-paper transition-colors inline-flex items-center justify-center gap-0.5 md:gap-1"
                  >
                    ${UI_ICONS.plus}
                    <span class="hidden md:inline">${cellTasks.length ? 'Otro' : 'Asignar'}</span>
                  </button>
                </div>
              </td>
            `;
          }).join('');

          return `
            <tr class="border-b border-rule last:border-b-0">
              <th
                scope="row"
                class="schedule-sticky-col align-top px-1.5 md:px-3.5 py-2 md:py-3 border-r-2 border-ink bg-card"
              >
                <div class="flex flex-col md:flex-row md:items-start justify-between gap-1.5 md:gap-2">
                  <div class="min-w-0">
                    <span class="block font-display font-bold text-xs md:text-base text-ink leading-tight break-words">
                      ${escapeHtml(slot.label)}
                    </span>
                    <span class="mt-0.5 md:mt-1 inline-block tabular-mono text-[9.5px] md:text-xs font-semibold text-ink-muted bg-paper px-1 md:px-1.5 py-0.5 rounded border border-rule leading-tight">
                      ${escapeHtml(slot.range)}
                    </span>
                  </div>
                  <div class="flex md:flex-col gap-1 shrink-0">
                    <button
                      type="button"
                      data-edit-slot="${escapeHtml(slot.id)}"
                      aria-label="Editar intervalo ${escapeHtml(slot.label)}"
                      class="min-h-[28px] min-w-[28px] md:min-h-[32px] md:min-w-[32px] rounded border border-rule bg-paper text-ink hover:border-ink inline-flex items-center justify-center"
                    >
                      ${UI_ICONS.edit}
                    </button>
                    <button
                      type="button"
                      data-delete-slot="${escapeHtml(slot.id)}"
                      aria-label="Eliminar intervalo ${escapeHtml(slot.label)}"
                      class="min-h-[28px] min-w-[28px] md:min-h-[32px] md:min-w-[32px] rounded border border-rule bg-paper text-terra-dark hover:border-terra hover:bg-terra-tint inline-flex items-center justify-center"
                    >
                      ${UI_ICONS.trash}
                    </button>
                  </div>
                </div>
              </th>
              ${cells}
            </tr>
          `;
        })
        .join('');
    }
  }

  if (tbody) bindScheduleInteractions(tbody);
}

function bindScheduleInteractions(scopeEl = document) {
  scopeEl.querySelectorAll('[data-cell-add-day]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openTaskModal({
        day: btn.getAttribute('data-cell-add-day'),
        slotId: btn.getAttribute('data-cell-add-slot'),
      });
    });
  });

  scopeEl.querySelectorAll('[data-toggle-task]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-toggle-task');
      if (id) toggleTaskCompleted(id);
    });
  });

  scopeEl.querySelectorAll('[data-edit-task]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-edit-task');
      if (id) openTaskModal({ taskId: id });
    });
  });

  scopeEl.querySelectorAll('[data-delete-task]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = btn.getAttribute('data-delete-task');
      if (id) confirmDeleteTask(id);
    });
  });

  scopeEl.querySelectorAll('[data-edit-slot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-edit-slot');
      if (id) openSlotModal(id);
    });
  });

  scopeEl.querySelectorAll('[data-delete-slot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-delete-slot');
      if (id) confirmDeleteSlot(id);
    });
  });

  scopeEl.querySelectorAll('[data-task-card]').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      const taskId = card.getAttribute('data-task-card');
      if (!taskId) return;
      uiState.dragPayload = { kind: 'task', taskId };
      card.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', JSON.stringify(uiState.dragPayload));
      }
      highlightDropTargetsForPayload(uiState.dragPayload);
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('is-dragging');
      uiState.dragPayload = null;
      clearDropHighlights();
    });
  });

  scopeEl.querySelectorAll('[data-drop-day]').forEach((cell) => {
    cell.addEventListener('dragover', (e) => {
      const payload = getDropPayload(e);
      if (!payload || (payload.kind !== 'profile' && payload.kind !== 'task')) return;
      e.preventDefault();
      const dayId = cell.getAttribute('data-drop-day');
      const taskType = getTaskTypeForDrop(payload);
      const blocked = taskType === 'basura' && !isTrashDayAllowed(dayId);
      cell.classList.toggle('drop-forbidden', blocked);
      cell.classList.toggle('drop-valid', !blocked);
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = blocked ? 'none' : payload.kind === 'task' ? 'move' : 'copy';
      }
    });

    cell.addEventListener('dragleave', (e) => {
      if (!cell.contains(e.relatedTarget)) {
        cell.classList.remove('drop-valid', 'drop-forbidden');
      }
    });

    cell.addEventListener('drop', async (e) => {
      e.preventDefault();
      const payload = getDropPayload(e);
      const dayId = cell.getAttribute('data-drop-day');
      const slotId = cell.getAttribute('data-drop-slot');
      clearDropHighlights();
      if (!payload || !dayId || !slotId) return;

      const taskType = getTaskTypeForDrop(payload);
      if (taskType === 'basura' && !isTrashDayAllowed(dayId)) {
        const dayLabel = getDayMeta(dayId).label;
        cell.classList.add('animate-shake');
        window.setTimeout(() => cell.classList.remove('animate-shake'), 360);
        showToast(
          `Regla estricta: Sacar la basura solo se permite los Lunes y Viernes (no ${dayLabel}).`,
          'error',
          4600
        );
        return;
      }

      if (payload.kind === 'profile') {
        if (payload.profileId !== uiState.activeProfileId) {
          showToast('Solo puedes asignar turnos con tu propio perfil activo.', 'warning');
          return;
        }
        await quickAssignTaskFromDrop(uiState.activeProfileId, taskType, dayId, slotId);
      } else if (payload.kind === 'task') {
        await moveExistingTask(payload.taskId, dayId, slotId);
      }
    });
  });
}

async function quickAssignTaskFromDrop(profileId, taskType, dayId, slotId) {
  const profile = getProfileById(profileId);
  const slot = getSlotById(slotId);
  const typeMeta = TASK_TYPES[taskType] || TASK_TYPES.bano;
  const dayMeta = getDayMeta(dayId);
  if (!profile || !slot) return;

  const { startTime, endTime } = getDefaultTimesForSlot(slot);

  try {
    await upsertDoc('tasks', generateId('t'), {
      type: taskType,
      day: dayId,
      slotId,
      startTime,
      endTime,
      assigneeId: profileId,
      completed: false,
      note: '',
      completedAt: null,
      createdAt: Date.now(),
    });
    await recordLog(
      'limpieza',
      `asumió "${typeMeta.label}" el ${dayMeta.label} (${startTime} - ${endTime}, ${slot.label}).`
    );
    showToast(`${typeMeta.shortLabel} asignado a ti (${dayMeta.label}, ${startTime} - ${endTime}).`, 'success');
  } catch (err) {
    console.error(err);
    showToast('No se pudo asignar la tarea.', 'error');
  }
}

async function moveExistingTask(taskId, targetDay, targetSlotId) {
  const task = uiState.data.tasks.find((t) => t.id === taskId);
  if (!task) return;
  if (task.assigneeId !== uiState.activeProfileId) {
    showToast('Solo el dueño de la tarea puede moverla.', 'warning');
    return;
  }
  if (task.day === targetDay && task.slotId === targetSlotId) return;

  if (task.type === 'basura' && !isTrashDayAllowed(targetDay)) {
    showToast(
      `Regla estricta: Sacar la basura solo se permite los Lunes y Viernes (no ${getDayMeta(targetDay).label}).`,
      'error',
      4600
    );
    return;
  }

  const targetSlot = getSlotById(targetSlotId);
  const dayMeta = getDayMeta(targetDay);
  const typeMeta = TASK_TYPES[task.type] || TASK_TYPES.bano;
  const defaults = getDefaultTimesForSlot(targetSlot);
  const nextStart = task.slotId === targetSlotId && task.startTime ? task.startTime : defaults.startTime;
  const nextEnd = task.slotId === targetSlotId && task.endTime ? task.endTime : defaults.endTime;

  try {
    await upsertDoc('tasks', task.id, {
      ...task,
      day: targetDay,
      slotId: targetSlotId,
      startTime: nextStart,
      endTime: nextEnd,
    });
    await recordLog(
      'limpieza',
      `reprogramó "${typeMeta.label}" al ${dayMeta.label} (${nextStart} - ${nextEnd}).`
    );
    showToast(`Turno movido al ${dayMeta.label} (${nextStart} - ${nextEnd}).`, 'success', 2600);
  } catch (err) {
    console.error(err);
    showToast('No se pudo mover la tarea.', 'error');
  }
}

async function toggleTaskCompleted(taskId) {
  const task = uiState.data.tasks.find((t) => t.id === taskId);
  if (!task) return;
  if (task.assigneeId !== uiState.activeProfileId) {
    showToast('Solo el dueño de la tarea puede marcarla como completada.', 'warning');
    return;
  }

  const nextCompleted = !task.completed;
  const typeMeta = TASK_TYPES[task.type] || TASK_TYPES.bano;
  const dayMeta = getDayMeta(task.day);
  const slot = getSlotById(task.slotId);
  const timeTxt = formatTaskTimeLabel(task, slot);

  if (nextCompleted) {
    uiState.lastStampedTaskId = task.id;
    window.setTimeout(() => {
      if (uiState.lastStampedTaskId === task.id) uiState.lastStampedTaskId = null;
    }, 600);
  }

  try {
    await upsertDoc('tasks', task.id, {
      ...task,
      completed: nextCompleted,
      completedAt: nextCompleted ? Date.now() : null,
    });
    await recordLog(
      'limpieza',
      nextCompleted
        ? `completó "${typeMeta.label}" (${dayMeta.label}, ${timeTxt}).`
        : `volvió a marcar pendiente "${typeMeta.label}" (${dayMeta.label}).`
    );
    showToast(
      nextCompleted ? `Listo: "${typeMeta.label}" completada.` : 'Tarea reabierta como pendiente.',
      nextCompleted ? 'success' : 'info',
      2600
    );
  } catch (err) {
    console.error(err);
    showToast('No se pudo actualizar el estado de la tarea.', 'error');
  }
}

function syncEndTimeOptions({ preferredDurationMin = null, desiredEnd = null } = {}) {
  const startSel = document.getElementById('task-start-time-select');
  const endSel = document.getElementById('task-end-time-select');
  if (!startSel || !endSel) return;

  const startMin = parseTimeToMinutes(startSel.value) ?? 8 * 60;
  const validEnds = TIME_OPTIONS.filter((t) => {
    const m = parseTimeToMinutes(t);
    return m !== null && m > startMin;
  });

  const previousEnd = desiredEnd || endSel.value;
  endSel.innerHTML = validEnds.map((t) => `<option value="${t}">${t}</option>`).join('');

  if (preferredDurationMin !== null) {
    const targetTime = formatMinutesToTime(Math.min(23 * 60 + 30, startMin + preferredDurationMin));
    if (validEnds.includes(targetTime)) endSel.value = targetTime;
    else if (validEnds.length) endSel.value = validEnds[validEnds.length - 1];
  } else if (validEnds.includes(previousEnd)) {
    endSel.value = previousEnd;
  } else if (validEnds.length) {
    endSel.value = validEnds[0];
  }

  updateAutoBlockPreview();
}

function updateAutoBlockPreview() {
  const startSel = document.getElementById('task-start-time-select');
  const preview = document.getElementById('task-auto-block-preview');
  if (!startSel || !preview) return;
  const matched = findSlotForStartTime(startSel.value, getSlotsSorted());
  preview.textContent = matched ? `${matched.label} (${matched.range})` : 'Sin bloque';
}

function updateTaskRuleWarning() {
  const type = document.querySelector('input[name="taskType"]:checked')?.value || 'bano';
  const day = document.getElementById('task-day-select')?.value || 'lunes';
  const warn = document.getElementById('task-rule-warning');
  const blocked = type === 'basura' && !isTrashDayAllowed(day);
  if (warn) warn.hidden = !blocked;
  return blocked;
}

function renderTaskReadonlyAssignee(profile) {
  const av = document.getElementById('task-assignee-avatar');
  const kicker = document.getElementById('task-assignee-kicker');
  const nameEl = document.getElementById('task-assignee-readonly-name');
  const roomEl = document.getElementById('task-assignee-readonly-room');
  const hiddenInput = document.getElementById('task-assignee-hidden');

  if (hiddenInput) hiddenInput.value = profile?.id || '';
  if (av) {
    av.style.backgroundColor = profile?.color || '#5A5347';
    av.innerHTML =
      profile?.icon && profile.icon !== 'initial'
        ? renderAvatarInner(profile)
        : escapeHtml(getInitialsSafe(profile?.name || '?'));
  }
  if (kicker) {
    kicker.innerHTML = `<span class="w-3.5 h-3.5 inline-flex items-center justify-center">${UI_ICONS.lock}</span><span>Asignado a ti (perfil activo)</span>`;
  }
  if (nameEl) nameEl.textContent = profile?.name || 'Perfil desconocido';
  if (roomEl) roomEl.textContent = profile?.room || 'Departamento';
}

function openTaskModal({ taskId = null, day = null, slotId = null, type = null } = {}) {
  const slots = getSlotsSorted();
  if (!slots.length) {
    showToast('Primero agrega al menos un intervalo horario.', 'warning');
    openSlotModal(null);
    return;
  }

  const activeProfile = getActiveProfile();
  if (!activeProfile) {
    showToast('Elige tu perfil primero.', 'warning');
    return;
  }

  const daySelect = document.getElementById('task-day-select');
  const startSel = document.getElementById('task-start-time-select');
  const noteInput = document.getElementById('task-note-input');
  const doneCheck = document.getElementById('task-completed-checkbox');
  const idInput = document.getElementById('task-id-input');
  const titleEl = document.getElementById('task-modal-title');
  const delBtn = document.getElementById('task-delete-btn');

  if (taskId) {
    const task = uiState.data.tasks.find((t) => t.id === taskId);
    if (!task) return;
    if (task.assigneeId !== uiState.activeProfileId) {
      showToast('Solo el dueño de la tarea puede editarla.', 'warning');
      return;
    }
    renderTaskReadonlyAssignee(activeProfile);
    if (titleEl) titleEl.textContent = 'Editar tarea';
    if (idInput) idInput.value = task.id;
    const radio = document.querySelector(`input[name="taskType"][value="${task.type}"]`);
    if (radio) radio.checked = true;
    if (daySelect) daySelect.value = task.day;
    const slot = getSlotById(task.slotId) || slots[0];
    const defaults = getDefaultTimesForSlot(slot);
    if (startSel) startSel.value = task.startTime || defaults.startTime;
    syncEndTimeOptions({ desiredEnd: task.endTime || defaults.endTime });
    if (noteInput) noteInput.value = task.note || '';
    if (doneCheck) doneCheck.checked = Boolean(task.completed);
    if (delBtn) delBtn.hidden = false;
  } else {
    renderTaskReadonlyAssignee(activeProfile);
    if (titleEl) titleEl.textContent = 'Asignar tarea';
    if (idInput) idInput.value = '';
    const defaultType = type || uiState.dragTaskMode || 'bano';
    const radio = document.querySelector(`input[name="taskType"][value="${defaultType}"]`);
    if (radio) radio.checked = true;
    if (daySelect) daySelect.value = day || getTodayDayId();
    const refSlot = (slotId && getSlotById(slotId)) || slots[0];
    const defaults = getDefaultTimesForSlot(refSlot);
    if (startSel) startSel.value = defaults.startTime;
    syncEndTimeOptions({ desiredEnd: defaults.endTime });
    if (noteInput) noteInput.value = '';
    if (doneCheck) doneCheck.checked = false;
    if (delBtn) delBtn.hidden = true;
  }

  updateTaskRuleWarning();
  openDialog('task-modal');
}

async function handleTaskSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('task-id-input')?.value || '';
  const type = document.querySelector('input[name="taskType"]:checked')?.value || 'bano';
  const day = document.getElementById('task-day-select')?.value || 'lunes';
  const startTime = document.getElementById('task-start-time-select')?.value || '08:00';
  const endTime = document.getElementById('task-end-time-select')?.value || '08:30';
  const note = document.getElementById('task-note-input')?.value.trim() || '';
  const completed = Boolean(document.getElementById('task-completed-checkbox')?.checked);

  if (type === 'basura' && !isTrashDayAllowed(day)) {
    updateTaskRuleWarning();
    const warn = document.getElementById('task-rule-warning');
    warn?.classList.add('animate-shake');
    window.setTimeout(() => warn?.classList.remove('animate-shake'), 360);
    showToast(
      `Regla estricta: Sacar la basura solo se permite los Lunes y Viernes (no ${getDayMeta(day).label}).`,
      'error',
      4600
    );
    return;
  }

  const existing = id ? uiState.data.tasks.find((t) => t.id === id) : null;
  if (existing && existing.assigneeId !== uiState.activeProfileId) {
    showToast('Solo el dueño de la tarea puede modificarla.', 'warning');
    return;
  }
  const assigneeId = uiState.activeProfileId;
  if (!assigneeId) {
    showToast('No hay un perfil activo seleccionado.', 'warning');
    return;
  }

  const matchedSlot = findSlotForStartTime(startTime, getSlotsSorted());
  const slotId = matchedSlot?.id || getSlotsSorted()[0]?.id || '';
  const submitBtn = document.getElementById('task-submit-btn');
  if (submitBtn) submitBtn.disabled = true;

  const targetId = id || generateId('t');
  const dayMeta = getDayMeta(day);
  const typeMeta = TASK_TYPES[type] || TASK_TYPES.bano;

  try {
    await upsertDoc('tasks', targetId, {
      type,
      day,
      slotId,
      startTime,
      endTime,
      assigneeId,
      note,
      completed,
      completedAt: completed ? existing?.completedAt || Date.now() : null,
      createdAt: existing?.createdAt || Date.now(),
    });
    await recordLog(
      'limpieza',
      existing
        ? `editó "${typeMeta.label}" (${dayMeta.label}, ${startTime} - ${endTime}, ${matchedSlot?.label || ''}).`
        : `asumió "${typeMeta.label}" el ${dayMeta.label} (${startTime} - ${endTime}, ${matchedSlot?.label || ''}).`
    );
    closeDialog('task-modal');
    showToast(
      existing ? 'Turno actualizado.' : `Asignado a ti en ${matchedSlot?.label || ''} (${startTime} - ${endTime}).`,
      'success'
    );
  } catch (err) {
    console.error(err);
    showToast('No se pudo guardar la tarea.', 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function confirmDeleteTask(taskId) {
  const task = uiState.data.tasks.find((t) => t.id === taskId);
  if (!task) return;
  if (task.assigneeId !== uiState.activeProfileId) {
    showToast('Solo el dueño de la tarea puede eliminarla.', 'warning');
    return;
  }
  const typeMeta = TASK_TYPES[task.type] || TASK_TYPES.bano;
  const dayMeta = getDayMeta(task.day);
  const slot = getSlotById(task.slotId);
  const itemName = `${typeMeta.label} (${dayMeta.label}, ${formatTaskTimeLabel(task, slot)})`;

  const confirmed = await requestConfirm({ title: 'Eliminar turno', itemName });
  if (!confirmed) return;

  try {
    await deleteDocById('tasks', taskId);
    await recordLog('limpieza', `eliminó el turno "${itemName}".`);
    closeDialog('task-modal');
    showToast('Turno eliminado.', 'info');
  } catch (err) {
    console.error(err);
    showToast('No se pudo eliminar la tarea.', 'error');
  }
}

function openSlotModal(slotId = null) {
  const titleEl = document.getElementById('slot-modal-title');
  const idInput = document.getElementById('slot-id-input');
  const labelInput = document.getElementById('slot-label-input');
  const rangeInput = document.getElementById('slot-range-input');
  const delBtn = document.getElementById('slot-delete-btn');
  document.getElementById('slot-label-error')?.classList.add('hidden');
  document.getElementById('slot-range-error')?.classList.add('hidden');

  if (slotId) {
    const slot = getSlotById(slotId);
    if (!slot) return;
    if (titleEl) titleEl.textContent = 'Editar intervalo';
    if (idInput) idInput.value = slot.id;
    if (labelInput) labelInput.value = slot.label || '';
    if (rangeInput) rangeInput.value = slot.range || '';
    if (delBtn) delBtn.hidden = false;
  } else {
    if (titleEl) titleEl.textContent = 'Nuevo intervalo';
    if (idInput) idInput.value = '';
    if (labelInput) labelInput.value = '';
    if (rangeInput) rangeInput.value = '';
    if (delBtn) delBtn.hidden = true;
  }

  openDialog('slot-modal');
  window.setTimeout(() => labelInput?.focus(), 30);
}

async function handleSlotSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('slot-id-input')?.value || '';
  const label = document.getElementById('slot-label-input')?.value.trim() || '';
  const range = document.getElementById('slot-range-input')?.value.trim() || '';
  const labelErr = document.getElementById('slot-label-error');
  const rangeErr = document.getElementById('slot-range-error');

  let ok = true;
  if (!label) {
    if (labelErr) {
      labelErr.textContent = 'Escribe un nombre (ej. Madrugada o Mañana).';
      labelErr.classList.remove('hidden');
    }
    ok = false;
  } else labelErr?.classList.add('hidden');

  if (!range) {
    if (rangeErr) {
      rangeErr.textContent = 'Indica el rango horario (ej. 06:00–07:30).';
      rangeErr.classList.remove('hidden');
    }
    ok = false;
  } else rangeErr?.classList.add('hidden');
  if (!ok) return;

  const existing = id ? getSlotById(id) : null;
  const maxOrder = getSlotsSorted().reduce((acc, s) => Math.max(acc, Number(s.order) || 0), -1);
  const targetId = id || generateId('slot');

  try {
    await upsertDoc('timeSlots', targetId, {
      label,
      range,
      order: existing ? existing.order : maxOrder + 1,
    });
    await recordLog(
      'limpieza',
      existing
        ? `actualizó el intervalo horario "${label}" (${range}).`
        : `agregó el intervalo horario "${label}" (${range}).`
    );
    closeDialog('slot-modal');
    showToast(existing ? 'Intervalo actualizado.' : 'Intervalo agregado.', 'success');
  } catch (err) {
    console.error(err);
    showToast('No se pudo guardar el intervalo.', 'error');
  }
}

async function confirmDeleteSlot(slotId) {
  const slot = getSlotById(slotId);
  if (!slot) return;
  const affectedTasks = uiState.data.tasks.filter((t) => t.slotId === slotId);
  const itemName = `${slot.label} (${slot.range})`;

  const confirmed = await requestConfirm({
    title: 'Eliminar intervalo horario',
    itemName,
    description: affectedTasks.length
      ? `¿Estás seguro de eliminar "${itemName}"? También se eliminarán ${affectedTasks.length} ${affectedTasks.length === 1 ? 'tarea asignada' : 'tareas asignadas'} en este horario. Esta acción no se puede deshacer.`
      : `¿Estás seguro de eliminar "${itemName}"? Esta acción no se puede deshacer.`,
  });
  if (!confirmed) return;

  try {
    for (const t of affectedTasks) await deleteDocById('tasks', t.id);
    await deleteDocById('timeSlots', slotId);
    await recordLog('limpieza', `eliminó el intervalo "${itemName}".`);
    closeDialog('slot-modal');
    showToast(`Intervalo "${slot.label}" eliminado.`, 'info');
  } catch (err) {
    console.error(err);
    showToast('No se pudo eliminar el intervalo.', 'error');
  }
}

// =========================================================================
// Módulo B: Productos y Yape (2 sub-secciones conectadas)
// 1) Estado del baño (inventario actual)
// 2) Por reponer y Yape (reflejo automático + Ya lo compré + Cuotas Yape)
// =========================================================================

function renderProductsModule() {
  const products = uiState.data.products;
  const purchases = uiState.data.purchases;
  const restockItems = products.filter(needsRestock);

  let totalSpent = 0;
  let pendingAmount = 0;
  let settledCount = 0;
  for (const pu of purchases) {
    const share = getPurchaseShareInfo(pu);
    totalSpent += share.total;
    pendingAmount += share.pendingAmount;
    if (share.isSettled) settledCount++;
  }

  const statLow = document.getElementById('stat-low-items');
  const statPending = document.getElementById('stat-pending-amount');
  const statPaid = document.getElementById('stat-paid-products');
  const statSpent = document.getElementById('stat-total-spent');

  if (statLow) statLow.textContent = String(restockItems.length);
  if (statPending) statPending.textContent = formatSoles(pendingAmount);
  if (statPaid) statPaid.textContent = `${settledCount} / ${purchases.length}`;
  if (statSpent) statSpent.textContent = formatSoles(totalSpent);

  setProductSubtab(uiState.productSubtab);

  if (!uiState.loaded) return;

  renderInventorySection(products);
  renderRestockAndYapeSection(restockItems, purchases);
}

// --- Sub-sección 1: Estado del baño ---

function renderInventorySection(products) {
  document.querySelectorAll('[data-inv-cat-filter]').forEach((btn) => {
    const active = btn.getAttribute('data-inv-cat-filter') === uiState.invCategoryFilter;
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.className = `inv-cat-btn tactile-btn min-h-[40px] px-3 py-1 text-xs font-bold ${
      active ? 'bg-ink text-card' : 'bg-card text-ink'
    }`;
  });

  const listEl = document.getElementById('inventory-products-list');
  if (!listEl) return;

  let filtered = [...products].sort((a, b) => {
    // Prioriza los que necesitan reposición para visibilidad rápida
    const ra = needsRestock(a) ? 0 : 1;
    const rb = needsRestock(b) ? 0 : 1;
    if (ra !== rb) return ra - rb;
    return (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0);
  });

  if (uiState.invCategoryFilter !== 'todas') {
    filtered = filtered.filter(
      (p) => resolveProductMeta(p).category === uiState.invCategoryFilter
    );
  }

  if (!filtered.length) {
    const emptyAll = products.length === 0;
    listEl.innerHTML = `
      <div class="lg:col-span-2 paper-panel p-8 sm:p-10 text-center bg-card">
        <p class="font-display text-xl sm:text-2xl font-bold text-ink">
          ${emptyAll ? 'Aún no hay artículos en el baño' : 'No hay artículos en esta categoría'}
        </p>
        <p class="mt-2 text-sm text-ink-muted">
          ${
            emptyAll
              ? 'Agrega químicos, utensilios o equipamiento del baño para llevar su estado.'
              : 'Elige otra categoría o agrega un artículo nuevo.'
          }
        </p>
        <button
          type="button"
          id="inv-empty-btn"
          class="tactile-btn mt-4 min-h-[44px] px-5 py-2 bg-ink text-card text-sm font-bold inline-flex items-center gap-2"
        >
          ${emptyAll ? `${UI_ICONS.plus} Agregar primer artículo` : 'Ver todas las categorías'}
        </button>
      </div>
    `;
    document.getElementById('inv-empty-btn')?.addEventListener('click', () => {
      if (emptyAll) openProductModal(null);
      else {
        uiState.invCategoryFilter = 'todas';
        renderProductsModule();
      }
    });
    return;
  }

  listEl.innerHTML = filtered.map((p) => renderInventoryCardHtml(p)).join('');
  bindInventoryInteractions();
}

function renderInventoryCardHtml(product) {
  const isLevel = product.kind === 'consumible';
  const pct = Math.max(0, Math.min(100, Number(product.percent) || 0));
  const stockColor = getStockColor(pct);
  const normWear = normalizeWearState(product.wearState);
  const wear = getWearMeta(normWear);
  const meta = resolveProductMeta(product);
  const catMeta = getCategoryMeta(meta.category);
  const isLow = needsRestock(product);

  const stateControl = isLevel
    ? `
      <div class="mt-4 p-3 sm:p-3.5 rounded-[var(--radius-control)] bg-paper border border-rule">
        <div class="flex items-center justify-between gap-2 mb-2">
          <label for="slider-${escapeHtml(product.id)}" class="text-[11px] font-bold uppercase tracking-wider text-ink-muted tabular-mono">
            Nivel actual
          </label>
          <span class="inline-flex items-center gap-2">
            <span class="text-xs font-semibold" style="color: ${stockColor};">${getStockLabel(pct)}</span>
            <span id="pct-label-${escapeHtml(product.id)}" class="tabular-mono text-sm font-bold px-2 py-0.5 rounded border border-ink bg-card text-ink">
              ${pct}%
            </span>
          </span>
        </div>

        <input
          type="range"
          id="slider-${escapeHtml(product.id)}"
          data-stock-slider="${escapeHtml(product.id)}"
          min="0"
          max="100"
          step="5"
          value="${pct}"
          class="stock-slider"
          style="--slider-pct: ${pct}%; --slider-fill: ${stockColor};"
          aria-label="Nivel restante de ${escapeHtml(product.name)}"
        />

        <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
          <button type="button" data-stock-step="${escapeHtml(product.id)}" data-delta="-10" class="tactile-btn min-h-[40px] px-3 bg-card text-ink text-xs font-bold tabular-mono">-10%</button>
          <button type="button" data-stock-step="${escapeHtml(product.id)}" data-delta="10" class="tactile-btn min-h-[40px] px-3 bg-card text-ink text-xs font-bold tabular-mono">+10%</button>
          <button type="button" data-stock-set="${escapeHtml(product.id)}" data-val="100" class="tactile-btn min-h-[40px] px-3 bg-sage-tint text-sage-dark border-sage text-xs font-bold ml-auto">Lleno 100%</button>
        </div>
      </div>
    `
    : `
      <div class="mt-4 p-3 sm:p-3.5 rounded-[var(--radius-control)] bg-paper border border-rule">
        <div class="flex items-center justify-between gap-2 mb-2.5">
          <span class="text-[11px] font-bold uppercase tracking-wider text-ink-muted tabular-mono">
            Estado actual
          </span>
          <span
            class="text-xs font-bold px-2 py-0.5 rounded border border-ink inline-flex items-center gap-1.5"
            style="background-color: ${wear.badgeBg}; color: ${wear.badgeText};"
          >
            <span class="w-2 h-2 rounded-full" style="background-color: ${wear.dot};"></span>
            ${escapeHtml(wear.label)}
          </span>
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5" role="group" aria-label="Estado de ${escapeHtml(product.name)}">
          ${WEAR_STATES.map((st) => {
            const active = st.id === normWear;
            return `
              <button
                type="button"
                data-wear-btn="${escapeHtml(product.id)}"
                data-wear-state="${escapeHtml(st.id)}"
                aria-pressed="${active ? 'true' : 'false'}"
                class="min-h-[42px] px-1.5 py-1.5 rounded-[var(--radius-control)] text-[11px] sm:text-xs font-bold border-[1.5px] transition-all inline-flex items-center justify-center gap-1 ${
                  active
                    ? 'border-ink shadow-[2px_2px_0px_#1E1B16]'
                    : 'border-rule bg-card text-ink-muted hover:border-ink hover:text-ink'
                }"
                style="${active ? `background-color: ${st.badgeBg}; color: ${st.badgeText};` : ''}"
              >
                <span class="w-2 h-2 rounded-full shrink-0" style="background-color: ${st.dot};"></span>
                <span class="truncate">${escapeHtml(st.label)}</span>
              </button>
            `;
          }).join('')}
        </div>
      </div>
    `;

  return `
    <article class="paper-card p-3.5 sm:p-5 bg-card flex flex-col justify-between min-w-0 ${isLow ? 'border-terra' : ''}">
      <div class="grid grid-cols-2 gap-3 sm:gap-4 items-stretch">
        <div class="min-w-0">
          ${renderProductHeroIconHtml(meta.icon, meta.category)}
        </div>

        <div class="min-w-0 flex flex-col justify-between gap-2">
          <div class="min-w-0">
            <span
              class="inline-block text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border tabular-mono leading-tight"
              style="background-color: ${catMeta.bg}; color: ${catMeta.fg}; border-color: ${catMeta.border};"
            >
              ${escapeHtml(catMeta.shortLabel)}
            </span>

            <h2 class="mt-1.5 font-display text-base sm:text-xl font-bold text-ink leading-snug break-words">
              ${escapeHtml(product.name)}
            </h2>

            ${
              product.notes
                ? `<p class="mt-1 text-[11px] sm:text-xs text-ink-muted leading-snug break-words line-clamp-2">${escapeHtml(product.notes)}</p>`
                : ''
            }

            ${
              isLow
                ? `
                  <button
                    type="button"
                    data-quick-buy="${escapeHtml(product.id)}"
                    class="mt-2.5 inline-flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded border border-terra bg-terra-tint text-terra-dark hover:bg-terra hover:text-white transition-colors"
                  >
                    ${UI_ICONS.alert}
                    <span>Por reponer</span>
                  </button>
                `
                : `
                  <p class="mt-2.5 text-[11px] font-semibold text-sage-dark tabular-mono">
                    ${isLevel ? `${pct}% disponible` : wear.label}
                  </p>
                `
            }
          </div>

          <div class="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              data-edit-product="${escapeHtml(product.id)}"
              aria-label="Editar ${escapeHtml(product.name)}"
              class="min-h-[38px] min-w-[38px] sm:min-h-[40px] sm:min-w-[40px] rounded-[var(--radius-control)] border border-rule bg-paper text-ink hover:border-ink inline-flex items-center justify-center"
            >
              ${UI_ICONS.edit}
            </button>
            <button
              type="button"
              data-delete-product="${escapeHtml(product.id)}"
              aria-label="Eliminar ${escapeHtml(product.name)}"
              class="min-h-[38px] min-w-[38px] sm:min-h-[40px] sm:min-w-[40px] rounded-[var(--radius-control)] border border-rule bg-paper text-terra-dark hover:border-terra hover:bg-terra-tint inline-flex items-center justify-center"
            >
              ${UI_ICONS.trash}
            </button>
          </div>
        </div>
      </div>

      ${stateControl}
    </article>
  `;
}

function bindInventoryInteractions() {
  document.querySelectorAll('[data-stock-slider]').forEach((slider) => {
    const id = slider.getAttribute('data-stock-slider');
    slider.addEventListener('input', () => {
      const val = Number(slider.value) || 0;
      const fill = getStockColor(val);
      slider.style.setProperty('--slider-pct', `${val}%`);
      slider.style.setProperty('--slider-fill', fill);
      const badge = document.getElementById(`pct-label-${id}`);
      if (badge) badge.textContent = `${val}%`;
    });
    slider.addEventListener('change', () => {
      if (id) updateProductPercent(id, Number(slider.value) || 0);
    });
  });

  document.querySelectorAll('[data-stock-step]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-stock-step');
      const delta = Number(btn.getAttribute('data-delta')) || 0;
      const prod = uiState.data.products.find((p) => p.id === id);
      if (!prod) return;
      const next = Math.max(0, Math.min(100, (Number(prod.percent) || 0) + delta));
      updateProductPercent(id, next);
    });
  });

  document.querySelectorAll('[data-stock-set]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-stock-set');
      const val = Number(btn.getAttribute('data-val')) || 0;
      if (id) updateProductPercent(id, val);
    });
  });

  document.querySelectorAll('[data-wear-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-wear-btn');
      const state = btn.getAttribute('data-wear-state');
      if (id && state) updateProductWear(id, state);
    });
  });

  document.querySelectorAll('[data-edit-product]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-edit-product');
      if (id) openProductModal(id);
    });
  });

  document.querySelectorAll('[data-delete-product]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-delete-product');
      if (id) confirmDeleteProduct(id);
    });
  });

  document.querySelectorAll('[data-quick-buy]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-quick-buy');
      if (id) openBuyRestockModal(id);
    });
  });
}

async function updateProductPercent(productId, nextPct) {
  const prod = uiState.data.products.find((p) => p.id === productId);
  if (!prod) return;
  const prevLow = needsRestock(prod);
  const clamped = Math.max(0, Math.min(100, Math.round(nextPct)));
  try {
    await upsertDoc('products', prod.id, { ...prod, percent: clamped, updatedAt: Date.now() });
    const nowLow = clamped <= 20;
    await recordLog(
      'productos',
      nowLow && !prevLow
        ? `actualizó "${prod.name}" al ${clamped}% y pasó a "Falta comprar / Reponer".`
        : `actualizó "${prod.name}" al ${clamped}%.`
    );
    if (nowLow && !prevLow) {
      showToast(`"${prod.name}" (${clamped}%) apareció en "Falta comprar / Reponer".`, 'warning', 3800);
    }
  } catch (err) {
    console.error(err);
    showToast('No se pudo actualizar el nivel del artículo.', 'error');
  }
}

async function updateProductWear(productId, wearState) {
  const prod = uiState.data.products.find((p) => p.id === productId);
  if (!prod) return;
  const prevLow = needsRestock(prod);
  const norm = normalizeWearState(wearState);
  const meta = getWearMeta(norm);
  try {
    await upsertDoc('products', prod.id, { ...prod, wearState: norm, updatedAt: Date.now() });
    const nowLow = norm === 'muy_gastado';
    await recordLog(
      'productos',
      nowLow && !prevLow
        ? `marcó "${prod.name}" como "Muy gastado" y pasó a "Falta comprar / Reponer".`
        : `cambió el estado de "${prod.name}" a "${meta.label}".`
    );
    if (nowLow && !prevLow) {
      showToast(`"${prod.name}" apareció en "Falta comprar / Reponer".`, 'warning', 3800);
    } else {
      showToast(`${prod.name}: ${meta.label}.`, 'info', 2000);
    }
  } catch (err) {
    console.error(err);
    showToast('No se pudo cambiar el estado del artículo.', 'error');
  }
}

// --- Sub-sección 2: Por reponer y Yape ---

function renderRestockAndYapeSection(restockItems, purchases) {
  renderActiveProfileChip('products-profile-chips', 'yape');

  const countPill = document.getElementById('restock-count-pill');
  if (countPill) {
    countPill.textContent = `${restockItems.length} ${restockItems.length === 1 ? 'pendiente' : 'pendientes'}`;
  }

  // Bandeja automática "Falta comprar / Reponer"
  const tray = document.getElementById('restock-tray-list');
  if (tray) {
    if (!restockItems.length) {
      tray.innerHTML = `
        <div class="md:col-span-2 p-5 rounded-[var(--radius-control)] border border-dashed border-terra/50 bg-card text-center">
          <p class="font-display text-lg font-bold text-ink">¡Todo en orden en el baño!</p>
          <p class="mt-1 text-xs sm:text-sm text-ink-muted">No hay ningún líquido en 20% o menos ni ningún artículo marcado como Muy gastado.</p>
        </div>
      `;
    } else {
      tray.innerHTML = restockItems
        .map((p) => {
          const meta = resolveProductMeta(p);
          const isLevel = p.kind === 'consumible';
          const statusLabel = isLevel ? `${Math.max(0, Number(p.percent) || 0)}% restante` : 'Muy gastado';
          return `
            <article class="p-3.5 rounded-[var(--radius-control)] border-2 border-ink bg-card shadow-[2px_2px_0px_#1E1B16] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div class="flex items-center gap-3 min-w-0">
                ${renderIconBadgeHtml(meta.icon, meta.category, 'w-12 h-12')}
                <div class="min-w-0">
                  <h3 class="font-display text-base sm:text-lg font-bold text-ink leading-tight truncate">
                    ${escapeHtml(p.name)}
                  </h3>
                  <span class="mt-1 inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-terra-tint text-terra-dark border border-terra tabular-mono">
                    ${escapeHtml(statusLabel)}
                  </span>
                </div>
              </div>

              <button
                type="button"
                data-buy-restock="${escapeHtml(p.id)}"
                class="tactile-btn min-h-[44px] px-3.5 py-2 bg-yape text-white text-xs font-bold shrink-0 inline-flex items-center justify-center gap-1.5 hover:bg-yape-dark w-full sm:w-auto"
              >
                ${UI_ICONS.yape}
                <span>Ya lo compré (dividir cuota)</span>
              </button>
            </article>
          `;
        })
        .join('');

      tray.querySelectorAll('[data-buy-restock]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-buy-restock');
          if (id) openBuyRestockModal(id);
        });
      });
    }
  }

  // Filtros de cuotas Yape
  document.querySelectorAll('[data-yape-filter]').forEach((btn) => {
    const f = btn.getAttribute('data-yape-filter');
    const active = f === uiState.yapeFilter;
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    if (f === 'pendientes') {
      btn.className = `yape-filter-btn tactile-btn min-h-[40px] px-3 py-1 text-xs font-bold ${
        active ? 'bg-yape text-white border-ink' : 'bg-card text-yape border-yape'
      }`;
    } else if (f === 'completas') {
      btn.className = `yape-filter-btn tactile-btn min-h-[40px] px-3 py-1 text-xs font-bold ${
        active ? 'bg-sage text-white border-ink' : 'bg-card text-sage-dark border-sage'
      }`;
    } else {
      btn.className = `yape-filter-btn tactile-btn min-h-[40px] px-3 py-1 text-xs font-bold ${
        active ? 'bg-ink text-card' : 'bg-card text-ink'
      }`;
    }
  });

  // Lista de tarjetas Cuotas Yape
  const listEl = document.getElementById('yape-purchases-list');
  if (!listEl) return;

  let filtered = [...purchases].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (uiState.yapeFilter === 'pendientes') {
    filtered = filtered.filter((pu) => !getPurchaseShareInfo(pu).isSettled);
  } else if (uiState.yapeFilter === 'completas') {
    filtered = filtered.filter((pu) => getPurchaseShareInfo(pu).isSettled);
  }

  if (!filtered.length) {
    const emptyAll = purchases.length === 0;
    listEl.innerHTML = `
      <div class="lg:col-span-2 paper-panel p-8 sm:p-10 text-center bg-card">
        <p class="font-display text-xl sm:text-2xl font-bold text-ink">
          ${emptyAll ? 'Aún no hay cuotas Yape registradas' : 'No hay cuotas con ese filtro'}
        </p>
        <p class="mt-2 text-sm text-ink-muted">
          ${
            emptyAll
              ? 'Pulsa "Ya lo compré (dividir cuota)" en un artículo por reponer o registra otra compra nueva.'
              : 'Cambia el filtro para ver todas las cuotas.'
          }
        </p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered.map((pu) => renderYapeCardHtml(pu)).join('');
  bindYapeCardInteractions();
}

function renderYapeCardHtml(purchase) {
  const meta = resolveProductMeta(purchase);
  const catMeta = getCategoryMeta(meta.category);
  const buyer = getProfileById(purchase.buyerId);
  const activeProfile = getActiveProfile();
  const share = getPurchaseShareInfo(purchase);
  const mePaid = activeProfile ? share.paidIds.includes(activeProfile.id) : false;

  const renderPersonPill = (pid, isPaid) => {
    const p = getProfileById(pid);
    if (!p) return '';
    const isMe = pid === uiState.activeProfileId;

    if (isPaid) {
      return isMe
        ? `
          <button
            type="button"
            data-toggle-yape-self="${escapeHtml(purchase.id)}"
            title="Toca para desmarcar tu pago"
            class="min-h-[38px] pl-1 pr-2.5 py-0.5 rounded-[var(--radius-control)] border-2 border-sage bg-sage-tint text-sage-dark text-xs font-bold inline-flex items-center gap-1.5 shadow-[1px_1px_0px_#1E1B16]"
          >
            ${buildAvatarHtml(p, 'w-5 h-5 text-[10px]')}
            <span>${escapeHtml(p.name.split(' ')[0])} (tú)</span>
            ${UI_ICONS.check}
          </button>
        `
        : `
          <span
            class="min-h-[34px] pl-1 pr-2 py-0.5 rounded-[var(--radius-control)] border-[1.5px] border-sage/70 bg-sage-tint/80 text-sage-dark text-xs font-semibold inline-flex items-center gap-1.5"
            title="${escapeHtml(p.name)} ya pagó (solo lectura)"
          >
            ${buildAvatarHtml(p, 'w-5 h-5 text-[10px]')}
            <span>${escapeHtml(p.name.split(' ')[0])}</span>
            ${UI_ICONS.check}
          </span>
        `;
    }

    return isMe
      ? `
        <button
          type="button"
          data-toggle-yape-self="${escapeHtml(purchase.id)}"
          title="Toca para confirmar que ya yapeaste"
          class="min-h-[38px] pl-1 pr-2.5 py-0.5 rounded-[var(--radius-control)] border-2 border-dashed border-yape bg-card text-yape-dark hover:bg-yape-tint text-xs font-bold inline-flex items-center gap-1.5"
        >
          ${buildAvatarHtml(p, 'w-5 h-5 text-[10px]')}
          <span>${escapeHtml(p.name.split(' ')[0])} (tú)</span>
        </button>
      `
      : `
        <span
          class="min-h-[34px] pl-1 pr-2 py-0.5 rounded-[var(--radius-control)] border border-dashed border-ink/40 bg-card text-ink-muted text-xs font-medium inline-flex items-center gap-1.5"
          title="Pendiente de ${escapeHtml(p.name)} (solo esa persona puede marcarlo)"
        >
          ${buildAvatarHtml(p, 'w-5 h-5 text-[10px]')}
          <span>${escapeHtml(p.name.split(' ')[0])}</span>
        </span>
      `;
  };

  return `
    <article class="paper-card p-3.5 sm:p-5 bg-card flex flex-col justify-between min-w-0">
      <div class="grid grid-cols-2 gap-3 sm:gap-4 items-stretch">
        <div class="min-w-0">
          ${renderProductHeroIconHtml(meta.icon, meta.category)}
        </div>

        <div class="min-w-0 flex flex-col justify-between gap-2">
          <div class="min-w-0">
            <span
              class="inline-block text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border tabular-mono leading-tight"
              style="background-color: ${catMeta.bg}; color: ${catMeta.fg}; border-color: ${catMeta.border};"
            >
              ${escapeHtml(catMeta.shortLabel)}
            </span>

            <h3 class="mt-1.5 font-display text-base sm:text-xl font-bold text-ink leading-snug break-words">
              ${escapeHtml(purchase.name)}
            </h3>

            ${
              purchase.notes
                ? `<p class="mt-1 text-[11px] text-ink-muted leading-snug break-words line-clamp-2">${escapeHtml(purchase.notes)}</p>`
                : ''
            }

            <dl class="mt-2 pt-2 border-t border-rule space-y-1 text-[11px] sm:text-xs">
              <div class="flex items-center justify-between gap-1">
                <dt class="text-ink-muted">Total:</dt>
                <dd class="font-bold text-ink tabular-mono">${formatSoles(share.total)}</dd>
              </div>
              <div class="flex items-center justify-between gap-1">
                <dt class="text-ink-muted">Compró:</dt>
                <dd class="font-semibold text-ink truncate">${escapeHtml(buyer ? buyer.name.split(' ')[0] : 'N/D')}</dd>
              </div>
              <div class="flex items-center justify-between gap-1 pt-0.5">
                <dt class="text-yape font-bold">Cuota (${share.splitCount}):</dt>
                <dd class="tabular-mono font-bold px-1.5 py-0.5 rounded bg-yape-tint text-yape-dark border border-yape leading-none">
                  ${formatSoles(share.perPerson)}
                </dd>
              </div>
            </dl>
          </div>

          <div class="flex items-center justify-between gap-1.5 pt-1">
            <span class="text-[10px] tabular-mono text-ink-muted truncate">${escapeHtml(formatClock(purchase.createdAt))}</span>
            <button
              type="button"
              data-delete-purchase="${escapeHtml(purchase.id)}"
              aria-label="Eliminar cuota de ${escapeHtml(purchase.name)}"
              class="min-h-[38px] min-w-[38px] rounded-[var(--radius-control)] border border-rule bg-paper text-terra-dark hover:border-terra hover:bg-terra-tint inline-flex items-center justify-center shrink-0"
            >
              ${UI_ICONS.trash}
            </button>
          </div>
        </div>
      </div>

      <!-- Datos para yapear y zona interactiva "Ya yapeé" (bloqueada a tu perfil) -->
      <div class="mt-4 pt-3.5 border-t-2 border-dashed border-rule space-y-2.5">
        ${(() => {
          const yapeDigits = normalizeYapeDigits(purchase.yapeNumber);
          const yapeFormatted = formatYapeNumber(yapeDigits);
          const yapeName = String(purchase.yapeName ?? '').trim();
          if (!yapeDigits && !yapeName) return '';
          return `
            <div class="p-3 rounded-[var(--radius-control)] border-2 border-yape bg-card shadow-[2px_2px_0px_#1E1B16] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div class="min-w-0">
                <p class="text-[10px] font-extrabold uppercase tracking-wider text-yape-dark tabular-mono">
                  Yapear a:
                </p>
                ${
                  yapeName
                    ? `<p class="text-sm font-bold text-ink leading-tight break-words mt-0.5">${escapeHtml(yapeName)}</p>`
                    : ''
                }
                ${
                  yapeFormatted
                    ? `<p class="text-base font-extrabold text-yape-dark tabular-mono tracking-wide mt-0.5">${escapeHtml(yapeFormatted)}</p>`
                    : ''
                }
              </div>
              ${
                yapeDigits
                  ? `
                    <button
                      type="button"
                      data-copy-yape="${escapeHtml(yapeDigits)}"
                      aria-label="Copiar número de Yape ${escapeHtml(yapeFormatted)}"
                      class="tactile-btn min-h-[40px] px-3 py-1.5 bg-paper text-ink hover:bg-yape-tint text-xs font-bold inline-flex items-center justify-center gap-1.5 shrink-0 w-full sm:w-auto"
                    >
                      ${UI_ICONS.copy}
                      <span>Copiar número</span>
                    </button>
                  `
                  : ''
              }
            </div>
          `;
        })()}
        <div
          data-yape-drop-purchase="${escapeHtml(purchase.id)}"
          class="p-3 sm:p-3.5 rounded-[var(--radius-control)] border-2 border-dashed border-yape/60 bg-yape-tint/40 transition-all"
        >
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 mb-3">
            <div class="flex items-start gap-2 min-w-0">
              <span class="text-yape shrink-0 mt-0.5">${UI_ICONS.yape}</span>
              <div class="min-w-0">
                <p class="text-xs font-extrabold uppercase tracking-wider text-yape-dark tabular-mono">
                  Zona "Ya yapeé" · ${share.paidCount}/${share.targetCount}
                </p>
                <p class="text-[11px] text-ink-muted">
                  ${share.isSettled ? 'Todos cumplieron con esta cuota.' : 'Solo tú puedes marcar o desmarcar tu propio Yape.'}
                </p>
              </div>
            </div>

            ${
              activeProfile
                ? `
                  <button
                    type="button"
                    data-toggle-yape-self="${escapeHtml(purchase.id)}"
                    class="tactile-btn min-h-[44px] px-3.5 py-1.5 text-xs font-bold shrink-0 inline-flex items-center justify-center gap-1.5 w-full sm:w-auto ${
                      mePaid
                        ? 'bg-sage text-white border-ink'
                        : 'bg-yape text-white border-ink hover:bg-yape-dark'
                    }"
                  >
                    ${UI_ICONS.check}
                    <span>${mePaid ? 'Ya yapeaste' : 'Ya yapeé'}</span>
                  </button>
                `
                : ''
            }
          </div>

          <div class="space-y-2">
            <div>
              <span class="block text-[10px] font-bold uppercase tracking-wider text-sage-dark tabular-mono mb-1">
                Ya pagaron (${share.paidIds.length})
              </span>
              <div class="flex flex-wrap gap-1.5">
                ${
                  share.paidIds.length
                    ? share.paidIds.map((pid) => renderPersonPill(pid, true)).join('')
                    : `<span class="text-xs text-ink-muted italic">Nadie ha marcado aún.</span>`
                }
              </div>
            </div>

            ${
              share.unpaidIds.length
                ? `
                  <div>
                    <span class="block text-[10px] font-bold uppercase tracking-wider text-ochre tabular-mono mb-1">
                      Faltan pagar (${share.unpaidIds.length})
                    </span>
                    <div class="flex flex-wrap gap-1.5">
                      ${share.unpaidIds.map((pid) => renderPersonPill(pid, false)).join('')}
                    </div>
                  </div>
                `
                : `<div class="pt-1"><span class="ink-stamp text-sage-dark bg-card">Cuota completa</span></div>`
            }
          </div>
        </div>
      </div>
    </article>
  `;
}

function bindYapeCardInteractions() {
  document.querySelectorAll('[data-copy-yape]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const digits = btn.getAttribute('data-copy-yape') || '';
      if (!digits) return;
      const ok = await copyTextToClipboard(digits);
      if (!ok) {
        showToast('No se pudo copiar el número. Cópialo manualmente.', 'warning');
        return;
      }
      if (btn._copyTimer) window.clearTimeout(btn._copyTimer);
      btn.innerHTML = `${UI_ICONS.check}<span>¡Copiado!</span>`;
      btn.classList.remove('bg-paper', 'text-ink', 'hover:bg-yape-tint');
      btn.classList.add('bg-sage', 'text-white', 'border-ink');
      btn._copyTimer = window.setTimeout(() => {
        if (!btn.isConnected) return;
        btn.innerHTML = `${UI_ICONS.copy}<span>Copiar número</span>`;
        btn.classList.remove('bg-sage', 'text-white');
        btn.classList.add('bg-paper', 'text-ink', 'hover:bg-yape-tint');
      }, 2000);
    });
  });

  document.querySelectorAll('[data-toggle-yape-self]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const purchaseId = btn.getAttribute('data-toggle-yape-self');
      if (purchaseId && uiState.activeProfileId) {
        toggleYapePaid(purchaseId, uiState.activeProfileId);
      }
    });
  });

  document.querySelectorAll('[data-delete-purchase]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-delete-purchase');
      if (id) confirmDeletePurchase(id);
    });
  });

  document.querySelectorAll('[data-yape-drop-purchase]').forEach((zone) => {
    zone.addEventListener('dragover', (e) => {
      const payload = getDropPayload(e);
      if (!payload || payload.kind !== 'profile') return;
      e.preventDefault();
      zone.classList.add('yape-zone-active');
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });

    zone.addEventListener('dragleave', (e) => {
      if (!zone.contains(e.relatedTarget)) {
        zone.classList.remove('yape-zone-active');
      }
    });

    zone.addEventListener('drop', async (e) => {
      e.preventDefault();
      const payload = getDropPayload(e);
      const purchaseId = zone.getAttribute('data-yape-drop-purchase');
      clearDropHighlights();
      if (!payload || payload.kind !== 'profile' || !purchaseId) return;
      if (payload.profileId !== uiState.activeProfileId) {
        showToast('Solo puedes marcar tu propio Yape con tu perfil activo.', 'warning');
        return;
      }
      await toggleYapePaid(purchaseId, uiState.activeProfileId, true);
    });
  });
}

async function toggleYapePaid(purchaseId, personId, forceMarkPaid = false) {
  if (!uiState.activeProfileId || personId !== uiState.activeProfileId) {
    showToast('Solo puedes marcar o desmarcar tu propio pago con tu perfil activo.', 'warning', 3200);
    return;
  }

  const purchase = uiState.data.purchases.find((p) => p.id === purchaseId);
  if (!purchase) return;

  const share = getPurchaseShareInfo(purchase);
  const paidSet = new Set(Array.isArray(purchase.paidIds) ? purchase.paidIds : []);
  const participantsSet = new Set(
    Array.isArray(purchase.participantIds) && purchase.participantIds.length
      ? purchase.participantIds
      : getProfilesSorted().map((p) => p.id)
  );
  participantsSet.add(personId);

  const alreadyPaid = paidSet.has(personId);
  if (forceMarkPaid && alreadyPaid) {
    showToast(`Ya figurabas como pagado en "${purchase.name}".`, 'info', 2600);
    return;
  }

  const nextPaid = forceMarkPaid ? true : !alreadyPaid;
  if (nextPaid) paidSet.add(personId);
  else paidSet.delete(personId);

  try {
    await upsertDoc('purchases', purchase.id, {
      ...purchase,
      participantIds: [...participantsSet],
      paidIds: [...paidSet],
    });
    await recordLog(
      'yape',
      nextPaid
        ? `marcó "Ya yapeé" en "${purchase.name}" (${formatSoles(share.perPerson)}).`
        : `desmarcó su Yape en "${purchase.name}".`
    );
    showToast(
      nextPaid
        ? `Yape confirmado (${formatSoles(share.perPerson)}) en "${purchase.name}".`
        : `Desmarcaste tu pago en "${purchase.name}".`,
      nextPaid ? 'success' : 'info',
      2800
    );
  } catch (err) {
    console.error(err);
    showToast('No se pudo actualizar tu estado de Yape.', 'error');
  }
}

async function confirmDeletePurchase(purchaseId) {
  const purchase = uiState.data.purchases.find((p) => p.id === purchaseId);
  if (!purchase) return;
  const confirmed = await requestConfirm({
    title: 'Eliminar cuota Yape',
    itemName: `${purchase.name} (${formatSoles(purchase.totalPrice)})`,
  });
  if (!confirmed) return;

  try {
    await deleteDocById('purchases', purchaseId);
    await recordLog('yape', `eliminó la cuota Yape de "${purchase.name}" (${formatSoles(purchase.totalPrice)}).`);
    showToast(`Cuota de "${purchase.name}" eliminada.`, 'info');
  } catch (err) {
    console.error(err);
    showToast('No se pudo eliminar la cuota.', 'error');
  }
}

// --- Picker reutilizable (Categoría + Autocompletado + Ícono) para Modal 1 y Modal 3 ---

function createPickerController(cfg) {
  const getCatInput = () => document.getElementById(cfg.catInputId);
  const getIconInput = () => document.getElementById(cfg.iconInputId);
  const getNameInput = () => document.getElementById(cfg.nameInputId);
  const getSugList = () => document.getElementById(cfg.sugListId);
  const getIconGrid = () => document.getElementById(cfg.iconGridId);
  const getHint = () => (cfg.hintId ? document.getElementById(cfg.hintId) : null);
  const getToggleBtn = () => document.getElementById(cfg.toggleAllBtnId);

  const setCategory = (categoryId, { autoPickIcon = false } = {}) => {
    const norm = normalizeCategoryId(categoryId);
    const input = getCatInput();
    if (input) input.value = norm;

    document.querySelectorAll(`[${cfg.catBtnAttr}]`).forEach((btn) => {
      const cid = btn.getAttribute(cfg.catBtnAttr);
      const active = cid === norm;
      const meta = getCategoryMeta(cid);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (active) {
        btn.style.backgroundColor = meta.bg;
        btn.style.color = meta.fg;
        btn.style.borderColor = '#1E1B16';
        btn.style.boxShadow = '1.5px 1.5px 0px #1E1B16';
      } else {
        btn.style.backgroundColor = '#FFFDF9';
        btn.style.color = '#5A5347';
        btn.style.borderColor = '#D6CEBE';
        btn.style.boxShadow = 'none';
      }
    });

    if (autoPickIcon) {
      const query = getNameInput()?.value || '';
      const best = suggestBestIcon({ query, category: norm });
      const iconInput = getIconInput();
      if (iconInput && best.icon) iconInput.value = best.icon;
    }

    renderIcons();
  };

  const renderIcons = () => {
    const grid = getIconGrid();
    if (!grid) return;
    const category = getCatInput()?.value || 'quimicos';
    const query = getNameInput()?.value || '';
    const selectedIcon = getIconInput()?.value || 'bleach';
    const state = uiState[cfg.stateKey];

    const icons = filterIconsSmart({ query, category, showAll: state.showAllIcons });
    const toggleBtn = getToggleBtn();
    if (toggleBtn) {
      toggleBtn.textContent = state.showAllIcons ? 'Filtrar sugeridos' : 'Ver todos los íconos';
    }
    const hint = getHint();
    if (hint) {
      const catMeta = getCategoryMeta(category);
      if (state.showAllIcons) hint.textContent = `Mostrando los ${icons.length} íconos disponibles.`;
      else if (query.trim().length >= 2) hint.textContent = `${icons.length} sugeridos para "${query.trim()}".`;
      else hint.textContent = `Mostrando ${icons.length} íconos de ${catMeta.label}.`;
    }

    grid.innerHTML = icons
      .map((icon) => {
        const catMeta = getCategoryMeta(icon.category);
        const isSelected = icon.id === selectedIcon;
        return `
          <button
            type="button"
            role="radio"
            aria-checked="${isSelected ? 'true' : 'false'}"
            data-pick-icon="${escapeHtml(icon.id)}"
            title="${escapeHtml(icon.label)}"
            class="min-h-[62px] p-1.5 rounded-[var(--radius-control)] border-[1.5px] flex flex-col items-center justify-center gap-1 transition-all ${
              isSelected
                ? 'border-ink shadow-[2px_2px_0px_#1E1B16] scale-[1.03]'
                : 'border-rule bg-card hover:border-ink'
            }"
            style="${isSelected ? `background-color: ${catMeta.bg}; color: ${catMeta.fg};` : ''}"
          >
            ${renderIconSvg(icon.id, 'w-9 h-9')}
            <span class="text-[10px] font-semibold leading-none truncate w-full text-center text-ink">${escapeHtml(icon.label.split(' ')[0])}</span>
          </button>
        `;
      })
      .join('');

    grid.querySelectorAll('[data-pick-icon]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const iconId = btn.getAttribute('data-pick-icon');
        const iconInput = getIconInput();
        if (iconInput && iconId) {
          iconInput.value = iconId;
          uiState[cfg.stateKey].manualIcon = true;
          renderIcons();
        }
      });
    });
  };

  const hideSuggestions = () => {
    const list = getSugList();
    if (list) list.hidden = true;
    getNameInput()?.setAttribute('aria-expanded', 'false');
    uiState[cfg.stateKey].sugIdx = -1;
  };

  const renderSuggestions = (query = '') => {
    const list = getSugList();
    const input = getNameInput();
    if (!list || !input) return;

    const suggestions = filterProductSuggestions(query);
    if (!suggestions.length) {
      hideSuggestions();
      return;
    }

    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    uiState[cfg.stateKey].sugIdx = -1;

    list.innerHTML = suggestions
      .map((s, idx) => {
        const catMeta = getCategoryMeta(s.category);
        return `
          <button
            type="button"
            role="option"
            aria-selected="false"
            data-sug-idx="${idx}"
            data-sug-name="${escapeHtml(s.name)}"
            data-sug-cat="${escapeHtml(s.category)}"
            data-sug-icon="${escapeHtml(s.icon)}"
            data-sug-kind="${escapeHtml(s.kind)}"
            class="w-full min-h-[48px] px-3 py-2 flex items-center justify-between gap-2.5 text-left hover:bg-ochre-tint/60 focus:bg-ochre-tint/60 transition-colors"
          >
            <span class="flex items-center gap-2.5 min-w-0">
              ${renderIconBadgeHtml(s.icon, s.category, 'w-9 h-9')}
              <span class="min-w-0">
                <span class="block text-sm font-bold text-ink truncate">${escapeHtml(s.name)}</span>
                <span class="block text-[11px] text-ink-muted truncate">${escapeHtml(catMeta.label)}</span>
              </span>
            </span>
            <span class="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-paper border border-rule text-ink-muted shrink-0">
              Elegir
            </span>
          </button>
        `;
      })
      .join('');

    list.querySelectorAll('[data-sug-idx]').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', () => {
        const name = btn.getAttribute('data-sug-name') || '';
        const cat = btn.getAttribute('data-sug-cat') || 'quimicos';
        const icon = btn.getAttribute('data-sug-icon') || 'bleach';
        const kind = btn.getAttribute('data-sug-kind') || 'consumible';
        const ni = getNameInput();
        const ii = getIconInput();
        if (ni) ni.value = name;
        if (ii) ii.value = icon;
        const kr = document.querySelector(`input[name="${cfg.kindRadioName}"][value="${kind}"]`);
        if (kr) kr.checked = true;
        uiState[cfg.stateKey].manualIcon = false;
        uiState[cfg.stateKey].showAllIcons = false;
        setCategory(cat, { autoPickIcon: false });
        hideSuggestions();
      });
    });
  };

  const bind = () => {
    document.querySelectorAll(`[${cfg.catBtnAttr}]`).forEach((btn) => {
      btn.addEventListener('click', () => {
        const catId = btn.getAttribute(cfg.catBtnAttr);
        if (catId) {
          uiState[cfg.stateKey].manualIcon = false;
          uiState[cfg.stateKey].showAllIcons = false;
          setCategory(catId, { autoPickIcon: true });
        }
      });
    });

    getToggleBtn()?.addEventListener('click', () => {
      uiState[cfg.stateKey].showAllIcons = !uiState[cfg.stateKey].showAllIcons;
      renderIcons();
    });

    const input = getNameInput();
    input?.addEventListener('focus', () => renderSuggestions(input.value));
    input?.addEventListener('input', () => {
      const q = input.value;
      renderSuggestions(q);
      const curCat = getCatInput()?.value || 'quimicos';
      if (!uiState[cfg.stateKey].manualIcon && q.trim().length >= 2) {
        const best = suggestBestIcon({ query: q, category: curCat });
        const iconInput = getIconInput();
        if (iconInput && best.icon) iconInput.value = best.icon;
        if (best.kind) {
          const kr = document.querySelector(`input[name="${cfg.kindRadioName}"][value="${best.kind}"]`);
          if (kr) kr.checked = true;
        }
        if (best.category && best.category !== curCat) {
          setCategory(best.category, { autoPickIcon: false });
          return;
        }
      }
      renderIcons();
    });
    input?.addEventListener('blur', () => window.setTimeout(hideSuggestions, 140));
    input?.addEventListener('keydown', (e) => {
      const list = getSugList();
      if (!list || list.hidden) return;
      const options = [...list.querySelectorAll('[data-sug-idx]')];
      if (!options.length) return;
      const st = uiState[cfg.stateKey];

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        st.sugIdx = (st.sugIdx + 1) % options.length;
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        st.sugIdx = st.sugIdx <= 0 ? options.length - 1 : st.sugIdx - 1;
      } else if (e.key === 'Enter' && st.sugIdx >= 0) {
        e.preventDefault();
        options[st.sugIdx].click();
        return;
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        hideSuggestions();
        return;
      } else return;

      options.forEach((opt, i) => {
        const isAct = i === st.sugIdx;
        opt.setAttribute('aria-selected', isAct ? 'true' : 'false');
        opt.classList.toggle('bg-ochre-tint', isAct);
      });
      options[st.sugIdx]?.scrollIntoView({ block: 'nearest' });
    });
  };

  return { setCategory, renderIcons, hideSuggestions, bind };
}

const productPicker = createPickerController({
  stateKey: 'productModal',
  catInputId: 'product-category-input',
  iconInputId: 'product-icon-input',
  nameInputId: 'product-name-input',
  sugListId: 'product-suggestions-list',
  iconGridId: 'product-icon-picker-grid',
  hintId: 'product-icon-filter-hint',
  toggleAllBtnId: 'product-toggle-all-icons-btn',
  catBtnAttr: 'data-select-category',
  kindRadioName: 'productKind',
});

const otherPicker = createPickerController({
  stateKey: 'otherModal',
  catInputId: 'other-category-input',
  iconInputId: 'other-icon-input',
  nameInputId: 'other-name-input',
  sugListId: 'other-suggestions-list',
  iconGridId: 'other-icon-picker-grid',
  hintId: null,
  toggleAllBtnId: 'other-toggle-all-icons-btn',
  catBtnAttr: 'data-other-select-category',
  kindRadioName: 'otherKind',
});

// --- Modal 1: Agregar / Editar artículo en Estado del baño ---

function openProductModal(productId = null) {
  const titleEl = document.getElementById('product-modal-title');
  const idInput = document.getElementById('product-id-input');
  const iconInput = document.getElementById('product-icon-input');
  const nameInput = document.getElementById('product-name-input');
  const notesInput = document.getElementById('product-notes-input');
  const delBtn = document.getElementById('product-delete-btn');

  document.getElementById('product-name-error')?.classList.add('hidden');
  productPicker.hideSuggestions();
  uiState.productModal.showAllIcons = false;
  uiState.productModal.manualIcon = false;

  const existing = productId ? uiState.data.products.find((p) => p.id === productId) : null;
  if (existing) {
    const meta = resolveProductMeta(existing);
    if (titleEl) titleEl.textContent = 'Editar artículo';
    if (idInput) idInput.value = existing.id;
    if (iconInput) iconInput.value = meta.icon;
    if (nameInput) nameInput.value = existing.name || '';
    uiState.productModal.manualIcon = true;
    productPicker.setCategory(meta.category, { autoPickIcon: false });
    const kr = document.querySelector(`input[name="productKind"][value="${existing.kind || 'consumible'}"]`);
    if (kr) kr.checked = true;
    if (notesInput) notesInput.value = existing.notes || '';
    if (delBtn) delBtn.hidden = false;
  } else {
    if (titleEl) titleEl.textContent = 'Agregar artículo';
    if (idInput) idInput.value = '';
    if (iconInput) iconInput.value = 'bleach';
    if (nameInput) nameInput.value = '';
    productPicker.setCategory('quimicos', { autoPickIcon: false });
    const kr = document.querySelector('input[name="productKind"][value="consumible"]');
    if (kr) kr.checked = true;
    if (notesInput) notesInput.value = '';
    if (delBtn) delBtn.hidden = true;
  }

  openDialog('product-modal');
  window.setTimeout(() => nameInput?.focus(), 30);
}

async function handleProductSubmit(e) {
  e.preventDefault();
  const id = document.getElementById('product-id-input')?.value || '';
  const kind = document.querySelector('input[name="productKind"]:checked')?.value || 'consumible';
  const name = document.getElementById('product-name-input')?.value.trim() || '';
  const category = document.getElementById('product-category-input')?.value || 'quimicos';
  const icon = document.getElementById('product-icon-input')?.value || 'bleach';
  const notes = document.getElementById('product-notes-input')?.value.trim() || '';
  const nameErr = document.getElementById('product-name-error');

  if (!name) {
    if (nameErr) {
      nameErr.textContent = 'Escribe o selecciona el nombre del artículo.';
      nameErr.classList.remove('hidden');
    }
    return;
  }
  nameErr?.classList.add('hidden');

  const existing = id ? uiState.data.products.find((p) => p.id === id) : null;
  const targetId = id || generateId('prod');
  const submitBtn = document.getElementById('product-submit-btn');
  if (submitBtn) submitBtn.disabled = true;

  try {
    // Todo artículo nuevo inicia automáticamente en 100% o "Nuevo"
    await upsertDoc('products', targetId, {
      name,
      category,
      icon,
      kind,
      percent: existing ? Math.max(0, Math.min(100, Number(existing.percent) || 0)) : 100,
      wearState: existing ? normalizeWearState(existing.wearState) : 'nuevo',
      notes,
      updatedAt: Date.now(),
      createdAt: existing?.createdAt || Date.now(),
    });
    await recordLog(
      'productos',
      existing
        ? `editó el artículo "${name}".`
        : `agregó "${name}" a Estado del baño (${kind === 'consumible' ? '100%' : 'Nuevo'}).`
    );
    closeDialog('product-modal');
    showToast(existing ? 'Artículo actualizado.' : `"${name}" agregado a Estado del baño.`, 'success');
  } catch (err) {
    console.error(err);
    showToast('No se pudo guardar el artículo.', 'error');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function confirmDeleteProduct(productId) {
  const prod = uiState.data.products.find((p) => p.id === productId);
  if (!prod) return;

  const confirmed = await requestConfirm({
    title: 'Eliminar artículo',
    itemName: prod.name,
  });
  if (!confirmed) return;

  try {
    await deleteDocById('products', productId);
    await recordLog('productos', `eliminó "${prod.name}" de Estado del baño.`);
    closeDialog('product-modal');
    showToast(`"${prod.name}" eliminado.`, 'info');
  } catch (err) {
    console.error(err);
    showToast('No se pudo eliminar el artículo.', 'error');
  }
}

// --- Modal 2: Acción rápida "Ya lo compré (dividir cuota)" ---

function syncBuyRestockPreview() {
  const price = Number(document.getElementById('buy-restock-price')?.value) || 0;
  const count = Math.max(1, Number(document.getElementById('buy-restock-split')?.value) || 1);
  const el = document.getElementById('buy-restock-share-preview');
  if (el) el.textContent = formatSoles(price / count);
}

function openBuyRestockModal(productId) {
  const prod = uiState.data.products.find((p) => p.id === productId);
  const active = getActiveProfile();
  if (!prod || !active) return;

  const meta = resolveProductMeta(prod);
  const isLevel = prod.kind === 'consumible';
  const curLabel = isLevel ? `${Math.max(0, Number(prod.percent) || 0)}%` : getWearMeta(prod.wearState).label;
  const nextLabel = isLevel ? '100%' : 'Nuevo';

  document.getElementById('buy-restock-product-id').value = prod.id;
  document.getElementById('buy-restock-preview').innerHTML = `
    ${renderIconBadgeHtml(meta.icon, meta.category, 'w-12 h-12')}
    <div class="min-w-0">
      <p class="font-display font-bold text-lg text-ink leading-tight truncate">${escapeHtml(prod.name)}</p>
      <p class="text-xs text-ink-muted mt-0.5 tabular-mono">
        ${escapeHtml(curLabel)} → se reiniciará a <strong class="text-sage-dark">${nextLabel}</strong>
      </p>
    </div>
  `;

  const buyerAv = document.getElementById('buy-restock-buyer-avatar');
  const buyerName = document.getElementById('buy-restock-buyer-name');
  if (buyerAv) {
    buyerAv.style.backgroundColor = active.color || '#A83E28';
    buyerAv.innerHTML =
      active.icon && active.icon !== 'initial'
        ? renderAvatarInner(active)
        : escapeHtml(getInitialsSafe(active.name));
  }
  if (buyerName) buyerName.textContent = active.name;

  const priceInput = document.getElementById('buy-restock-price');
  const splitInput = document.getElementById('buy-restock-split');
  const yapeNumberInput = document.getElementById('buy-restock-yape-number');
  const yapeNameInput = document.getElementById('buy-restock-yape-name');
  const buyerPaid = document.getElementById('buy-restock-buyer-paid');
  document.getElementById('buy-restock-price-error')?.classList.add('hidden');
  document.getElementById('buy-restock-yape-number-error')?.classList.add('hidden');
  document.getElementById('buy-restock-yape-name-error')?.classList.add('hidden');
  if (priceInput) priceInput.value = '';
  if (splitInput) splitInput.value = String(Math.max(1, getProfilesSorted().length || 5));
  if (yapeNumberInput) yapeNumberInput.value = '';
  if (yapeNameInput) yapeNameInput.value = '';
  if (buyerPaid) buyerPaid.checked = true;

  syncBuyRestockPreview();
  openDialog('buy-restock-modal');
  window.setTimeout(() => priceInput?.focus(), 30);
}

async function handleBuyRestockSubmit(e) {
  e.preventDefault();
  const productId = document.getElementById('buy-restock-product-id')?.value || '';
  const prod = uiState.data.products.find((p) => p.id === productId);
  const active = getActiveProfile();
  if (!prod || !active) return;

  const price = Number(document.getElementById('buy-restock-price')?.value) || 0;
  const splitCount = Math.max(1, Math.floor(Number(document.getElementById('buy-restock-split')?.value) || 1));
  const yapeDigits = normalizeYapeDigits(document.getElementById('buy-restock-yape-number')?.value);
  const yapeName = document.getElementById('buy-restock-yape-name')?.value.trim() || '';
  const buyerPaid = Boolean(document.getElementById('buy-restock-buyer-paid')?.checked);
  const priceErr = document.getElementById('buy-restock-price-error');
  const yapeNumberErr = document.getElementById('buy-restock-yape-number-error');
  const yapeNameErr = document.getElementById('buy-restock-yape-name-error');

  let ok = true;
  if (price <= 0) {
    if (priceErr) {
      priceErr.textContent = 'Ingresa el precio total en Soles mayor a S/ 0.00.';
      priceErr.classList.remove('hidden');
    }
    ok = false;
  } else priceErr?.classList.add('hidden');

  if (yapeDigits.length !== 9) {
    if (yapeNumberErr) {
      yapeNumberErr.textContent = 'Ingresa un número de Yape de 9 dígitos (ej. 987 654 321).';
      yapeNumberErr.classList.remove('hidden');
    }
    ok = false;
  } else yapeNumberErr?.classList.add('hidden');

  if (!yapeName) {
    if (yapeNameErr) {
      yapeNameErr.textContent = 'Escribe el nombre tal como aparece en Yape.';
      yapeNameErr.classList.remove('hidden');
    }
    ok = false;
  } else yapeNameErr?.classList.add('hidden');

  if (!ok) return;

  const btn = document.getElementById('buy-restock-submit');
  if (btn) btn.disabled = true;

  const meta = resolveProductMeta(prod);
  const participants = getProfilesSorted().map((p) => p.id);
  if (!participants.includes(active.id)) participants.push(active.id);
  const paidIds = buyerPaid ? [active.id] : [];

  try {
    // 1. Crea la cuota Yape activa
    await upsertDoc('purchases', generateId('buy'), {
      productId: prod.id,
      name: prod.name,
      category: meta.category,
      icon: meta.icon,
      totalPrice: Math.round(price * 100) / 100,
      buyerId: active.id,
      splitCount,
      participantIds: participants,
      paidIds,
      yapeNumber: formatYapeNumber(yapeDigits),
      yapeName,
      notes: 'Reposición del baño.',
      createdAt: Date.now(),
    });

    // 2. Reinicia automáticamente el artículo en Estado del baño a 100% / Nuevo
    await upsertDoc('products', prod.id, {
      ...prod,
      percent: 100,
      wearState: 'nuevo',
      updatedAt: Date.now(),
    });

    await recordLog(
      'yape',
      `compró "${prod.name}" (${formatSoles(price)} entre ${splitCount} = ${formatSoles(price / splitCount)} c/u) y lo reinició a ${prod.kind === 'consumible' ? '100%' : 'Nuevo'}.`
    );

    closeDialog('buy-restock-modal');
    setProductSubtab('yape');
    showToast(`Cuota creada y "${prod.name}" volvió a ${prod.kind === 'consumible' ? '100%' : 'Nuevo'}.`, 'success', 4000);
  } catch (err) {
    console.error(err);
    showToast('No se pudo registrar la compra.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// --- Modal 3: Registrar otra compra ---

function syncOtherPurchasePreview() {
  const price = Number(document.getElementById('other-price-input')?.value) || 0;
  const count = Math.max(1, Number(document.getElementById('other-split-input')?.value) || 1);
  const el = document.getElementById('other-share-preview');
  if (el) el.textContent = formatSoles(price / count);
}

function openOtherPurchaseModal() {
  const active = getActiveProfile();
  if (!active) {
    showToast('Elige tu perfil primero.', 'warning');
    return;
  }

  const buyerAv = document.getElementById('other-buyer-avatar');
  const buyerName = document.getElementById('other-buyer-name');
  if (buyerAv) {
    buyerAv.style.backgroundColor = active.color || '#A83E28';
    buyerAv.innerHTML =
      active.icon && active.icon !== 'initial'
        ? renderAvatarInner(active)
        : escapeHtml(getInitialsSafe(active.name));
  }
  if (buyerName) buyerName.textContent = active.name;

  document.getElementById('other-name-error')?.classList.add('hidden');
  document.getElementById('other-price-error')?.classList.add('hidden');
  document.getElementById('other-yape-number-error')?.classList.add('hidden');
  document.getElementById('other-yape-name-error')?.classList.add('hidden');
  otherPicker.hideSuggestions();
  uiState.otherModal.showAllIcons = false;
  uiState.otherModal.manualIcon = false;

  document.getElementById('other-name-input').value = '';
  document.getElementById('other-icon-input').value = 'bleach';
  document.getElementById('other-price-input').value = '';
  document.getElementById('other-split-input').value = String(Math.max(1, getProfilesSorted().length || 5));
  document.getElementById('other-yape-number').value = '';
  document.getElementById('other-yape-name').value = '';
  document.getElementById('other-buyer-paid').checked = true;
  document.getElementById('other-add-to-inventory').checked = true;
  document.getElementById('other-notes-input').value = '';
  const kr = document.querySelector('input[name="otherKind"][value="consumible"]');
  if (kr) kr.checked = true;

  otherPicker.setCategory('quimicos', { autoPickIcon: false });
  syncOtherPurchasePreview();
  openDialog('other-purchase-modal');
  window.setTimeout(() => document.getElementById('other-name-input')?.focus(), 30);
}

async function handleOtherPurchaseSubmit(e) {
  e.preventDefault();
  const active = getActiveProfile();
  if (!active) return;

  const name = document.getElementById('other-name-input')?.value.trim() || '';
  const category = document.getElementById('other-category-input')?.value || 'quimicos';
  const icon = document.getElementById('other-icon-input')?.value || 'bleach';
  const price = Number(document.getElementById('other-price-input')?.value) || 0;
  const splitCount = Math.max(1, Math.floor(Number(document.getElementById('other-split-input')?.value) || 1));
  const yapeDigits = normalizeYapeDigits(document.getElementById('other-yape-number')?.value);
  const yapeName = document.getElementById('other-yape-name')?.value.trim() || '';
  const buyerPaid = Boolean(document.getElementById('other-buyer-paid')?.checked);
  const addToInventory = Boolean(document.getElementById('other-add-to-inventory')?.checked);
  const kind = document.querySelector('input[name="otherKind"]:checked')?.value || 'consumible';
  const notes = document.getElementById('other-notes-input')?.value.trim() || '';

  const nameErr = document.getElementById('other-name-error');
  const priceErr = document.getElementById('other-price-error');
  const yapeNumberErr = document.getElementById('other-yape-number-error');
  const yapeNameErr = document.getElementById('other-yape-name-error');

  let ok = true;
  if (!name) {
    if (nameErr) {
      nameErr.textContent = 'Indica qué artículo compraste.';
      nameErr.classList.remove('hidden');
    }
    ok = false;
  } else nameErr?.classList.add('hidden');

  if (price <= 0) {
    if (priceErr) {
      priceErr.textContent = 'Ingresa un precio total mayor a S/ 0.00.';
      priceErr.classList.remove('hidden');
    }
    ok = false;
  } else priceErr?.classList.add('hidden');

  if (yapeDigits.length !== 9) {
    if (yapeNumberErr) {
      yapeNumberErr.textContent = 'Ingresa un número de Yape de 9 dígitos (ej. 987 654 321).';
      yapeNumberErr.classList.remove('hidden');
    }
    ok = false;
  } else yapeNumberErr?.classList.add('hidden');

  if (!yapeName) {
    if (yapeNameErr) {
      yapeNameErr.textContent = 'Escribe el nombre tal como aparece en Yape.';
      yapeNameErr.classList.remove('hidden');
    }
    ok = false;
  } else yapeNameErr?.classList.add('hidden');

  if (!ok) return;

  const btn = document.getElementById('other-purchase-submit');
  if (btn) btn.disabled = true;

  const participants = getProfilesSorted().map((p) => p.id);
  if (!participants.includes(active.id)) participants.push(active.id);
  const paidIds = buyerPaid ? [active.id] : [];

  try {
    let linkedProductId = '';
    if (addToInventory) {
      linkedProductId = generateId('prod');
      await upsertDoc('products', linkedProductId, {
        name,
        category,
        icon,
        kind,
        percent: 100,
        wearState: 'nuevo',
        notes,
        updatedAt: Date.now(),
        createdAt: Date.now(),
      });
    }

    await upsertDoc('purchases', generateId('buy'), {
      productId: linkedProductId,
      name,
      category,
      icon,
      totalPrice: Math.round(price * 100) / 100,
      buyerId: active.id,
      splitCount,
      participantIds: participants,
      paidIds,
      yapeNumber: formatYapeNumber(yapeDigits),
      yapeName,
      notes,
      createdAt: Date.now(),
    });

    await recordLog(
      'yape',
      `registró la compra de "${name}" (${formatSoles(price)} entre ${splitCount} = ${formatSoles(price / splitCount)} c/u).`
    );

    closeDialog('other-purchase-modal');
    setProductSubtab('yape');
    showToast(`Compra de "${name}" guardada con su cuota Yape.`, 'success');
  } catch (err) {
    console.error(err);
    showToast('No se pudo guardar la compra.', 'error');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// --- Módulo C: Historial en Vivo (Solo lectura, inmutable) ---

function renderActivityLog() {
  const actorSelect = document.getElementById('log-actor-filter');
  if (actorSelect) {
    const prev = uiState.logActor;
    const profiles = getProfilesSorted();
    actorSelect.innerHTML =
      `<option value="todos">Todos los integrantes</option>` +
      profiles.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('');
    actorSelect.value = profiles.some((p) => p.id === prev) ? prev : 'todos';
    uiState.logActor = actorSelect.value;
  }

  document.querySelectorAll('[data-log-filter]').forEach((btn) => {
    const active = btn.getAttribute('data-log-filter') === uiState.logCategory;
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.className = `log-filter-btn tactile-btn min-h-[42px] px-3.5 py-1.5 text-xs font-bold ${
      active ? 'bg-ink text-card' : 'bg-paper text-ink'
    }`;
  });

  if (!uiState.loaded) return;

  const listEl = document.getElementById('activity-log-list');
  if (!listEl) return;

  const q = uiState.logSearch.trim().toLowerCase();
  const sorted = [...uiState.data.logs].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const filtered = sorted.filter((entry) => {
    if (uiState.logCategory !== 'todos' && entry.category !== uiState.logCategory) return false;
    if (uiState.logActor !== 'todos' && entry.actorId !== uiState.logActor) return false;
    if (q) {
      const hay = `${entry.actorName || ''} ${entry.message || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const catStyle = {
    limpieza: 'bg-sage-tint text-sage-dark border-sage/50',
    productos: 'bg-ochre-tint text-ink border-ochre-border',
    yape: 'bg-yape-tint text-yape-dark border-yape/50',
    perfiles: 'bg-terra-tint text-terra-dark border-terra/40',
  };

  if (!filtered.length) {
    const hasFilters = uiState.logCategory !== 'todos' || uiState.logActor !== 'todos' || Boolean(q);
    listEl.innerHTML = `
      <div class="p-8 sm:p-10 text-center">
        <p class="font-display text-xl font-bold text-ink">
          ${hasFilters ? 'No hay eventos con esos filtros' : 'El historial está vacío'}
        </p>
        <p class="mt-1.5 text-sm text-ink-muted">
          ${
            hasFilters
              ? 'Cambia la categoría, el integrante o limpia la búsqueda para ver todo el registro.'
              : 'Aquí aparecerán automáticamente las asignaciones, limpiezas, reposiciones y pagos Yape.'
          }
        </p>
        ${
          hasFilters
            ? `<button type="button" id="reset-log-filters-btn" class="tactile-btn mt-4 min-h-[42px] px-4 py-1.5 bg-paper text-ink text-xs font-bold">Limpiar filtros</button>`
            : ''
        }
      </div>
    `;
    document.getElementById('reset-log-filters-btn')?.addEventListener('click', () => {
      uiState.logCategory = 'todos';
      uiState.logActor = 'todos';
      uiState.logSearch = '';
      const si = document.getElementById('log-search-input');
      if (si) si.value = '';
      renderActivityLog();
    });
    return;
  }

  listEl.innerHTML = filtered
    .map((entry) => {
      const actor = getProfileById(entry.actorId) || {
        name: entry.actorName || 'Sistema',
        color: '#5A5347',
        icon: 'initial',
      };
      const catMeta = LOG_CATEGORIES.find((c) => c.id === entry.category);
      const badgeCls = catStyle[entry.category] || 'bg-paper-sunk text-ink border-rule';

      return `
        <article class="p-3.5 sm:p-4 flex items-start gap-3">
          ${buildAvatarHtml(actor, 'w-9 h-9 text-xs mt-0.5')}
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-1.5 sm:gap-2">
              <span class="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded border tabular-mono ${badgeCls}">
                ${escapeHtml(catMeta?.label || entry.category)}
              </span>
              <span class="text-[11px] sm:text-xs text-ink-muted tabular-mono" title="${escapeHtml(formatClock(entry.createdAt))}">
                ${escapeHtml(formatRelativeTime(entry.createdAt))} · ${escapeHtml(formatClock(entry.createdAt))}
              </span>
            </div>
            <p class="mt-1 text-sm text-ink leading-snug break-words">
              <strong class="font-bold">${escapeHtml(entry.actorName || actor.name)}</strong>
              ${escapeHtml(entry.message)}
            </p>
          </div>
        </article>
      `;
    })
    .join('');
}

// --- Render global ---

function renderAll() {
  if (uiState.loaded && uiState.activeProfileId && !getProfileById(uiState.activeProfileId)) {
    uiState.activeProfileId = null;
    try {
      sessionStorage.removeItem(SESSION_PROFILE_KEY);
    } catch {
      // Ignorar
    }
    showToast('Tu perfil fue eliminado; vuelve a elegir quién eres.', 'warning');
  }

  renderSyncStatus();
  renderShellVisibility();
  renderProfilesSelector();
  renderNavBadges();
  setActiveTab(uiState.activeTab);
  renderScheduleBoard();
  renderProductsModule();
  renderActivityLog();
}

function startSubscription() {
  if (unsubscribeSync) unsubscribeSync();
  uiState.syncStatus = getSyncMode() === 'firestore' ? 'connecting' : 'local';
  uiState.syncError = '';
  renderSyncStatus();

  unsubscribeSync = subscribeAll({
    onData: (data) => {
      uiState.loaded = true;
      uiState.data = {
        profiles: data.profiles || [],
        timeSlots: data.timeSlots || [],
        tasks: data.tasks || [],
        products: data.products || [],
        purchases: data.purchases || [],
        logs: data.logs || [],
      };
      renderAll();
    },
    onStatus: (status) => {
      uiState.syncStatus = status;
      renderSyncStatus();
    },
    onError: (msg) => {
      uiState.syncError = msg;
      uiState.loaded = true;
      renderSyncStatus();
      renderProfilesSelector();
    },
  });
}

// --- Enlace inicial de eventos estáticos ---

function bindStaticEvents() {
  try {
    uiState.activeProfileId = sessionStorage.getItem(SESSION_PROFILE_KEY);
    const savedTab = sessionStorage.getItem(ACTIVE_TAB_KEY);
    if (savedTab === 'bitacora') uiState.activeTab = 'historial';
    else if (savedTab && ['cronograma', 'productos', 'historial'].includes(savedTab)) {
      uiState.activeTab = savedTab;
    }
    const savedSubtab = sessionStorage.getItem(ACTIVE_PROD_SUBTAB_KEY);
    if (savedSubtab === 'estado' || savedSubtab === 'yape') {
      uiState.productSubtab = savedSubtab;
    }
  } catch {
    // Ignorar
  }

  document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-close-dialog');
      if (id) closeDialog(id);
    });
  });

  document.querySelectorAll('dialog').forEach((dialog) => {
    dialog.addEventListener('cancel', (e) => {
      if (dialog.id === 'confirm-modal') {
        e.preventDefault();
        resolveConfirm(false);
      }
    });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) {
        if (dialog.id === 'confirm-modal') resolveConfirm(false);
        else closeDialog(dialog.id);
      }
    });
  });

  document.getElementById('confirm-cancel-btn')?.addEventListener('click', () => resolveConfirm(false));
  document.getElementById('confirm-accept-btn')?.addEventListener('click', () => resolveConfirm(true));

  document.getElementById('app-status-retry-btn')?.addEventListener('click', startSubscription);
  document.getElementById('selector-retry-btn')?.addEventListener('click', startSubscription);

  document.getElementById('toggle-manage-profiles-btn')?.addEventListener('click', () => {
    uiState.manageProfiles = !uiState.manageProfiles;
    renderProfilesSelector();
  });

  document.getElementById('switch-profile-btn')?.addEventListener('click', () => {
    uiState.activeProfileId = null;
    try {
      sessionStorage.removeItem(SESSION_PROFILE_KEY);
    } catch {
      // Ignorar
    }
    renderAll();
  });

  document.getElementById('profile-form')?.addEventListener('submit', handleProfileSubmit);
  document.getElementById('profile-name-input')?.addEventListener('input', updateProfilePreview);
  document.getElementById('profile-room-input')?.addEventListener('input', updateProfilePreview);
  document.querySelectorAll('input[name="profileColor"], input[name="profileIcon"]').forEach((el) => {
    el.addEventListener('change', updateProfilePreview);
  });
  document.getElementById('profile-delete-btn')?.addEventListener('click', () => {
    const id = document.getElementById('profile-id-input')?.value;
    if (id) confirmDeleteProfile(id);
  });

  const tabButtons = [...document.querySelectorAll('[data-tab]')];
  tabButtons.forEach((btn, idx) => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-tab');
      if (tab) setActiveTab(tab);
    });
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        const next = tabButtons[(idx + 1) % tabButtons.length];
        next.focus();
        next.click();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        const prev = tabButtons[(idx - 1 + tabButtons.length) % tabButtons.length];
        prev.focus();
        prev.click();
      }
    });
  });

  // Cronograma
  document.getElementById('open-task-modal-btn')?.addEventListener('click', () => openTaskModal());
  document.getElementById('open-slot-modal-btn')?.addEventListener('click', () => openSlotModal(null));
  document.getElementById('task-form')?.addEventListener('submit', handleTaskSubmit);
  document.getElementById('task-day-select')?.addEventListener('change', updateTaskRuleWarning);
  document.querySelectorAll('input[name="taskType"]').forEach((el) => {
    el.addEventListener('change', updateTaskRuleWarning);
  });
  document.getElementById('task-start-time-select')?.addEventListener('change', () => syncEndTimeOptions());
  document.querySelectorAll('[data-duration-minutes]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mins = Number(btn.getAttribute('data-duration-minutes')) || 30;
      syncEndTimeOptions({ preferredDurationMin: mins });
    });
  });
  document.getElementById('task-delete-btn')?.addEventListener('click', () => {
    const id = document.getElementById('task-id-input')?.value;
    if (id) confirmDeleteTask(id);
  });
  document.getElementById('slot-form')?.addEventListener('submit', handleSlotSubmit);
  document.getElementById('slot-delete-btn')?.addEventListener('click', () => {
    const id = document.getElementById('slot-id-input')?.value;
    if (id) confirmDeleteSlot(id);
  });
  document.querySelectorAll('[data-drag-task-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-drag-task-mode');
      if (mode) {
        uiState.dragTaskMode = mode;
        renderScheduleBoard();
      }
    });
  });

  // Sub-pestañas y saltos rápidos en Productos y Yape
  document.querySelectorAll('[data-prod-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const s = btn.getAttribute('data-prod-subtab');
      if (s) setProductSubtab(s);
    });
  });
  document.querySelectorAll('[data-jump-prod-subtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const s = btn.getAttribute('data-jump-prod-subtab');
      if (s) setProductSubtab(s);
    });
  });

  document.querySelectorAll('[data-inv-cat-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.getAttribute('data-inv-cat-filter');
      if (cat) {
        uiState.invCategoryFilter = cat;
        renderProductsModule();
      }
    });
  });

  document.querySelectorAll('[data-yape-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const f = btn.getAttribute('data-yape-filter');
      if (f) {
        uiState.yapeFilter = f;
        renderProductsModule();
      }
    });
  });

  // Modales de Productos y Yape
  document.getElementById('open-product-modal-btn')?.addEventListener('click', () => openProductModal(null));
  document.getElementById('product-form')?.addEventListener('submit', handleProductSubmit);
  document.getElementById('product-delete-btn')?.addEventListener('click', () => {
    const id = document.getElementById('product-id-input')?.value;
    if (id) confirmDeleteProduct(id);
  });

  const bindYapePhoneFormatting = (inputId, errorId) => {
    const input = document.getElementById(inputId);
    input?.addEventListener('input', () => {
      const digits = normalizeYapeDigits(input.value);
      const formatted = formatYapeNumber(digits);
      if (input.value !== formatted) input.value = formatted;
      if (digits.length === 9) {
        document.getElementById(errorId)?.classList.add('hidden');
      }
    });
  };
  bindYapePhoneFormatting('buy-restock-yape-number', 'buy-restock-yape-number-error');
  bindYapePhoneFormatting('other-yape-number', 'other-yape-number-error');
  document.getElementById('buy-restock-yape-name')?.addEventListener('input', (e) => {
    if (e.target.value.trim()) {
      document.getElementById('buy-restock-yape-name-error')?.classList.add('hidden');
    }
  });
  document.getElementById('other-yape-name')?.addEventListener('input', (e) => {
    if (e.target.value.trim()) {
      document.getElementById('other-yape-name-error')?.classList.add('hidden');
    }
  });

  document.getElementById('buy-restock-form')?.addEventListener('submit', handleBuyRestockSubmit);
  document.getElementById('buy-restock-price')?.addEventListener('input', syncBuyRestockPreview);
  document.getElementById('buy-restock-split')?.addEventListener('input', syncBuyRestockPreview);

  document.getElementById('open-other-purchase-btn')?.addEventListener('click', openOtherPurchaseModal);
  document.getElementById('other-purchase-form')?.addEventListener('submit', handleOtherPurchaseSubmit);
  document.getElementById('other-price-input')?.addEventListener('input', syncOtherPurchasePreview);
  document.getElementById('other-split-input')?.addEventListener('input', syncOtherPurchasePreview);

  productPicker.bind();
  otherPicker.bind();

  // Historial (solo lectura)
  document.querySelectorAll('[data-log-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cat = btn.getAttribute('data-log-filter');
      if (cat) {
        uiState.logCategory = cat;
        renderActivityLog();
      }
    });
  });
  document.getElementById('log-actor-filter')?.addEventListener('change', (e) => {
    uiState.logActor = e.target.value || 'todos';
    renderActivityLog();
  });
  document.getElementById('log-search-input')?.addEventListener('input', (e) => {
    uiState.logSearch = e.target.value || '';
    renderActivityLog();
  });

  window.addEventListener('online', () => {
    renderSyncStatus();
    showToast('Conexión restablecida.', 'success', 2400);
  });
  window.addEventListener('offline', () => {
    renderSyncStatus();
    showToast('Sin conexión a internet.', 'warning', 3200);
  });

  renderAll();
  startSubscription();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindStaticEvents, { once: true });
  } else {
    bindStaticEvents();
  }
}
