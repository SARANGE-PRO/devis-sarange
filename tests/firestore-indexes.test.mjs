// Index Firestore déclarés dans le dépôt (firestore.indexes.json, déployé par
// `firebase deploy --only firestore:indexes`). Un index absent de ce fichier
// risque d'être supprimé au prochain déploiement.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const config = JSON.parse(readFileSync(new URL('../firestore.indexes.json', import.meta.url), 'utf8'));
const firebase = JSON.parse(readFileSync(new URL('../firebase.json', import.meta.url), 'utf8'));

assert.equal(firebase.firestore?.indexes, 'firestore.indexes.json', 'firebase.json déclare le fichier d\'index');

// findQuoteRefByNumber (lib/invoicing-server.js) et la reprise de session de
// signature cherchent un devis par n° dans TOUS les comptes :
// collectionGroup('quotes').where('quoteNumber', '==', …). Sans l'index
// croissant en portée « groupe de collections », POST /api/invoicing/prepare
// échoue (FAILED_PRECONDITION) et les devis sans lignes ne se facturent plus.
const override = (config.fieldOverrides || []).find(
  (entry) => entry.collectionGroup === 'quotes' && entry.fieldPath === 'quoteNumber'
);
assert.ok(override, 'exception quotes.quoteNumber présente');
const has = (scope, key, value) => override.indexes.some((index) => index.queryScope === scope && index[key] === value);
assert.ok(has('COLLECTION_GROUP', 'order', 'ASCENDING'), 'croissant, groupe de collections');
// Une exception remplace les index automatiques du champ : garder ceux de la collection.
assert.ok(has('COLLECTION', 'order', 'ASCENDING'));
assert.ok(has('COLLECTION', 'order', 'DESCENDING'));
assert.ok(has('COLLECTION', 'arrayConfig', 'CONTAINS'));

console.log('OK - index Firestore du dépôt');
