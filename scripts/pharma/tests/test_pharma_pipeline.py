#!/usr/bin/env python3
"""
100% offline unit tests for the MeSHcraft Studio Pharma Pipeline:
- D005343 (Fibrinolytic Agents) ATC3/ATC4 isolation (no B01AA/AB/AC/AE/AF leakage)
- International WHO ATC INN extraction (`internationalInns`)
- Excluded super-classes metadata (`excludedSuperclasses`, > 35 INNs)
- Secondary ATC4 clinical index (`atc4Classes`: B01AA, B01AE, B01AF)
- Functional diff compatibility (`diff_index.py`) on schema v2
- `discover_latest_smt_version()` explicit descending sort by `publishedDate`
- `download_cached()` exponential backoff retries (transient vs fail-fast)
"""

from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

PHARMA_DIR = Path(__file__).resolve().parent.parent
if str(PHARMA_DIR) not in sys.path:
    sys.path.insert(0, str(PHARMA_DIR))

import build_bdpm_mesh_index as builder  # noqa: E402
import diff_index  # noqa: E402


def _make_bdpm_entry(inn: str, atc5: list[str], mono: bool = True) -> dict[str, object]:
    return {
        "inn": inn,
        "atc5": set(atc5),
        "frNames": {inn.upper()},
        "cisMonotherapy": {f"cis-{inn}"} if mono else set(),
        "cisCombination": set() if mono else {f"cis-combo-{inn}"},
        "routes": {"orale"},
    }


