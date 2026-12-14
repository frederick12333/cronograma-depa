// Constantes, reglas de negocio, utilidades de horarios cada 30 min
// y datos iniciales editables del departamento.

export const DAYS = [
  { id: 'lunes', label: 'Lunes', short: 'Lun', trashAllowed: true },
  { id: 'martes', label: 'Martes', short: 'Mar', trashAllowed: false },
  { id: 'miercoles', label: 'Miércoles', short: 'Mié', trashAllowed: false },
  { id: 'jueves', label: 'Jueves', short: 'Jue', trashAllowed: false },
  { id: 'viernes', label: 'Viernes', short: 'Vie', trashAllowed: true },
  { id: 'sabado', label: 'Sábado', short: 'Sáb', trashAllowed: false },
  { id: 'domingo', label: 'Domingo', short: 'Dom', trashAllowed: false },
];

export const TRASH_ALLOWED_DAYS = DAYS.filter((d) => d.trashAllowed).map((d) => d.id);

export const TASK_TYPES = {
  bano: {
    id: 'bano',
    label: 'Limpiar el baño',
    shortLabel: 'Baño',
    ruleNote: 'Cualquier día y horario',
    accentBg: 'bg-terra-tint',
    accentText: 'text-terra-dark',
    accentBorder: 'border-terra',
  },
  basura: {
    id: 'basura',
    label: 'Sacar la basura',
    shortLabel: 'Basura',
    ruleNote: 'Solo Lunes y Viernes',
    accentBg: 'bg-sage-tint',
    accentText: 'text-sage-dark',
    accentBorder: 'border-sage',
  },
};

export const WEAR_STATES = [
  { id: 'nuevo', label: 'Nuevo', badgeBg: '#E2EEE8', badgeText: '#1E4435', dot: '#2A5C48', order: 0 },
  { id: 'bien', label: 'Bien', badgeBg: '#E6ECF2', badgeText: '#1E3A54', dot: '#2B4C6F', order: 1 },
  { id: 'gastado', label: 'Gastado', badgeBg: '#F5E7C4', badgeText: '#5A3800', dot: '#9A6300', order: 2 },
  { id: 'muy_gastado', label: 'Muy gastado', badgeBg: '#F7E7E2', badgeText: '#7D2816', dot: '#A83E28', order: 3 },
];

export function normalizeWearState(wearId) {
  if (wearId === 'nuevo') return 'nuevo';
  if (wearId === 'bueno' || wearId === 'bien') return 'bien';
  if (wearId === 'gastado') return 'gastado';
  if (wearId === 'cambiar' || wearId === 'muy_gastado') return 'muy_gastado';
  return 'nuevo';
}

export function needsRestock(product) {
  if (!product) return false;
  if (product.kind === 'consumible') {
    return (Number(product.percent) ?? 100) <= 20;
  }
  return normalizeWearState(product.wearState) === 'muy_gastado';
}

// Paleta de avatares con alto contraste para texto blanco (>= 4.5:1)
export const AVATAR_COLORS = [
  { id: 'terra', label: 'Terracota', hex: '#A83E28' },
  { id: 'sage', label: 'Salvia', hex: '#2A5C48' },
  { id: 'plum', label: 'Ciruela', hex: '#6B2D5C' },
  { id: 'navy', label: 'Pizarra', hex: '#2B4C6F' },
  { id: 'ochre', label: 'Ocre oscuro', hex: '#7C4D06' },
  { id: 'espresso', label: 'Café', hex: '#4A382E' },
  { id: 'teal', label: 'Petróleo', hex: '#1F5660' },
  { id: 'berry', label: 'Guinda', hex: '#8A2B43' },
];

export const AVATAR_ICONS = [
  { id: 'initial', label: 'Inicial' },
  { id: 'key', label: 'Llave' },
  { id: 'mug', label: 'Taza' },
  { id: 'leaf', label: 'Hoja' },
  { id: 'sun', label: 'Sol' },
  { id: 'cat', label: 'Gato' },
];

export const LOG_CATEGORIES = [
  { id: 'todos', label: 'Todo' },
  { id: 'limpieza', label: 'Limpieza' },
  { id: 'productos', label: 'Productos' },
  { id: 'yape', label: 'Yape' },
  { id: 'perfiles', label: 'Perfiles' },
];

