/** Calendar and pricing rules for the Monday Madness booking preview. */
export const STUDIO_TIME_ZONE = 'America/New_York';
export const RATE_PER_HOUR = 50;
export const MIN_HOURS = 2;
export const MAX_HOURS = 8;

export function todayInAtlanta(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: STUDIO_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const get = type => parts.find(part => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export function parseDate(key) {
  if (typeof key !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(key)) {
    throw new RangeError('Use a date in YYYY-MM-DD format.');
  }
  const [year, month, day] = key.split('-').map(Number);
  const date = new Date(`${key}T12:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new RangeError('Choose a valid calendar date.');
  }
  return date;
}

export function dateKey(date) {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new RangeError('Choose a valid date.');
  }
  return `${date.getUTCFullYear().toString().padStart(4, '0')}-${(date.getUTCMonth() + 1).toString().padStart(2, '0')}-${date.getUTCDate().toString().padStart(2, '0')}`;
}

export function isBookable(key, todayKey = todayInAtlanta()) {
  const date = parseDate(key);
  parseDate(todayKey);
  return key > todayKey && date.getUTCDay() === 1;
}

export function nextMonday(todayKey = todayInAtlanta()) {
  const date = parseDate(todayKey);
  const offset = (8 - date.getUTCDay()) % 7 || 7;
  date.setUTCDate(date.getUTCDate() + offset);
  return dateKey(date);
}

export function monthCells(year, monthZero, todayKey = todayInAtlanta()) {
  if (!Number.isInteger(year) || year < 1000 || year > 9999 ||
      !Number.isInteger(monthZero) || monthZero < 0 || monthZero > 11) {
    throw new RangeError('Choose a valid calendar month.');
  }
  parseDate(todayKey);
  const first = new Date(Date.UTC(year, monthZero, 1, 12));
  const days = new Date(Date.UTC(year, monthZero + 1, 0, 12)).getUTCDate();
  const padding = (first.getUTCDay() + 6) % 7;
  const count = Math.ceil((padding + days) / 7) * 7;
  first.setUTCDate(first.getUTCDate() - padding);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(first);
    date.setUTCDate(date.getUTCDate() + index);
    const key = dateKey(date);
    const inMonth = date.getUTCMonth() === monthZero && date.getUTCFullYear() === year;
    return { key, day: date.getUTCDate(), inMonth, bookable: inMonth && isBookable(key, todayKey) };
  });
}

export function timeLabel(minutes) {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes >= 1440) {
    throw new RangeError('Choose a valid time.');
  }
  const hours = Math.floor(minutes / 60);
  return `${String(hours % 12 || 12).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')} ${hours < 12 ? 'AM' : 'PM'}`;
}

export function price(hours) {
  if (!Number.isInteger(hours) || hours < MIN_HOURS || hours > MAX_HOURS) {
    throw new RangeError('Sessions must be 2–8 whole hours.');
  }
  return hours * RATE_PER_HOUR;
}

export function sessionEnd(startMinutes, hours) {
  price(hours);
  if (!Number.isInteger(startMinutes) || startMinutes < 540 || startMinutes % 30 !== 0) {
    throw new RangeError('Sessions start at 09:00 AM or later, in 30-minute intervals.');
  }
  const end = startMinutes + hours * 60;
  if (end > 1320) throw new RangeError('Sessions must finish by 10:00 PM.');
  return end;
}

export function formatLongDate(key) {
  const date = parseDate(key);
  const month = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long' }).format(date);
  return `${date.getUTCDate()} ${month}, ${date.getUTCFullYear()}`;
}
