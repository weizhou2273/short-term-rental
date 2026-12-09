import type { SmsConsent } from '@/lib/chat/shared';
import { PROPERTY_TIME_ZONE } from '@/lib/dates';
import type { CurrentStay } from '@/lib/hospitable/stays';

/**
 * The note added to a guest's Go High Level contact when they sign up on a
 * home's Wi-Fi page: where they are, when they signed up, and the booking
 * staying there (dates, nights, party size, booking code and platform, who
 * booked it), so the team can see where and when this guest stayed.
 */

const day = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

const moment = (at: Date) =>
  `${new Intl.DateTimeFormat('en-US', { timeZone: PROPERTY_TIME_ZONE, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at)} ET`;

export function wifiSignupNote({
  home,
  at,
  stay,
  consent,
}: {
  home: string;
  at: Date;
  /** undefined when the lookup failed, null when no booking covers today. */
  stay: CurrentStay | null | undefined;
  consent: SmsConsent;
}): string {
  const lines = [`Wi-Fi sign-up at ${home}`, `Signed up: ${moment(at)}`];
  if (stay) {
    const party = stay.guests ? `, ${stay.guests} guest${stay.guests === 1 ? '' : 's'}` : '';
    lines.push(`Stay: ${day(stay.checkin)} to ${day(stay.checkout)} (${stay.nights} night${stay.nights === 1 ? '' : 's'}${party})`);
    const booking = [stay.code ? `Booking ${stay.code}` : 'Booking', `on ${stay.platform}`, stay.bookedBy ? `booked by ${stay.bookedBy}` : null].filter(Boolean).join(' ');
    lines.push(booking);
  } else if (stay === null) {
    lines.push(`Stay: no booking at ${home} today (owner, cleaner or visitor?)`);
  } else {
    lines.push('Stay: couldn’t be looked up in Hospitable; check the calendar for this date.');
  }
  lines.push(`Text messages: ${consent.smsNonMarketing ? 'yes' : 'no'} to stay updates, ${consent.smsMarketing ? 'yes' : 'no'} to offers`);
  return lines.join('\n');
}
