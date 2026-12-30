// Demandes de devis complémentaire du partenaire : saisie, contrôles,
// commission et ligne du relevé.
import assert from 'node:assert/strict';

import {
  PARTNER_REQUEST_DEFAULT_RATE,
  computePartnerRequestCommission,
  describePartnerOfficeQuote,
  getPartnerRequestIssues,
  getPartnerRequestStatus,
  highlightedPartnerRequests,
  partnerRequestToStatementEntry,
  resolvePartnerOfficeAmounts,
  sanitizePartnerRequestInput,
} from '../lib/partner/partner-request.mjs';
import { buildPartnerCommissionStatement } from '../lib/partner/partner-statement.mjs';

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

run('demande : champs connus seulement, bornés, pose explicite', () => {
  const request = sanitizePartnerRequestInput({
    client: { nom: '  Essai\u0007 ', prenom: 'Client', telephone: '06 00 00 00 00', email: 'BOITE@EXEMPLE.TEST', admin: true },
    product: 'Baie coulissante aluminium',
    description: 'Ligne 1\r\nLigne 2\u0000',
    withPose: 'oui',
    status: 'signed',
  });
  assert.deepEqual(request.client, {
    nom: 'Essai',
    prenom: 'Client',
    telephone: '06 00 00 00 00',
    email: 'boite@exemple.test',
    ville: '',
    adresse: '',
  });
  assert.equal(request.description, 'Ligne 1\nLigne 2');
  assert.equal(request.withPose, false);
  assert.equal('status' in request, false);
  assert.equal(sanitizePartnerRequestInput({ description: 'x'.repeat(5000) }).description.length, 3000);
});

run('demande : contrôles avant envoi', () => {
  assert.equal(getPartnerRequestIssues(sanitizePartnerRequestInput({})).length, 4);
  const ok = sanitizePartnerRequestInput({
    client: { nom: 'Essai', email: 'boite@exemple.test' },
    product: 'Porte d’entrée aluminium',
    description: '1 porte 900 x 2150',
  });
  assert.deepEqual(getPartnerRequestIssues(ok), []);
});

run('commission : 15 % par défaut, taux borné, arrondi au centime', () => {
  assert.equal(PARTNER_REQUEST_DEFAULT_RATE, 0.15);
  assert.deepEqual(computePartnerRequestCommission({ baseHt: 1234.567 }), { baseHt: 1234.57, rate: 0.15, amount: 185.19 });
  assert.equal(computePartnerRequestCommission({ baseHt: 1000, rate: 0.9 }).rate, 0.5);
  assert.equal(computePartnerRequestCommission({ baseHt: -50, rate: 0.1 }).amount, 0);
  assert.equal(computePartnerRequestCommission({ baseHt: 1000, rate: 'x' }).rate, 0.15);
});

run('statut inconnu : « Demande envoyée »', () => {
  assert.equal(getPartnerRequestStatus('n-importe').label, 'Demande envoyée');
});

run('relevé : une demande signée s’ajoute aux devis du mois', () => {
  const request = {
    requestId: 'abc123',
    status: 'signed',
    signedAt: '2026-11-20T10:00:00.000Z',
    clientName: 'Client Essai',
    linkedQuoteNumber: 'D-TEST-1',
    product: 'Fenêtres aluminium',
    commission: { baseHt: 4000, rate: 0.15, amount: 600 },
    commissionPaidAt: null,
  };
  const pending = { ...request, requestId: 'def456', status: 'quoted', signedAt: null };
  const quote = { quoteId: 'q1', status: 'signed', signedAt: '2026-11-02T10:00:00.000Z', totalHt: 2000, partnerAmount: 300, commissionPaidAt: '2026-12-01T00:00:00.000Z' };
  const { months, totals } = buildPartnerCommissionStatement([quote, request, pending].map((entry) =>
    entry.requestId ? partnerRequestToStatementEntry(entry) : entry));
  assert.equal(months.length, 1);
  assert.equal(totals.signedCount, 2);
  assert.equal(totals.commission, 900);
  assert.equal(totals.paid, 300);
  assert.equal(totals.due, 600);
  assert.equal(months[0].quotes[0].complementary, true);
});

