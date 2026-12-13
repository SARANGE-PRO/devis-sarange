// Adresse de SARANGE Finances (factures, acomptes, bons de commande, encaissements).
// NEXT_PUBLIC_FINANCES_URL la remplace si l'app change d'adresse.
export const FINANCES_URL = String(process.env.NEXT_PUBLIC_FINANCES_URL || 'https://sarange-finances.vercel.app').replace(/\/+$/, '');

/** Fiche d'un devis dans Finances (ses pièces, ce qui reste à facturer) ; sans n°, la liste de tous les devis. */
export const financesQuoteUrl = (quoteNumber = '') => {
  const number = String(quoteNumber || '').trim();
  return number ? `${FINANCES_URL}/affaires/${encodeURIComponent(number)}` : `${FINANCES_URL}/factures?vue=tous-devis`;
};