// Intervalos exactos cada 30 minutos (05:00 a 23:30) para seleccionar sin escribir
export const TIME_OPTIONS = (() => {
  const list = [];
  for (let mins = 5 * 60; mins <= 23 * 60 + 30; mins += 30) {
    const h = String(Math.floor(mins / 60)).padStart(2, '0');
    const m = String(mins % 60).padStart(2, '0');
    list.push(`${h}:${m}`);
  }
  return list;
})();

export const DURATION_PRESETS = [
  { minutes: 30, label: '30 min' },
  { minutes: 60, label: '1 h' },
  { minutes: 90, label: '1 h 30' },
  { minutes: 120, label: '2 h' },
];

export function parseTimeToMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 24 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function formatMinutesToTime(totalMinutes) {
  const clamped = Math.max(0, Math.min(23 * 60 + 30, Math.round(totalMinutes / 30) * 30));
  const h = String(Math.floor(clamped / 60)).padStart(2, '0');
  const m = String(clamped % 60).padStart(2, '0');
  return `${h}:${m}`;
}

export function parseSlotRange(rangeStr) {
  if (!rangeStr || typeof rangeStr !== 'string') return null;
  const matches = rangeStr.match(/\d{1,2}:\d{2}/g);
  if (!matches || matches.length < 2) return null;
  const start = parseTimeToMinutes(matches[0]);
  const end = parseTimeToMinutes(matches[1]);
  if (start === null || end === null) return null;
  return { start, end };
}

// Ubica automáticamente la fila del bloque correspondiente a la hora de inicio elegida
export function findSlotForStartTime(startTimeStr, slots = []) {
  if (!Array.isArray(slots) || !slots.length) return null;
  const startMin = parseTimeToMinutes(startTimeStr);
  if (startMin === null) return slots[0];

  const parsed = slots.map((slot) => ({
    slot,
    bounds: parseSlotRange(slot.range),
  }));

  // 1. Coincidencia exacta dentro del rango [inicio, fin)
  const exact = parsed.find(
    (item) => item.bounds && startMin >= item.bounds.start && startMin < item.bounds.end
  );
  if (exact) return exact.slot;

  // 2. Si cae en un espacio intermedio entre bloques, asigna al bloque anterior si el hueco es corto
  // o al bloque con inicio más cercano
  let best = parsed[0].slot;
  let bestDist = Infinity;
  for (const item of parsed) {
    if (!item.bounds) continue;
    const dist = Math.min(
      Math.abs(startMin - item.bounds.start),
      Math.abs(startMin - item.bounds.end)
    );
    // Desempate a favor del bloque que ya empezó (ej. 10:30 -> Mañana, 15:30 -> Mediodía)
    if (dist < bestDist || (dist === bestDist && startMin >= item.bounds.end)) {
      bestDist = dist;
      best = item.slot;
    }
  }
  return best;
}

export function getDefaultTimesForSlot(slot) {
  const bounds = parseSlotRange(slot?.range || '');
  if (!bounds) {
    return { startTime: '08:00', endTime: '08:30' };
  }
  const startMin = Math.max(5 * 60, Math.min(23 * 60, Math.round(bounds.start / 30) * 30));
  const endMin = Math.min(23 * 60 + 30, startMin + 30);
  return {
    startTime: formatMinutesToTime(startMin),
    endTime: formatMinutesToTime(endMin > startMin ? endMin : startMin + 30),
  };
}

export function formatTaskTimeLabel(task, fallbackSlot = null) {
  if (task?.startTime && task?.endTime) {
    return `${task.startTime} - ${task.endTime}`;
  }
  if (task?.startTime) return task.startTime;
  return fallbackSlot?.range || '';
}

export function isTrashDayAllowed(dayId) {
  return TRASH_ALLOWED_DAYS.includes(dayId);
}

export function getTodayDayId() {
  const jsDay = new Date().getDay();
  const map = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'];
  return map[jsDay] || 'lunes';
}

export function createSeedData() {
  // Arranque limpio para uso real: cero perfiles, tareas, productos, cuotas ni historial de prueba.
  // Se mantienen únicamente los 4 bloques horarios base editables del cronograma.
  return {
    profiles: [],
    timeSlots: [
      { id: 'slot-manana', label: 'Mañana', range: '05:00–12:00', order: 0 },
      { id: 'slot-mediodia', label: 'Mediodía', range: '12:00–15:00', order: 1 },
      { id: 'slot-tarde', label: 'Tarde', range: '16:00–19:00', order: 2 },
      { id: 'slot-noche', label: 'Noche', range: '20:00–22:00', order: 3 },
    ],
    tasks: [],
    products: [],
    purchases: [],
    logs: [],
  };
}
