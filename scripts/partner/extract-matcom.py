#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
extract-matcom.py
─────────────────────────────────────────────────────────────────────────────
Extrait des classeurs du partenaire MAT COM (dossier MATCOM/, jamais versionné)
les deux jeux de données de l'espace partenaire :

  1. data/partner/matcom-tarif.json  — PUBLIC, versionné (le dépôt est public) :
     ce que MAT COM voit déjà dans la grille qui lui a été remise : prix public
     TTC par taille, coffre et moteur (informations techniques), statut de la
     référence, accessoires au prix public, paliers de pose. AUCUN coût, aucun
     prix d'achat partenaire, aucune part interne.

  2. MATCOM/matcom-model.private.json — CONFIDENTIEL, jamais versionné :
     hypothèses du modèle économique (coûts, parts internes, taux, seuils), coût matière
     par taille, coût d'achat des accessoires. Publié ensuite dans Firestore
     (lecture serveur uniquement) par scripts/publish-matcom-model.mjs.

Usage (depuis la racine du dépôt) :
    python scripts/partner/extract-matcom.py [dossier MATCOM]   (openpyxl requis)

Contrôle intégré : le prix public retenu recalculé par le modèle confidentiel
(colonne « Public TTC retenu ») doit être identique à la grille partenaire,
taille par taille ; sinon le script s'arrête sans rien écrire.
"""

import json
import math
import os
import sys
from datetime import date

import openpyxl

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SOURCE_DIR = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "MATCOM")
PARTNER_FILE = os.path.join(SOURCE_DIR, "SARANGE_MAT_COM_Tarifs_et_simulation.xlsx")
# Classeur confidentiel : seul fichier du dossier dont le nom finit ainsi.
MODEL_SUFFIX = "_Modele_confidentiel.xlsx"
MODEL_FILE = next(
    (os.path.join(SOURCE_DIR, name) for name in sorted(os.listdir(SOURCE_DIR)) if name.endswith(MODEL_SUFFIX))
    if os.path.isdir(SOURCE_DIR) else (),
    os.path.join(SOURCE_DIR, "(classeur" + MODEL_SUFFIX + " introuvable)"),
)
PUBLIC_OUT = os.path.join(ROOT, "data", "partner", "matcom-tarif.json")
PRIVATE_OUT = os.path.join(SOURCE_DIR, "matcom-model.private.json")

# Libellé du classeur → identifiant stable des accessoires (les deux classeurs
# emploient les mêmes libellés).
ACCESSORY_IDS = {
    "Commande murale supplémentaire": "commande-murale",
    "Télécommande 1 canal": "telecommande-1",
    "Télécommande 5 canaux": "telecommande-5",
    "Télécommande 16 canaux": "telecommande-16",
    "Télécommande 16 canaux horloge": "telecommande-16-horloge",
    "RollAppX": "box-rollappx",
    "Rallonge panneau 5 m": "rallonge-panneau-5m",
}

ACCESSORY_LABELS = {
    "commande-murale": "Émetteur mural supplémentaire",
    "telecommande-1": "Télécommande 1 canal",
    "telecommande-5": "Télécommande 5 canaux",
    "telecommande-16": "Télécommande 16 canaux",
    "telecommande-16-horloge": "Télécommande 16 canaux avec horloge",
    "box-rollappx": "Box domotique Gaposa RollAppX",
    "rallonge-panneau-5m": "Rallonge de panneau solaire 5 m",
}

# Paramètres de l'onglet Hypotheses (libellé exact → clé du modèle). Les parts
# internes sont les lignes « Commission <bénéficiaire> » : leur nom n'est pas
# écrit ici (dépôt public), il est repris du classeur.
INTERNAL_SHARE_PREFIX = "Commission "
HYPOTHESIS_KEYS = {
    "Coût horaire atelier": "workshopHourlyCost",
    "Temps atelier": "workshopHoursPerUnit",
    "Emballage expédition": "packagingPerUnit",
    "Frais fixes imputés": "fixedCostPerUnit",
    "Coût pose standard": "poseCostPerUnit",
    "MAT COM sans pose": "partnerRateSupply",
    "MAT COM avec pose": "partnerRateWithPose",
    "Provision SAV": "savRate",
    "Marge contributive min.": "minContributionRate",
    "Marge complète min.": "minFullMarginRate",
    "TVA fourniture": "vatSupply",
    "Prix pose 1 volet": "pose1",
    "Prix pose 2 volets": "pose2",
    "Prix pose 3 à 5": "pose3to5",
    "Prix pose 6 à 9": "pose6to9",
    "Prix pose 10+": "pose10plus",
}


def fail(message):
    print(f"ERREUR : {message}", file=sys.stderr)
    sys.exit(1)


def round_up(value, step):
    return math.ceil(value / step - 1e-9) * step


def main():
    for path in (PARTNER_FILE, MODEL_FILE):
        if not os.path.exists(path):
            fail(f"fichier introuvable : {path}")

    partner_wb = openpyxl.load_workbook(PARTNER_FILE, data_only=False)
    model_wb = openpyxl.load_workbook(MODEL_FILE, data_only=False)

    # ── Hypothèses ──────────────────────────────────────────────────────────
    hyp, shares = {}, []
    for row in model_wb["Hypotheses"].iter_rows(min_row=4):
        label, value = row[0].value, row[1].value
        if label in HYPOTHESIS_KEYS:
            hyp[HYPOTHESIS_KEYS[label]] = float(value)
        elif isinstance(label, str) and label.startswith(INTERNAL_SHARE_PREFIX):
            name = label[len(INTERNAL_SHARE_PREFIX):].strip()
            shares.append({"id": name.lower().split()[0], "label": name, "rate": float(value)})
    missing = [key for key in HYPOTHESIS_KEYS.values() if key not in hyp]
    if missing:
        fail(f"hypothèses absentes du classeur confidentiel : {missing}")
    if not shares:
        fail("aucune part interne (« Commission … ») dans le classeur confidentiel")
    internal_rate = sum(share["rate"] for share in shares)

    # ── Grille partenaire (prix public TTC, statut) ─────────────────────────
    partner_rows = {}
    for row in partner_wb["Tarifs"].iter_rows(min_row=4):
        key = row[0].value
        if not key or not isinstance(row[1].value, (int, float)):
            continue
        partner_rows[key] = {
            "width": int(row[1].value),
            "height": int(row[2].value),
            "publicTtc": float(row[3].value),
            "validated": str(row[6].value or "").startswith("Référence validée"),
        }

    # ── Matrice confidentielle (coût matière, coffre, moteur) ───────────────
    workshop = hyp["workshopHourlyCost"] * hyp["workshopHoursPerUnit"]
    deduction_public = 1 - internal_rate - hyp["partnerRateSupply"] - hyp["savRate"]
    sizes, costs = [], {}
    for row in model_wb["Matrice"].iter_rows(min_row=4):
        key = row[0].value
        if not key or not isinstance(row[1].value, (int, float)):
            continue
        if key not in partner_rows:
            fail(f"taille {key} présente dans la matrice mais pas dans la grille partenaire")
        material = max(float(row[5].value), float(row[6].value))
        target_ttc = float(row[8].value)

        # Contrôle : « Public TTC retenu » du modèle = prix de la grille partenaire.
        direct = material + workshop + hyp["packagingPerUnit"]
        floor_ttc = max(
            direct / (deduction_public - hyp["minContributionRate"]),
            (direct + hyp["fixedCostPerUnit"]) / (deduction_public - hyp["minFullMarginRate"]),
        ) * (1 + hyp["vatSupply"])
        retained_ttc = max(target_ttc, round_up(floor_ttc - 9, 10) + 9)
        published = partner_rows[key]["publicTtc"]
        if abs(retained_ttc - published) > 0.005:
            fail(f"{key} : prix public du modèle {retained_ttc} ≠ grille partenaire {published}")

        info = partner_rows[key]
        sizes.append([info["width"], info["height"], published, int(row[3].value), int(row[4].value), info["validated"]])
        costs[key] = round(material, 4)

    if len(sizes) != len(partner_rows):
        fail(f"{len(partner_rows)} tailles dans la grille partenaire, {len(sizes)} dans la matrice")
    sizes.sort(key=lambda entry: (entry[0], entry[1]))

    # ── Accessoires ─────────────────────────────────────────────────────────
    public_accessories, accessory_costs = [], {}
    for row in model_wb["Accessoires"].iter_rows(min_row=4):
        label = row[0].value
        if label not in ACCESSORY_IDS:
            continue
        accessory_id = ACCESSORY_IDS[label]
        public_accessories.append({
            "id": accessory_id,
            "label": ACCESSORY_LABELS[accessory_id],
            "publicTtc": float(row[3].value),
        })
        accessory_costs[accessory_id] = float(row[1].value)
    if len(public_accessories) != len(ACCESSORY_IDS):
        fail("accessoires incomplets dans le classeur confidentiel")

    version = date.today().isoformat()
    public_payload = {
        "partnerId": "matcom",
        "version": version,
        "note": "Grille partenaire MAT COM, prix public TTC (TVA 20 %), blanc et RAL 7016, hors transport et pose. Généré par scripts/partner/extract-matcom.py : ne pas modifier à la main.",
        "vatSupply": hyp["vatSupply"],
        "sizeColumns": ["width", "height", "publicTtc", "coffreMm", "motorNm", "validated"],
        "sizes": sizes,
        "accessories": public_accessories,
        "poseTiers": [
            {"min": 1, "max": 1, "priceHt": hyp["pose1"]},
            {"min": 2, "max": 2, "priceHt": hyp["pose2"]},
            {"min": 3, "max": 5, "priceHt": hyp["pose3to5"]},
            {"min": 6, "max": 9, "priceHt": hyp["pose6to9"]},
            {"min": 10, "max": None, "priceHt": hyp["pose10plus"]},
        ],
    }

    private_payload = {
        "partnerId": "matcom",
        "version": version,
        "effectiveFrom": version,
        "source": os.path.basename(MODEL_FILE),
        "hypotheses": {
            "workshopHourlyCost": hyp["workshopHourlyCost"],
            "workshopHoursPerUnit": hyp["workshopHoursPerUnit"],
            "packagingPerUnit": hyp["packagingPerUnit"],
            "fixedCostPerUnit": hyp["fixedCostPerUnit"],
            "poseCostPerUnit": hyp["poseCostPerUnit"],
            "partnerRateSupply": hyp["partnerRateSupply"],
            "partnerRateWithPose": hyp["partnerRateWithPose"],
            "savRate": hyp["savRate"],
            "minContributionRate": hyp["minContributionRate"],
            "minFullMarginRate": hyp["minFullMarginRate"],
        },
        "internalShares": shares,
        "materialCosts": costs,
        "accessoryCosts": accessory_costs,
    }

    os.makedirs(os.path.dirname(PUBLIC_OUT), exist_ok=True)
    with open(PUBLIC_OUT, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(public_payload, handle, ensure_ascii=False, separators=(",", ":"))
        handle.write("\n")
    with open(PRIVATE_OUT, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(private_payload, handle, ensure_ascii=False, indent=1)
        handle.write("\n")

    print(f"{len(sizes)} tailles, {len(public_accessories)} accessoires, version {version}")
    print(f"public  : {os.path.relpath(PUBLIC_OUT, ROOT)}")
    print(f"privé   : {os.path.relpath(PRIVATE_OUT, ROOT)} (jamais versionné)")


if __name__ == "__main__":
    main()
