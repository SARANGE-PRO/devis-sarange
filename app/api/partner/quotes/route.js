import { NextResponse } from 'next/server';

import { toRouteErrorResponse } from '@/lib/api-route-errors';
import { verifyPartnerFromRequest } from '@/lib/firebase/admin';
import {
  deletePartnerQuote,
  duplicatePartnerQuote,
  getPartnerCatalog,
  getPartnerQuote,
  listPartnerQuotes,
  previewPartnerQuote,
  remindPartnerQuote,
  savePartnerQuote,
} from '@/lib/partner/partner-quote-service';

export const runtime = 'nodejs';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * Devis de l'espace partenaire.
 *  GET            : liste des devis du partenaire (état de signature compris) ;
 *  GET ?id=<id>   : un devis, pour le rouvrir (saisie + état).
 * Vue partenaire uniquement : ni coûts, ni parts internes, ni marge SARANGE.
 */
export async function GET(request) {
  try {
    const { decodedToken, access, partnerId } = await verifyPartnerFromRequest(request);
    const quoteId = request.nextUrl.searchParams.get('id');
    const payload = quoteId
      ? await getPartnerQuote({ partnerId, decodedToken, access, quoteId })
      : {
          quotes: await listPartnerQuotes({ partnerId, decodedToken, access }),
          catalog: getPartnerCatalog(partnerId),
        };
    return NextResponse.json(payload, { headers: NO_STORE });
  } catch (error) {
    return toRouteErrorResponse(error, 'Lecture des devis impossible.');
  }
}

/**
 * Corps : { action: 'preview' | 'save' | 'delete' | 'remind', quoteId?, input?, level? }
 *  - preview : calcul en direct (rien n'est enregistré) ;
 *  - save    : crée ou met à jour le devis dans « Mes devis » de SARANGE et
 *              renvoie ce qu'il faut au navigateur pour produire le PDF ;
 *  - delete  : met le devis à la corbeille du bureau (refusé s'il est signé) ;
 *  - remind  : relance le client (niveau 1, 2 ou 3) ;
 *  - duplicate : copie du devis (nouveau brouillon, nouveau numéro).
 */
export async function POST(request) {
  try {
    const { decodedToken, access, partnerId } = await verifyPartnerFromRequest(request);
    const body = await request.json().catch(() => ({}));
    const input = body?.input && typeof body.input === 'object' ? body.input : {};
    const quoteId = body?.quoteId || '';
    const payload =
      body?.action === 'save'
        ? await savePartnerQuote({ partnerId, decodedToken, access, quoteId, input })
        : body?.action === 'delete'
          ? await deletePartnerQuote({ partnerId, decodedToken, access, quoteId })
          : body?.action === 'remind'
            ? await remindPartnerQuote({ partnerId, decodedToken, access, quoteId, level: body?.level })
            : body?.action === 'duplicate'
              ? await duplicatePartnerQuote({ partnerId, decodedToken, access, quoteId })
              : await previewPartnerQuote({ partnerId, decodedToken, access, quoteId, input });
    return NextResponse.json(payload, { headers: NO_STORE });
  } catch (error) {
    if (!error?.statusCode) console.error('[POST /api/partner/quotes]', error);
    return toRouteErrorResponse(error, 'Enregistrement du devis impossible.');
  }
}
