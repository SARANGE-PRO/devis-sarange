/**
 * Variantes d'un devis partenaire (« avec ou sans pose », autre teinte, autres
 * quantités…) : chaque variante a sa propre saisie, chiffrée par le serveur ;
 * le client choisit la sienne à la signature (même mécanisme qu'au bureau).
 * Le client du devis est commun à toutes les variantes. Module pur.
 */

import { abandonedVariantFieldsToPurge } from '../stale-root-fields.mjs';

export const PARTNER_MAX_VARIANTS = 3;

/**
 * Devis partenaire repassé à une seule variante : champs de variantes du
 * payload à retirer en base (même règle qu'au bureau, lib/stale-root-fields.mjs),
 * sous la forme `{ champ: deleteMarker }` à fusionner dans le payload écrit.
 * Rien n'est retiré si la saisie ne demande pas EXPLICITEMENT
 * `variantsMode: false`, si le devis en base n'est pas à variantes, si le
 * nouveau contenu est vide, ou si le devis est signé ou facturé.
 */
export const partnerPayloadDeletions = ({ existingQuote, input, payload, deleteMarker }) =>
  Object.fromEntries(
    abandonedVariantFieldsToPurge({
      storedQuote: existingQuote,
      requestedVariantsMode: isObject(input) ? input.variantsMode : undefined,
      nextPayload: payload,
    }).map((field) => [field, deleteMarker])
  );

export const partnerVariantLetter = (index) => String.fromCharCode(65 + Math.max(0, Math.min(index, 25)));

const cleanName = (value) =>
  String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Saisie reçue → liste de variantes `{ id, name, dossier, details }` (brutes :
 * le chiffrage les assainit). Sans `variants`, la saisie classique
 * `{ dossier, details }` donne une variante unique.
 */
export const sanitizePartnerVariantsInput = (input) => {
  const source = isObject(input) ? input : {};
  const raw =
    Array.isArray(source.variants) && source.variants.length
      ? source.variants.slice(0, PARTNER_MAX_VARIANTS)
      : [{ id: 'var-1', name: '', dossier: source.dossier, details: source.details }];
  const seen = new Set();
  return raw.map((variant, index) => {
    const safe = isObject(variant) ? variant : {};
    let id = /^var-[a-z0-9]{1,12}$/.test(String(safe.id || '')) ? String(safe.id) : `var-${index + 1}`;
    if (seen.has(id)) id = `var-${index + 1}x`;
    seen.add(id);
    return {
      id,
      name: cleanName(safe.name),
      dossier: isObject(safe.dossier) ? safe.dossier : {},
      details: isObject(safe.details) ? safe.details : {},
    };
  });
};

/** Nom affiché d'une variante : le sien, sinon « Variante A ». */
export const partnerVariantName = (variant, index) => cleanName(variant?.name) || `Variante ${partnerVariantLetter(index)}`;

/**
 * Variante qui fait foi dans un dossier enregistré : celle que le client a
 * signée, sinon la première. Un dossier sans variantes (avant leur arrivée)
 * est sa propre variante.
 */
export const pickPartnerVariant = (dossier, selectedVariantId = null) => {
  const list = Array.isArray(dossier?.variants) && dossier.variants.length ? dossier.variants : null;
  if (!list) {
    return {
      id: 'var-1',
      name: '',
      input: dossier?.input || {},
      pricing: dossier?.pricing || null,
      internal: dossier?.internal || null,
      totals: dossier?.totals || null,
      partnerAmount: dossier?.partnerAmount || 0,
      withPose: dossier?.withPose === true,
      voletCount: dossier?.voletCount || 0,
      productCount: dossier?.productCount || 0,
    };
  }
  return list.find((variant) => variant?.id === selectedVariantId) || list[0];
};

/** Saisie complète d'un dossier enregistré, pour le recalculer ou le dupliquer. */
export const storedPartnerInput = (dossier) => {
  const list = Array.isArray(dossier?.variants) && dossier.variants.length ? dossier.variants : null;
  const client = dossier?.client || {};
  if (!list) {
    const input = dossier?.input || {};
    return { client, dossier: input.dossier || {}, details: input.details || {} };
  }
  return {
    client,
    variants: list.map((variant) => ({
      id: variant.id,
      name: variant.name || '',
      dossier: variant.input?.dossier || {},
      details: variant.input?.details || {},
    })),
  };
};