def _build_synthetic_fixture() -> tuple[dict[str, object], dict[str, object]]:
    """Builds a minimal, 100% deterministic in-memory BDPM + WHO ATC + NLM MeSH fixture."""
    bdpm_inns: dict[str, dict[str, object]] = {
        # B01AD Fibrinolytics (FR)
        "alteplase": _make_bdpm_entry("alteplase", ["B01AD02"]),
        "tenecteplase": _make_bdpm_entry("tenecteplase", ["B01AD11"]),
        # B01AA Vitamin K antagonists (FR)
        "warfarin": _make_bdpm_entry("warfarin", ["B01AA03"]),
        "acenocoumarol": _make_bdpm_entry("acenocoumarol", ["B01AA07"]),
        "fluindione": _make_bdpm_entry("fluindione", ["B01AA12"]),
        # B01AB Heparins (FR)
        "enoxaparin": _make_bdpm_entry("enoxaparin", ["B01AB05"]),
        "tinzaparin": _make_bdpm_entry("tinzaparin", ["B01AB10"]),
        # B01AC Antiplatelets (FR)
        "clopidogrel": _make_bdpm_entry("clopidogrel", ["B01AC04"]),
        "prasugrel": _make_bdpm_entry("prasugrel", ["B01AC22"]),
        # B01AE Direct thrombin inhibitors (FR)
        "dabigatran": _make_bdpm_entry("dabigatran", ["B01AE07"]),
        "argatroban": _make_bdpm_entry("argatroban", ["B01AE03"]),
        "bivalirudin": _make_bdpm_entry("bivalirudin", ["B01AE06"]),
        # B01AF Factor Xa inhibitors (FR)
        "apixaban": _make_bdpm_entry("apixaban", ["B01AF02"]),
        "rivaroxaban": _make_bdpm_entry("rivaroxaban", ["B01AF01"]),
        # A10BK SGLT2i (FR)
        "empagliflozin": _make_bdpm_entry("empagliflozin", ["A10BK03"]),
        "dapagliflozin": _make_bdpm_entry("dapagliflozin", ["A10BK01"]),
        "canagliflozin": _make_bdpm_entry("canagliflozin", ["A10BK02"]),
        # A10BH DPP-4i (FR)
        "sitagliptin": _make_bdpm_entry("sitagliptin", ["A10BH01"]),
        "vildagliptin": _make_bdpm_entry("vildagliptin", ["A10BH02"]),
        "saxagliptin": _make_bdpm_entry("saxagliptin", ["A10BH03"]),
        # C02KX Endothelin Receptor Antagonists (FR)
        "bosentan": _make_bdpm_entry("bosentan", ["C02KX01"]),
        "ambrisentan": _make_bdpm_entry("ambrisentan", ["C02KX02"]),
        "riociguat": _make_bdpm_entry("riociguat", ["C02KX05"]),
        # D000075242 JAK Inhibitors (FR — includes a drug with L04AA & D11AH to test non-pollution)
        "baricitinib": _make_bdpm_entry("baricitinib", ["L04AF02"]),
        "tofacitinib": _make_bdpm_entry("tofacitinib", ["L04AF01", "L04AA29"]),
        "delgocitinib": _make_bdpm_entry("delgocitinib", ["D11AH11"]),
        "ruxolitinib": _make_bdpm_entry("ruxolitinib", ["L01EJ01"]),
        "fedratinib": _make_bdpm_entry("fedratinib", ["L01EJ02"]),
        # D018942 Macrolides (FR — azithromycin also has S01AA26 to test non-pollution)
        "azithromycin": _make_bdpm_entry("azithromycin", ["J01FA10", "S01AA26"]),
        "clarithromycin": _make_bdpm_entry("clarithromycin", ["J01FA09"]),
        "erythromycin": _make_bdpm_entry("erythromycin", ["J01FA01", "D10AF02"]),
    }

    # Add 38 synthetic antibacterial molecules to trigger super-class exclusion (> 35 INNs) on D000900
    for idx in range(1, 39):
        mol_name = f"synthmycin{idx:02d}"
        bdpm_inns[mol_name] = _make_bdpm_entry(mol_name, [f"J01AA{idx:02d}"])

    # Non-FR WHO ATC5 entries (including noisy L04AA / D11AH / S01AA / B05CB / invalid labels)
    extra_who_atc5_by_en = {
        "streptokinase": ["B01AD01"],
        "urokinase": ["B01AD04"],
        "reteplase": ["B01AD07"],
        "phenprocoumon": ["B01AA04"],
        "dicoumarol": ["B01AA01"],
        "edoxaban": ["B01AF03"],
        "betrixaban": ["B01AF04"],
        "desirudin": ["B01AE01"],
        "ertugliflozin": ["A10BK04"],
        "linagliptin": ["A10BH05"],
        "alogliptin": ["A10BH04"],
        "macitentan": ["C02KX04"],
        "sitaxentan": ["C02KX03"],
        "peficitinib": ["L04AF05"],
        "pacritinib": ["L01EJ03"],
        # Catch-all L04AA / D11AH intruders that MUST NEVER leak into JAKi
        "alemtuzumab": ["L04AA34"],
        "ozanimod": ["L04AA38"],
        "pimecrolimus": ["D11AH02"],
        "crisaborole": ["D11AH06"],
        # S01AA / D10AF intruders that MUST NEVER leak into Macrolides
        "chloramphenicol": ["S01AA01"],
        "kanamycin": ["S01AA24"],
        "nadifloxacin": ["D10AF05"],
        "josamycin": ["J01FA07"],
        # B05CB irrigating solution that MUST NEVER leak into Anticoagulants
        "magnesium citrate": ["B05CB03"],
        # Invalid non-INN labels that MUST be rejected by is_valid_inn_term
        "others": ["B01AX99"],
        "cadmium compounds": ["V03AB99"],
        "cardioplegia solutions": ["B05XA99"],
    }

    atc_data = {
        "atc5ByFr": {},
        "atc5ByEn": {
            **{inn: list(meta["atc5"]) for inn, meta in bdpm_inns.items()},
            **extra_who_atc5_by_en,
        },
        "atc5InnsByAtc4": {
            "B01AD": ["alteplase", "reteplase", "streptokinase", "tenecteplase", "urokinase"],
            "B01AA": ["acenocoumarol", "dicoumarol", "fluindione", "phenprocoumon", "warfarin"],
            "B01AB": ["dalteparin", "enoxaparin", "tinzaparin"],
            "B01AC": ["clopidogrel", "prasugrel", "ticagrelor"],
            "B01AE": ["argatroban", "bivalirudin", "dabigatran", "desirudin"],
            "B01AF": ["apixaban", "betrixaban", "edoxaban", "rivaroxaban"],
            "B05CB": ["magnesium citrate"],
            "A10BK": ["canagliflozin", "dapagliflozin", "empagliflozin", "ertugliflozin"],
            "A10BH": ["alogliptin", "linagliptin", "saxagliptin", "sitagliptin", "vildagliptin"],
            "C02KX": ["ambrisentan", "bosentan", "macitentan", "riociguat", "sitaxentan"],
            "L04AF": ["baricitinib", "peficitinib", "tofacitinib"],
            "L01EJ": ["fedratinib", "pacritinib", "ruxolitinib"],
            "L04AA": ["alemtuzumab", "ozanimod", "tofacitinib"],
            "D11AH": ["crisaborole", "delgocitinib", "pimecrolimus"],
            "J01FA": ["azithromycin", "clarithromycin", "erythromycin", "josamycin"],
            "S01AA": ["azithromycin", "chloramphenicol", "kanamycin"],
            "D10AF": ["erythromycin", "nadifloxacin"],
        },
        "atcLabels": {
            "B01": {"fr": "antithrombotiques", "en": "ANTITHROMBOTIC AGENTS"},
            "B01A": {"fr": "antithrombotiques", "en": "ANTITHROMBOTIC AGENTS"},
            "B01AA": {"fr": "antivitamines K", "en": "Vitamin K antagonists"},
            "B01AB": {"fr": "groupe de l'héparine", "en": "Heparin group"},
            "B01AC": {"fr": "inhibiteurs de l'agrégation plaquettaire sauf héparine", "en": "Platelet aggregation inhibitors excl. heparin"},
            "B01AD": {"fr": "enzymes", "en": "Enzymes"},
            "B01AE": {"fr": "inhibiteurs directs de la thrombine", "en": "Direct thrombin inhibitors"},
            "B01AF": {"fr": "inhibiteurs directs du facteur Xa", "en": "Direct factor Xa inhibitors"},
            "B05CB": {"fr": "solutions salines", "en": "Salt solutions"},
            "A10BK": {"fr": "inhibiteurs du SGLT2", "en": "Sodium-glucose co-transporter 2 (SGLT2) inhibitors"},
            "A10BH": {"fr": "inhibiteurs de la DPP-4", "en": "Dipeptidyl peptidase 4 (DPP-4) inhibitors"},
            "C02KX": {"fr": "antihypertenseurs pour l'HTAP", "en": "Antihypertensives for pulmonary arterial hypertension"},
            "L04AF": {"fr": "inhibiteurs des Janus kinases", "en": "Janus-associated kinase (JAK) inhibitors"},
            "L01EJ": {"fr": "inhibiteurs des Janus kinases", "en": "Janus-associated kinase (JAK) inhibitors"},
            "L04AA": {"fr": "immunosuppresseurs sélectifs", "en": "Selective immunosuppressants"},
            "D11AH": {"fr": "agents pour la dermatite", "en": "Agents for dermatitis, excluding corticosteroids"},
            "J01FA": {"fr": "macrolides", "en": "Macrolides"},
            "S01AA": {"fr": "antibiotiques ophtalmiques", "en": "Antibiotics"},
            "D10AF": {"fr": "anti-infectieux topiques", "en": "Antiinfectives for treatment of acne"},
            "J01AA": {"fr": "tétracyclines", "en": "Tetracyclines"},
        },
    }

    all_fixture_inns = sorted(set(bdpm_inns.keys()) | set(extra_who_atc5_by_en.keys()))
    term_to_record_uis: dict[str, set[str]] = {}
    for idx, inn in enumerate(all_fixture_inns, start=1):
        term_to_record_uis[inn] = {f"C{900000 + idx:06d}"}

    def rui_of(inn: str) -> str:
        return next(iter(term_to_record_uis[inn]))

    nlm_data = {
        "paClassNames": {
            "D005343": "Fibrinolytic Agents",
            "D000925": "Anticoagulants",
            "D010975": "Platelet Aggregation Inhibitors",
            "D000991": "Antithrombins",
            "D065427": "Factor Xa Inhibitors",
            "D000077203": "Sodium-Glucose Transporter 2 Inhibitors",
            "D054873": "Dipeptidyl-Peptidase IV Inhibitors",
            "D065128": "Endothelin Receptor Antagonists",
            "D000075242": "Janus Kinase Inhibitors",
            "D000900": "Anti-Bacterial Agents",
        },
        "paClassMembers": {
            "D005343": {
                rui_of("alteplase"), rui_of("tenecteplase"),
                rui_of("streptokinase"), rui_of("urokinase"), rui_of("reteplase"),
            },
            "D000925": {
                rui_of("warfarin"), rui_of("acenocoumarol"), rui_of("fluindione"),
                rui_of("phenprocoumon"), rui_of("dicoumarol"),
                rui_of("enoxaparin"), rui_of("tinzaparin"),
                rui_of("dabigatran"), rui_of("apixaban"), rui_of("rivaroxaban"),
            },
            "D010975": {rui_of("clopidogrel"), rui_of("prasugrel")},
            "D000991": {rui_of("dabigatran"), rui_of("argatroban"), rui_of("bivalirudin"), rui_of("desirudin")},
            "D065427": {rui_of("apixaban"), rui_of("rivaroxaban"), rui_of("edoxaban"), rui_of("betrixaban")},
            "D000077203": {rui_of("empagliflozin"), rui_of("dapagliflozin"), rui_of("canagliflozin"), rui_of("ertugliflozin")},
            "D054873": {rui_of("sitagliptin"), rui_of("vildagliptin"), rui_of("saxagliptin"), rui_of("linagliptin")},
            "D065128": {rui_of("bosentan"), rui_of("ambrisentan"), rui_of("macitentan")},
            "D000075242": {
                rui_of("baricitinib"), rui_of("tofacitinib"), rui_of("delgocitinib"),
                rui_of("ruxolitinib"), rui_of("fedratinib"), rui_of("pacritinib"),
            },
            "D000900": {rui_of(f"synthmycin{i:02d}") for i in range(1, 39)},
        },
        "paChildren": {
            "D000925": {"D065427", "D000991"},
        },
        "descNames": {
            "D005343": "Fibrinolytic Agents",
            "D000925": "Anticoagulants",
            "D010975": "Platelet Aggregation Inhibitors",
            "D000991": "Antithrombins",
            "D065427": "Factor Xa Inhibitors",
            "D000077203": "Sodium-Glucose Transporter 2 Inhibitors",
            "D054873": "Dipeptidyl-Peptidase IV Inhibitors",
            "D065128": "Endothelin Receptor Antagonists",
            "D000075242": "Janus Kinase Inhibitors",
            "D018942": "Macrolides",
            "D000900": "Anti-Bacterial Agents",
        },
        "descTrees": {
            "D005343": ["D27.505.954.502.427"],
            "D000925": ["D27.505.954.502.119"],
            "D010975": ["D27.505.954.502.780"],
            "D000991": ["D27.505.954.502.119.200"],
            "D065427": ["D27.505.519.389.745.800.449.500"],
            "D000077203": ["D27.505.519.389.745"],
            "D054873": ["D27.505.519.389.200"],
            "D065128": ["D27.505.696.577.350"],
            "D000075242": ["D27.505.519.389.745.450"],
            "D018942": ["D02.540.576.500"],
            "D000900": ["D27.505.954.122.085"],
        },
        "descEntryTerms": {
            # Reproduces the exact real NLM Entry Term that previously caused B01/B01A umbrella hijacking
            "D005343": {"Fibrinolytic Agents", "Thrombolytic Agents", "Antithrombotic Agents"},
            "D010975": {"Platelet Aggregation Inhibitors"},
            "D000991": {"Antithrombins", "Direct Thrombin Inhibitors"},
            "D065427": {"Factor Xa Inhibitors", "Direct Factor Xa Inhibitors"},
            "D000077203": {"Sodium-Glucose Transporter 2 Inhibitors", "SGLT2 Inhibitors"},
            "D054873": {"Dipeptidyl-Peptidase IV Inhibitors", "DPP-4 Inhibitors"},
            "D065128": {"Endothelin Receptor Antagonists"},
            "D000075242": {"Janus Kinase Inhibitors", "JAK Inhibitors"},
            "D018942": {"Macrolides"},
        },
        "recordNotes": {},
        "interleukinUiByNum": {},
        "termToRecordUis": term_to_record_uis,
        "scrToHeadings": {
            rui_of("azithromycin"): {"D018942"},
            rui_of("clarithromycin"): {"D018942"},
            rui_of("erythromycin"): {"D018942"},
            rui_of("josamycin"): {"D018942"},
        },
        "descAncestorsD": {},
    }

    sources_meta = {
        "bdpm": {"url": builder.BDPM_BASE_URL, "files": ["CIS_bdpm.txt"]},
        "ansSmtAtc": {"terminologyId": "terminologie-atc", "version": "2026-02", "publishedDate": "2026-03-05"},
        "ansSmtSms": {"terminologyId": "terminologie-sms", "version": "2026-12", "publishedDate": "2026-03-10"},
        "nlmMesh": {"year": 2026, "url": builder.NLM_XML_BASE_URL, "files": ["pa2026.xml"]},
    }
    return builder.build_index(bdpm_inns, atc_data, nlm_data, sources_meta)


