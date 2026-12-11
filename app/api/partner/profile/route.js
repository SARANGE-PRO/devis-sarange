import { NextResponse } from 'next/server';

import { toRouteErrorResponse } from '@/lib/api-route-errors';
import { verifyPartnerFromRequest } from '@/lib/firebase/admin';
import { getPartnerProfile, savePartnerProfile } from '@/lib/partner/partner-quote-service';

export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * Profil du partenaire connecté (personnalisation des e-mails) :
 *  GET  : { profile: { displayName, phone, message }, defaults } ;
 *  POST : corps { profile }, renvoie le profil enregistré.
 */
export async function GET(request) {
  try {
    const { decodedToken, access } = await verifyPartnerFromRequest(request);
    return NextResponse.json(await getPartnerProfile({ decodedToken, access }), { headers: NO_STORE });
  } catch (error) {
    return toRouteErrorResponse(error, 'Lecture du profil impossible.');
  }
}

export async function POST(request) {
  try {
    const { decodedToken, access } = await verifyPartnerFromRequest(request);
    const body = await request.json().catch(() => ({}));
    const payload = await savePartnerProfile({ decodedToken, access, profile: body?.profile });
    return NextResponse.json(payload, { headers: NO_STORE });
  } catch (error) {
    if (!error?.statusCode) console.error('[POST /api/partner/profile]', error);
    return toRouteErrorResponse(error, 'Enregistrement du profil impossible.');
  }
}
