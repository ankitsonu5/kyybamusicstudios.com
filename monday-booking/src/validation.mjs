import { isBookable, parseDate, sessionEnd, todayInAtlanta } from '../public/booking-core.mjs';

export class InputError extends Error {
  constructor(message, code = 'INVALID_INPUT', status = 400) {
    super(message); this.code = code; this.status = status;
  }
}
const allowed = new Set(['date', 'start', 'hours', 'name', 'email', 'notes', 'requestId']);
export const isId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export function validateDate(value, now = new Date()) {
  try {
    if (!isBookable(value, todayInAtlanta(now))) throw new Error();
    const days = (parseDate(value) - parseDate(todayInAtlanta(now))) / 86_400_000;
    if (days > 365) throw new Error();
    return value;
  } catch { throw new InputError('Choose a future Monday within the next year.'); }
}
export function validateCheckout(body, now = new Date()) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !allowed.has(k))) {
    throw new InputError('Send only the documented booking fields. Prices and currency are calculated by the server.');
  }
  const date = validateDate(body.date, now);
  try { sessionEnd(body.start, body.hours); }
  catch { throw new InputError('Choose 2–8 whole hours, starting on a half hour between 9 AM and 8 PM and finishing by 10 PM.'); }
  if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 100 || /[\u0000-\u001f\u007f]/.test(body.name)) throw new InputError('Enter a name of 1–100 characters.');
  if (typeof body.email !== 'string' || body.email.length > 200 || /[\u0000-\u001f\u007f]/.test(body.email) || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(body.email)) throw new InputError('Enter a valid email address.');
  if (body.notes !== undefined && (typeof body.notes !== 'string' || body.notes.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body.notes))) throw new InputError('Session notes must be at most 1,000 characters.');
  if (!isId(body.requestId)) throw new InputError('Use a UUID v4 requestId.');
  return { date, start: body.start, hours: body.hours, name: body.name.trim(), email: body.email.trim().toLowerCase(), notes: (body.notes || '').trim(), requestId: body.requestId };
}
export function validateHours(value) {
  const hours = Number(value);
  if (!Number.isInteger(hours) || hours < 2 || hours > 8 || String(hours) !== value) throw new InputError('Choose 2–8 whole hours.');
  return hours;
}
