import { NextResponse } from 'next/server';

import { toRouteErrorResponse } from '@/lib/api-route-errors';
import { verifyPartnerFromRequest } from '@/lib/firebase/admin';
import { stagePartnerQuotePdfChunk } from '@/lib/partner/partner-quote-service';

export const runtime = 'nodejs';

/**
 * Un morceau (≤ ~2 Mo) du PDF d'un devis partenaire, mis en transit sous le
 * compte du partenaire (même mécanique que /api/quote-signatures/upload, qui
 * est réservé aux comptes de l'application).
 */
export async function POST(request) {
  try {
    const { decodedToken } = await verifyPartnerFromRequest(request);
    const body = await request.json().catch(() => ({}));
    return NextResponse.json(await stagePartnerQuotePdfChunk({ decodedToken, body }));
  } catch (error) {
    return toRouteErrorResponse(error, "Impossible de préparer l'envoi du devis.");
  }
}
