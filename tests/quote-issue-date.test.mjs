import assert from 'node:assert/strict';
import {
  normalizeIssueDateOverride,
  resolveIssuanceDate,
  toIssueDateInputValue,
} from '../lib/quote-issue-date.mjs';

const now = new Date(2026, 11, 13, 14, 37, 12);

assert.equal(toIssueDateInputValue(now), '2026-12-13');
assert.equal(toIssueDateInputValue(new Date(2026, 0, 5)), '2026-01-05');

assert.equal(normalizeIssueDateOverride('2026-11-02'), '2026-11-02');
assert.equal(normalizeIssueDateOverride(' 2026-11-02 '), '2026-11-02');
assert.equal(normalizeIssueDateOverride('2026-02-30'), undefined);
assert.equal(normalizeIssueDateOverride('02/11/2026'), undefined);
assert.equal(normalizeIssueDateOverride(''), undefined);
assert.equal(normalizeIssueDateOverride(undefined), undefined);
assert.equal(normalizeIssueDateOverride(20261102), undefined);

// Sans date choisie : maintenant.
assert.equal(resolveIssuanceDate(undefined, now).getTime(), now.getTime());
assert.equal(resolveIssuanceDate('n importe quoi', now).getTime(), now.getTime());

// Date choisie : ce jour-là, à l'heure courante.
const backdated = resolveIssuanceDate('2026-11-02', now);
assert.equal(backdated.getFullYear(), 2026);
assert.equal(backdated.getMonth(), 10);
assert.equal(backdated.getDate(), 2);
assert.equal(backdated.getHours(), 14);
assert.equal(backdated.getMinutes(), 37);

console.log('quote-issue-date : OK');
