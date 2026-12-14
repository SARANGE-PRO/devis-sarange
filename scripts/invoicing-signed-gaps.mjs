// Devis SIGNÉS dont les lignes facturables ne sont pas figées (invoicingSigned) :
// recalcul aux conditions de prix du jour de la signature, dans l'ordre :
// catalogue enregistré avec le devis, lignes déjà calculées par un poste,
// catalogue actuel du compte, catalogue par défaut (lib/invoicing-conditions.js).
// Liste ceux qui retombent au centime sur le TTC signé et ceux qui restent en
// écart sur tous les essais (à facturer autrement dans SARANGE Finances).
//
// Identifiants : ceux de l'utilisateur (Application Default Credentials) :
//   gcloud auth application-default login
// Projet : sarange-pro (ou --project <id>).
//
// 1. LECTURE SEULE (par défaut, aucune écriture en base) :
//   node --import ./tests/helpers/register-alias.mjs scripts/invoicing-signed-gaps.mjs --json ecarts.json
//   … --quote DV-262641538   un seul devis
//
// 2. ÉCRITURE, seulement après relecture de la liste ET accord explicite :
//   node --import ./tests/helpers/register-alias.mjs scripts/invoicing-signed-gaps.mjs --write --from ecarts.json
// N'écrit QUE le champ invoicingSigned, et seulement sur les devis notés
// « retombent au centime » dans la liste relue (--from) qui y retombent encore
// au même TTC signé, avec les mêmes conditions. Rien d'autre n'est modifié.
import { readFileSync, writeFileSync } from 'node:fs';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

import { loadPricingConditions } from '../lib/invoicing-conditions.js';
import { hasCurrentSignedInvoicing, invoicingPatchFor, isQuoteSigned, toIso } from '../lib/invoicing-freeze.mjs';
import { buildInvoicingSnapshot } from '../lib/invoicing-snapshot.js';

const args = process.argv.slice(2);
const argValue = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? String(args[index + 1] || '').trim() : '';
};
const write = args.includes('--write');
const fromPath = argValue('--from');
const jsonPath = argValue('--json');
const onlyQuote = argValue('--quote');
const projectId = argValue('--project') || 'sarange-pro';

// Liste relue (lecture seule précédente) : obligatoire pour écrire.
let reviewed = null;
if (write) {
  if (!fromPath) {
    console.error('--write exige --from <fichier JSON> : la liste produite en lecture seule et relue.');
    process.exit(1);
  }
  const data = JSON.parse(readFileSync(fromPath, 'utf8'));
  if (data?.write !== false || !Array.isArray(data?.rows)) {
    console.error(`${fromPath} n'est pas une liste produite en lecture seule par ce script.`);
    process.exit(1);
  }
  reviewed = new Map(data.rows.filter((row) => row.matched).map((row) => [row.path, row]));
}

const db = getFirestore(initializeApp({ credential: applicationDefault(), projectId }));