class TestPharmaPipelineOffline(unittest.TestCase):
    def test_d005343_atc3_atc4_isolation(self) -> None:
        artifact, _ = _build_synthetic_fixture()
        d005343 = artifact["classes"]["D005343"]
        inns = {m["inn"] for m in d005343["molecules"]}
        self.assertEqual(inns, {"alteplase", "tenecteplase"})
        forbidden = {
            "warfarin", "acenocoumarol", "phenprocoumon", "fluindione",
            "enoxaparin", "clopidogrel", "dabigatran", "apixaban", "rivaroxaban", "edoxaban",
        }
        self.assertTrue(inns.isdisjoint(forbidden), f"Unexpected intruders in D005343: {inns & forbidden}")
        # International fibrinolytics (B01AD) are exposed separately, never non-B01AD drugs
        intl = set(d005343.get("internationalInns", []))
        self.assertIn("streptokinase", intl)
        self.assertIn("urokinase", intl)
        self.assertTrue(intl.isdisjoint(forbidden))

    def test_international_inns_extraction(self) -> None:
        artifact, _ = _build_synthetic_fixture()
        classes = artifact["classes"]

        self.assertIn("edoxaban", classes["D065427"].get("internationalInns", []))
        self.assertNotIn("apixaban", classes["D065427"].get("internationalInns", []))

        self.assertIn("ertugliflozin", classes["D000077203"].get("internationalInns", []))
        self.assertIn("linagliptin", classes["D054873"].get("internationalInns", []))

        # Heterogeneous *X bucket (C02KX): recovers -entan (macitentan) without riociguat
        era_intl = set(classes["D065128"].get("internationalInns", []))
        self.assertIn("macitentan", era_intl)
        self.assertNotIn("riociguat", era_intl)

        # D000925 Anticoagulants: includes edoxaban & phenprocoumon (from PA + children), excludes magnesium citrate
        anticoag_intl = set(classes["D000925"].get("internationalInns", []))
        self.assertIn("edoxaban", anticoag_intl)
        self.assertIn("phenprocoumon", anticoag_intl)
        self.assertIn("desirudin", anticoag_intl)
        self.assertNotIn("magnesium citrate", anticoag_intl)

    def test_no_catchall_atc4_pollution_in_international_inns(self) -> None:
        artifact, _ = _build_synthetic_fixture()
        classes = artifact["classes"]

        # D000075242 JAKi: includes pacritinib & peficitinib, NEVER L04AA/D11AH intruders
        jaki_intl = set(classes["D000075242"].get("internationalInns", []))
        self.assertIn("pacritinib", jaki_intl)
        self.assertIn("peficitinib", jaki_intl)
        for intruder in ("alemtuzumab", "ozanimod", "pimecrolimus", "crisaborole"):
            self.assertNotIn(intruder, jaki_intl)

        # D018942 Macrolides: includes josamycin (J01FA), NEVER S01AA/D10AF intruders
        macro_intl = set(classes["D018942"].get("internationalInns", []))
        self.assertIn("josamycin", macro_intl)
        for intruder in ("chloramphenicol", "kanamycin", "nadifloxacin"):
            self.assertNotIn(intruder, macro_intl)

    def test_is_valid_inn_term_rejects_non_inn_who_atc_labels(self) -> None:
        for invalid in (
            "others",
            "various",
            "cadmium compounds",
            "cardioplegia solutions",
            "barium sulfate with suspending agents",
            "opium alkaloids with morphine",
            "iodine/octylphenoxypolyglycolether",
            "digitalis leaves",
            "parathyroid gland extract",
            "thyroid gland preparations",
            "antithymocyte immunoglobulin",
            "drug derivatives",
            "plain",
        ):
            self.assertFalse(builder.is_valid_inn_term(invalid), f"Should reject non-INN label: {invalid!r}")

        for valid in (
            "edoxaban",
            "phenprocoumon",
            "peficitinib",
            "pacritinib",
            "macitentan",
            "linagliptin",
            "ertugliflozin",
            "secobarbital",
            "temazepam",
            "triazolam",
            "zaleplon",
            "alendronic acid",
        ):
            self.assertTrue(builder.is_valid_inn_term(valid), f"Should accept valid INN: {valid!r}")

    def test_excluded_superclasses_and_atc4_secondary_keys(self) -> None:
        artifact, _ = _build_synthetic_fixture()

        # Super-class D000900 (> 35 INNs) excluded from classes, exposed in excludedSuperclasses
        self.assertNotIn("D000900", artifact["classes"])
        self.assertIn("D000900", artifact["excludedSuperclasses"])
        self.assertEqual(artifact["excludedSuperclasses"]["D000900"]["meshLabel"], "Anti-Bacterial Agents")
        self.assertEqual(artifact["excludedSuperclasses"]["D000900"]["count"], 38)

        # Secondary ATC4 keys B01AA, B01AE, B01AF present with FR + international INNs
        atc4 = artifact["atc4Classes"]
        self.assertIn("B01AA", atc4)
        self.assertEqual({m["inn"] for m in atc4["B01AA"]["molecules"]}, {"acenocoumarol", "fluindione", "warfarin"})
        self.assertIn("phenprocoumon", atc4["B01AA"].get("internationalInns", []))

        self.assertIn("B01AE", atc4)
        self.assertEqual({m["inn"] for m in atc4["B01AE"]["molecules"]}, {"argatroban", "bivalirudin", "dabigatran"})
        self.assertEqual(atc4["B01AE"].get("linkedMeshUi"), "D000991")

        self.assertIn("B01AF", atc4)
        self.assertEqual({m["inn"] for m in atc4["B01AF"]["molecules"]}, {"apixaban", "rivaroxaban"})
        self.assertIn("edoxaban", atc4["B01AF"].get("internationalInns", []))
        self.assertEqual(atc4["B01AF"].get("linkedMeshUi"), "D065427")

    def test_diff_index_supports_schema_v2_fields(self) -> None:
        old_art, _ = _build_synthetic_fixture()
        new_art = json.loads(json.dumps(old_art))

        # Mutate internationalInns, excludedSuperclasses, and atc4Classes
        new_art["classes"]["D065427"]["internationalInns"].append("darexaban")
        new_art["excludedSuperclasses"]["D000970"] = {"meshLabel": "Antineoplastic Agents", "count": 90}
        new_art["atc4Classes"]["B01AA"]["internationalInns"].append("tioclomarol")

        diff = diff_index.compute_diff(old_art, new_art)
        self.assertTrue(diff["hasChanges"])
        self.assertEqual(len(diff["modifiedClasses"]), 1)
        self.assertEqual(diff["modifiedClasses"][0]["addedInternationalInns"], ["darexaban"])
        self.assertEqual(len(diff["excludedSuperclassesDiff"]["added"]), 1)
        self.assertEqual(diff["excludedSuperclassesDiff"]["added"][0]["meshUi"], "D000970")
        self.assertEqual(len(diff["atc4ClassesDiff"]["modified"]), 1)
        self.assertEqual(diff["atc4ClassesDiff"]["modified"][0]["addedInternationalInns"], ["tioclomarol"])

        md = diff_index.render_markdown_summary(diff)
        self.assertIn("+DCI intl : `darexaban`", md)
        self.assertIn("Super-classes exclues > 35 DCI", md)
        self.assertIn("D000970", md)
        self.assertIn("Clés secondaires ATC4", md)
        self.assertIn("ATC4:B01AA", md)
        self.assertIn("tioclomarol", md)

    def test_discover_latest_smt_version_sorts_by_published_date_desc(self) -> None:
        unsorted_payload = json.dumps([
            {"versionInfo": "2024-02", "publishedDate": "2024-02-28T09:54:15+00:00"},
            {"versionInfo": "2026-02", "publishedDate": "2026-03-05T13:10:51+00:00"},
            {"versionInfo": "2025-02", "publishedDate": "2025-06-06T13:17:10+00:00"},
        ]).encode("utf-8")

        with mock.patch.object(builder, "download_cached", return_value=unsorted_payload):
            ver, pub_date = builder.discover_latest_smt_version("terminologie-atc", None, refresh=True)
        self.assertEqual(ver, "2026-02")
        self.assertEqual(pub_date, "2026-03-05T13:10:51+00:00")

    def test_download_cached_retries_with_exponential_backoff(self) -> None:
        calls = 0
        sleeps: list[float] = []

        class _FakeResp(io.BytesIO):
            def __enter__(self) -> "_FakeResp":
                return self

            def __exit__(self, *_args: object) -> None:
                self.close()

        def _flaky_urlopen(_req: object, timeout: int = 90) -> _FakeResp:
            nonlocal calls
            calls += 1
            if calls <= 2:
                raise urllib.error.HTTPError(
                    url="https://example.test/file",
                    code=503,
                    msg="Service Unavailable",
                    hdrs=None,  # type: ignore[arg-type]
                    fp=None,
                )
            return _FakeResp(b"OK-PAYLOAD")

        with tempfile.TemporaryDirectory() as tmpdir:
            cache_file = Path(tmpdir) / "sample.txt"
            with mock.patch.object(builder.urllib.request, "urlopen", side_effect=_flaky_urlopen):
                data = builder.download_cached(
                    "https://example.test/file",
                    cache_file,
                    refresh=True,
                    max_retries=3,
                    base_delay_seconds=1.0,
                    sleep_fn=sleeps.append,
                )
            self.assertEqual(data, b"OK-PAYLOAD")
            self.assertEqual(calls, 3)
            self.assertEqual(sleeps, [1.0, 2.0])
            self.assertEqual(cache_file.read_bytes(), b"OK-PAYLOAD")

    def test_download_cached_fail_fast_on_404(self) -> None:
        calls = 0
        sleeps: list[float] = []

        def _not_found(_req: object, timeout: int = 90) -> object:
            nonlocal calls
            calls += 1
            raise urllib.error.HTTPError(
                url="https://example.test/missing",
                code=404,
                msg="Not Found",
                hdrs=None,  # type: ignore[arg-type]
                fp=None,
            )

        with mock.patch.object(builder.urllib.request, "urlopen", side_effect=_not_found):
            with self.assertRaises(urllib.error.HTTPError):
                builder.download_cached(
                    "https://example.test/missing",
                    None,
                    refresh=True,
                    max_retries=3,
                    base_delay_seconds=1.0,
                    sleep_fn=sleeps.append,
                )
        self.assertEqual(calls, 1)
        self.assertEqual(sleeps, [])

    def test_rxnorm_alias_guardrails(self) -> None:
        fr_set = {"paracetamol", "salbutamol", "adrenaline", "acetylsalicylic acid", "heparin", "insulin", "protamine", "warfarin"}
        # Accepted legitimate WHO INN -> USAN pairs (tty=IN)
        self.assertEqual(
            builder.validate_rxnorm_alias("paracetamol", {"found": True, "rxcui": "161", "tty": "IN", "name": "acetaminophen"}, fr_set),
            "acetaminophen",
        )
        self.assertEqual(
            builder.validate_rxnorm_alias("acetylsalicylic acid", {"found": True, "rxcui": "1191", "tty": "IN", "name": "aspirin"}, fr_set),
            "aspirin",
        )
        self.assertEqual(
            builder.validate_rxnorm_alias("salbutamol", {"found": True, "rxcui": "435", "tty": "IN", "name": "albuterol"}, fr_set),
            "albuterol",
        )
        self.assertEqual(
            builder.validate_rxnorm_alias("adrenaline", {"found": True, "rxcui": "3992", "tty": "IN", "name": "epinephrine"}, fr_set),
            "epinephrine",
        )
        # Rejected: non-IN tty (PIN), commas, IUPAC numbered chain, too long (> 24), trivial plural, FR collision
        self.assertIsNone(
            builder.validate_rxnorm_alias("heparin", {"found": True, "rxcui": "235473", "tty": "PIN", "name": "heparin, porcine"}, fr_set)
        )
        self.assertIsNone(
            builder.validate_rxnorm_alias("insulin", {"found": True, "rxcui": "253182", "tty": "IN", "name": "insulin, regular, human"}, fr_set)
        )
        self.assertIsNone(
            builder.validate_rxnorm_alias("methylchloroisothiazolinone", {"found": True, "rxcui": "1367119", "tty": "IN", "name": "5-chloro-2-methyl-4-isothiazolin-3-one"}, fr_set)
        )
        self.assertIsNone(
            builder.validate_rxnorm_alias("benzododecinium", {"found": True, "rxcui": "1311593", "tty": "IN", "name": "dimethyldodecylbenzylammonium"}, fr_set)
        )
        self.assertIsNone(
            builder.validate_rxnorm_alias("protamine", {"found": True, "rxcui": "8826", "tty": "IN", "name": "protamines"}, fr_set)
        )
        self.assertIsNone(
            builder.validate_rxnorm_alias("paracetamol", {"found": True, "rxcui": "999999", "tty": "IN", "name": "warfarin"}, fr_set)
        )

    def test_curated_overrides_governance_and_cap(self) -> None:
        # Real versioned curated_overrides.json passes validation cleanly
        real_ov = builder.load_curated_overrides(PHARMA_DIR / "curated_overrides.json")
        self.assertEqual(builder.validate_curated_overrides(real_ov), [])

        # Exceeding hard cap (> 30) must fail
        too_many = {
            "excludedSuperclasses": {
                f"D{100000 + i:06d}": {"meshLabel": f"Class {i}", "reason": "Justified synthetic reason", "reviewedAt": "2026-12-08"}
                for i in range(31)
            },
            "classOverrides": {},
            "atc4Overrides": {},
        }
        cap_errs = builder.validate_curated_overrides(too_many)
        self.assertTrue(any("Entry cap exceeded" in e for e in cap_errs))

        # Forbidden key, unknown top-level key, invalid ISO calendar date & unmarketed INN invention must fail
        bad_ov = {
            "unexpectedTopKey": True,
            "excludedSuperclasses": {},
            "classOverrides": {
                "D000305": {
                    "includeInnsIfMarketed": ["inventeddrug"],
                    "addArbitraryInn": ["fake"],
                    "reason": "short",
                    "reviewedAt": "2026-13-45",
                }
            },
            "atc4Overrides": {},
        }
        bad_errs = builder.validate_curated_overrides(bad_ov, bdpm_inns={"prednisone": _make_bdpm_entry("prednisone", ["H02AB07"])})
        self.assertTrue(any("Unknown top-level keys" in e for e in bad_errs))
        self.assertTrue(any("forbidden keys" in e for e in bad_errs))
        self.assertTrue(any("non-BDPM molecule" in e for e in bad_errs))
        self.assertTrue(any("reviewedAt" in e for e in bad_errs))

    def test_v21b_lexical_hygiene_anion_gonadotropin_and_salts(self) -> None:
        # Bare inorganic anions rejected (eliminates 'thiosulfate' alongside 'sodium thiosulfate')
        self.assertFalse(builder.is_valid_inn_term("thiosulfate"))
        self.assertFalse(builder.is_valid_inn_term("sulfate"))
        self.assertTrue(builder.is_valid_inn_term("sodium thiosulfate"))

        # Spelling normalization gonadotrophin -> gonadotropin
        self.assertEqual(builder.clean_english_inn("human menopausal gonadotrophin"), "human menopausal gonadotropin")

        # Organic salts stripped cleanly
        self.assertEqual(builder.strip_english_salts("diphenhydramine methylbromide"), "diphenhydramine")
        self.assertEqual(builder.strip_english_salts("ergoloid mesylates"), "ergoloid")
        self.assertEqual(builder.strip_english_salts("mepyramine theophyllinacetate"), "mepyramine theophyllinacetate")
        self.assertFalse(builder.is_valid_inn_term("diphenhydramine methylbromide"))
        self.assertFalse(builder.is_valid_inn_term("ergoloid mesylates"))
        self.assertFalse(builder.is_valid_inn_term("mepyramine theophyllinacetate"))
        self.assertTrue(builder.is_valid_inn_term("mepyramine"))

        # Leading cation salt duplicate detection preserves true compounds while dropping duplicates
        covered = {"folinic acid", "fenofibrate", "theophylline", "dipotassium clorazepate"}
        self.assertTrue(builder._is_leading_cation_salt_duplicate("calcium folinate", covered))
        self.assertTrue(builder._is_leading_cation_salt_duplicate("potassium clorazepate", covered))
        self.assertTrue(builder._is_leading_cation_salt_duplicate("choline fenofibrate", covered))
        self.assertTrue(builder._is_leading_cation_salt_duplicate("choline theophyllinate", covered))
        self.assertFalse(builder._is_leading_cation_salt_duplicate("sodium fluoride", covered))
        self.assertFalse(builder._is_leading_cation_salt_duplicate("sodium oxybate", covered))
        self.assertEqual(
            builder._dedupe_leading_cation_intl_set({"clofibrate", "aluminium clofibrate", "calcium levofolinate", "sodium levofolinate"}),
            {"clofibrate", "calcium levofolinate"},
        )

    def test_strip_english_salts_inorganic_and_ranitidine_bismuth(self) -> None:
        self.assertEqual(builder.strip_english_salts("stannous fluoride"), "stannous fluoride")
        self.assertTrue(builder.is_valid_inn_term("stannous fluoride"))
        self.assertEqual(builder.strip_english_salts("dihydroxialumini sodium carbonate"), "dihydroxialumini sodium carbonate")
        self.assertTrue(builder.is_valid_inn_term("dihydroxialumini sodium carbonate"))
        self.assertEqual(builder.strip_english_salts("phenylmercuric nitrate"), "phenylmercuric nitrate")
        self.assertTrue(builder.is_valid_inn_term("phenylmercuric nitrate"))
        self.assertEqual(builder.strip_english_salts("ranitidine bismuth citrate"), "ranitidine")
        self.assertTrue(builder.is_valid_inn_term("ranitidine"))

    def test_rxcui_fr_fr_deduplication_colecalciferol(self) -> None:
        bdpm = {
            "colecalciferol": _make_bdpm_entry("colecalciferol", ["A11CC05"]),
            "cholecalciferol": _make_bdpm_entry("cholecalciferol", []),
        }
        rx_cache = {
            "colecalciferol": {"found": True, "rxcui": "2418", "tty": "IN", "name": "cholecalciferol"},
            "cholecalciferol": {"found": True, "rxcui": "2418", "tty": "IN", "name": "cholecalciferol"},
        }
        merged_aliases, merges = builder.deduplicate_fr_inns_by_rxcui(bdpm, rx_cache)
        self.assertEqual(list(bdpm.keys()), ["colecalciferol"])
        self.assertEqual(bdpm["colecalciferol"]["atc5"], {"A11CC05"})
        self.assertEqual(merged_aliases.get("colecalciferol"), {"cholecalciferol"})
        self.assertEqual(merges, [("cholecalciferol", "colecalciferol", "2418")])

    def test_curated_superclass_circuit_breaker_allowance(self) -> None:
        art, _ = _build_synthetic_fixture()
        # Pad classes to >= 50 so circuit breaker proceeds past minimal count check
        for idx in range(55):
            ui = f"D{700000 + idx:06d}"
            art["classes"][ui] = {
                "meshUi": ui,
                "meshLabel": f"Synthetic Class {idx}",
                "classType": "pharmacological_action",
                "atc4": ["B01AF"],
                "molecules": [
                    {"inn": "apixaban", "status": "monotherapy", "atc5": ["B01AF02"]},
                    {"inn": "rivaroxaban", "status": "monotherapy", "atc5": ["B01AF01"]},
                ],
            }
        # Curated superclass with count <= 35 is accepted
        art["excludedSuperclasses"]["D000097902"] = {
            "meshLabel": "beta Lactam Antibiotics",
            "count": 6,
            "reason": "curated_superclass",
        }
        errs_ok = builder.run_circuit_breaker(art, Path("__none__"))
        self.assertFalse(any("D000097902" in e for e in errs_ok), f"Unexpected errors: {errs_ok}")

        # Without reason='curated_superclass', count <= 35 is rejected
        art["excludedSuperclasses"]["D011480"] = {
            "meshLabel": "Protease Inhibitors",
            "count": 33,
        }
        errs_bad = builder.run_circuit_breaker(art, Path("__none__"))
        self.assertTrue(any("D011480" in e for e in errs_bad))


if __name__ == "__main__":
    unittest.main()
