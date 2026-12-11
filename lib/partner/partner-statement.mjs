/**
 * Relevé de commissions VU PAR LE PARTENAIRE : ses devis signés, par mois de
 * signature, avec SA commission et son état (à payer / payée). Rien d'autre
 * que ce que la liste de ses devis lui montre déjà. Module pur.
 */

const round = (value) => Math.round((Number(value) || 0) * 100) / 100;

export const buildPartnerCommissionStatement = (quotes = []) => {
  const signed = quotes
    .filter((quote) => quote?.status === 'signed' && quote.signedAt)
    .sort((left, right) => String(right.signedAt).localeCompare(String(left.signedAt)));

  const months = new Map();
  for (const quote of signed) {
    const key = String(quote.signedAt).slice(0, 7);
    if (!months.has(key)) months.set(key, { month: key, quotes: [], totalHt: 0, commission: 0, paid: 0, due: 0 });
    const month = months.get(key);
    const commission = round(quote.partnerAmount);
    month.quotes.push(quote);
    month.totalHt = round(month.totalHt + (Number(quote.totalHt) || 0));
    month.commission = round(month.commission + commission);
    if (quote.commissionPaidAt) month.paid = round(month.paid + commission);
    else month.due = round(month.due + commission);
  }

  const list = [...months.values()];
  return {
    months: list,
    totals: {
      signedCount: signed.length,
      totalHt: round(list.reduce((sum, month) => sum + month.totalHt, 0)),
      commission: round(list.reduce((sum, month) => sum + month.commission, 0)),
      paid: round(list.reduce((sum, month) => sum + month.paid, 0)),
      due: round(list.reduce((sum, month) => sum + month.due, 0)),
    },
  };
};
