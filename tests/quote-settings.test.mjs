import assert from 'node:assert/strict';
import {
  buildPaymentTermsForPdf,
  buildPaymentTermsSentence,
  getDeliveryDelayLabel,
  getPaymentMilestones,
  getPaymentPlanValidation,
  getPaymentScheduleValidation,
  getQuoteValidityEndDate,
  getValidityLabel,
  getValidityMonthsOptions,
  hasDeliveryServiceLine,
  isCustomValidity,
  normalizeQuoteSettings,
} from '../lib/quote-settings.mjs';

const run = (name, fn) => {
  try {
    fn();
    console.log(`OK - ${name}`);
  } catch (error) {
    console.error(`KO - ${name}`);
    throw error;
  }
};

run('normalise les reglages par defaut', () => {
  const settings = normalizeQuoteSettings();

  assert.equal(settings.paymentMode, 'standard');
  assert.equal(settings.standardDepositPercent, 50);
  assert.equal(settings.deliveryDelayPreset, '4/6 semaines');
  assert.equal(settings.validityMonths, 1);
});

run("propose les durees de validite 1, 2 et 3 mois", () => {
  assert.deepEqual(getValidityMonthsOptions(), [1, 2, 3]);
});

run('normalise la duree de validite de l offre', () => {
  assert.equal(normalizeQuoteSettings({ validityMonths: 2 }).validityMonths, 2);
  assert.equal(normalizeQuoteSettings({ validityMonths: 3 }).validityMonths, 3);
  // Duree libre (« Autre ») : de 1 a 24 mois.
  assert.equal(normalizeQuoteSettings({ validityMonths: 6 }).validityMonths, 6);
  assert.equal(normalizeQuoteSettings({ validityMonths: 12 }).validityMonths, 12);
  assert.equal(normalizeQuoteSettings({ validityMonths: 24 }).validityMonths, 24);
  assert.equal(normalizeQuoteSettings({ validityMonths: '4' }).validityMonths, 4);
  // Saisies invalides ou hors bornes -> defaut 1 mois.
  assert.equal(normalizeQuoteSettings({ validityMonths: 0 }).validityMonths, 1);
  assert.equal(normalizeQuoteSettings({ validityMonths: -2 }).validityMonths, 1);
  assert.equal(normalizeQuoteSettings({ validityMonths: 25 }).validityMonths, 1);
  assert.equal(normalizeQuoteSettings({ validityMonths: 'abc' }).validityMonths, 1);
});

run('normalise une duree de validite en jours', () => {
  assert.equal(normalizeQuoteSettings().validityDays, null);
  assert.equal(normalizeQuoteSettings({ validityDays: 15 }).validityDays, 15);
  assert.equal(normalizeQuoteSettings({ validityDays: '45' }).validityDays, 45);
  assert.equal(normalizeQuoteSettings({ validityDays: 365 }).validityDays, 365);
  // Vide, 0 ou hors bornes -> pas de duree en jours (retour aux mois).
  assert.equal(normalizeQuoteSettings({ validityDays: '' }).validityDays, null);
  assert.equal(normalizeQuoteSettings({ validityDays: 0 }).validityDays, null);
  assert.equal(normalizeQuoteSettings({ validityDays: 366 }).validityDays, null);
  assert.equal(normalizeQuoteSettings({ validityDays: 'abc' }).validityDays, null);
});

run("genere le libelle de validite affiche sur le devis", () => {
  assert.equal(getValidityLabel(), '1 mois');
  assert.equal(getValidityLabel({ validityMonths: 3 }), '3 mois');
  assert.equal(getValidityLabel({ validityMonths: 6 }), '6 mois');
  assert.equal(getValidityLabel({ validityDays: 15 }), '15 jours');
  assert.equal(getValidityLabel({ validityDays: 1 }), '1 jour');
  // La duree en jours prime sur les mois.
  assert.equal(getValidityLabel({ validityMonths: 3, validityDays: 10 }), '10 jours');
});

run('repere une duree hors boutons rapides (champ « Autre »)', () => {
  assert.equal(isCustomValidity(), false);
  assert.equal(isCustomValidity({ validityMonths: 2 }), false);
  assert.equal(isCustomValidity({ validityMonths: 6 }), true);
  assert.equal(isCustomValidity({ validityMonths: 1, validityDays: 30 }), true);
});

