import { NextResponse } from 'next/server';

import { toRouteErrorResponse } from '@/lib/api-route-errors';
import { verifyFirebaseUserFromRequest } from '@/lib/firebase/admin';
import { findQuoteRefByNumber, freezeQuoteInvoicing } from '@/lib/invoicing-server';

export const runtime = 'nodejs';

/**
 * POST { quoteNumber } — appelé par l'application de facturation
 * (sarange-finances) avec la session de l'utilisateur : calcule les lignes
 * facturables du devis et les écrit sur le devis (`invoicing`, et
 * `invoicingSigned` pour un devis signé dont les lignes retombent sur le TTC
 * signé, calculées aux conditions de prix du jour de la signature : voir
 * lib/invoicing-conditions.js). Réservé aux comptes de l'application interne
 * (pas aux partenaires).
 */
export async function POST(request) {
  try {
    await verifyFirebaseUserFromRequest(request);
    const body = await request.json().catch(() => ({}));
    const quoteRef = await findQuoteRefByNumber(body?.quoteNumber);
    const result = await freezeQuoteInvoicing(quoteRef);
    const variants = Object.entries(result.invoicing?.variants || {}).map(([id, variant]) => ({ id, valid: variant?.valid !== false, lines: (variant?.lines || []).length, totalTTCCents: variant?.totalTTCCents || 0, errors: variant?.errors || [] }));
    return NextResponse.json({
      quoteNumber: result.quoteNumber,
      ready: variants.some((variant) => variant.valid && variant.lines > 0),
      signedFrozen: Boolean(result.invoicingSigned?.v && result.invoicingSigned.matchesSignedTotal !== false),
      // Devis signé à figer : TTC signé et écart de chaque essai de conditions
      // de prix (catalogue du devis, du compte, par défaut), en centimes.
      signedCheck: result.signedCheck || null,
      variants,
    });
  } catch (error) {
    console.error('[POST /api/invoicing/prepare]', error?.message);
    return toRouteErrorResponse(error, 'Lignes du devis non préparées.');
  }
}
