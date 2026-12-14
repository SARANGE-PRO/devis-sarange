/**
 * invoicing-snapshot.js
 * ─────────────────────────────────────────────────────────────────────────────
 * Lignes FACTURABLES d'un devis, figées sur le devis (champ `invoicing`) pour
 * l'application de facturation (sarange-finances), qui ne peut pas refaire le
 * calcul : les prix dépendent du catalogue de CE poste.
 *
 * Même moteur que l'export Sage de l'onglet Compta (lib/sage-export-service.js),
 * donc mêmes montants que le devis affiché et le PDF : remises nettes,
 * commission redistribuée, pose par unité, TVA par ligne, désignation
 * technique complète. Une entrée par variante : la facture prendra celle que
 * le client a retenue à la signature.
 *
 * Écrit à chaque enregistrement du devis (le contenu signé est celui du
 * dernier enregistrement : un devis signé est verrouillé), et pour les devis
 * déjà signés par « Préparer la facturation » dans l'onglet Compta.
 * sarange-finances recontrôle le total TTC signé au centime avant de facturer.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { runWithCatalogue } from '@/lib/catalogue-scope';
import { SENT_CONTENT_VARIANT_ID, sentWithoutVariants } from '@/lib/invoicing-freeze.mjs';
import { getQuoteVariants } from '@/lib/quote-cloud';
import { buildSageExportModelForQuote } from '@/lib/sage-export-service';
import { normalizeComptaSettings } from '@/lib/sage-export.mjs';

export const INVOICING_SNAPSHOT_VERSION = 1;

/** Où le calcul a été fait : poste (navigateur, catalogue du poste) ou serveur. */
const computedBy = () => (typeof window !== 'undefined' ? 'poste' : 'serveur');

const toCents = (value) => Math.round((Number(value) || 0) * 100);

const variantLines = (quote, variant) => {
  // Réglages par défaut (pas ceux du poste) : la facture ne dépend pas du
  // paramétrage local de l'export Sage. Désignation complète, sans limite.
  const settings = normalizeComptaSettings({ maxDesignationLength: 0 });
  const forced = {
    ...quote,
    signatureWorkflow: { ...(quote?.signatureWorkflow || {}), selectedVariantId: variant.id },
  };
  const model = buildSageExportModelForQuote(forced, settings);
  const items = new Map((variant.cartItems || []).map((item) => [item?.id, item]));
  // Erreurs propres à l'import Sage (code article, référence, date de pièce) : sans objet pour une facture.
  const SAGE_ONLY = new Set(['missing-article', 'external-id-missing', 'invalid-piece-date']);
  const blocking = model.errors.filter((issue) => !SAGE_ONLY.has(issue.code));
  return {
    name: variant.name || '',
    lines: model.lines.map((line) => {
      const remise = Number(items.get(line.itemId)?.remise) || 0;
      return {
        designation: line.designationFull || line.designation,
        quantity: line.quantity,
        unitPriceHTCents: toCents(line.unitPriceHT),
        lineHTCents: toCents(line.lineHT),
        vatRate: line.regimeId === 'autoliquidation' ? 0 : line.tvaRate,
        regime: line.regimeId === 'autoliquidation' ? 'autoliquidation' : 'standard',
        nature: line.nature || '',
        // Remise accordée (mention obligatoire sur la facture), hors pose.
        discountPercent: line.nature !== 'pose' && remise > 0 && remise < 100 ? remise : 0,
      };
    }),
    totalHTCents: toCents(model.totals.totalHT),
    totalVATCents: toCents(model.totals.totalTva),
    totalTTCCents: toCents(model.totals.totalTTC),
    valid: blocking.length === 0,
    errors: blocking.map((issue) => issue.message),
  };
};

/**
 * `quote` : devis sérialisé (id, quoteNumber, payload, signatureWorkflow).
 * `condition` (serveur) : { id, catalogue } — catalogue de prix à appliquer
 * (voir lib/invoicing-conditions.js) ; absent côté serveur : catalogue par
 * défaut. Dans le navigateur : toujours le catalogue du poste.
 * Retourne le champ `invoicing` à écrire, ou null si rien n'est calculable.
 */
export const buildInvoicingSnapshot = (quote, condition = null) => {
  const variants = getQuoteVariants(quote?.payload || {});
  if (!variants.length) return null;
  // Serveur : catalogue `condition.catalogue`, un calcul à la fois
  // (lib/catalogue-scope.js). Poste : son propre catalogue.
  const out = runWithCatalogue(condition?.catalogue || null, () => {
    const lines = {};
    for (const variant of variants) {
      // Variante vide (devis en cours de saisie) : rien à facturer.
      if (!variant?.id || !(variant.cartItems || []).length) continue;
      try {
        lines[variant.id] = variantLines(quote, variant);
      } catch (error) {
        lines[variant.id] = { name: variant.name || '', lines: [], valid: false, errors: [error?.message || 'Calcul impossible.'] };
      }
    }
    // Devis à variantes envoyé et signé comme un devis simple : le PDF signé
    // vient des champs racine du devis (cartItems, tvaRate, quoteSettings),
    // qui peuvent ne correspondre à aucune variante. Ce contenu est calculé à
    // part ; il n'est retenu que s'il retombe au centime sur le TTC signé.
    if (sentWithoutVariants(quote)) {
      const payload = quote.payload;
      try {
        lines[SENT_CONTENT_VARIANT_ID] = variantLines(
          { ...quote, payload: { ...payload, variantsMode: false } },
          { id: SENT_CONTENT_VARIANT_ID, name: 'Contenu envoyé pour signature', cartItems: payload.cartItems }
        );
      } catch (error) {
        lines[SENT_CONTENT_VARIANT_ID] = { name: 'Contenu envoyé pour signature', lines: [], valid: false, errors: [error?.message || 'Calcul impossible.'] };
      }
    }
    return lines;
  });
  if (!Object.keys(out).length) return null;
  return {
    v: INVOICING_SNAPSHOT_VERSION,
    quoteNumber: quote?.quoteNumber || quote?.signatureWorkflow?.quoteNumber || '',
    computedAt: new Date().toISOString(),
    computedBy: computedBy(),
    ...(condition?.id ? { conditions: condition.id } : {}),
    variants: out,
  };
};
