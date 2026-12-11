import { NextResponse } from 'next/server';

import { DEFAULT_PARTNER_ID } from '@/lib/access-rules.mjs';
import { toRouteErrorResponse } from '@/lib/api-route-errors';
import { resolveUserAccess, verifyFirebaseUserFromRequest } from '@/lib/firebase/admin';
import {
  listAdminPartnerDossiers,
  setPartnerCommissionPaid,
  setPartnerFollowUp,
  setPartnerSpecialPrice,
} from '@/lib/partner/partner-admin-service';
import { describePartnerModelForAdmin, publishPartnerHypotheses } from '@/lib/partner/partner-model-service';
import { listPartnerRequests, updatePartnerRequestAsAdmin } from '@/lib/partner/partner-request-service';

export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };

/** Administrateur connecté uniquement (rôle relu à neuf, jamais depuis le cache). */
const requireAdmin = async (request) => {
  const decodedToken = await verifyFirebaseUserFromRequest(request);
  const access = await resolveUserAccess(decodedToken, { fresh: true });
  if (!access.isAdmin) {
    throw Object.assign(new Error('Réservé aux administrateurs.'), { statusCode: 403 });
  }
  return { decodedToken, access };
};

/**
 * Espace d'administration des partenaires : dossiers avec leur répartition
 * complète (part du partenaire, parts internes, SAV, coûts, marge SARANGE) et
 * modèle en vigueur (hypothèses, versions datées).
 */
export async function GET(request) {
  try {
    const { decodedToken, access } = await requireAdmin(request);
    const partnerId = DEFAULT_PARTNER_ID;
    const [dossiers, model, requests] = await Promise.all([
      listAdminPartnerDossiers({ partnerId }),
      describePartnerModelForAdmin(partnerId),
      listPartnerRequests({ partnerId, decodedToken, access, forAdmin: true }),
    ]);
    return NextResponse.json({ partnerId, dossiers, model, requests }, { headers: NO_STORE });
  } catch (error) {
    if (!error?.statusCode) console.error('[GET /api/partner/admin]', error);
    return toRouteErrorResponse(error, "Lecture de l'espace partenaires impossible.");
  }
}

/**
 * Corps : { action, ... }
 *  - 'special-price'      : { quoteId, voletId, publicTtc } (teinte hors standard) ;
 *  - 'commission-paid'    : { quoteId, paid } ;
 *  - 'follow-up'          : { quoteId, step, done } (suivi après signature) ;
 *  - 'publish-hypotheses' : { hypotheses, internalShares, effectiveFrom } ;
 *  - 'request-update'     : { requestId, changes } (demande de devis complémentaire :
 *    status, adminNote, commissionRate, commissionBaseHt, commissionPaid, linkQuoteNumber).
 */
export async function POST(request) {
  try {
    const { decodedToken, access } = await requireAdmin(request);
    const partnerId = DEFAULT_PARTNER_ID;
    const body = await request.json().catch(() => ({}));
    let payload;
    if (body?.action === 'special-price') {
      const saved = await setPartnerSpecialPrice({
        partnerId,
        decodedToken,
        access,
        quoteId: body.quoteId,
        voletId: String(body.voletId || ''),
        publicTtc: body.publicTtc,
      });
      payload = { ok: true, quoteNumber: saved.quote.quoteNumber, canSend: saved.canSend };
    } else if (body?.action === 'commission-paid') {
      payload = await setPartnerCommissionPaid({ partnerId, quoteId: body.quoteId, paid: body.paid === true });
    } else if (body?.action === 'follow-up') {
      payload = await setPartnerFollowUp({ partnerId, quoteId: body.quoteId, step: body.step, done: body.done === true });
    } else if (body?.action === 'request-update') {
      payload = await updatePartnerRequestAsAdmin({
        partnerId,
        decodedToken,
        access,
        requestId: body.requestId,
        changes: body.changes && typeof body.changes === 'object' ? body.changes : {},
      });
    } else if (body?.action === 'publish-hypotheses') {
      await publishPartnerHypotheses({ partnerId, input: body, publishedBy: decodedToken.email || decodedToken.uid });
      payload = { ok: true, model: await describePartnerModelForAdmin(partnerId) };
    } else {
      throw Object.assign(new Error('Action inconnue.'), { statusCode: 400 });
    }
    return NextResponse.json(payload, { headers: NO_STORE });
  } catch (error) {
    if (!error?.statusCode) console.error('[POST /api/partner/admin]', error);
    return toRouteErrorResponse(error, 'Action impossible.');
  }
}