run("calcule la fin de validite de l offre (mois ou jours)", () => {
  const iso = (date) => date.toISOString().slice(0, 10);
  const issued = new Date(2026, 11, 22, 12);
  assert.equal(iso(getQuoteValidityEndDate(issued)), iso(new Date(2027, 0, 22, 12)));
  assert.equal(
    iso(getQuoteValidityEndDate(issued, { validityMonths: 6 })),
    iso(new Date(2027, 5, 22, 12))
  );
  assert.equal(
    iso(getQuoteValidityEndDate(issued, { validityMonths: 2, validityDays: 15 })),
    iso(new Date(2027, 0, 6, 12))
  );
  // Chaine ISO (page de signature) et date d'emission non modifiee.
  assert.equal(
    iso(getQuoteValidityEndDate(issued.toISOString(), { validityDays: 10 })),
    iso(new Date(2027, 0, 1, 12))
  );
  assert.equal(iso(issued), iso(new Date(2026, 11, 22, 12)));
  // Ancienne session sans duree : 1 mois.
  assert.equal(
    iso(getQuoteValidityEndDate(issued, { validityMonths: undefined })),
    iso(new Date(2027, 0, 22, 12))
  );
  assert.equal(getQuoteValidityEndDate(null, { validityDays: 10 }), null);
  assert.equal(getQuoteValidityEndDate('pas une date'), null);
});

run("valide un echeancier personnalise dont la somme est egale a 100", () => {
  const validation = getPaymentScheduleValidation({
    paymentMode: 'schedule',
    customSignaturePercent: 40,
    customOpeningPercent: 30,
    customBalancePercent: 30,
  });

  assert.equal(validation.isValid, true);
  assert.equal(validation.totalPercent, 100);
});

run("calcule les montants TTC d'un acompte standard a 40%", () => {
  const milestones = getPaymentMilestones(
    {
      paymentMode: 'standard',
      standardDepositPercent: 40,
    },
    1234.56
  );

  assert.deepEqual(
    milestones.map(({ label, percent, amountTTC, dueLabel }) => ({
      label,
      percent,
      amountTTC,
      dueLabel,
    })),
    [
      {
        label: 'Acompte',
        percent: 40,
        amountTTC: 493.82,
        dueLabel: 'À la commande',
      },
      {
        label: 'Solde',
        percent: 60,
        amountTTC: 740.74,
        dueLabel: "À l'achèvement",
      },
    ]
  );
});

run("retourne le texte libre de delai lorsqu'il est personnalise", () => {
  const label = getDeliveryDelayLabel({
    deliveryDelayMode: 'custom',
    deliveryDelayCustom: 'Livraison prevue mi-juillet',
  });

  assert.equal(label, 'Livraison prevue mi-juillet');
});

run("genere une phrase de reglement adaptee a l'echeancier personnalise", () => {
  const sentence = buildPaymentTermsSentence({
    paymentMode: 'schedule',
    customSignaturePercent: 35,
    customOpeningPercent: 25,
    customBalancePercent: 40,
  });

  assert.equal(
    sentence,
    "Règlement selon échéancier personnalisé : 35% à la signature, 25% à l'ouverture de chantier, 40% à l'achèvement."
  );
});

run("genere une phrase de reglement standard avec l'option au metre", () => {
  const sentence = buildPaymentTermsSentence({
    paymentMode: 'standard',
    standardDepositPercent: 40,
  });

  assert.equal(
    sentence,
    "Règlement d'un acompte de 40% par virement à la commande ou, si un métré SARANGE est prévu, par chèque ou virement lors de la prise de côtes, puis solde de 60% à l'achèvement."
  );
});

run('accepte le mode fabricationPose et rejette les modes inconnus', () => {
  assert.equal(
    normalizeQuoteSettings({ paymentMode: 'fabricationPose' }).paymentMode,
    'fabricationPose'
  );
  assert.equal(normalizeQuoteSettings({ paymentMode: 'nimporte' }).paymentMode, 'standard');
  // Declencheurs : id inconnu -> defaut de l'etape.
  assert.equal(
    normalizeQuoteSettings({ customStep2TriggerId: 'selon-avancement' }).customStep2TriggerId,
    'ouverture-chantier'
  );
  assert.equal(
    normalizeQuoteSettings({ contractTypeOverride: 'AVEC_POSE' }).contractTypeOverride,
    'AVEC_POSE'
  );
  assert.equal(
    normalizeQuoteSettings({ contractTypeOverride: 'peut-etre' }).contractTypeOverride,
    'auto'
  );
});

run("calcule l'echeancier fabrication/pose depuis la ventilation", () => {
  const breakdown = {
    fabrication: { totalHT: 0, tva: 0, totalTTC: 8000 },
    chantier: { totalHT: 0, tva: 0, totalTTC: 2000 },
    hasChantier: true,
  };
  const milestones = getPaymentMilestones({ paymentMode: 'fabricationPose' }, 10000, breakdown);

  assert.deepEqual(
    milestones.map(({ label, amountTTC, dueLabel }) => ({ label, amountTTC, dueLabel })),
    [
      { label: 'Acompte', amountTTC: 5000, dueLabel: 'À la commande' },
      {
        label: 'Solde fabrication et fournitures',
        amountTTC: 3000,
        dueLabel:
          "À l'achèvement de la fabrication et à réception de la facture correspondante",
      },
      {
        label: 'Prestations de chantier',
        amountTTC: 2000,
        dueLabel: "À l'achèvement de la pose et à réception de la facture correspondante",
      },
    ]
  );
  // echeance 1 + echeance 2 + echeance 3 = total TTC.
  const sum = milestones.reduce((acc, milestone) => acc + milestone.amountTTC, 0);
  assert.equal(Math.round(sum * 100) / 100, 10000);
});

