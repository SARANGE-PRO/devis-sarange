// Date du devis choisie à la main (rare : devis antidaté ou postdaté).
// Stockée dans le payload sous `issueDateOverride` au format « AAAA-MM-JJ ».
// Absente : la date d'émission est l'instant de l'enregistrement, comme avant.

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

const pad = (value) => String(value).padStart(2, '0');

/** Jour local au format « AAAA-MM-JJ » (valeur d'un <input type="date">). */
export const toIssueDateInputValue = (date = new Date()) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

/** « AAAA-MM-JJ » valide (jour réel), sinon undefined. */
export const normalizeIssueDateOverride = (value) => {
  if (typeof value !== 'string') return undefined;
  const match = ISO_DAY.exec(value.trim());
  if (!match) return undefined;
  const [, year, month, day] = match.map(Number);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return undefined;
  }
  return value.trim();
};

/**
 * Instant d'émission : le jour choisi à l'heure courante (le numéro DV-… suit
 * cet instant), sinon maintenant.
 */
export const resolveIssuanceDate = (override, now = new Date()) => {
  const normalized = normalizeIssueDateOverride(override);
  if (!normalized) return new Date(now.getTime());
  const [year, month, day] = normalized.split('-').map(Number);
  return new Date(year, month - 1, day, now.getHours(), now.getMinutes(), now.getSeconds());
};
