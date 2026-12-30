import { NextResponse } from 'next/server';

import { toRouteErrorResponse } from '@/lib/api-route-errors';
import { verifyPartnerFromRequest } from '@/lib/firebase/admin';
import { createPartnerRequest, listPartnerRequests, readPartnerRequestDocument } from '@/lib/partner/partner-request-service';

export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * Demandes de devis complémentaire du partenaire connecté :
 *  GET  : { requests } ;
 *  GET ?documentOf=<requestId> : PDF du devis SARANGE rattaché (envoyé ou signé) ;
 *  POST : corps { request: { client, product, description, withPose } }, renvoie { requestId }.
 */
export async function GET(request) {
  try {
    const { decodedToken, access, partnerId } = await verifyPartnerFromRequest(request);
    const documentOf = request.nextUrl.searchParams.get('documentOf');
    if (documentOf) {
      const document = await readPartnerRequestDocument({ partnerId, decodedToken, access, requestId: documentOf });
      // Flux : un comparatif à plusieurs variantes peut dépasser les 4,5 Mo d'une réponse simple.
      return new NextResponse(new Blob([document.buffer]).stream(), {
        headers: {
          'Content-Type': document.contentType,
          'Content-Disposition': `inline; filename="${document.filename}"`,
          'Cache-Control': 'private, no-store',
        },
      });
    }
    const requests = await listPartnerRequests({ partnerId, decodedToken, access });
    return NextResponse.json({ requests }, { headers: NO_STORE });
  } catch (error) {
    if (!error?.statusCode) console.error('[GET /api/partner/requests]', error);
    return toRouteErrorResponse(error, 'Lecture des demandes impossible.');
  }
}

export async function POST(request) {
  try {
    const { decodedToken, access, partnerId } = await verifyPartnerFromRequest(request);
    const body = await request.json().catch(() => ({}));
    const payload = await createPartnerRequest({ partnerId, decodedToken, access, input: body?.request });
    return NextResponse.json(payload, { headers: NO_STORE });
  } catch (error) {
    if (!error?.statusCode) console.error('[POST /api/partner/requests]', error);
    return toRouteErrorResponse(error, 'Envoi de la demande impossible.');
  }
}
