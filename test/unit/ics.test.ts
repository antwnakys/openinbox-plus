import { describe, expect, it } from 'vitest';
import { buildReply, isCalendarAttachment, parseIcs } from '../../src/shared/ics';

const OUTLOOK = [
  'BEGIN:VCALENDAR',
  'METHOD:REQUEST',
  'PRODID:Microsoft Exchange Server 2010',
  'VERSION:2.0',
  'BEGIN:VTIMEZONE',
  'TZID:GTB Standard Time',
  'BEGIN:STANDARD',
  'DTSTART:16010101T040000',
  'END:STANDARD',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'ORGANIZER;CN=Maria Papadopoulou:mailto:maria@uni.test',
  'ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=Antonis:mailto:Admin@Example.com',
  'DESCRIPTION;LANGUAGE=en-US:Agenda:\\n1. Plan\\, slides\\n2. Questions',
  'UID:040000008200E00074C5B7101A82E008',
  'SUMMARY;LANGUAGE=en-US:Project meeting',
  'DTSTART;TZID=GTB Standard Time:20261120T110000',
  'DTEND;TZID=GTB Standard Time:20261120T120000',
  'LOCATION;LANGUAGE=en-US:Room B2',
  'SEQUENCE:2',
  'BEGIN:VALARM',
  'DESCRIPTION:REMINDER',
  'TRIGGER;RELATED=START:-PT15M',
  'END:VALARM',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('calendar invites (ics)', () => {
  it('reads an Outlook invite with a Windows time zone, escapes and an alarm', () => {
    const cal = parseIcs(OUTLOOK);
    expect(cal.method).toBe('REQUEST');
    const ev = cal.event!;
    expect(ev.summary).toBe('Project meeting');
    expect(ev.location).toBe('Room B2');
    expect(ev.description).toBe('Agenda:\n1. Plan, slides\n2. Questions'); // not the alarm's DESCRIPTION
    expect(ev.organizer).toEqual({ email: 'maria@uni.test', name: 'Maria Papadopoulou' });
    expect(ev.attendees[0]).toMatchObject({ email: 'admin@example.com', partstat: 'NEEDS-ACTION' });
    expect(ev.sequence).toBe(2);
    // 11:00 in Athens in November (UTC+2) is 09:00 UTC.
    expect(new Date(ev.start!.ms).toISOString()).toBe('2026-11-20T09:00:00.000Z');
    expect(ev.start).toMatchObject({ allDay: false, floating: false });
    expect(ev.end!.ms - ev.start!.ms).toBe(3_600_000);
  });

  it('handles UTC times, IANA zones across DST, all-day events, folded lines and repeats', () => {
    const cal = parseIcs(
      [
        'BEGIN:VCALENDAR',
        'METHOD:REQUEST',
        'BEGIN:VEVENT',
        'UID:abc@google.com',
        'DTSTART:20260701T150000Z',
        'SUMMARY:A very long title that goes on and on so that the calendar program',
        '  folds it onto a second line',
        'RRULE:FREQ=WEEKLY;BYDAY=TU',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\n'),
    );
    expect(new Date(cal.event!.start!.ms).toISOString()).toBe('2026-07-01T15:00:00.000Z');
    expect(cal.event!.summary).toBe('A very long title that goes on and on so that the calendar program folds it onto a second line');
    expect(cal.event!.repeats).toBe('WEEKLY');

    const summer = parseIcs('BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:x\nDTSTART;TZID=Europe/Athens:20260701T110000\nEND:VEVENT\nEND:VCALENDAR');
    expect(new Date(summer.event!.start!.ms).toISOString()).toBe('2026-07-01T08:00:00.000Z'); // UTC+3 in summer

    const allDay = parseIcs('BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:y\nDTSTART;VALUE=DATE:20261224\nDTEND;VALUE=DATE:20261225\nEND:VEVENT\nEND:VCALENDAR');
    expect(allDay.event!.start).toMatchObject({ allDay: true });

    const unknownZone = parseIcs('BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:z\nDTSTART;TZID=Mars/Olympus:20261120T110000\nEND:VEVENT\nEND:VCALENDAR');
    expect(unknownZone.event!.start).toMatchObject({ floating: true });
    expect(new Date(unknownZone.event!.start!.ms).toISOString()).toBe('2026-11-20T11:00:00.000Z');
  });

  it('builds the REPLY calendar apps send back', () => {
    const ev = parseIcs(OUTLOOK).event!;
    const reply = buildReply(ev, { email: 'admin@example.com', name: 'Antonis Sigalas' }, 'ACCEPTED', Date.UTC(2026, 10, 12, 10, 0, 0));
    expect(reply).toContain('METHOD:REPLY\r\n');
    expect(reply).toContain('UID:040000008200E00074C5B7101A82E008\r\n');
    expect(reply).toContain('SEQUENCE:2\r\n');
    expect(reply).toContain('DTSTAMP:20261112T100000Z\r\n');
    expect(reply).toContain('DTSTART;TZID=GTB Standard Time:20261120T110000\r\n'); // copied unchanged
    expect(reply).toContain('ORGANIZER;CN=Maria Papadopoulou:mailto:maria@uni.test\r\n');
    expect(reply).toContain('ATTENDEE;PARTSTAT=ACCEPTED;CN="Antonis Sigalas":mailto:admin@example.com\r\n');
    expect(reply.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    // Round trip: our own reply parses back.
    expect(parseIcs(reply)).toMatchObject({ method: 'REPLY', event: { uid: '040000008200E00074C5B7101A82E008' } });
  });

  it('recognizes calendar attachments', () => {
    expect(isCalendarAttachment({ contentType: 'text/calendar', filename: null })).toBe(true);
    expect(isCalendarAttachment({ contentType: 'application/octet-stream', filename: 'invite.ics' })).toBe(true);
    expect(isCalendarAttachment({ contentType: 'application/pdf', filename: 'a.pdf' })).toBe(false);
  });
});