run('devis SARANGE rattaché : visible une fois envoyé, commission par variante', () => {
  const options = [
    { id: 'a', name: 'Alu', totalHt: 1000, totalTtc: 1055, cost: 400 },
    { id: 'b', name: 'PVC', totalHt: 600, totalTtc: 633 },
  ];
  const state = { exists: true, status: 'sent', quoteNumber: 'DV-1', sentAt: '2026-12-30T18:28:00.000Z', signingUrl: 'secret' };
  const sent = describePartnerOfficeQuote({ state, options, rate: 0.15 });
  assert.deepEqual(sent.options.map((option) => option.commission), [150, 90]);
  // Rien d'interne ni de lien de signature.
  assert.equal(JSON.stringify(sent).includes('secret'), false);
  assert.equal('cost' in sent.options[0], false);

  assert.equal(describePartnerOfficeQuote({ state: { exists: true, status: 'draft' }, options, rate: 0.15 }), null);
  assert.equal(describePartnerOfficeQuote({ state: { exists: false, status: 'deleted' }, options, rate: 0.15 }), null);
  assert.equal(describePartnerOfficeQuote({ state: null, options }), null);

  const signed = describePartnerOfficeQuote({ state: { ...state, status: 'signed', selectedVariantId: 'b' }, options, rate: 0.15 });
  assert.deepEqual(signed.options.map((option) => option.name), ['PVC']);
  // Base fixée par SARANGE : même commission quelle que soit la variante.
  const fixed = describePartnerOfficeQuote({ state, options, rate: 0.1, baseHt: 500 });
  assert.deepEqual(fixed.options.map((option) => option.commission), [50, 50]);
});

run('accueil partenaire : devis SARANGE en avant jusqu’à la commission payée', () => {
  const officeQuote = { status: 'sent' };
  const requests = [
    { requestId: '1', status: 'quoted', officeQuote },
    { requestId: '2', status: 'new', officeQuote: null },
    { requestId: '3', status: 'cancelled', officeQuote },
    { requestId: '4', status: 'signed', officeQuote, commissionPaidAt: '2026-12-30T00:00:00.000Z' },
    { requestId: '5', status: 'signed', officeQuote },
  ];
  assert.deepEqual(highlightedPartnerRequests(requests).map((request) => request.requestId), ['1', '5']);
});

run('montants du devis SARANGE : ceux envoyés, base = variante signée ou active', () => {
  const quote = { totalHT: 1500, totalTTC: 1582.5, payload: { activeVariantId: 'b' } };
  const session = {
    quote: { totalHT: 1400, totalTTC: 1477 },
    document: { variants: [{ id: 'a', name: 'Alu', totalHT: 1000, totalTTC: 1055 }, { id: 'b', name: 'PVC', totalHT: 600, totalTTC: 633 }] },
  };
  const sent = resolvePartnerOfficeAmounts({ quote, session, state: { exists: true, status: 'sent' } });
  assert.deepEqual(sent.options.map((option) => option.totalTtc), [1055, 633]);
  assert.equal(sent.baseHt, 600);
  assert.equal(resolvePartnerOfficeAmounts({ quote, session, state: { status: 'signed', selectedVariantId: 'a' } }).baseHt, 1000);
  // Sans variantes : total de l'envoi ; modifié depuis ou jamais envoyé : total enregistré.
  const mono = { quote: session.quote, document: { variants: null } };
  assert.equal(resolvePartnerOfficeAmounts({ quote, session: mono, state: { status: 'sent' } }).baseHt, 1400);
  assert.equal(resolvePartnerOfficeAmounts({ quote, session, state: { status: 'draft' } }).baseHt, 1500);
  assert.deepEqual(resolvePartnerOfficeAmounts({ quote: null }), { options: [], baseHt: 0 });
});
