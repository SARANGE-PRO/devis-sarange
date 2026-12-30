# Architecture du projet - Devis Sarange

## 1. Resume executif

Devis Sarange est une application Next.js 16 de creation de devis pour la menuiserie. Le coeur du produit permet :

- de saisir ou reutiliser une fiche client,
- de configurer des produits a partir d'un catalogue tarifaire extrait d'Excel,
- de synchroniser les reglages du catalogue dans Firebase,
- de calculer les prix, remises, poses, marges nettes et TVA,
- de generer un PDF client complet,
- de sauvegarder les devis et clients dans Firebase,
- d'envoyer un devis par email simple ou par parcours de signature,
- de faire signer le PDF puis de stocker la version signee.

Le depot contient deux mondes distincts :

1. l'application active moderne, basee sur `app/`, `components/`, `lib/`, `data/`, `public/`, `tests/`,
2. un ancien socle `SignatureDevisAPI/` conserve comme reference historique/migration, non branche au runtime Next actuel.

L'ancienne version de `architecture.md` etait devenue fausse : elle decrivait un produit "en cours" alors que l'application couvre deja la quasi totalite du cycle de vie d'un devis. Ce document remplace cette vision obsolete par une cartographie detaillee de l'etat reel du code.

## 2. Stack technique

| Bloc | Technologie | Version / detail |
| --- | --- | --- |
| Framework | Next.js | `16.2.1` |
| UI | React | `19.2.4` |
| Rendu | App Router | `app/` |
| Styles | Tailwind CSS | v4 via `@tailwindcss/postcss` |
| Icones | Lucide React | `1.7.0` |
| Drag and drop | `@dnd-kit/*` | panier reordonnable |
| Backend cloud | Firebase client + admin | Firestore, Auth, Storage |
| PDF client | `jspdf`, `jspdf-autotable`, `html2pdf.js` | generation du devis |
| PDF serveur | `pdf-lib` | injection de signature dans le PDF |
| Email | Nodemailer | SMTP |
| Tests | scripts Node simples | `npm test` |

## 3. Perimetre reel du depot

### 3.1 Inclus dans l'architecture applicative

- `app/` : routes Next, pages et API.
- `components/` : interface utilisateur et orchestration locale.
- `lib/` : logique metier, pricing, PDF, signature, Firebase, utilitaires.
- `data/` : catalogue tarifaire brut exploite par le moteur de prix.
- `public/` : logos, manifest, images produit.
- `tests/` : tests unitaires basiques des briques critiques.
- fichiers racine de configuration : `package.json`, `firestore.rules`, `.env.example`, etc.

### 3.2 Hors perimetre fonctionnel direct

- `node_modules/` : dependances.
- `.next/` : build genere.
- `.git/` : historique Git.
- `SignatureDevisAPI/` : ancien systeme autonome de signature, non execute par le runtime actuel.

## 4. Vue d'ensemble des flux

```mermaid
flowchart LR
  U[Utilisateur interne] --> HP[HomePageClient]
  HP --> CF[ClientForm]
  HP --> PS[ProductSelector]
  HP --> CA[Cart]
  HP --> QS[QuoteSummary]

  PS --> PRD[lib/products.js]
  PRD --> TARIF[data/pricing.json]
  PRD --> GLAZE[lib/glazing.js]
  PRD --> COEF[store coefficients]
  PRD --> PRICE[store pricing]
  PRD --> GLCAT[store vitrages personnalises]

  HP --> CLIENTS[lib/firebase/clients.js]
  HP --> QUOTES[lib/firebase/quotes.js]
  HP --> CATCFG[lib/firebase/catalogue.js]
  CLIENTS --> FS1[(Firestore users/{uid}/clients)]
  QUOTES --> FS2[(Firestore users/{uid}/quotes)]
  CATCFG --> FS3[(Firestore users/{uid}/catalogue/config)]

  QS --> PDF[lib/pdf-generator.js]
  PDF --> FILE[PDF navigateur]

  QS --> SEND[/api/quote-signatures/send]
  SEND --> SIGSVC[lib/quote-signature-service.js]
  SIGSVC --> SESS[(Firestore quoteSignatureSessions)]
  SIGSVC --> STORAGE[(Firebase Storage)]
  SIGSVC --> SMTP[(Serveur SMTP)]

  CLIENT[Client final] --> SIGNPAGE[/signature/:token]
  SIGNPAGE --> TOKAPI[/api/quote-signatures/:token/*]
  TOKAPI --> SIGSVC
```

## 5. Parcours fonctionnels

### 5.1 Creation d'un devis

Le point d'entree principal est `/`, rendu par `app/page.js` puis `components/HomePageClient.jsx`.

Le parcours suit 3 etapes :

1. saisie ou prechargement du client,
2. ajout d'articles dans le panier,
3. recapitulatif, conditions commerciales, PDF et envoi.

`HomePageClient` garde l'etat central :

- `clientData`
- `cartItems`
- `tvaRate`
- `quoteSettings`
- `currentStep`
- `activeQuoteId`
- etats UI de sauvegarde, generation PDF, envoi, erreurs

### 5.2 Reprise d'un devis existant

Deux mecanismes existent :

- `/?quote=<id>` : charge un devis Firebase existant.
- `/?client=<id>` : charge une fiche client existante pour demarrer un nouveau devis.

### 5.3 Gestion du client

`components/ClientForm.jsx` :

- affiche le formulaire client principal,
- propose de l'autocompletion depuis les clients Firebase deja sauvegardes,
- interroge `https://api-adresse.data.gouv.fr/search/?q=...&limit=5` pour les suggestions d'adresse,
- gere l'adresse principale et l'adresse chantier,
- remonte un objet client normalise au parent.

Important : la fonction de validation interne renvoie actuellement `{}`. Il n'y a donc pas de vraie validation metier cote formulaire.

### 5.4 Ajout des produits

`components/ProductSelector.jsx` couvre plusieurs types de lignes :

- produit catalogue standard,
- composition de menuiseries assemblees,
- produit personnalise libre,
- ligne de texte seule non tarifee,
- ligne de gestion des dechets,
- variantes a prix fixe pour certaines box domotiques.

La logique de prix s'appuie surtout sur :

- `lib/products.js`
- `lib/glazing.js`
- `data/pricing.json`
- `lib/catalogue-coefficients.js`
- `lib/catalogue-pricing.js`
- `lib/pricing-margin.mjs`

### 5.5 Panier et recapitulatif

`components/Cart.jsx` :

- affiche les lignes,
- permet le reordonnancement via `dnd-kit`,
- permet duplication, edition, suppression, ajustement de quantite,
- recalcule les totaux via `computeQuoteTotals`.

`components/QuoteSummary.jsx` :

- affiche le recapitulatif client + lignes,
- autorise les modifications de designation finale,
- gere les taux de TVA globaux ou par ligne,
- gere l'attestation de TVA reduite si necessaire,
- lance le PDF et les envois.

### 5.6 Generation du PDF

Le PDF est genere dans le navigateur par `lib/pdf-generator.js`.

Le flux est :

1. normalisation des donnees,
2. calcul des totaux,
3. prechargement des assets,
4. rendu des pages via `jsPDF`,
5. memorisation des ancres de signature dans `signatureAnchors`,
6. sauvegarde locale du PDF.

Le PDF contient notamment :

- en-tete entreprise/client,
- detail des produits,
- representations visuelles,
- lignes de pose,
- remises et TTC,
- conditions commerciales,
- blocs legaux et CGV,
- zone prevue pour signature future.

### 5.7 Sauvegarde cloud

Depuis `HomePageClient`, une sauvegarde peut etre declenchee :

- manuellement,
- avant generation du PDF,
- avant envoi email/signature.

Le flux est :

1. sauvegarde/normalisation du client via `lib/firebase/clients.js`,
2. sauvegarde/normalisation du devis via `lib/firebase/quotes.js`,
3. maj des horodatages Firestore,
4. eventuelle invalidation de la session de signature precedente si le devis a change.

### 5.8 Envoi email simple

Le devis est d'abord genere cote navigateur, puis :

1. televerse en morceaux (~2 Mo) vers `POST /api/quote-signatures/upload` via
   `lib/quote-delivery-upload.js` (l'hebergement rejette en 413 tout corps de
   requete au-dela de ~4,5 Mo : un devis multi-variantes ne tient pas en une
   seule requete base64),
2. reference par son `pdfUploadId` dans `POST /api/quote-signatures/send`,
3. pris en charge par `lib/quote-signature-service.js` (reassemblage des
   morceaux depuis la zone de transit `quote-signature-uploads/`),
4. stocke dans Firebase Storage,
5. envoye par email via SMTP.

Le mode `deliveryMode = "email"` envoie un devis classique sans parcours de signature.

### 5.9 Envoi pour signature

Le meme endpoint `POST /api/quote-signatures/send` est utilise avec `deliveryMode = "signature"`.

Le service serveur :

1. cree ou reutilise une session `quoteSignatureSessions`,
2. stocke le PDF original,
3. genere une URL publique de signature,
4. envoie un email avec lien et piece jointe,
5. ecrit un resume de workflow dans le devis Firestore.

### 5.10 Signature par le client final

Le client ouvre `/signature/[token]`.

`components/QuoteSignaturePage.jsx` :

- charge la session publique,
- affiche le PDF original,
- permet de dessiner une signature ou d'importer un tampon,
- impose l'acceptation de TVA reduite si le devis l'exige,
- autorise la signature ou le refus.

Le serveur applique ensuite la signature visuelle dans le PDF via `pdf-lib`, publie la version signee, met a jour Firestore et envoie les emails associes.

### 5.11 Relances

