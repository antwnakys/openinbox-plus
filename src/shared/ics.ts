// Calendar invites (iCalendar, RFC 5545 / iTIP RFC 5546): just enough to show an invite and answer
// it. Parses the first VEVENT of a text/calendar file and builds the METHOD:REPLY that Gmail, Outlook
// and Apple Calendar send when you press Accept, Maybe or Decline.

export type PartStat = 'ACCEPTED' | 'TENTATIVE' | 'DECLINED';

export interface IcsTime {
  ms: number; // UTC milliseconds; for all-day and floating times, the wall-clock time read as UTC
  allDay: boolean;
  floating: boolean; // no time zone given (or one we don't know): show as written, don't convert
}

export interface IcsPerson {
  email: string;
  name: string;
  partstat?: string;
}

export interface IcsEvent {
  uid: string;
  summary: string;
  description: string;
  location: string;
  url: string;
  start: IcsTime | null;
  end: IcsTime | null;
  organizer: IcsPerson | null;
  attendees: IcsPerson[];
  sequence: number;
  status: string; // CONFIRMED, TENTATIVE, CANCELLED or ''
  repeats: string; // DAILY, WEEKLY, MONTHLY, YEARLY or ''
  // Original lines, copied into the reply unchanged so time zones survive.
  raw: { dtstart?: string; dtend?: string; organizer?: string; recurrenceId?: string };
}

export interface IcsCalendar {
  method: string; // REQUEST, CANCEL, PUBLISH, REPLY, ...
  event: IcsEvent | null;
}

interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
  line: string;
}

function unfold(text: string): string[] {
  return text.replace(/\r\n|\r/g, '\n').replace(/\n[ \t]/g, '').split('\n').filter((l) => l.trim());
}

