import 'server-only';
import { z } from 'zod';
import { hospitableFetch } from './client';

/**
 * A home's Wi-Fi network and password, as entered in Hospitable (property
 * details), so they are never stored in this repository and a change in
 * Hospitable shows up here within a few minutes. Only the Wi-Fi sign-up page
 * (/wifi/<key>, after the guest leaves their details) asks for them; the
 * chat assistant never sees them.
 */

const detailsResponse = z.object({
  data: z.object({
    details: z
      .object({ wifi_name: z.string().nullish(), wifi_password: z.string().nullish() })
      .nullish(),
  }),
});

export type Wifi = { network: string; password: string };

/** null when Hospitable has no network name for the home. */
export async function getWifi(propertyUuid: string): Promise<Wifi | null> {
  const body = detailsResponse.parse(
    await hospitableFetch(`/properties/${encodeURIComponent(propertyUuid)}`, { query: { include: 'details' }, revalidate: 300 }),
  );
  const network = body.data.details?.wifi_name?.trim();
  if (!network) return null;
  return { network, password: body.data.details?.wifi_password?.trim() ?? '' };
}
