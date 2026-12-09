import 'server-only';
import { z } from 'zod';
import { addDays, nightsBetween, PROPERTY_TIME_ZONE, todayIso } from '@/lib/dates';
import { hospitableFetch } from './client';

/**
 * Which reservation is staying at a home right now, from Hospitable, so a
 * guest who signs up on the home's Wi-Fi page can be tied to their stay.
 * On a changeover day both the departing and the arriving booking are
 * "today": before 1 PM it's the departing one, after that the arriving one.
 */

export type CurrentStay = {
  code: string | null;
  platform: string;
  checkin: string;
  checkout: string;
  nights: number;
  guests: number | null;
  bookedBy: string | null;
};

const reservation = z.object({
  code: z.string().nullish(),
  platform: z.string().nullish(),
  arrival_date: z.string().nullish(),
  departure_date: z.string().nullish(),
  status: z.string().nullish(),
  reservation_status: z.object({ current: z.object({ category: z.string().nullish() }).nullish() }).nullish(),
  guests: z.object({ total: z.number().nullish() }).nullish(),
  guest: z.object({ first_name: z.string().nullish(), last_name: z.string().nullish() }).nullish(),
});
const listResponse = z.object({ data: z.array(reservation) });

const PLATFORM_NAMES: Record<string, string> = {
  airbnb: 'Airbnb',
  homeaway: 'Vrbo',
  vrbo: 'Vrbo',
  booking: 'Booking.com',
  direct: 'direct booking',
  manual: 'manual booking',
  agoda: 'Agoda',
};

/** The hour (0-23) it is now at the homes. */
function hourAtHomes(now: Date): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: PROPERTY_TIME_ZONE, hour: 'numeric', hourCycle: 'h23' }).format(now));
}

/** null when no confirmed booking covers today (an owner, cleaner or visitor, say). */
export async function findCurrentStay(propertyUuid: string, now: Date = new Date()): Promise<CurrentStay | null> {
  const today = todayIso(now);
  // Bookings that leave today or later (stays are well under 60 nights); those that also arrived by today are staying now.
  const { data } = listResponse.parse(
    await hospitableFetch('/reservations', {
      query: { 'properties[]': propertyUuid, date_query: 'checkout', start_date: today, end_date: addDays(today, 60), include: 'guest', per_page: 50 },
    }),
  );
  const stays = data
    .filter((r) => (r.reservation_status?.current?.category ?? r.status) === 'accepted' && r.arrival_date && r.departure_date)
    .map((r) => ({ r, checkin: r.arrival_date!.slice(0, 10), checkout: r.departure_date!.slice(0, 10) }))
    .filter((s) => s.checkin <= today && s.checkout >= today);
  if (!stays.length) return null;
  const departing = stays.find((s) => s.checkout === today);
  const staying = stays.find((s) => s.checkout > today);
  const pick = departing && staying ? (hourAtHomes(now) < 13 ? departing : staying) : (staying ?? departing)!;
  const { r, checkin, checkout } = pick;
  const bookedBy = [r.guest?.first_name, r.guest?.last_name].filter(Boolean).join(' ').trim();
  return {
    code: r.code ?? null,
    platform: PLATFORM_NAMES[r.platform ?? ''] ?? r.platform ?? 'unknown',
    checkin,
    checkout,
    nights: nightsBetween(checkin, checkout),
    guests: r.guests?.total ?? null,
    bookedBy: bookedBy || null,
  };
}
