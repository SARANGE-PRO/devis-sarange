import { NextResponse } from 'next/server';

import { DEFAULT_PARTNER_ID } from '@/lib/access-rules.mjs';
import { toRouteErrorResponse } from '@/lib/api-route-errors';
import { resolveUserAccess, verifyFirebaseUserFromRequest } from '@/lib/firebase/admin';
import { describePublishedPartnerModel, publishPartnerModel } from '@/lib/partner/partner-model-service';

export const runtime = 'nodejs';

/** Administrateur connecté uniquement (jeton Firebase + rôle vérifié à neuf). */
const requireAdmin = async (request) => {
  const user = await verifyFirebaseUserFromRequest(request);
  const access = await resolveUserAccess(user, { fresh: true });
  if (!access.isAdmin) {
    throw Object.assign(new Error('Réservé aux administrateurs.'), { statusCode: 403 });
  }
  return user;
};

/** Métadonnées du modèle confidentiel publié (version, date, nombre de tailles), jamais son contenu. */
export async function GET(request) {
  try {
    await requireAdmin(request);
    return NextResponse.json(await describePublishedPartnerModel(DEFAULT_PARTNER_ID), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return toRouteErrorResponse(error, 'Lecture du modèle impossible.');
  }
}

/** Publication du modèle : corps = contenu de MATCOM/matcom-model.private.json. */
export async function POST(request) {
  try {
    const user = await requireAdmin(request);
    const model = await request.json();
    return NextResponse.json(
      await publishPartnerModel({ partnerId: DEFAULT_PARTNER_ID, model, publishedBy: user.email || user.uid }),
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    return toRouteErrorResponse(error, 'Publication du modèle impossible.');
  }
}
