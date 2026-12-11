// Demandes de devis complémentaire du partenaire : saisie, contrôles,
// commission et ligne du relevé.
import assert from 'node:assert/strict';

import {
  PARTNER_REQUEST_DEFAULT_RATE,
  computePartnerRequestCommission,
  getPartnerRequestIssues,
  getPartnerRequestStatus,
  partnerRequestToStatementEntry,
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