function parseLine(line: string): Prop | null {
  // NAME;PARAM=VALUE;PARAM="quoted:value":VALUE. The first colon outside quotes ends the params.
  let inQuote = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') inQuote = !inQuote;
    else if (ch === ':' && !inQuote) {
      colon = i;
      break;
    }
  }
  if (colon < 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const parts = head.match(/(?:[^;"]|"[^"]*")+/g) ?? [];
  const name = (parts.shift() ?? '').toUpperCase();
  const params: Record<string, string> = {};
  for (const p of parts) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name, params, value, line };
}

function unescapeText(v: string): string {
  return v.replace(/\\([\\;,nN])/g, (_m, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

function escapeText(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

function mailto(v: string): string {
  return v.replace(/^mailto:/i, '').trim().toLowerCase();
}

// Common Windows time zone names (Outlook) → IANA.
const WINDOWS_ZONES: Record<string, string> = {
  'GTB Standard Time': 'Europe/Athens',
  'E. Europe Standard Time': 'Europe/Bucharest',
  'FLE Standard Time': 'Europe/Helsinki',
  'GMT Standard Time': 'Europe/London',
  'Greenwich Standard Time': 'Atlantic/Reykjavik',
  'W. Europe Standard Time': 'Europe/Berlin',
  'Central Europe Standard Time': 'Europe/Budapest',
  'Central European Standard Time': 'Europe/Warsaw',
  'Romance Standard Time': 'Europe/Paris',
  'Russian Standard Time': 'Europe/Moscow',
  'Turkey Standard Time': 'Europe/Istanbul',
  'Israel Standard Time': 'Asia/Jerusalem',
  'Arabian Standard Time': 'Asia/Dubai',
  'India Standard Time': 'Asia/Kolkata',
  'China Standard Time': 'Asia/Shanghai',
  'Tokyo Standard Time': 'Asia/Tokyo',
  'AUS Eastern Standard Time': 'Australia/Sydney',
  'Eastern Standard Time': 'America/New_York',
  'Central Standard Time': 'America/Chicago',
  'Mountain Standard Time': 'America/Denver',
  'Pacific Standard Time': 'America/Los_Angeles',
  'UTC': 'UTC',
  'Coordinated Universal Time': 'UTC',
};

function zoneOffsetMs(utcMs: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second')) - utcMs;
}

function validZone(zone: string): string | null {
  const z = WINDOWS_ZONES[zone] ?? zone.replace(/^\/+/, '');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: z });
    return z;
  } catch {
    return null;
  }
}

export function parseIcsTime(value: string, params: Record<string, string>): IcsTime | null {
  const v = value.trim();
  const date = /^(\d{4})(\d{2})(\d{2})$/.exec(v);
  if (date || params.VALUE === 'DATE') {
    const d = date ?? /^(\d{4})(\d{2})(\d{2})/.exec(v);
    if (!d) return null;
    return { ms: Date.UTC(+d[1], +d[2] - 1, +d[3]), allDay: true, floating: true };
  }
  const t = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
  if (!t) return null;
  const wall = Date.UTC(+t[1], +t[2] - 1, +t[3], +t[4], +t[5], +(t[6] ?? 0));
  if (t[7]) return { ms: wall, allDay: false, floating: false };
  const zone = params.TZID ? validZone(params.TZID) : null;
  if (!zone) return { ms: wall, allDay: false, floating: true };
  // Local wall time in `zone` → UTC (two passes settle DST edges).
  let utc = wall - zoneOffsetMs(wall, zone);
  utc = wall - zoneOffsetMs(utc, zone);
  return { ms: utc, allDay: false, floating: false };
}

export function parseIcs(text: string): IcsCalendar {
  const out: IcsCalendar = { method: '', event: null };
  const stack: string[] = [];
  let ev: IcsEvent | null = null;
  for (const line of unfold(text)) {
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === 'BEGIN') {
      stack.push(p.value.toUpperCase());
      if (p.value.toUpperCase() === 'VEVENT' && !out.event && stack.length === 2)
        ev = { uid: '', summary: '', description: '', location: '', url: '', start: null, end: null, organizer: null, attendees: [], sequence: 0, status: '', repeats: '', raw: {} };
      continue;
    }
    if (p.name === 'END') {
      const done = stack.pop();
      if (done === 'VEVENT' && ev) {
        out.event = ev;
        ev = null;
      }
      continue;
    }
    if (stack.length === 1 && stack[0] === 'VCALENDAR' && p.name === 'METHOD') out.method = p.value.trim().toUpperCase();
    // Only the event's own properties, not those of its alarms.
    if (!ev || stack[stack.length - 1] !== 'VEVENT') continue;
    switch (p.name) {
      case 'UID':
        ev.uid = p.value.trim();
        break;
      case 'SUMMARY':
        ev.summary = unescapeText(p.value).trim();
        break;
      case 'DESCRIPTION':
        ev.description = unescapeText(p.value).trim();
        break;
      case 'LOCATION':
        ev.location = unescapeText(p.value).trim();
        break;
      case 'URL':
        ev.url = p.value.trim();
        break;
      case 'DTSTART':
        ev.start = parseIcsTime(p.value, p.params);
        ev.raw.dtstart = p.line;
        break;
      case 'DTEND':
        ev.end = parseIcsTime(p.value, p.params);
        ev.raw.dtend = p.line;
        break;
      case 'RECURRENCE-ID':
        ev.raw.recurrenceId = p.line;
        break;
      case 'ORGANIZER':
        ev.organizer = { email: mailto(p.value), name: p.params.CN ?? '' };
        ev.raw.organizer = p.line;
        break;
      case 'ATTENDEE':
        ev.attendees.push({ email: mailto(p.value), name: p.params.CN ?? '', partstat: (p.params.PARTSTAT ?? 'NEEDS-ACTION').toUpperCase() });
        break;
      case 'SEQUENCE':
        ev.sequence = Number(p.value) || 0;
        break;
      case 'STATUS':
        ev.status = p.value.trim().toUpperCase();
        break;
      case 'RRULE':
        ev.repeats = (/FREQ=([A-Z]+)/i.exec(p.value)?.[1] ?? '').toUpperCase();
        break;
    }
  }
  // An event that never closed (cut-off file) still counts.
  if (!out.event && ev) out.event = ev;
  return out;
}

// Folds a content line at 75 octets, as RFC 5545 asks.
function fold(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let cur = '';
  let curBytes = 0;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (curBytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      curBytes = 0;
    }
    cur += ch;
    curBytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

function stamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

// The iTIP REPLY for one attendee: what calendar apps send back to the organizer.
export function buildReply(ev: IcsEvent, attendee: { email: string; name: string }, partstat: PartStat, now = Date.now()): string {
  const cn = attendee.name ? `;CN="${attendee.name.replace(/"/g, "'")}"` : '';
  const lines = [
    'BEGIN:VCALENDAR',
    'PRODID:-//OpenInbox//Calendar reply//EN',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    'METHOD:REPLY',
    'BEGIN:VEVENT',
    `UID:${ev.uid}`,
    ...(ev.raw.recurrenceId ? [ev.raw.recurrenceId] : []),
    `SEQUENCE:${ev.sequence}`,
    `DTSTAMP:${stamp(now)}`,
    ...(ev.raw.dtstart ? [ev.raw.dtstart] : []),
    ...(ev.raw.dtend ? [ev.raw.dtend] : []),
    ...(ev.raw.organizer ? [ev.raw.organizer] : []),
    `ATTENDEE;PARTSTAT=${partstat}${cn}:mailto:${attendee.email}`,
    `SUMMARY:${escapeText(ev.summary)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}

export const PARTSTAT_WORD: Record<PartStat, string> = { ACCEPTED: 'Accepted', TENTATIVE: 'Tentative', DECLINED: 'Declined' };

export function isCalendarAttachment(a: { contentType: string; filename: string | null }): boolean {
  const t = a.contentType.toLowerCase();
  return t === 'text/calendar' || t === 'application/ics' || /\.ics$/i.test(a.filename ?? '');
}