run("affecte l'ecart d'arrondi de l'echeancier fabrication/pose a la derniere echeance", () => {
  const breakdown = {
    fabrication: { totalHT: 0, tva: 0, totalTTC: 800.01 },
    chantier: { totalHT: 0, tva: 0, totalTTC: 200 },
    hasChantier: true,
  };
  const milestones = getPaymentMilestones({ paymentMode: 'fabricationPose' }, 1000.01, breakdown);
  const sum = milestones.reduce((acc, milestone) => acc + milestone.amountTTC, 0);
  assert.equal(Math.round(sum * 100) / 100, 1000.01);
});

run('bloque une echeance 2 negative (acompte superieur a la part fabrication)', () => {
  const breakdown = {
    fabrication: { totalHT: 0, tva: 0, totalTTC: 4000 },
    chantier: { totalHT: 0, tva: 0, totalTTC: 6000 },
    hasChantier: true,
  };
  const milestones = getPaymentMilestones({ paymentMode: 'fabricationPose' }, 10000, breakdown);
  // Le montant negatif reste VISIBLE (pas d'ecretage silencieux)…
  assert.equal(milestones[1].amountTTC, -1000);
  // …et la validation bloque la generation du devis.
  const validation = getPaymentPlanValidation(
    { paymentMode: 'fabricationPose' },
    { totalTTC: 10000, breakdown }
  );
  assert.equal(validation.isValid, false);
  assert.ok(validation.errors.some((error) => error.includes('échéance 2 négative')));
});

run('reserve l echeancier fabrication/pose aux devis avec prestations chantier', () => {
  const breakdown = {
    fabrication: { totalHT: 0, tva: 0, totalTTC: 10000 },
    chantier: { totalHT: 0, tva: 0, totalTTC: 0 },
    hasChantier: false,
  };
  const validation = getPaymentPlanValidation(
    { paymentMode: 'fabricationPose' },
    { totalTTC: 10000, breakdown }
  );
  assert.equal(validation.isValid, false);
});

run('sans ventilation, fabricationPose retombe sur un 50/50 defensif (acompte fiable)', () => {
  const milestones = getPaymentMilestones({ paymentMode: 'fabricationPose' }, 1000);
  assert.equal(milestones.length, 2);
  assert.equal(milestones[0].amountTTC, 500);
  assert.equal(milestones[0].dueLabel, 'À la commande');
});

run('refuse un declencheur « Autre » vide et accepte un declencheur precis', () => {
  const invalid = getPaymentPlanValidation({
    paymentMode: 'schedule',
    customSignaturePercent: 40,
    customOpeningPercent: 30,
    customBalancePercent: 30,
    customStep2TriggerId: 'autre',
    customStep2TriggerText: '',
  });
  assert.equal(invalid.isValid, false);

  const valid = getPaymentPlanValidation({
    paymentMode: 'schedule',
    customSignaturePercent: 40,
    customOpeningPercent: 30,
    customBalancePercent: 30,
    customStep2TriggerId: 'autre',
    customStep2TriggerText: 'À la fin du lot menuiseries du bâtiment A',
  });
  assert.equal(valid.isValid, true);
});

run('la phrase de reglement reprend les declencheurs choisis', () => {
  const sentence = buildPaymentTermsSentence({
    paymentMode: 'schedule',
    customSignaturePercent: 30,
    customOpeningPercent: 40,
    customBalancePercent: 30,
    customStep1TriggerId: 'commande',
    customStep2TriggerId: 'fin-fabrication',
    customStep3TriggerId: 'fin-pose',
  });

  assert.equal(
    sentence,
    "Règlement selon échéancier personnalisé : 30% à la commande, 40% à l'achèvement de la fabrication et à réception de la facture correspondante, 30% à l'achèvement de la pose et à réception de la facture correspondante."
  );
});

run("detecte le service Livraison dans le panier (jamais le forfait deplacement)", () => {
  assert.equal(hasDeliveryServiceLine([{ productId: 'livraison' }]), true);
  assert.equal(hasDeliveryServiceLine([{ productId: 'forfait-deplacement' }]), false);
  assert.equal(hasDeliveryServiceLine([]), false);
  assert.equal(hasDeliveryServiceLine(null), false);
});

