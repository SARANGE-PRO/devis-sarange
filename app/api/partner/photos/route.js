import { NextResponse } from 'next/server';

import { toRouteErrorResponse } from '@/lib/api-route-errors';
import { verifyPartnerFromRequest } from '@/lib/firebase/admin';
import {
  addPartnerPhoto,
  deletePartnerPhoto,
  listPartnerPhotos,
  readPartnerPhoto,
} from '@/lib/partner/partner-photos-service';

export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * Photos de chantier d'un devis partenaire (partenaire du devis ou administrateur).
 *  GET ?quoteId=                : liste ;
 *  GET ?quoteId=&photoId=       : l'image elle-même ;
 *  POST { action: 'add', quoteId, dataBase64, caption? } | { action: 'delete', quoteId, photoId }.
 * `kind=request` (paramètre ou corps) : photos d'une demande de devis
 * complémentaire, `quoteId` portant alors l'identifiant de la demande.
 */
const readKind = (value) => (value === 'request' ? 'request' : 'quote');

export async function GET(request) {
  try {
    const { decodedToken, access, partnerId } = await verifyPartnerFromRequest(request);
    const quoteId = request.nextUrl.searchParams.get('quoteId');
    const photoId = request.nextUrl.searchParams.get('photoId');
    const kind = readKind(request.nextUrl.searchParams.get('kind'));
    if (photoId) {
      const { buffer, contentType } = await readPartnerPhoto({ partnerId, decodedToken, access, quoteId, kind, photoId });
      return new NextResponse(buffer, { headers: { 'Content-Type': contentType, 'Cache-Control': 'private, no-store' } });
    }
    return NextResponse.json(await listPartnerPhotos({ partnerId, decodedToken, access, quoteId, kind }), { headers: NO_STORE });
  } catch (error) {
    return toRouteErrorResponse(error, 'Lecture des photos impossible.');
  }
}

export async function POST(request) {
  try {
    const { decodedToken, access, partnerId } = await verifyPartnerFromRequest(request);
    const body = await request.json().catch(() => ({}));
    const quoteId = body?.quoteId;
    const kind = readKind(body?.kind);
    const payload =
      body?.action === 'delete'
        ? await deletePartnerPhoto({ partnerId, decodedToken, access, quoteId, kind, photoId: body?.photoId })
        : await addPartnerPhoto({ partnerId, decodedToken, access, quoteId, kind, dataBase64: body?.dataBase64, caption: body?.caption });
    return NextResponse.json(payload, { headers: NO_STORE });
  } catch (error) {
    if (!error?.statusCode) console.error('[POST /api/partner/photos]', error);
    return toRouteErrorResponse(error, 'Enregistrement de la photo impossible.');
  }
}
