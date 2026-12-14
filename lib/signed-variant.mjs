/**
 * signed-variant.mjs — module PUR
 * ─────────────────────────────────────────────────────────────────────────────
 * Option signée d'un devis, enregistrée à CHAQUE signature dans la session
 * (`signature.selectedVariantId` / `selectedVariantTotalTTC`) puis recopiée
 * dans `signatureWorkflow` du devis : l'application de facturation
 * (sarange-finances) et lib/invoicing-freeze.mjs (signedTotalTTCCentsOf) y
 * lisent l'option à facturer et son TTC signé (en euros).
 *
 *  - Envoi multi-options : l'option choisie par le client à la signature.
 *  - Devis à options envoyé en UNE seule (PDF mono) : l'option dont le PDF
 *    est issu, transmise par le poste à l'envoi (`sentVariantId`), vérifiée
 *    puis notée sur la session (`document.sentVariantId`) ; à la signature,
 *    avec le TTC du PDF signé. Pas de nom : les e-mails « Configuration
 *    retenue » restent réservés aux envois multi-options.
 *  - Devis sans options : rien (une seule façon de le facturer).
 *
 * Jamais deviné (option active, seule option…) : une option fausse ferait
 * facturer d'autres lignes que celles signées. Sans option, la facturation
 * retient celle qui retombe sur le TTC signé.
 *
 * Et le contenu d'un envoi mono depuis la liste « Mes devis » : un devis à
 * options n'a plus de lignes à la racine du payload (celles qui y restent
 * sont d'anciens enregistrements, ex. DV-263341036 et DV-263341452 signés
 * sur ce contenu périmé) : on envoie celui de l'option.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const cleanId = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

const isVariantsPayload = (payload) => payload?.variantsMode === true && Array.isArray(payload?.variants);

/**
 * Option envoyée, à noter sur la session : celle transmise par le poste si
 * elle existe sur le devis, et seulement pour un envoi mono d'un devis à
 * options. null sinon.
 * @param {{ payload?: object, sentVariantId?: string, multiVariantSend?: boolean }} input
 */
export const resolveSentVariantId = ({ payload, sentVariantId, multiVariantSend = false } = {}) => {
  if (multiVariantSend || !isVariantsPayload(payload)) return null;
  const id = cleanId(sentVariantId);
  return id && payload.variants.some((variant) => cleanId(variant?.id) === id) ? id : null;
};

// Envoi et PDF refusés depuis la liste : le PDF partirait vide (ou, pour un
// devis à options sans option, avec les lignes périmées de la racine).
export const NO_OPTION_MESSAGE =
  "Devis à options sans aucune option : ouvrez-le pour ajouter une option avant de l'envoyer ou de télécharger le PDF.";
export const EMPTY_OPTION_MESSAGE =
  "L'option de ce devis ne contient aucune ligne : ouvrez-le pour ajouter des lignes avant de l'envoyer ou de télécharger le PDF.";

const EMPTY_CONTENT = { multiple: false, sentVariantId: null, cartItems: [], tvaRate: 10, quoteSettings: null };

/**
 * Contenu d'un envoi mono (PDF unique) depuis un devis enregistré.
 * `variants` : getQuoteVariants(payload) (lib/quote-cloud).
 *  - devis sans options : les champs racine, tels quels ;
 *  - devis à UNE option : le contenu de cette option et son id ;
 *  - devis à plusieurs options : { multiple: true } (envoi depuis le devis
 *    ouvert : PDF comparatif, option choisie à la signature).
 *  - devis à options sans option, ou à une option sans ligne :
 *    `blockedMessage` renseigné, rien à envoyer. getQuoteVariants renvoie une
 *    option virtuelle tirée de la racine quand `variants` est vide : on lit
 *    donc `payload.variants`, pas `variants`.
 */
export const getMonoSendContent = (payload, variants) => {
  if (!isVariantsPayload(payload)) {
    return {
      multiple: false,
      sentVariantId: null,
      cartItems: Array.isArray(payload?.cartItems) ? payload.cartItems : [],
      // `??` et non `||` : une TVA à 0 % (autoliquidation) est valide.
      tvaRate: payload?.tvaRate ?? 10,
      quoteSettings: payload?.quoteSettings || null,
      blockedMessage: null,
    };
  }
  if (payload.variants.length === 0) return { ...EMPTY_CONTENT, blockedMessage: NO_OPTION_MESSAGE };
  const list = Array.isArray(variants) ? variants : [];
  if (list.length !== 1) return { ...EMPTY_CONTENT, multiple: list.length > 1, blockedMessage: null };
  const [variant] = list;
  const cartItems = Array.isArray(variant?.cartItems) ? variant.cartItems : [];
  return {
    multiple: false,
    sentVariantId: cleanId(variant?.id) || null,
    cartItems,
    tvaRate: variant?.tvaRate ?? 10,
    quoteSettings: variant?.quoteSettings || null,
    blockedMessage: cartItems.length === 0 ? EMPTY_OPTION_MESSAGE : null,
  };
};

/**
 * Champs `signature.selectedVariant*` à enregistrer sur la session signée.
 * @param {object} session  session de signature (avant signature)
 * @param {object|null} chosenVariant  option choisie (envoi multi-options)
 */
export const signedVariantFields = (session, chosenVariant = null) => {
  if (chosenVariant) {
    return {
      selectedVariantId: cleanId(chosenVariant.id) || null,
      selectedVariantName: chosenVariant.name || null,
      selectedVariantTotalTTC: Number(chosenVariant.totalTTC || 0),
    };
  }
  const sentId = cleanId(session?.document?.sentVariantId);
  const total = Number(session?.quote?.totalTTC);
  return {
    selectedVariantId: sentId || null,
    selectedVariantName: null,
    selectedVariantTotalTTC: sentId && Number.isFinite(total) && total > 0 ? total : null,
  };
};