run("mode 100% a la commande : reconnu, jamais par defaut", () => {
  assert.equal(normalizeQuoteSettings({ paymentMode: 'fullPrepaid' }).paymentMode, 'fullPrepaid');
  // Jamais d'office : les defauts restent sur l'acompte standard.
  assert.equal(normalizeQuoteSettings().paymentMode, 'standard');
});

run("mode 100% a la commande : une seule echeance de la totalite TTC", () => {
  const milestones = getPaymentMilestones({ paymentMode: 'fullPrepaid' }, 1234.56);

  assert.equal(milestones.length, 1);
  assert.equal(milestones[0].percent, 100);
  assert.equal(milestones[0].amountTTC, 1234.56);
  assert.equal(milestones[0].dueLabel, 'À la commande');
});

run("mode 100% a la commande : phrase de reglement dediee", () => {
  assert.equal(
    buildPaymentTermsSentence({ paymentMode: 'fullPrepaid' }),
    'Règlement de la totalité du montant TTC (100%) par virement à la commande.'
  );

  // Le bloc PDF ne parle plus d'acompte : il n'en existe pas dans ce mode.
  const pdfTerms = buildPaymentTermsForPdf({ paymentMode: 'fullPrepaid' }).join('\n');
  assert.ok(pdfTerms.includes('encaissement effectif du règlement intégral prévu à la commande'));
  assert.ok(!pdfTerms.includes("de l'acompte"));
  const standardTerms = buildPaymentTermsForPdf({ paymentMode: 'standard' }).join('\n');
  assert.ok(standardTerms.includes("encaissement effectif de l'acompte"));
});

run("mode 100% a la commande : exige le service Livraison au devis", () => {
  const settings = { paymentMode: 'fullPrepaid' };

  const sansLivraison = getPaymentPlanValidation(settings, null, [{ productId: 'fenetre' }]);
  assert.equal(sansLivraison.isValid, false);
  assert.match(sansLivraison.errors[0], /service Livraison/);

  const avecLivraison = getPaymentPlanValidation(settings, null, [
    { productId: 'fenetre' },
    { productId: 'livraison' },
  ]);
  assert.equal(avecLivraison.isValid, true);

  // Retro-compatibilite : sans cartItems fournis (anciens appelants), pas de blocage.
  assert.equal(getPaymentPlanValidation(settings, null).isValid, true);
});

run('les conditions de reglement du PDF ne promettent plus « garantis 10 ans »', () => {
  const terms = buildPaymentTermsForPdf({ paymentMode: 'standard' }).join('\n');
  assert.ok(!terms.includes('garantis 10 ans'));
  assert.ok(terms.includes('suivi après-vente'));
  assert.ok(terms.includes('crédit effectif du compte bancaire de SARANGE'));
  assert.ok(!terms.toLowerCase().includes('arrhes'));
});

run('vente Ange : marqueur interne, décoché par défaut et sur les anciens devis', () => {
  assert.equal(normalizeQuoteSettings().venteAnge, false);
  assert.equal(normalizeQuoteSettings({}).venteAnge, false);
  assert.equal(normalizeQuoteSettings({ venteAnge: true }).venteAnge, true);
  assert.equal(normalizeQuoteSettings({ venteAnge: 'oui' }).venteAnge, false);
  assert.equal(normalizeQuoteSettings({ venteAnge: 1 }).venteAnge, false);
  // Aucun effet sur les textes du devis.
  const avec = buildPaymentTermsForPdf({ paymentMode: 'standard', venteAnge: true }).join('\n');
  const sans = buildPaymentTermsForPdf({ paymentMode: 'standard', venteAnge: false }).join('\n');
  assert.equal(avec, sans);
});

run('vente Ange : commission saisie librement, nombre au centime ou null', () => {
  assert.equal(normalizeQuoteSettings().venteAngeCommission, null);
  assert.equal(normalizeQuoteSettings({ venteAngeCommission: '' }).venteAngeCommission, null);
  assert.equal(normalizeQuoteSettings({ venteAngeCommission: '1 234,567' }).venteAngeCommission, 1234.57);
  assert.equal(normalizeQuoteSettings({ venteAngeCommission: 850 }).venteAngeCommission, 850);
  assert.equal(normalizeQuoteSettings({ venteAngeCommission: -5 }).venteAngeCommission, null);
  assert.equal(normalizeQuoteSettings({ venteAngeCommission: 'abc' }).venteAngeCommission, null);
  // Aucun effet sur les textes du devis.
  const avec = buildPaymentTermsForPdf({ paymentMode: 'standard', venteAngeCommission: 500 }).join('\n');
  const sans = buildPaymentTermsForPdf({ paymentMode: 'standard' }).join('\n');
  assert.equal(avec, sans);
});

console.log('Tous les tests de reglages de devis ont reussi.');