const euros = (cents) => (cents == null ? '—' : (cents / 100).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const signedGap = (cents) => (cents == null ? '—' : `${cents > 0 ? '+' : ''}${euros(cents)}`);
const day = (value) => (toIso(value) || '').slice(0, 10).split('-').reverse().join('/');

// Devis de l'application : users/{uid}/quotes/{id} (le groupe « quotes » peut
// contenir d'autres collections du projet).
let snapshot;
try {
  snapshot = onlyQuote
    ? await db.collectionGroup('quotes').where('quoteNumber', '==', onlyQuote).get()
    : await db.collectionGroup('quotes').get();
} catch (error) {
  if (/default credentials/i.test(error?.message || '')) {
    console.error('Identifiants Google absents : lancez « gcloud auth application-default login » (compte ayant accès au projet), puis relancez.');
  } else {
    console.error(`Lecture des devis impossible (projet ${projectId}) : ${error?.message || error}`);
  }
  process.exit(1);
}
const docs = snapshot.docs.filter((doc) => /^users\/[^/]+\/quotes\/[^/]+$/.test(doc.ref.path));

const catalogueCache = new Map();
const rows = [];
const refs = new Map();
let alreadyFrozen = 0;
for (const doc of docs) {
  const quote = { id: doc.id, ...doc.data() };
  if (!isQuoteSigned(quote)) continue;
  if (hasCurrentSignedInvoicing(quote)) {
    alreadyFrozen += 1;
    continue;
  }
  const base = {
    path: doc.ref.path,
    quoteNumber: quote.quoteNumber || '',
    clientName: quote.clientName || '',
    signedAt: day(quote.signatureWorkflow?.signedAt),
  };
  try {
    const conditions = await loadPricingConditions(db, doc.ref, quote, { catalogueCache });
    const result = invoicingPatchFor(quote, buildInvoicingSnapshot, { conditions });
    const check = result.signedCheck || { signedTotalTTCCents: 0, matched: false, conditions: '', attempts: [] };
    const best = check.attempts.filter((attempt) => attempt.gapCents != null).sort((a, b) => Math.abs(a.gapCents) - Math.abs(b.gapCents))[0] || null;
    rows.push({
      ...base,
      signedTotalTTCCents: check.signedTotalTTCCents,
      matched: check.matched,
      conditions: check.conditions,
      bestGapCents: best?.gapCents ?? null,
      bestConditions: best?.conditions || '',
      attempts: check.attempts,
      errors: Object.values(result.invoicing?.variants || {}).flatMap((variant) => variant.errors || []),
    });
    refs.set(doc.ref.path, { ref: doc.ref, invoicingSigned: check.matched ? result.patch?.invoicingSigned || null : null });
  } catch (error) {
    rows.push({ ...base, matched: false, attempts: [], error: error?.message || String(error) });
  }
}

const recovered = rows.filter((row) => row.matched);
const gaps = rows.filter((row) => !row.matched);
console.log(`Projet ${projectId} — devis signés : ${alreadyFrozen + rows.length} — déjà figés : ${alreadyFrozen} — retombent au centime : ${recovered.length} — en écart sur tous les essais : ${gaps.length}`);
if (recovered.length) {
  console.log('\nRetombent au centime (lignes figeables) :');
  for (const row of recovered) console.log(`  ${row.quoteNumber}  signé le ${row.signedAt}  ${row.clientName}  ${euros(row.signedTotalTTCCents)} € TTC  conditions : ${row.conditions}`);
}
if (gaps.length) {
  console.log('\nRestent en écart sur tous les essais (à facturer autrement) :');
  for (const row of gaps) {
    if (row.error) {
      console.log(`  ${row.quoteNumber}  signé le ${row.signedAt}  ${row.clientName}  calcul impossible : ${row.error}`);
      continue;
    }
    const tries = row.attempts.map((attempt) => `${attempt.conditions || '?'} ${signedGap(attempt.gapCents)}`).join(' | ');
    console.log(`  ${row.quoteNumber}  signé le ${row.signedAt}  ${row.clientName}  ${euros(row.signedTotalTTCCents)} € TTC  meilleur écart ${signedGap(row.bestGapCents)} €  [${tries}]${row.errors?.length ? `  erreurs : ${row.errors.join(' ; ')}` : ''}`);
  }
}

if (write) {
  // Seulement ce qui a été relu ET retombe encore pareil : invoicingSigned seul.
  let written = 0;
  const skipped = [];
  for (const row of recovered) {
    const before = reviewed.get(row.path);
    const target = refs.get(row.path);
    if (!before || before.signedTotalTTCCents !== row.signedTotalTTCCents || before.conditions !== row.conditions || !target?.invoicingSigned?.matchesSignedTotal) {
      skipped.push(row.quoteNumber || row.path);
      continue;
    }
    await target.ref.update({ invoicingSigned: target.invoicingSigned });
    written += 1;
  }
  console.log(`\nÉcriture : invoicingSigned figé sur ${written} devis.${skipped.length ? ` Non écrits (absents de la liste relue ou changés depuis) : ${skipped.join(', ')}` : ''}`);
}

if (jsonPath) {
  writeFileSync(jsonPath, `${JSON.stringify({ generatedAt: new Date().toISOString(), projectId, write, alreadyFrozen, rows }, null, 2)}\n`);
  console.log(`\nDétail : ${jsonPath}`);
}
process.exit(0);
