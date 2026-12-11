/**
 * Suivi d'un devis partenaire après signature, tenu par SARANGE dans
 * l'espace d'administration et lu par le partenaire pour renseigner son
 * client. Module pur.
 */

export const PARTNER_FOLLOW_UP_STEPS = Object.freeze([
  { id: 'deposit', label: 'Acompte reçu' },
  { id: 'measure', label: 'Métrage fait' },
  { id: 'production', label: 'En fabrication' },
  { id: 'delivered', label: 'Posé / livré' },
]);

const STEP_IDS = new Set(PARTNER_FOLLOW_UP_STEPS.map((step) => step.id));

export const isPartnerFollowUpStep = (id) => STEP_IDS.has(String(id));

/** Étapes franchies, dans l'ordre, avec leur date (ISO) ; étape en cours. */
export const describePartnerFollowUp = (followUp = {}) => {
  const steps = PARTNER_FOLLOW_UP_STEPS.map((step) => ({
    ...step,
    doneAt: typeof followUp?.[step.id] === 'string' ? followUp[step.id] : null,
  }));
  const done = steps.filter((step) => step.doneAt);
  return { steps, current: done.length ? done[done.length - 1] : null };
};
