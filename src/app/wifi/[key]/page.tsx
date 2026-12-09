import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Header } from '@/components/layout/Header';
import { Footer } from '@/components/layout/Footer';
import { WifiSignup } from '@/components/wifi/WifiSignup';
import { wifiPageProperty } from '@/lib/wifi/pages';
import { SITE } from '@/data/site';

/**
 * /wifi/<key>: a home's Wi-Fi page, opened from the QR code printed for that
 * home (src/lib/wifi/pages.ts). The guest leaves their name, email and
 * phone, then sees the network and password (/api/wifi). Not linked from
 * anywhere and kept out of search engines; an unknown key is a 404.
 */

type Params = { params: Promise<{ key: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const property = wifiPageProperty((await params).key);
  return {
    title: { absolute: property ? `Wi-Fi at ${property.name} | ${SITE.brand}` : `Wi-Fi | ${SITE.brand}` },
    robots: { index: false, follow: false },
  };
}

export default async function WifiPage({ params }: Params) {
  const { key } = await params;
  const property = wifiPageProperty(key);
  if (!property) notFound();
  return (
    <>
      <Header />
      <main id="main" className="container signup wifi">
        <p className="eyebrow">Welcome to {property.name}</p>
        <h1>Get the Wi-Fi</h1>
        <p className="signup-intro">Leave your name, email and phone, and we’ll show you the network and password.</p>
        <WifiSignup wifiKey={key} slug={property.slug} />
      </main>
      <Footer />
    </>
  );
}