Depuis la page `/devis`, les relances J+3, J+10, J+30 s'appuient sur :

- `POST /api/quote-signatures/remind`
- `lib/quote-signature-service.js`
- `lib/quote-signature.js`

## 6. Chemins de donnees

### 6.1 Donnees produit et pricing

Chemin principal :

1. `data/pricing.json` contient les grilles tarifaires brutes.
2. `lib/products.js` trouve la bonne feuille et arrondit les dimensions en mm vers la grille en cm superieure.
3. `lib/glazing.js` ajoute les surcouts de vitrage, panneaux, sous-bassement et thermique.
4. `lib/catalogue-coefficients.js` applique des coefficients par produit, avec cache navigateur et hydration cloud.
5. `lib/catalogue-pricing.js` applique des overrides de prix unitaires/options/poses, avec cache navigateur et hydration cloud.
6. `lib/glazing.js` resolve les vitrages natifs et les vitrages personnalises definis dans le catalogue cloud.
7. `lib/pricing-margin.mjs` compense les remises visibles si on veut preserver une marge nette ou un discount net.
8. `lib/quote-totals.mjs` calcule HT, TVA, TTC et repartition par taux.

### 6.2 Donnees client

Chemin principal :

1. saisie dans `ClientForm`,
2. normalisation par `sanitizeClientData` dans `lib/client-cloud.js`,
3. sauvegarde optionnelle dans `users/{uid}/clients/{clientId}`,
4. copie egalement embarquee dans `payload.clientData` du devis.

