import { NextResponse } from 'next/server';

import { toRouteErrorResponse } from '@/lib/api-route-errors';
import { verifyPartnerFromRequest } from '@/lib/firebase/admin';
import { priceDossierForPartner } from '@/lib/partner/partner-model-service';
import { sanitizePartnerDossierInput } from '@/lib/partner/partner-pricing.mjs';

export const runtime = 'nodejs';

/**
 * Calcul d'un dossier de l'espace partenaire (prix, pose, remise maximale,
 * gain du partenaire). Tout le calcul se fait ici : le modèle confidentiel ne
 * quitte jamais le serveur. Un partenaire reçoit la vue sans coûts ni parts
 * internes ; un administrateur peut demander la vue complète (`view: 'admin'`).
 *
 * Corps : { dossier: {...}, view?: 'partner' | 'admin' }
 */
export async function POST(request) {
  try {
    const { access, partnerId } = await verifyPartnerFromRequest(request);
    const body = await request.json().catch(() => ({}));
    const isAdmin = access.isAdmin === true;
    const dossier = sanitizePartnerDossierInput(body?.dossier, { allowSpecialPrices: isAdmin });
    const view = isAdmin && body?.view === 'admin' ? 'admin' : 'partner';
    return NextResponse.json(await priceDossierForPartner({ partnerId, dossier, view }), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return toRouteErrorResponse(error, 'Calcul du dossier impossible.');
  }
}
