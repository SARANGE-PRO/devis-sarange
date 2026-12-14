import 'server-only';

import { getFirebaseAdminDb } from '@/lib/firebase/admin';
import { loadPricingConditions } from '@/lib/invoicing-conditions';
import { invoicingPatchFor } from '@/lib/invoicing-freeze.mjs';

/**
 * Lignes facturables écrites sur le devis CÔTÉ SERVEUR (voir
 * lib/invoicing-freeze.mjs) : à la signature en ligne, et à la demande de
 * l'application de facturation (POST /api/invoicing/prepare). Plus aucun
 * clic dans l'app devis pour facturer.
 */

const httpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

/** Calcule et écrit les lignes du devis `quoteRef` (référence Firestore admin). */
export const freezeQuoteInvoicing = async (quoteRef, { atSignature = false } = {}) => {
  const snapshot = await quoteRef.get();
  if (!snapshot.exists) throw httpError('Devis introuvable.', 404);
  const quote = { id: snapshot.id, ...snapshot.data() };
  // Conditions de prix du devis (catalogue enregistré avec le devis, du
  // compte, par défaut) : celles du jour de la signature sont celles qui
  // redonnent le TTC signé (lib/invoicing-conditions.js).
  const conditions = await loadPricingConditions(getFirebaseAdminDb(), quoteRef, quote);
  // Moteur de calcul chargé à la demande : il n'alourdit pas les autres routes.
  const { buildInvoicingSnapshot } = await import('@/lib/invoicing-snapshot');
  const result = invoicingPatchFor(quote, buildInvoicingSnapshot, { atSignature, conditions });
  if (result.patch) await quoteRef.set(result.patch, { merge: true });
  return { quoteNumber: quote.quoteNumber || '', ...result };
};

/** Devis par son n° (tous les comptes), ou 404. */
export const findQuoteRefByNumber = async (quoteNumber) => {
  const number = String(quoteNumber || '').trim();
  if (!number) throw httpError('N° de devis manquant.', 400);
  const found = await getFirebaseAdminDb().collectionGroup('quotes').where('quoteNumber', '==', number).limit(2).get();
  if (found.empty) throw httpError(`Devis ${number} introuvable.`, 404);
  if (found.size > 1) throw httpError(`Plusieurs devis portent le n° ${number}.`, 409);
  return found.docs[0].ref;
};