Le numero de telephone est mis en forme par `lib/phone.mjs` (`06 62 68 90 84`,
`+33 6 62 68 90 84` conserve tel quel, indicatifs etrangers groupes selon
l'usage local) : pendant la frappe, puis a chaque passage par
`sanitizeClientData` — donc aussi pour les fiches enregistrees avant.
`matchesSearchTerm` rend la recherche insensible aux espaces, pour que les
anciens numeros indexes sans mise en forme restent trouvables.
Fichiers jumeaux a maintenir en phase : `site-sarange/src/lib/phone.js` et
`sarange-suivi/src/lib/phone.ts`.

### 6.3 Donnees devis

Chemin principal :

1. `HomePageClient` construit l'etat du devis,
2. `lib/quote-cloud.js` normalise le payload,
3. `lib/firebase/quotes.js` ecrit le document dans `users/{uid}/quotes/{quoteId}`,
4. la page `/devis` s'abonne a la collection pour affichage, filtres et actions.

### 6.4 Donnees PDF

Chemin principal :

1. `buildQuotePdfDocument()` genere `doc`, `blob`, `arrayBuffer`, `filename`, `quoteNumber`, `issueDate`, `totals`, `signatureAnchors`,
2. le navigateur peut telecharger directement le PDF,
3. pour l'envoi, le PDF est converti en base64 puis transmis a l'API,
4. l'API le stocke dans Firebase Storage.

### 6.5 Donnees de signature

Chemin principal :

1. session stockee dans `quoteSignatureSessions/{sessionId}`,
2. resume de workflow stocke aussi dans `users/{uid}/quotes/{quoteId}.signatureWorkflow`,
3. PDF original et PDF signe stockes dans Firebase Storage sous `quote-signatures/...`,
4. les pages publiques lisent la session via le token,
5. la signature finalisee modifie le PDF puis met a jour la session et le devis.

### 6.6 Cache navigateur et catalogue cloud

Le catalogue conserve un cache navigateur pour rester reactif et survivre a une perte de connexion. Ce cache vit en `localStorage` :

- `sarange.catalogue.coefficients`
- `sarange.catalogue.pricing`
- `sarange.catalogue.customGlazings`

Quand Firebase est configure et qu'un utilisateur est connecte, ces donnees sont egalement synchronisees dans `users/{uid}/catalogue/config`.

## 7. Modeles de donnees utiles

### 7.1 Client (`clientData`)

Source principale : `lib/client-cloud.js`.

```js
{
  savedClientId: '',
  civilite: '', // '' | 'M' | 'MME' | 'MME_M' (couple) : formule des e-mails seulement (lib/civilite.mjs)
  nom: '',
  prenom: '',
  referenceDevis: '',
  adresse: '',
  codePostal: '',
  ville: '',
  telephone: '',
  email: '',
  memeAdresseChantier: true,
  adresseChantier: '',
  codePostalChantier: '',
  villeChantier: ''
}
```

### 7.2 Client Firestore

`users/{uid}/clients/{clientId}`

```js
{
  displayName,
  fullName,
  email,
  telephone,
  telephoneDigits,
  city,
  codePostal,
  referenceHint,
  searchText,
  payload,
  createdAt,
  updatedAt,
  lastUsedAt
}
```

### 7.3 Devis Firestore

`users/{uid}/quotes/{quoteId}`

```js
{
  title,
  status,
  schemaVersion: 3,
  clientId,
  clientName,
  clientEmail,
  clientPhone,
  clientCity,
  referenceDevis,
  productCount,
  totalHT,
  totalTTC,
  tvaRate,
  searchText,
  payload: {
    clientData,
    cartItems,
    tvaRate,
    currentStep,
    quoteSettings
  },
  signatureWorkflow,
  createdAt,
  updatedAt
}
```

### 7.4 Ligne panier (`cartItem`)

Le schema exact varie selon le type de ligne, mais on retrouve typiquement :

```js
{
  id,
  type,
  category,
  productId,
  label,
  sheetName,
  width,
  height,
  quantity,
  includePose,
  remise,
  tvaRate,
  customDescription,
  customImage,
  options,
  composition,
  customPrice
}
```

Types particuliers supportes :

- produit standard catalogue,
- composite,
- `custom-product`,
- `text-only`,
- `gestion-dechets`,
- variantes a prix fixe.

### 7.5 Parametres commerciaux (`quoteSettings`)

Source : `lib/quote-settings.mjs`.

Contient notamment :

- mode de paiement `standard`, `schedule`, `fabricationPose` ou `fullPrepaid`
  (100 % a la commande : jamais applique d'office, propose uniquement quand le
  devis contient le service catalogue « Livraison », id `livraison`),
- acompte standard 50/40/30,
- repartition personnalisee signature/ouverture/solde,
- delai de livraison preset ou libre.

### 7.6 Session de signature

Collection : `quoteSignatureSessions/{sessionId}`

Structure logique :

```js
{
  sessionId,
  source,
  status,
  deliveryMode,
  userId,
  quoteId,
  recipient,
  quote,
  document: {
    originalPdfPath,
    originalFilename,
    signedPdfPath,
    signedFilename,
    signatureAnchors
  },
  signature: {
    signerName,
    signerIp,
    userAgent,
    reducedVatAccepted,
    refusalReason
  },
  reminders,
  sentAt,
  viewedAt,
  signedAt,
  refusedAt,
  expiredAt,
  createdAt,
  updatedAt
}
```

### 7.7 Resume de signature embarque dans le devis

Le devis stocke aussi un sous-objet `signatureWorkflow` pour rendre l'interface `/devis` rapide sans devoir parcourir toute la session :

- `sessionId`
- `status`
- `deliveryMode`
- `signingUrl`
- `sentAt`
- `viewedAt`
- `signedAt`
- `refusedAt`
- `expiredAt`
- `needsResend`
- drapeaux de disponibilite des PDF

### 7.8 Catalogue cloud

Document : `users/{uid}/catalogue/config`

```js
{
  schemaVersion: 1,
  coefficients,
  pricing,
  customGlazingOptions,
  createdAt,
  updatedAt
}
```

## 8. Inventaire complet des fichiers

Cette section documente tous les fichiers utiles du depot versionne hors `node_modules/` et `.next/`.

### 8.1 Racine du projet

| Chemin | Role |
| --- | --- |
| `AGENTS.md` | Consignes projet pour agents IA. Signale notamment que cette version de Next.js a des differences importantes et qu'il faut lire la doc locale de Next avant d'ecrire du code. |
| `CLAUDE.md` | Redirection minimale vers `AGENTS.md`. |
| `README.md` | README encore base sur le template Create Next App, non representatif du produit reel. |
| `architecture.md` | Cette documentation d'architecture detaillee. |
| `brandsarange.html` | Support de reference visuelle/branding au niveau racine. N'est pas branche a l'application. |
| `base64_final.txt` | Fichier artefact non reference dans le code actuel au moment de l'analyse. |
| `.env.example` | Liste des variables d'environnement attendues pour Firebase, SMTP et signature. |
| `package.json` | Manifest npm, scripts de dev/build/test, dependances. |
| `package-lock.json` | Verrou de dependances npm. |
| `next.config.mjs` | Configuration Next actuellement vide. |
| `jsconfig.json` | Active l'alias d'import `@/*`. |
| `eslint.config.mjs` | Configuration ESLint basee sur `eslint-config-next`. |
| `postcss.config.mjs` | Active Tailwind CSS v4 via PostCSS. |
| `firestore.rules` | Regles Firestore : acces restreint au proprietaire pour `users/{uid}/quotes` et `users/{uid}/clients`. |
| `firestore.indexes.json` | Index Firestore du projet `sarange-pro` (declare dans `firebase.json`, deploye par `firebase deploy --only firestore:indexes`). Contient l'exception `quotes.quoteNumber` : index croissant en portee « groupe de collections » (en plus des index automatiques de la collection), requis par `findQuoteRefByNumber` (`lib/invoicing-server.js`, route `POST /api/invoicing/prepare` appelee par SARANGE Finances) et par la reprise de session de signature. Creee a la main dans la console le 14/12/2026 apres une panne FAILED_PRECONDITION : tout index de production doit figurer dans ce fichier, sinon le deploiement propose de le supprimer. Garde par `tests/firestore-indexes.test.mjs`. |
| `test-env.mjs` | Script de verification locale de l'environnement Firebase Admin + SMTP. |

### 8.2 `app/` - routes Next actives

| Chemin | Role |
| --- | --- |
| `app/layout.js` | Layout global. Charge la police Inter, le provider Firebase, metadata, viewport et `globals.css`. |
| `app/globals.css` | Styles globaux minimaux et import Tailwind. |
| `app/page.js` | Route `/`. Affiche `HomePageClient` sous `Suspense`. |
| `app/devis/page.js` | Route `/devis`. Liste, filtre et pilote les devis cloud. |
| `app/clients/page.js` | Route `/clients`. CRUD des fiches clients. |
| `app/catalogue/page.js` | Route `/catalogue`. Edition des coefficients, prix et vitrages personnalises, avec synchronisation Firestore si la session Firebase est active. |
| `app/compta/page.js` | Route `/compta`. Onglet Compta : preparation, controle, generation et suivi des exports CSV vers Sage 50 (voir `COMPTA.md`). |
| `app/signature/[token]/page.js` | Route publique de signature d'un devis. |
| `app/api/quote-signatures/upload/route.js` | `POST` authentifie recevant un morceau (~2 Mo) de PDF en zone de transit avant envoi (limite hebergeur ~4,5 Mo/requete). |
| `app/api/quote-signatures/send/route.js` | `POST` authentifie pour envoyer un devis par email ou signature (PDF references par `pdfUploadId`). |
| `app/api/quote-signatures/remind/route.js` | `POST` authentifie pour les relances J+3/J+10/J+30. |
| `app/api/quote-signatures/[token]/route.js` | `GET` public pour recuperer la session de signature. |
| `app/api/quote-signatures/[token]/document/route.js` | `GET` public pour servir le PDF original ou signe. |
| `app/api/quote-signatures/[token]/sign/route.js` | `POST` public pour signer un devis via token. |
| `app/api/quote-signatures/[token]/refuse/route.js` | `POST` public pour refuser un devis via token. |
| `app/commissions/page.js` | Page discrete de suivi des commissions de vente (aucune entree de menu visible : icone € du pied de sidebar ou triple appui sur le logo mobile, administrateurs uniquement, code a 4 chiffres). Tableau desktop + cartes mobiles, totaux en tete, documents joints par dossier. |
| `app/api/commissions/route.js` | `GET`/`POST` administrateurs : liste et actions (create/update/delete/import-leads/sync-quote) sur la collection `commissionDossiers` (Admin SDK, regles Firestore fermees). `sync-quote` est appele par l'app devis a chaque enregistrement d'un devis coche « Vente Ange » (conditions commerciales, administrateurs) : dossier `quote-{quoteId}` cree/mis a jour (client, prix de vente HT, statut qui ne fait que progresser) ou supprime s'il est encore vierge. |
| `app/api/commissions/documents/route.js` | `GET` telechargement et `POST` ajout/suppression des documents joints d'un dossier (Storage `commission-dossiers/`, 3 Mo max par fichier). |

Remarque : le menu principal contient aussi un lien `/parametres`, mais `app/parametres/page.js` n'existe pas actuellement.

### 8.3 `components/` - interface utilisateur

| Chemin | Role |
| --- | --- |
| `components/AppShell.jsx` | Coquille d'application : sidebar desktop, topbar mobile, container de page. |
| `components/BottomNav.jsx` | Navigation mobile basse. |
| `components/Sidebar.jsx` | Navigation laterale, etat auth Firebase, bouton deconnexion. |
| `components/HomePageClient.jsx` | Orchestrateur principal du parcours devis sur `/`. |
| `components/ClientForm.jsx` | Formulaire client, autocompletion cloud, autocompletion adresse France. |
| `components/ProductSelector.jsx` | Configurateur de produits, services, composites et lignes specifiques. |
| `components/Cart.jsx` | Panier avec tri, duplication, edition, suppression et TVA globale. |
| `components/QuoteSummary.jsx` | Recapitulatif final, edition de designations, TVA par ligne, PDF, envois. |
| `components/QuoteSummary.module.css` | Styles de l'overlay de generation PDF. |
| `components/QuoteCommercialTerms.jsx` | Edition des conditions commerciales et echeancier. |
| `components/QuoteSignaturePage.jsx` | Experience publique de consultation et signature du devis. |
| `components/FirebaseProvider.jsx` | Provider auth Firebase, persistance de session et hooks exposes au reste de l'app. |
| `components/FirebaseAuthCard.jsx` | Carte d'authentification email/mot de passe et Google. |
| `components/MenuiserieVisual.jsx` | Rendu visuel d'une menuiserie ou composition cote interface. |
| `components/useSessionSearch.js` | Terme de recherche d'un onglet conservé le temps de la session (sessionStorage, useSyncExternalStore). |
| `components/usePdfProgress.js` | Lecture de l'avancement de génération PDF (lib/pdf-progress.mjs) pour le loader. |
| `components/CompositeSVG.jsx` | SVG riche pour les produits composes. |
| `components/QuoteCloudPanel.jsx` | Panneau de sauvegarde cloud non monte actuellement dans l'application. |
| `components/icons/WasteRecycleIcon.jsx` | Icone SVG de gestion des dechets. |

### 8.4 `lib/` - logique metier et techniques transverses

| Chemin | Role |
| --- | --- |
| `lib/products.js` | Coeur du moteur de catalogue, categories, options, composites, pricing unitaire et lineaire, dechets, thermiques. |
| `lib/glazing.js` | Regles de vitrage, panneaux sandwich, surfaces utiles, surcouts au m2 (base = vitrage clair FE inclus du materiau, minimum 0,45 m2 par volume), indicateurs thermiques et store des vitrages personnalises. |
| `lib/glazing-tariff.mjs` | Tarif d'achat vitrages Riou Glass du 24/07/2026 : 21 compositions declinees PVC 28 / alu 24 (warm-edge et argon inclus, Ug, Rw), anciens vitrages conserves en `legacy` pour les devis anterieurs. Module pur. |
| `lib/quote-follow-up.mjs` | Suivi des devis envoyés : état de chaque devis dans la chaîne de relance (J+3, J+10, J+30 après l'envoi, 3 jours minimum entre deux relances), groupes à relancer / prochaines / à renvoyer / e-mail simple / sans réponse. Module pur, rien n'est envoyé automatiquement. |
| `components/QuoteFollowUp.jsx` | Vue « Suivi des envois » de Mes devis : une ligne par devis envoyé, relance proposée au bon niveau, renvoi, lien de signature. |
| `lib/petits-bois.mjs` | Petits bois integres : profils et teintes Riou, prix d'achat au ml, vente = achat x coefficient catalogue (`petitsBoisMarkupCoefficient`), forfait teinte hors standard. Module pur. |
| `lib/menuiserie.js` | Construction de configurations de rendu a partir des options produit. |
| `lib/cintrage.mjs` | Menuiseries cintrees (categorie « Formes speciales ») : geometrie de l'arc (rayon, fleche bornee a L/2, hauteur totale), regle de prix (fixe cintre en imposte ajoute au calcul standard, ou prix total manuel qui desactive le calcul automatique en cintre integre sous-traite), lignes de designation. Module pur, teste dans `tests/cintrage.test.mjs`. |
| `lib/door-composite.mjs` | Portes d'entrée avec tierce et/ou imposte : produits préconfigurés de l'onglet Portes (porte-tierce, porte-imposte, porte-tierce-imposte, jumeaux alu) construits en châssis composé « ossature » (porte sur la grille porte, parties fixes sur la grille Fenêtre Fixe, prix = somme des châssis comme un composé, pose et TVA de porte), relecture d'une ossature, résumé `doorComposite` sur la ligne (lu par la désignation, la pose, la TVA, le panier), article du panier partagé par le formulaire et l'import des demandes du site. Une seule grille porte depuis le 09/11/2026 (alias `porte-neuf` et feuille NEUF vers RENO dans lib/products.js). Testé dans `tests/door-composite.test.mjs`. |
| `lib/traverses.mjs` | Soubassement et traverses intermediaires : hauteurs visibles normalisees (`traverseHeights`, jusqu'a 4 traverses, ancien champ `traverseHeight` encore lu), libelles de designation, et decoupe verticale partagee par le SVG et le canvas (le soubassement est la barre la plus basse, seule sa partie basse etant un panneau opaque ; les traverses se placent au-dessus de lui). Module pur. |
| `lib/MenuiserieRenderer.js` | Rendu canvas des menuiseries pour l'UI et le PDF. |
| `lib/search.mjs` | Recherche commune aux onglets (Mes devis, Clients, Compta, Demandes, Commissions) : sans accents ni casse, chaque mot requis, numéros avec ou sans espaces et tirets. Module pur. |
| `lib/firebase/snapshot-cache.mjs` | Sérialisation incrémentale des abonnements Firestore (seuls les documents qui changent sont re-sérialisés, document illisible ignoré) et métadonnées cache/serveur. Module pur. |
| `lib/opening-direction.mjs` | Sens d'ouverture en mots de fabricant (tirant droit / gauche, vantail principal, vantail de service, refoulement) déduit des vantaux dessinés, vue intérieure. Module pur ; `describeOpeningDirection` (lib/menuiserie.js) le relie aux produits, pour la ligne « Sens d'ouverture » des désignations et le choix du formulaire. |
| `lib/pdf-progress.mjs` | Avancement de la génération d'un PDF publié vers le loader (barre de progression réelle). Module pur. |
| `lib/designation-generator.js` | Generation des designations lisibles inserees dans le PDF. Volets seuls : moteur Cherubini RX Wi-Fi (radio, domotique incluse), Gaposa (solaire), Cherubini (filaire), garantie moteur 5 ans, tablier a lames ajourees (`tests/volet-designation.test.mjs`). |
| `lib/box-suggestion.mjs` | Options proposees sous les volets, au rendu seulement (recap + PDF, case « Suggerer l'oscillo-battant… »), jamais enregistrees ni exportees : box GAPOSA RollAppX une fois sous le premier volet solaire, motorisation Somfy (`SOMFY_OPTION_PRICE_HT`, 150 EUR HT remises comme le volet) sous chaque volet radio. Plus de box METAHome suggeree (RX Wi-Fi deja connecte), elle reste au catalogue. Module pur, lu via `getQuoteBoxSuggestionLines` (lib/products.js). |
| `lib/pdf-generator.js` | Generation du PDF client complet et memorisation des ancres de signature. |
| `lib/pdf-page-utils.js` | Helpers de pagination jsPDF et deduplication de sources image. |
| `lib/assets.js` | Assets inline utilitaires pour le PDF (logos SVG, icones). |
| `lib/quote-totals.mjs` | Calcul des totaux HT/TVA/TTC, ventilation par taux et flags TVA reduite. |
| `lib/quote-settings.mjs` | Normalisation et phrasing des conditions commerciales. |
| `lib/pricing-margin.mjs` | Calcul de compensation pour marge nette ou discount net cibles. |
| `lib/quote-cloud.js` | Normalisation de payload de devis, record Firestore, recherche et sanitation. |
| `lib/client-cloud.js` | Normalisation client, derive d'identifiant, display name, recherche. |
| `lib/quote-signature.js` | Etats, labels, helpers de routing et regles d'expiration de signature. |
| `lib/quote-signature-service.js` | Service serveur principal de delivery, stockage, signature PDF, relances et emails. |
| `lib/catalogue-cloud.js` | Normalisation du document catalogue et agregation du payload courant a synchroniser. |
| `lib/catalogue-coefficients.js` | Store navigateur pour coefficients produit (`localStorage`). |
| `lib/catalogue-pricing.js` | Store navigateur pour prix/options/poses (`localStorage`), hydrate depuis Firebase. |
| `lib/api-route-errors.js` | Helper commun pour reponses JSON d'erreur dans les routes API. |
| `lib/sage-export.mjs` | Moteur PUR d'export Sage 50 (onglet Compta) : parametres, mapping TVA→article, modele d'export, validations, CSV, nommage, empreinte anti-doublon, encodage. Dependances injectees (testable Node). |
| `lib/sage-export-service.js` | Liaison du moteur Sage avec le vrai moteur de calcul (products, quote-totals, designations, variantes) : les montants exportes sont ceux du devis/PDF. |
| `lib/compta-local.mjs` | Persistance LOCALE de l'onglet Compta (source de verite) : parametres Sage et historique des exports en localStorage (cles versionnees par uid), export/import JSON de la configuration. Stockage injectable (testable Node). |
| `lib/commission-dossiers.mjs` | Module PUR du suivi des commissions de vente : statuts (attente-devis, devis-envoye, vendu, perdu), parsing des montants, commission (= prix de vente - prix Sarange, uniquement si vendu), solde du (= commission - paye), totaux, libelle des leads du site, regles des dossiers lies a un devis « Vente Ange » (identifiant `quote-{quoteId}`, statut qui ne fait que progresser, dossier vierge supprimable au decochage). Teste dans `tests/commission-dossiers.test.mjs`. |
| `lib/commission-service.js` | Service serveur des dossiers de commission : CRUD reserve aux administrateurs, creation idempotente depuis un lead du site (`lead-{clientId}`, appelee par `/api/leads`), import de rattrapage des leads existants, synchronisation des devis « Vente Ange » (`syncQuoteCommissionDossier`, passage en vendu a la signature via `markQuoteCommissionDossierSold` appele par le service de signature), documents joints dans Storage. |
| `lib/lead-quote-import.mjs` | Module PUR de l'import des demandes du configurateur du site (`project_json` relaye par le script Google a `/api/leads`) : une ligne de panier par menuiserie, fabriquee comme `handleAddToCart` (prix de grille ou tarif de repli, vitrage Riou, coloration et etat de couleur, OB / grille sur le vantail principal, petits bois, volet demande avec la fenetre en ligne « Volet roulant » separee (jamais monobloc d'office), box domotique unique : GAPOSA si un volet solaire la demande, aucune ligne pour les volets radio (moteurs RX Wi-Fi deja connectes, note sur le volet), marque a confirmer sinon, Velux en ligne libre pre-remplie, garage / veranda / reparation / pieces en lignes libres a 0). La phrase du client (`leadTitle`) et les notes du site (`leadNotes`) voyagent sur la ligne, affichees dans le panier (bloc ambre), jamais sur le PDF. Teste dans `tests/lead-quote-import.test.mjs` (chargeur d'alias). |
| `lib/lead-quote-service.js` | Service serveur (Admin SDK) qui ecrit le devis BROUILLON d'une demande du site dans `users/{uid}/quotes` a la forme de `saveQuoteDraft` (sans numero de devis : attribue a la premiere sauvegarde du bureau), titre « Site · Nom », `currentStep` 2. Idempotent sur `leadImport.leadId` : une nouvelle tentative met le brouillon a jour tant que son `payload` a l'empreinte laissee par l'import (`leadImport.payloadHash`) ; un devis touche au bureau n'est plus ecrase (`skipped`). |
| `lib/marketing-details.mjs` | Lignes marketing (profils, poignee, finition) et couleur du schema d'une ligne de devis, partagees par le formulaire et l'import des demandes du site. |

### 8.5 `lib/firebase/` - acces Firebase

| Chemin | Role |
| --- | --- |
| `lib/firebase/client.js` | Initialisation client Firebase Auth/Firestore/Storage, detection de configuration. |
| `lib/firebase/admin.js` | Initialisation serveur Firebase Admin, verification du bearer token, acces Storage/Firestore admin. |
| `lib/firebase/catalogue.js` | Lecture, ecriture et abonnement sur `users/{uid}/catalogue/config`. |
| `lib/firebase/clients.js` | CRUD et abonnement sur `users/{uid}/clients`. |
| `lib/firebase/quotes.js` | CRUD et abonnement sur `users/{uid}/quotes`, avec invalidation de session de signature si devis modifie. |
| `lib/firebase/compta.js` | Miroir Firestore FACULTATIF de l'onglet Compta (desactive par defaut) : recopie best-effort des parametres (`users/{uid}/compta/settings`), des exports (`users/{uid}/comptaExports`) et du resume `comptaExport` sur le devis. Jamais requis pour generer/telecharger un CSV. |

### 8.6 `data/`

| Chemin | Role |
| --- | --- |
| `data/pricing.json` | Catalogue brut des tarifs par feuille et grille dimensionnelle. Piece maitresse du calcul. |

### 8.7 `public/`

| Chemin | Role |
| --- | --- |
| `public/logo.svg` | Logo principal. |
| `public/favicon.svg` | Favicon navigateur. |
| `public/app-emblem.png` | Embleme de l'application. |
| `public/logorgemadeinfrance.png` | Asset utilise dans le PDF. |
| `public/manifest.json` | Manifest applicatif. |
| `public/products/volets/box-domotique-cherubini-metahome.webp` | Illustration produit pour une box domotique a prix fixe. |
| `public/products/volets/box-domotique-gaposa-rollappx.webp` | Illustration produit pour une box domotique a prix fixe. |

### 8.8 `tests/`

| Chemin | Role |
| --- | --- |
| `tests/pricing-margin.test.mjs` | Valide les calculs de compensation de marge nette / discount net. |
| `tests/quote-settings.test.mjs` | Valide la normalisation et les phrases de conditions commerciales. |
| `tests/quote-signature.test.mjs` | Valide les helpers de statut et de relance de signature. |
| `tests/pdf-page-utils.test.mjs` | Valide les utilitaires de pagination PDF et dedup image. |
| `tests/sage-export.test.mjs` | Valide le moteur d'export Sage : regimes de TVA, remises nettes, lignes gratuites, multi-taux, anti-doublon, controles de coherence, rendu CSV et encodage. |
| `tests/compta-local.test.mjs` | Valide la persistance locale Compta : cles par uid, defauts, remplacement versionne, statuts, borne d'historique, export/import JSON de configuration. |

### 8.9 `SignatureDevisAPI/` - ancien systeme, conserve comme reference

Ce dossier ne fait pas partie du runtime Next actuel. Il documente l'ancienne architecture de signature de devis, basee sur HTML/JS autonome, Google Apps Script, Google Drive et Gmail.

| Chemin | Role |
| --- | --- |
| `SignatureDevisAPI/index.html` | Ancienne page publique de signature. |
| `SignatureDevisAPI/admin.html` | Ancienne interface admin. |
| `SignatureDevisAPI/js/app.js` | Logique front de signature de l'ancien systeme. |
| `SignatureDevisAPI/js/admin.js` | Logique admin de preparation/envoi de l'ancien systeme. |
| `SignatureDevisAPI/css/style.css` | Styles de la page publique legacy. |
| `SignatureDevisAPI/css/admin.css` | Styles de la page admin legacy. |
| `SignatureDevisAPI/gas-handler-admin.js` | Backend Google Apps Script legacy. |
| `SignatureDevisAPI/QuoteParserService.js` | Parsing PDF legacy. |
| `SignatureDevisAPI/debug_pdf.js` | Script debug legacy autour des PDF. |
| `SignatureDevisAPI/ARCHITECTURE.MD` | Documentation de l'ancien systeme. |
| `SignatureDevisAPI/brandsarange.html` | Brand board legacy. |
| `SignatureDevisAPI/TESTDEVIS.PDF` | PDF d'exemple legacy. |
| `SignatureDevisAPI/package.json` | Dependances du prototype legacy. |
| `SignatureDevisAPI/package-lock.json` | Lock file du prototype legacy. |
| `SignatureDevisAPI/favicon-32.png` | Asset legacy. |
| `SignatureDevisAPI/favicon-192.png` | Asset legacy. |
| `SignatureDevisAPI/apple-touch-icon.png` | Asset legacy. |

## 9. Logique metier detaillee

### 9.1 Catalogue et categories

`lib/products.js` expose les categories principales :

- fenetres,
- coulissants,
- portes-fenetres,
- portes,
- formes speciales (menuiseries cintrees PVC/alu, adossees au produit standard : meme grille et meme coefficient, champs `cintrageType`, `cintrageFlecheMm`, `cintrageImpostePriceHt`, `cintrageManualPriceHt` sur la ligne),
- volets,
- services,
- custom.

Le fichier gere aussi :

- les options couleur,
- les surcouts de pose,
- les variantes fixes,
- le calcul des dechets,
- les produits composites,
- les indicateurs thermiques,
- les resume de prix avant/apres remise.

### 9.2 Regles de prix

Le calcul de base d'un article suit globalement cet ordre :

1. recuperation du prix grille par dimension,
2. application du coefficient local produit,
3. ajout des surcouts couleur,
4. ajout vitrage / panneau / sous-bassement,
5. ajout d'options (OB, grilles, petits bois, poignee, motorisation...),
6. compensation eventuelle pour objectif de marge nette ou discount net,
7. application de la remise visible,
8. ajout de la pose si demandee,
9. multiplication par la quantite.

Cas particuliers :

- `custom-product` : le prix provient directement de `customPrice`,
- `text-only` : la ligne vaut toujours zero,
- `gestion-dechets` : calcule un cout a partir de facteurs de surface/poids,
- composites : aggregation des modules enfants.

Prix modifies dans le recapitulatif (`lib/recap-price-edit.mjs`) : le prix
tape (PU ou total, net HT apres remise, commission comprise) passe par le
levier existant de la ligne, jamais par un prix force : ajustement net
(marge / remise nette, garde a 4 decimales) pour les menuiseries catalogue,
`customPrice` / `unitPrice` pour les lignes a prix saisi, `posePriceOverride`
pour la pose, `voletMonoblocPriceOverride` pour le volet separe,
`wastePriceOverride` pour l'evacuation des dechets. La commission est
redistribuee a chaque essai jusqu'a retomber sur le prix tape.

### 9.3 TVA

`lib/quote-totals.mjs` prend en charge :

- TVA `0`, `5.5`, `10`, `20`,
- TVA globale par devis,
- TVA specifique par ligne,
- ventilation par buckets,
- drapeaux `hasReducedVat` et `hasZeroVat`.

Si plusieurs taux coexistent, le PDF et l'UI basculent en mode multi-taux.

### 9.4 Conditions commerciales

`lib/quote-settings.mjs` gere :

- la normalisation des valeurs,
- la validation des echeanciers personnalises,
- la transformation en texte legal lisible,
- les blocs de phrases injectes dans le PDF.

### 9.5 Rendu visuel des produits

Le rendu combine plusieurs couches :

- `lib/menuiserie.js` transforme les options en structure graphique,
- `lib/traverses.mjs` calcule la decoupe horizontale (soubassement + traverses), une seule fois pour les deux rendus,
- `lib/MenuiserieRenderer.js` dessine sur canvas,
- `components/CompositeSVG.jsx` dessine les compositions complexes.

Ces rendus sont reutilises a la fois dans l'interface et dans le PDF.

### 9.6 PDF

`lib/pdf-generator.js` est un morceau central du projet. Il :

- precharge les logos et images,
- rend les representations produits,
- injecte les designations construites,
- genere la numerotation de devis,
- pose les blocs legaux,
- reserve un bloc precise pour la signature ulterieure,
- retourne les ancres permettant a `pdf-lib` de signer visuellement le bon endroit plus tard.

### 9.7 Signature electronique "maison"

La signature n'utilise pas un prestataire externe type DocuSign. Le projet gere lui-meme :

- le stockage de la session,
- l'expiration,
- le lien public securise par token,
- la capture de signature image,
- l'injection graphique dans le PDF,
- les notifications email,
- les relances.

## 10. API et contrats d'entree/sortie

### 10.1 `POST /api/quote-signatures/upload`

Authentification :

- bearer token Firebase obligatoire.

Televerse UN morceau (~2 Mo max) d'un PDF de devis vers la zone de transit
`quote-signature-uploads/{uid}/{uploadId}/`. Appele en boucle par
`lib/quote-delivery-upload.js` jusqu'au dernier morceau.

Body attendu :

```json
{
  "uploadId": "up_<32 hex>",
  "chunkIndex": 0,
  "totalChunks": 3,
  "chunkBase64": "morceau du pdf encode en base64"
}
```

### 10.2 `POST /api/quote-signatures/send`

Authentification :

- bearer token Firebase obligatoire.

Body attendu :

```json
{
  "quoteId": "id-du-devis",
  "deliveryMode": "email ou signature",
  "pdfUploadId": "up_<32 hex> (PDF televerse au prealable via /upload)",
  "pdfInfo": {
    "filename": "...",
    "quoteNumber": "...",
    "issueDate": "...",
    "issueDateLabel": "...",
    "pageCount": 0,
    "signatureAnchors": {}
  },
  "variants": [
    {
      "id": "...",
      "name": "...",
      "pdfUploadId": "up_<32 hex> (PDF mono signable de la variante)"
    }
  ]
}
```

`pdfBase64` (et `variants[].pdfBase64`) restent acceptes en repli pour les
clients dont le JavaScript en cache date d'avant le televersement en morceaux.

### 10.3 `POST /api/quote-signatures/remind`

Authentification :

- bearer token Firebase obligatoire.

Body attendu :

```json
{
  "sessionId": "qs_...",
  "reminderLevel": 1
}
```

### 10.4 `GET /api/quote-signatures/[token]`

Public. Retourne une vue publique de la session de signature : statut, recipient, quote, urls document, flags TVA reduite, dates.

### 10.5 `GET /api/quote-signatures/[token]/document?type=original|signed`

Public. Retourne le PDF inline.

### 10.6 `POST /api/quote-signatures/[token]/sign`

Public. Body attendu :

```json
{
  "signatureDataUrl": "data:image/png;base64,...",
  "signerName": "Nom du signataire",
  "acceptReducedVat": true
}
```

Le serveur ajoute aussi l'IP et le user-agent.

### 10.7 `POST /api/quote-signatures/[token]/refuse`

Public. Body possible :

```json
{
  "reason": "Motif libre"
}
```

## 11. Variables d'environnement

Source : `.env.example`

### 11.1 Firebase client

- `NEXT_PUBLIC_FIREBASE_API_KEY`
- `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`
- `NEXT_PUBLIC_FIREBASE_PROJECT_ID`
- `NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET`
- `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`
- `NEXT_PUBLIC_FIREBASE_APP_ID`

### 11.2 Firebase admin

- `FIREBASE_ADMIN_PROJECT_ID`
- `FIREBASE_ADMIN_CLIENT_EMAIL`
- `FIREBASE_ADMIN_PRIVATE_KEY`
- `FIREBASE_ADMIN_STORAGE_BUCKET`
- `FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON`

### 11.3 Signature

- `QUOTE_SIGNATURE_BASE_URL`
- `QUOTE_SIGNATURE_FROM_EMAIL`
- `QUOTE_SIGNATURE_FROM_NAME`
- `QUOTE_SIGNATURE_INTERNAL_EMAIL`
- `QUOTE_SIGNATURE_REPLY_TO`
- `QUOTE_SIGNATURE_EXPIRY_DAYS`
- `NEXT_PUBLIC_QUOTE_SIGNATURE_EXPIRY_DAYS`

### 11.4 SMTP

- `SMTP_HOST`
- `SMTP_PORT`
- `SMTP_SECURE`
- `SMTP_USER`
- `SMTP_PASS`

## 12. Comment utiliser l'outil

### 12.1 Usage metier quotidien

1. ouvrir `/`,
2. saisir ou rechercher un client,
3. ajouter les produits,
4. verifier le recapitulatif,
5. choisir les conditions commerciales,
6. generer le PDF,
7. sauvegarder/en envoyer le devis.

### 12.2 Reprise d'un devis

- ouvrir `/devis`,
- rechercher/filtrer le devis,
- cliquer pour le reouvrir sur `/?quote=<id>`.

### 12.3 Creation d'un devis depuis une fiche client

- ouvrir `/clients`,
- choisir un client,
- utiliser le lien de demarrage de devis vers `/?client=<id>`.

### 12.4 Reglage du catalogue

- ouvrir `/catalogue`,
- modifier les coefficients par produit, les prix unitaires/options et les vitrages personnalises,
- si la session Firebase est ouverte, constater que les changements sont synchronises dans le cloud,
- sinon, constater qu'ils restent caches localement dans le navigateur.

### 12.5 Environnement de developpement

Commandes utiles :

```bash
npm install
npm run dev
npm run test
npm run build
```

Conditions pratiques :

- sans variables Firebase, l'app peut encore servir a monter un devis et generer un PDF, mais les fonctions cloud seront desactivees,
- sans SMTP + Firebase Admin, la signature et l'envoi ne fonctionneront pas.

## 13. Tests et couverture

Les tests existants couvrent surtout des briques unitaires.

Couvert :

- calculs de marge nette / discount net,
- conditions commerciales,
- helpers de statut signature,
- helpers de pagination PDF.

Non ou peu couvert :

- parcours UI complet,
- integration Firebase Auth/Firestore/Storage,
- generation PDF bout en bout,
- routes API de signature,
- application reelle d'une signature sur un PDF.

## 14. Points d'attention et zones a surveiller

### 14.1 Route manquante

Le menu reference `/parametres`, mais la page n'existe pas.

### 14.2 Validation client incomplete

`ClientForm` ne porte pas encore une vraie validation metier.

### 14.3 README obsolete

`README.md` est encore celui du template Next.js. Il ne decrit ni les flux, ni Firebase, ni la signature.

### 14.4 Catalogue hybride cache + cloud

Le catalogue utilise maintenant un mode hybride : cache local navigateur + Firestore. Cela reduit le risque de perte, mais demande une session Firebase valide pour partager les reglages entre postes.

### 14.5 Composant inutilise

`components/QuoteCloudPanel.jsx` existe mais n'est pas reference par le reste du code.

### 14.6 Artefacts legacy dans le depot

Le dossier `SignatureDevisAPI/`, `brandsarange.html` et `base64_final.txt` peuvent semer le doute chez un repreneur s'ils ne sont pas explicitement qualifies de legacy/reference.

### 14.7 Documentation legacy et caractere "source of truth"

L'ancien `architecture.md` et `SignatureDevisAPI/ARCHITECTURE.MD` ne doivent plus etre consideres comme la source de verite de l'application active. Le code actif est celui du couple `app/` + `components/` + `lib/`.

## 15. Conclusion operative

Le projet n'est pas un simple generateur de PDF : c'est un mini SI de devis avec :

- saisie client,
- moteur de chiffrage,
- persistance cloud,
- portefeuille de devis,
- portefeuille clients,
- parametrage cloud du catalogue avec cache local,
- moteur PDF,
- workflow de signature,
- emails et relances.

Pour reprendre le projet efficacement, les points d'entree les plus importants sont :

1. `components/HomePageClient.jsx` pour le parcours principal,
2. `lib/products.js` pour le pricing,
3. `lib/pdf-generator.js` pour le document final,
4. `lib/quote-signature-service.js` pour l'envoi et la signature,
5. `lib/firebase/quotes.js` et `lib/firebase/clients.js` pour la persistence.

## 12. Demandes de devis recues par e-mail (page admin `/demande`)

Ajout du 07/10/2026. Les demandes qui arrivent directement par e-mail sur
contact@sarange.fr (pros, particuliers, cotes envoyees apres un appel) sont
detectees automatiquement et rangees dans une liste reservee aux
administrateurs. Les leads du formulaire du site gardent leur chemin
(`/api/leads`).

### 12.1 Chaine

1. `sarange-inbox-scan.gs` (depot site-sarange, projet Apps Script autonome,
   declencheur toutes les 15 min) lit la boite de reception et le courrier
   indesirable, ecarte le bruit evident et pousse chaque fil plausible a
   `POST /api/demandes/intake` (secret `INBOX_SCAN_SECRET`, a defaut
   `SITE_LEADS_SECRET`, en-tete `x-inbox-secret`).
2. `lib/demandes.mjs` (module pur, teste) calcule le score 0..12, la
   confiance (`haute` >= 7, `moyenne` >= 4, `basse`), decide de stocker
   (>= 3) et de libeller (>= 7). La reponse `{ stored, label }` pilote le
   libelle Gmail « DEVIS A FAIRE » pose par le script.
3. `lib/demandes-service.js` ecrit `demandes/{threadId}` (Firestore, serveur
   uniquement) et les pieces jointes PDF/images dans Storage
   `demandes/{threadId}/`. Un fil deja connu est mis a jour (nouveaux
   messages) sans toucher au statut, aux notes ni a l'analyse.
4. `components/DemandesPage.jsx` : liste par statut (`nouvelle`,
   `a-chiffrer`, `devis-envoye`, `sans-suite`, `exclue`), recherche, panneau
   de detail avec lien vers le fil Gmail, bouton « Analyser avec l'IA »,
   bouton « Creer la fiche client », notes internes, bouton « Pas une
   demande » (fil seul, ou aussi l'adresse de l'expediteur, ou tout son
   domaine sauf messagerie grand public). Une demande exclue reste stockee
   au statut `exclue` : l'ingestion ne la ressuscite jamais ; les expediteurs
   exclus (`demandesSettings/blocklist`) ne sont plus stockes du tout ; le
   scan Gmail retire le libelle des fils exclus (`GET /api/demandes/intake
   ?exclusions=1&since=`). Onglet « Exclues » pour retablir ou retirer un
   expediteur de la liste.
5. `lib/demande-analysis.js` : une requete a un modele de langage en sortie
   structuree (`ANALYSIS_JSON_SCHEMA`) : resume, demandeur, chantier, lignes
   a chiffrer normalisees (mm, L x H), exigences (Uw/Sw, delai), pieces
   jointes lues, infos manquantes, message de relance a copier, priorite.
   Deux fournisseurs : Gemini (Google AI Studio, palier gratuit, prioritaire,
   modele Flash stable decouvert via l'API ou `GEMINI_MODEL`) et Claude
   (API Anthropic, `claude-opus-5-5` par defaut, repli serveur
   `fallbacks: "default"`). Jamais d'envoi automatique au client.
6. « Creer la fiche client » : fiche `users/{SITE_LEADS_OWNER_UID}/clients`
   (`leadSource: 'email'`) + dossier de commission `lead-{clientId}` avec la
   source `email`, comme pour le site.

### 12.2 Routes

| Route | Auth | Role |
| --- | --- | --- |
| `POST /api/demandes/intake` | secret partage | ingestion d'un fil, reponse `{ stored, created, score, confidence, label }` |
| `GET /api/demandes/intake?exclusions=1&since=` | secret partage | fils exclus depuis une date (retrait du libelle Gmail) |
| `GET /api/demandes` | admin | liste allegee + `analysisConfigured` |
| `GET /api/demandes?id=` | admin | une demande complete |
| `POST /api/demandes` | admin | `update` (statut, notes), `create-client`, `exclude` (`blockSender`, `blockDomain`), `blocklist-remove` |
| `POST /api/demandes/analyze` | admin | `{ id }`, `maxDuration` 60 s |

### 12.3 Variables d'environnement

- `INBOX_SCAN_SECRET` : secret du scan (sinon `SITE_LEADS_SECRET`).
- `GEMINI_API_KEY` : analyse IA gratuite (cle Google AI Studio sans
  facturation liee ; pour un compte de l'EEE, Google applique les conditions
  du palier payant : pas d'entrainement sur les donnees). `GEMINI_MODEL`
  facultatif.
- `ANTHROPIC_API_KEY` : analyse par Claude, payante a l'usage.
  `DEMANDES_ANALYSIS_MODEL` facultatif.
- `DEMANDES_ANALYSIS_PROVIDER` = `gemini` | `anthropic` : force le choix si
  les deux cles existent (sinon Gemini d'abord).
- Sans aucune cle, la liste fonctionne et le bouton reste desactive (bandeau
  explicite).

Acces : icone « boite de reception » du pied de sidebar (desktop) et de la
topbar (mobile), administrateurs uniquement ; URL `/demande`. Regles
Firestore : `demandes/*` ferme au client (a deployer avec
`firebase deploy --only firestore:rules`).

## 16. Demandes du configurateur du site : le brouillon de devis

Ajout du 12/10/2026. Le configurateur public du site (`/configurateur`,
branche `feat/configurateur` de site-sarange) envoie au script Google la
demande structuree `project_json` (une entree par menuiserie : phrase du
client, reference de CE catalogue, vitrage Riou, coloris, cotes en mm,
options, volet lie, Velux, panneau, notes) et un `lead_id` par projet. Le
script la relaie telle quelle a `POST /api/leads` (`project`, `leadId`).

La route cree alors, en plus de la fiche client et du dossier de commission,
un devis BROUILLON dans `users/{SITE_LEADS_OWNER_UID}/quotes` :

1. `lib/lead-quote-import.mjs` (pur) traduit chaque ligne en ligne de panier
   a la forme exacte de `handleAddToCart` : produit et feuille, prix de grille
   (`getPriceForMm`) ou tarif de repli hors grille, `glazingOption` resolu par
   `getSelectedGlazing`, `colorOption` + `rawColorState` deduits du libelle du
   site, OB / grille sur le vantail principal, petits bois 26x8, volet lie en
   ligne « Volet roulant » separee (manoeuvre, cotes et couleur exterieure de
   la fenetre, jamais monobloc d'office), pose selon « Fourniture + Pose »,
   Uw/Sw calcules. Box
   domotique : une seule ligne a prix fixe, GAPOSA pour des solaires,
   CHERUBINI pour du radio. Velux : ligne libre pre-remplie comme
   `handleVeluxValidate` (reference, description, image, gamme, thermique),
   prix a saisir. Garage, veranda, reparation, pieces detachees, porte de
   service, bois, references inconnues : lignes libres a 0 avec leur
   designation. Panneau de porte repris ; tierce et imposte : produit
   « Porte + tierce / imposte » aux cotes donnees (lib/door-composite.mjs),
   proportion par defaut et note sans cote ; cintrage : note.
2. `lib/lead-quote-service.js` (serveur) ecrit le document via
   `buildQuoteDraftRecord` (titre « Site · Nom », `currentStep` 2, TVA par
   defaut, sans numero de devis) et un bloc `leadImport` : `leadId`,
   `payloadHash` (empreinte stable du `payload` ecrit), `photoCount`,
   `importedAt`, `updateCount`. Idempotence : un envoi avec le meme `leadId`
   met le brouillon a jour tant que `hash(payload)` vaut encore
   `leadImport.payloadHash` et que le statut est `draft` ; sinon `skipped`.

Dans le panier, chaque ligne importee affiche un bloc ambre « Demande du
site » : la phrase du client (`leadTitle`) et les notes pour le bureau
(`leadNotes` : cotes a relever, prix a chiffrer, panneau choisi…). Ces deux
champs ne sont jamais repris sur le PDF ni dans l'export comptable.

Reponse de la route : `{ success, clientId, created, quote: { action, quoteId,
lineCount } }` avec `action` = `created` | `updated` | `skipped` | `none` |
`error`. Comme le reste de la route, l'import est best-effort : un echec ne
bloque ni la fiche client ni l'email au bureau.

Photos : le site envoie chaque photo DES LA PRISE, depuis le navigateur du
visiteur, a `POST /api/leads/photos` (route publique, une photo par requete
en multipart, CORS limite aux origines du site : www.sarange.fr, previews
`site-sarange-*.vercel.app`, localhost). `lib/lead-photo-service.js` verifie
le `leadId`, la taille (2,5 Mo), la signature binaire (JPEG, PNG, WebP) et le
nombre par projet (30), puis ecrit dans Storage sous
`configurateur-photos/{leadId}/{uploadId}.jpg` avec le nom, les dimensions et
l'identifiant local de la photo en metadonnees. A l'import du brouillon,
`listLeadPhotos(leadId)` retrouve toutes les photos du projet :
`attachLeadPhotos` les rattache a leur ligne (`item.leadPhotos`, d'apres
`line.photos` relaye par le script v2.10) ou, sans correspondance, les montre
toutes sur la premiere ligne (`leadShowAllPhotos`). `leadImport.photos` garde
la liste. Dans le panier, `components/LeadPhotoStrip.jsx` lit
`GET /api/leads/photos?leadId=` (jeton Firebase, URL signees v4 d'une heure)
une fois par projet et affiche les vignettes sous la ligne.

## 17. Espace partenaire (`/partenaire`) : volets solaires vendus par un apporteur

Un partenaire (aujourd'hui MAT COM) vend des volets roulants solaires **au nom
de SARANGE** (vente directe : SARANGE facture le client). Il a son propre
espace, separe de l'application interne. Livre : socle (role, grille, moteur),
ecran de devis complet, PDF SARANGE et signature (lien e-mail ou sur place),
liste des devis du partenaire. A venir : espace admin des gains et releves
mensuels, transport, achat-revente.

### 17.1 Confidentialite : le depot est PUBLIC

- `MATCOM/` (classeurs de travail, modele economique confidentiel, extraction
  privee, tests sur les chiffres reels) est dans `.gitignore` : **jamais
  versionne**.
- Versionnee : uniquement la grille publique `data/partner/matcom-tarif.json`
  (prix public TTC par taille, coffre, moteur, accessoires au prix public,
  paliers de pose), deja connue du partenaire.
- Le modele confidentiel (couts matiere par taille, couts accessoires,
  hypotheses, parts internes, seuils de marge) vit dans Firestore
  `partnerModels/{partnerId}` (+ copie datee `versions/{version}`), sans
  regle d'ouverture : lecture serveur uniquement (Admin SDK).
- Le code ne contient aucun chiffre ni nom de beneficiaire interne : les
  parts internes sont des donnees du modele (`internalShares`).

### 17.2 Chaine de donnees

1. `python scripts/partner/extract-matcom.py` (openpyxl) lit les classeurs de
   `MATCOM/`, **verifie que les 1 157 prix publics recalcules par le modele
   sont identiques a la grille partenaire**, puis ecrit la grille publique et
   `MATCOM/matcom-model.private.json`.
2. Publication dans Firestore, au choix :
   - dans l'app : administrateur connecte sur `/partenaire`, carte « Modele de
     prix confidentiel », fichier `MATCOM/matcom-model.private.json` ->
     `POST /api/partner/model` (administrateurs uniquement ; `GET` ne renvoie
     que la version publiee, jamais le contenu) ;
   - depuis le poste : `node scripts/publish-matcom-model.mjs --key=<cle de
     compte de service>` (les variables Firebase Admin de Vercel sont
     « sensibles » et arrivent vides avec `vercel env pull`).
   Dans les deux cas le modele est controle contre la grille publique (chaque
   taille et chaque accessoire a un cout) ; `--dry-run` calcule en plus le
   dossier temoin de la proposition (340,65 EUR) sans rien ecrire.
3. `lib/partner/partner-model-service.js` (server-only) lit le modele (cache
   5 min) et calcule ; `POST /api/partner/pricing` renvoie la vue partenaire.

### 17.3 Moteur `lib/partner/partner-pricing.mjs` (pur, teste)

- Cote tableau arrondie a la taille superieure de la grille (2150 mm seulement
  en 1200 et 1600 de large) ; hors grille = bloquant.
- Pose : palier degressif selon le nombre total de volets, releve au plancher
  automatique qui tient les seuils de marge.
- Assiette des commissions = CA HT - transport refacture au cout reel -
  evacuation. Part partenaire 15 % (fourniture seule) / 18 % (avec pose),
  parts internes et provision SAV selon le modele.
- Remise maximale = celle qui tient les seuils de marge SARANGE. Au-dela :
  remise « forcee », double confirmation exigee, marge SARANGE figee, parts
  internes proportionnelles au CA reel, surplus pris sur la part du
  partenaire ; refusee quand cette part deviendrait negative.
- Prix unitaire HT arrondi au centime PUIS multiplie par la quantite (regle
  des devis) : le devis retombe au centime sur le calcul (529 EUR TTC =
  440,83 EUR HT, 3 volets = 1 322,49 EUR HT).
- Teinte hors standard : prix en attente (estimation seulement) tant que
  SARANGE n'a pas saisi le prix fournisseur (champ reserve aux administrateurs).
- `toPartnerView` retire tout ce qui est interne (couts, parts, marges) : seule
  forme renvoyee a un compte partenaire. `sanitizePartnerDossierInput` borne la
  saisie (TVA 20 % en fourniture seule, 5,5 %, 10 % ou 20 % avec pose ; a
  5,5 % ou 10 % le PDF imprime l'encart de certification, que le client
  valide en signant ; prix speciaux et couts de livraison reserves aux
  administrateurs ; champs facultatifs omis, jamais `undefined`).
- Hypotheses datees : `publishPartnerHypotheses` publie une nouvelle version
  du modele (taux, parts internes, couts unitaires ; couts matiere repris de
  la version de base) avec une date d'effet. Le calcul prend la derniere
  version dont la date d'effet est passee (heure de Paris).

### 17.3 bis Devis, envoi et signature

- `lib/partner/partner-quote.mjs` (pur, teste) : fiche client, details
  (piece, type de pose, anciens volets a evacuer, note pour SARANGE) et lignes
  du devis. Volets et accessoires = lignes `custom-product` aux prix EXACTS du
  moteur (le volet solaire du catalogue appliquerait ses coefficients), pose
  en sous-ligne (`customPoseHt`), remise = ligne `remise-commerciale`,
  evacuation = ligne `gestion-dechets` calculee au poids comme au bureau
  (volets 12 kg/m2, hors commission). Reglement : 100 % a la commande en
  fourniture seule, echeancier fabrication/pose avec pose. Designation :
  « Volet roulant solaire » (la marque GAPOSA seulement dans le detail),
  « Coffre aluminium a pan coupe » sans taille, aucune mention de reprise
  des cotes. Schema du volet : dessine par le navigateur au moment du PDF
  (`lib/partner/partner-volet-drawing.mjs` + `renderMenuiserieToDataURL`,
  meme rendu que le volet solaire du bureau), jamais stocke dans le devis.
- `lib/partner/partner-quote-service.js` (server-only) : le devis est ecrit
  dans `users/{ownerUid}/quotes` (compte de `resolveSiteLeadsOwnerUid`, comme
  les demandes du site) : SARANGE le voit dans « Mes devis », numerote (heure
  de Paris), avec ses CGV figees. Le dossier `partnerDossiers/{quoteId}`
  (aucune regle Firestore, serveur seulement) garde la saisie, la vue
  partenaire, le calcul interne complet et l'appartenance (`partnerUid`).
  Tout est recalcule cote serveur a chaque enregistrement ; un devis signe ne
  se modifie plus ; un devis envoye puis modifie desactive l'ancien lien.
- Routes : `GET/POST /api/partner/quotes` (liste + catalogue public, un devis,
  apercu en direct, enregistrement), `POST /api/partner/upload` (PDF en
  morceaux dans la zone de transit DU partenaire), `POST /api/partner/send`.
- Le PDF est produit par le navigateur (`buildQuotePdfDocument`, meme
  generateur que le bureau) depuis le devis enregistre ; l'envoi recontrole
  son numero et ses totaux. `createAndSendQuoteDelivery` recoit
  `stagingUserId` (zone de transit du partenaire) et `partner`, conserve dans
  la session : tous les e-mails au client partent de l'adresse SARANGE sous le
  nom « SARANGE – votre conseiller <nom> », reponse au conseiller, copie
  cachee au conseiller et a `QUOTE_SIGNATURE_INTERNAL_EMAIL`, ligne « Votre
  conseiller » dans le corps. Le nom vient du compte Google du partenaire.
- « Faire signer » : envoi par e-mail puis ouverture de `/signature/<id>` sur
  l'appareil du partenaire (le client signe sur place ; un devis deja envoye
  et inchange s'ouvre sans renvoi). « Ecran client » masque le gain.
- Teinte hors standard : le partenaire saisit la teinte demandee
  (`details.volets[id].colorName`) ; SARANGE saisit le prix public TTC dans
  l'administration, stocke dans `partnerDossiers/{id}.specialPrices` avec les
  cotes : `applySpecialPrices` ne l'applique que si la teinte et les cotes
  n'ont pas change. Le devis est alors recalcule et devient envoyable.

- Recherche (client, numero, ville, e-mail, telephone ; sans accents),
  relance des devis envoyes (memes e-mails a 3 niveaux que le bureau, via
  `sendQuoteSignatureReminder` ; `reminderCount`/`lastReminder` sur le
  dossier), suppression discrete en bas du devis : le devis part dans
  `users/{owner}/quotes_corbeille` (30 jours, restaurable depuis « Mes
  devis »), son lien de signature cesse de fonctionner ; un devis signe ne
  se supprime pas. La liste n'affiche que les devis qui existent encore.
- Personnalisation (`lib/partner/partner-profile.mjs`, `partnerProfiles/{uid}`
  serveur seulement, route `/api/partner/profile`) : nom affiche, telephone
  (ligne « Votre conseiller » et relances) et message d'envoi par defaut,
  modifiable a chaque envoi. Pour une session partenaire, les e-mails parlent
  de volets roulants (message par defaut, relances) et non de menuiseries.
- PWA : `public/partenaire.webmanifest` (start_url et scope `/partenaire`),
  declare par `app/partenaire/page.js` : installee depuis l'espace
  partenaire, l'application s'ouvre sur /partenaire, pas sur le bureau.

- Petits plus : dupliquer un devis, lien de signature par SMS / WhatsApp
  (`partner-share.mjs`), « Mes commissions » (`partner-statement.mjs`,
  par mois de signature), e-mail au partenaire a l'ouverture, la signature
  ou le refus (`notifyPartnerOfEvent`).
- Photos de chantier (`partner-photos-service.js`, Storage
  `partner-dossiers/{quoteId}/` ou `partner-requests/{id}/`, jamais d'URL
  publique : image servie par `/api/partner/photos` apres controle), cotes et
  remarques par volet (`details.volets[id].siteNote`), suivi apres signature
  (`partner-follow-up.mjs`, coche dans l'admin, lu par le partenaire).
- Demandes de devis complementaire (`partner-request.mjs`,
  `partner-request-service.js`, collection serveur `partnerRequests`, route
  `/api/partner/requests`) : aluminium, teinte exceptionnelle, autre produit.
  SARANGE recoit un e-mail (`sendPartnerRequestNotification`), fait le devis
  au bureau puis le rattache par son numero dans l'admin (on garde l'id du
  devis : le numero change a chaque modification). Signe (variante signee),
  le HT du devis donne la commission (15 % par defaut, taux et base
  reglables), dans « Mes commissions » et les releves. Une fois le devis
  envoye au client, il apparait en tete de l'accueil du partenaire
  (`PartnerOfficeQuotes.jsx`) : avancement, prix et commission par variante,
  PDF en lecture seule (`GET /api/partner/requests?documentOf=`, envoye ou
  signe). Le lien de signature du client n'est jamais transmis.
- Variantes (`partner-variants.mjs`, 3 au plus) : chaque variante a sa saisie
  (volets, pose, TVA, remise) chiffree par le serveur ; le client est commun.
  Devis `variantsMode` comme au bureau, CGV figees par variante, PDF
  comparatif + PDF signable par variante (`buildMultiVariantQuotePdfDocument`),
  totaux de chaque PDF recoupes avec le dossier a l'envoi. Le dossier garde
  `variants[]` (saisie, calcul, repartition) ; la variante signee
  (`signatureWorkflow.selectedVariantId`, `pickPartnerVariant`) fait foi pour
  la commission, la liste et les releves.
- Fenetres, portes-fenetres, coulissant 2 vantaux, porte d'entree (vitree,
  pleine, panneau decoratif) et volets roulants radio / filaire / manuel, en
  PVC blanc ou bicolore blanc / 7016 (volets : blanc, 7016 ou chene dore),
  section
  discrete sous les volets solaires (`PartnerProductsCard.jsx`, saisie
  `dossier.products`) :
  - prix = prix de l'application du bureau x 0,80 : ligne fabriquee par
    `buildLeadCartItems`, prix par `calculateItemPrice`, designation par
    `generateDesignation`, schema decrit pour le dessin du PDF
    (`partner-office-products.mjs`) ; le catalogue du bureau
    (`users/{owner}/catalogue/config` : coefficients, options, vitrages) est
    lu par `partner-catalogue-service.js` (cache 5 min) et applique avant le
    calcul ; hors grille ou sans prix : refuse (demande a SARANGE) ;
  - prix unitaire relevable par le partenaire (`unitPriceHt`), jamais sous le
    prix calcule ; volets solaires en chene dore : grille + 15 %
    (`PARTNER_COLORS`, `partner-pricing.mjs`) ;
  - pose : bareme par famille (`partner-products.mjs` : volets 300 a 210,
    menuiseries 340 a 250, portes 490 a 400), palier choisi sur le nombre
    TOTAL d'appareils du chantier, volets solaires compris (le palier des
    volets solaires aussi) ;
  - parts du partenaire et internes sur le montant avant remise, remise prise
    entierement sur la part du partenaire, refusee quand elle deviendrait
    negative ; couts de revient non connus : « reste SARANGE avant couts »
    seulement (`internal.products`) ;
  - devis : lignes « Produit/Service » au prix exact, avec la designation du
    bureau et le schema dessine au moment du PDF
    (`buildPartnerProductDrawingItem`) ; l'evacuation compte aussi les
    menuiseries (poids au m2 de leur famille).

### 17.3 ter Administration (`/partenaires-admin`)

- Page a part, administrateurs seulement (`/api/partner/admin` revérifie le
  role a chaque appel, sans cache). Ne figure dans aucun menu.
- Dossiers : prix client HT/TTC, part du partenaire, parts internes, SAV,
  couts, marges contributive et complete de SARANGE (EUR et %), voyant
  vert/rouge selon les seuils, remise forcee, note, prix des teintes hors
  standard, case « commission payee » sur les devis signes.
- Releves mensuels (devis signes, par mois de signature) : totaux, export CSV
  complet (interne) et export CSV a transmettre au partenaire (ses montants
  seulement).
- Hypotheses : version en vigueur, versions programmees, publication d'une
  nouvelle version avec date d'effet. Les devis enregistres gardent leur
  calcul.
- Demandes : demandes de devis complementaire (photos, statut, devis du
  bureau rattache par numero, taux et base de commission, note interne jamais
  montree au partenaire, commission payee) ; les signees entrent dans les
  releves mensuels et l'export partenaire.
- Dossiers a variantes : montants de chaque variante, et variante signee.
- Dossiers avec fenetres ou autres volets : bloc a part (prix client, part du
  partenaire, parts internes, SAV, reste SARANGE avant couts), voyant gris ;
  marges et voyant vert/rouge sur les volets solaires seulement.

### 17.4 Acces

- `appAccess/devis.partners` : liste geree dans Parametres > Acces (role
  « Partenaire »). Un partenaire a `allowed = false` (aucune page ni route de
  l'application interne, meme liste non appliquee) et `isPartner = true`.
  Variable d'environnement equivalente, facultative : `DEVIS_PARTNER_EMAILS`
  (meme principe que `DEVIS_ADMIN_EMAILS`).
- `verifyPartnerFromRequest` (lib/firebase/admin.js) protege `/api/partner/*`
  (partenaire ou administrateur).
- `FirebaseProvider` garde le partenaire connecte et le renvoie vers
  `/partenaire` depuis toute autre page (sauf `/signature` et `/reception`).

### 17.5 Tests

`tests/partner-pricing.test.mjs` : grille (liste blanche des champs publics),
arrondis, coffre et moteur, pose, commissions de l'exemple (198,37 / 340,65),
remise forcee, teinte speciale, extras, nettoyage de saisie, vue partenaire.
Les tests sur les chiffres reels (remise max 1,28 %, tableau des remises
forcees) sont dans `MATCOM/partner-pricing.private.test.mjs`, executes
seulement sur le poste qui possede l'extraction privee.
`tests/partner-quote.test.mjs` : le devis retombe au centime sur le moteur
(HT, TVA, TTC) avec pose, accessoires, evacuation, remise libre et forcee ;
contrat, reglement, fiche client, teinte en attente non envoyable, prix de
teinte applique seulement aux memes cotes, devis a 5,5 %. Le test du moteur
couvre aussi les hypotheses modifiees (bornes, parts existantes seulement) et
l'absence de valeur `undefined` dans la saisie nettoyee.
`tests/partner-profile.test.mjs` (profil, recherche, partage, releve, suivi),
`tests/partner-request.test.mjs` (demandes, commission, ligne de releve),
`tests/partner-variants.test.mjs` (saisie des variantes, variante qui fait
foi, saisie rejouee), `tests/partner-volet-drawing.test.mjs` (schema reel du
PDF : panneau solaire, cotes, teinte), `tests/partner-products.test.mjs`
(fenetres et autres volets : meme prix que le selecteur du bureau, catalogue
applique, hors grille, baremes de pose sur tout le chantier, remise prise sur
la part du partenaire, devis au centime avec schema et evacuation).
