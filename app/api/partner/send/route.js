import { NextResponse } from 'next/server';

import { toRouteErrorResponse } from '@/lib/api-route-errors';
import { verifyPartnerFromRequest } from '@/lib/firebase/admin';
import { sendPartnerQuote } from '@/lib/partner/partner-quote-service';

export const runtime = 'nodejs';

/**
 * Envoi d'un devis partenaire pour signature (lien par e-mail, depuis
 * l'adresse SARANGE au nom du conseiller).
 * Corps : { quoteId, pdfUploadId, pdfInfo, variants?, message? } (message :
 * introduction de l'e-mail, sinon celle du profil ; variants : PDF signable de
 * chaque variante, recoupé avec le devis enregistré). Réponse : état du devis, dont
 * `signingUrl` pour faire signer le client tout de suite sur place.
 */
export async function POST(request) {
  try {
    const { decodedToken, access, partnerId } = await verifyPartnerFromRequest(request);
    const body = await request.json().catch(() => ({}));
    const result = await sendPartnerQuote({
      partnerId,
      decodedToken,
      access,
      quoteId: body?.quoteId,
      pdfUploadId: body?.pdfUploadId,
      pdfInfo: body?.pdfInfo && typeof body.pdfInfo === 'object' ? body.pdfInfo : {},
      variants: Array.isArray(body?.variants) ? body.variants.slice(0, 4) : undefined,
      message: typeof body?.message === 'string' ? body.message : '',
    });
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (!error?.statusCode) console.error('[POST /api/partner/send]', error);
    return toRouteErrorResponse(error, "Impossible d'envoyer le devis.");
  }
}
