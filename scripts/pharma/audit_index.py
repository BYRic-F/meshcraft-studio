#!/usr/bin/env python3
"""
MeSHcraft Studio — Exhaustive Automated Audit of `src/data/bdpm-mesh-inn-index.json`.

Inspects 100% of classes and molecules across 4 severity-ranked dimensions:
1. Lexical & parsing hygiene (truncated/generic tokens, residual salts/hydrates, Latin/excipients, missing ATC5).
2. Pharmacological coherence (ATC chapter outliers, agonist/antagonist polarity conflicts, known NLM pa.xml intruder patterns).
3. Clinical relevance of classes (non-therapeutic NLM D27.720.* / D27.888.* industrial/galenic/toxic branches).
4. Under-coverage (1-2 molecule classes missing marketed French BDPM siblings in the same homogeneous WHO ATC4).
"""

from __future__ import annotations

import argparse
import gzip
import io
import json
import re
import sys
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

# Allow importing helper loaders from sibling build_bdpm_mesh_index.py
SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import build_bdpm_mesh_index as builder  # noqa: E402

RESIDUAL_SALT_OR_HYDRATE_RE = re.compile(
    r"\b(?:hydrobromide|hydrochloride|dihydrochloride|trihydrochloride|"
    r"hexahydrate|pentahydrate|tetrahydrate|trihydrate|dihydrate|monohydrate|hemihydrate|sesquihydrate|hydrate|"
    r"etilsulfate|metilsulfate|methylsulfate|mesilate|mesylate|besilate|besylate|tosilate|tosylate|"
    r"maleate|fumarate|hemifumarate|tartrate|bitartrate|citrate|succinate|acetate|diacetate|"
    r"benzoate|oxalate|lactate|gluconate|sulfate|sulphate|bisulfate|phosphate|diphosphate|"
    r"carbonate|bicarbonate|nitrate|chloride|bromide|iodide|fluoride|oxide|hydroxide|"
    r"trometamol|meglumine|olamine|pamoate|embonate|xinafoate|napadisilate|hyclate|camsilate|"
    r"propionate|dipropionate|butyrate|valerate|furoate|pivalate|palmitate|decanoate|undecanoate|enanthate|"
    r"medoxomil|cilexetil|axetil|proxetil|pivoxil|mofetil|alafenamide|disoproxil|etexilate|anhydrous)\b",
    re.IGNORECASE,
)

INORGANIC_OR_ESTER_HEAD_WORDS = {
    "sodium", "disodium", "trisodium", "monosodium",
    "potassium", "dipotassium", "calcium", "magnesium", "zinc",
    "aluminum", "aluminium", "iron", "ferric", "ferrous", "lithium",
    "barium", "bismuth", "copper", "silver", "strontium", "lanthanum", "ammonium",
    "benzyl", "dimethyl", "methyl", "ethyl", "propyl", "butyl", "diroximel", "gadolinium",
}

LATIN_OR_EXCIPIENT_RE = re.compile(
    r"\b(?:aetheroleum|oleum|extractum|tinctura|radix|folium|flos|herba|cortex|semen|fructus|"
    r"vaseline|paraffin|polysorbate|macrogol|povidone|carbomer|carmellose|hypromellose|"
    r"cellulose|starch|amylum|sucrose|lactose|mannitol|sorbitol|glycerol|glycerin|ethanol|"
    r"water|aqua|talc|kaolin|bentonite|lanolin|beeswax|petrolatum|dimeticone|simeticone|"
    r"saccharin|aspartame|vanillin|menthol|camphor|eucalyptol|thymol|terpineol|cineole|"
    r"parahydroxybenzoate|paraben|benzalkonium|cetalkonium|poly)\b",
    re.IGNORECASE,
)

GENERIC_OR_TRUNCATED_TOKENS = {
    "poly", "sodium", "potassium", "calcium", "magnesium", "zinc", "iron", "water",
    "acid", "base", "salt", "oil", "extract", "solution", "powder", "ethanol", "alcohol",
    "oxide", "chloride", "sulfate", "phosphate", "carbonate", "citrate", "acetate",
    "human", "normal", "purified", "sterile", "dried", "anhydrous", "concentrated",
    "alpha", "beta", "gamma", "delta", "omega", "mono", "di", "tri", "tetra",
}

KNOWN_SENTINEL_ANOMALIES: list[tuple[str, str, list[str]]] = [
    ("D000894", "NSAIDs (Anti-Inflammatory Agents, Non-Steroidal)", ["etanercept", "apremilast", "icatibant", "adapalene", "pirfenidone", "teriflunomide", "boldine"]),
    ("D000889", "Anti-Arrhythmia Agents", ["glimepiride", "losartan", "felodipine", "cicletanine"]),
    ("D000960", "Anticholesteremic Agents / Hypolipidemic", ["isoniazid"]),
    ("D018726", "Antidyskinetics", ["trimethoprim"]),
    ("D001993", "Bronchodilator Agents", ["budesonide", "fluticasone"]),
    ("D000935", "Antifungal Agents", ["ciclosporin", "sirolimus"]),
    ("D000995", "Antitubercular Agents", ["mycophenolic acid"]),
    ("D000904", "Antibiotics, Antitubercular", ["mycophenolic acid"]),
    ("D010975", "Platelet Aggregation Inhibitors", ["sevoflurane"]),
    ("D004232", "Diuretics", ["acetic acid"]),
    ("D007376", "Interleukin-2 (cytokine_target_inhibitors)", ["aldesleukin"]),
    ("D000318", "Adrenergic beta-Agonists", ["nebivolol"]),
    ("D058665", "Adrenergic beta-1 Receptor Agonists", ["nebivolol"]),
    ("D000322", "Adrenergic Agonists", ["nebivolol"]),
    ("D014150", "Antipsychotic Agents", ["lithium succinate"]),
    ("D000068760", "Serotonin and Noradrenaline Reuptake Inhibitors", ["vortioxetine"]),
    ("D014344", "Trypanocidal Agents", ["fluconazole", "voriconazole", "itraconazole", "isavuconazole"]),
    ("D012597", "Sclerosing Solutions", ["sodium tetradecyl"]),
    ("D018942", "Macrolides (chemical_tree J01FA)", ["ivermectin", "tacrolimus", "everolimus", "trastuzumab emtansine"]),
    ("D006846", "Hydrocarbons, Halogenated (chemical_tree N01AB)", ["rosuvastatin"]),
    ("D013566", "Sympathomimetics (must exclude C07A beta-blockers)", ["acebutolol", "celiprolol", "labetalol"]),
]

INORGANIC_ANION_WORDS = {
    "sulfate", "sulphate", "bisulfate", "thiosulfate", "phosphate", "diphosphate",
    "carbonate", "bicarbonate", "hydrogencarbonate", "chloride", "chlorohydrate",
    "bromide", "iodide", "fluoride", "oxide", "hydroxide", "nitrate",
    "citrate", "acetate", "benzoate", "gluconate", "lactate", "fumarate",
    "succinate", "tartrate", "oxalate", "salicylate", "alginate", "hyaluronate",
    "trisilicate", "molybdate", "ascorbate", "pentetate",
}


def load_desc_trees_from_cache(cache_dir: Path, mesh_year: int) -> tuple[dict[str, list[str]], dict[str, str]]:
    desc_path = cache_dir / f"desc{mesh_year}.gz"
    if not desc_path.exists():
        # Fall back to any cached desc*.gz
        candidates = sorted(cache_dir.glob("desc*.gz"))
        if not candidates:
            return {}, {}
        desc_path = candidates[-1]

    desc_trees: dict[str, list[str]] = {}
    desc_names: dict[str, str] = {}
    with builder.open_nlm_xml_stream(
        desc_path.read_bytes(),
        url=str(desc_path),
        cache_path=None,
        allow_gzip=True,
        expected_roots=builder.NLM_DESC_ROOTS,
    ) as desc_fh:
        for _ev, elem in ET.iterparse(desc_fh, events=("end",)):
            if elem.tag != "DescriptorRecord":
                continue
            ui = (elem.findtext("DescriptorUI") or "").strip()
            name = (elem.findtext("DescriptorName/String") or "").strip()
            trees = [t.text.strip() for t in elem.findall("TreeNumberList/TreeNumber") if t.text]
            if ui:
                desc_trees[ui] = trees
                desc_names[ui] = name
            elem.clear()
    return desc_trees, desc_names


def is_legitimate_inorganic_or_ester(inn: str) -> bool:
    tokens = inn.split()
    return (
        tokens[0] in INORGANIC_OR_ESTER_HEAD_WORDS
        and (len(tokens) == 2 or tokens[-1] in INORGANIC_ANION_WORDS)
    )


def run_audit(index_path: Path, cache_dir: Path, fail_on_critical: bool = False) -> int:
    data = json.loads(index_path.read_text(encoding="utf-8"))
    classes: dict[str, dict[str, Any]] = data["classes"]
    mesh_year = int(data.get("sources", {}).get("nlmMesh", {}).get("year", 2026))
    atc_ver = str(data.get("sources", {}).get("ansSmtAtc", {}).get("version", "2026-02"))
    sms_ver = str(data.get("sources", {}).get("ansSmtSms", {}).get("version", "2026-12"))

    desc_trees, _ = load_desc_trees_from_cache(cache_dir, mesh_year)
    atc_data = builder.load_smt_atc(atc_ver, cache_dir, refresh=False)
    sms_data = builder.load_smt_sms(sms_ver, cache_dir, refresh=False)
    bdpm_subs, _ = builder.load_bdpm_active_substances(cache_dir, refresh=False)
    bdpm_inns, _ = builder.resolve_bdpm_to_english_inn(bdpm_subs, atc_data, sms_data)
    atc_labels: dict[str, dict[str, str]] = atc_data["atcLabels"]

    # Map every marketed FR INN by ATC4
    bdpm_by_atc4: dict[str, set[str]] = defaultdict(set)
    for inn, meta in bdpm_inns.items():
        for c in meta["atc5"]:
            bdpm_by_atc4[c[:5]].add(inn)

    # Collect unique molecules across index
    mol_to_classes: dict[str, list[str]] = defaultdict(list)
    mol_atc5: dict[str, list[str]] = {}
    for ui, c in classes.items():
        for m in c["molecules"]:
            inn = m["inn"]
            mol_to_classes[inn].append(ui)
            mol_atc5[inn] = m.get("atc5", [])

    # =========================================================================
    # 1. LEXICAL & PARSING HYGIENE + INORGANIC CATION COLLISIONS + BAN DUPLICATES
    # =========================================================================
    critical_truncated: list[tuple[str, list[str]]] = []
    critical_salts: list[tuple[str, list[str]]] = []
    critical_cation_collisions: list[tuple[str, list[str], list[str]]] = []
    critical_ban_duplicates: list[tuple[str, str, tuple[str, str]]] = []
    critical_atc5_collisions: list[str] = []
    warn_latin_excipients: list[tuple[str, list[str], list[str]]] = []
    no_atc5_mols: list[tuple[str, list[str]]] = []

    # 1f. [CRITIQUE-9] Detect same WHO ATC5 assigned to >=2 distinct INNs OR an INN absorbing a distinct sibling ATC5
    atc5_to_inns: dict[str, set[str]] = defaultdict(set)
    for inn, codes in mol_atc5.items():
        for code in codes:
            atc5_to_inns[code].add(inn)
    for code, inns_set in sorted(atc5_to_inns.items()):
        if len(inns_set) >= 2:
            atc_en = builder.clean_english_inn(atc_labels.get(code, {}).get("en", ""))
            critical_atc5_collisions.append(
                f"ATC5 {code} ({atc_en or '?'}) attribué à {len(inns_set)} DCI distinctes : {sorted(inns_set)}"
            )
    for inn, codes in sorted(mol_atc5.items()):
        if len(codes) < 2:
            continue
        aliases = set(builder.compute_safe_short_aliases(inn))
        for code in codes:
            atc_en = builder.clean_english_inn(atc_labels.get(code, {}).get("en", ""))
            if atc_en and atc_en != inn and atc_en not in aliases and atc_en in bdpm_inns:
                critical_atc5_collisions.append(
                    f"DCI {inn!r} absorbe l'ATC5 frère {code} ({atc_en!r}) d'une autre DCI BDPM"
                )

    for inn in sorted(mol_to_classes.keys()):
        uis = mol_to_classes[inn]
        atc5_list = mol_atc5.get(inn, [])

        # 1a. Truncated / generic / short tokens / malformed punctuation / truncated inorganic ester
        tokens = inn.split()
        is_truncated_cation_alkyl = (
            len(tokens) == 2
            and tokens[0] in INORGANIC_OR_ESTER_HEAD_WORDS
            and tokens[1].endswith("yl")
        )
        if (
            len(inn) < 4
            or inn in GENERIC_OR_TRUNCATED_TOKENS
            or "(" in inn
            or ")" in inn
            or inn.endswith("-")
            or inn.startswith("-")
            or is_truncated_cation_alkyl
        ):
            critical_truncated.append((inn, uis))

        # 1b. Residual salts / hydrates (excluding valid inorganic/ester compounds like "magnesium sulfate", "sodium tetradecyl sulfate")
        if (
            " " in inn
            and not inn.endswith(" acid")
            and not inn.endswith(" pegol")
            and not is_legitimate_inorganic_or_ester(inn)
            and RESIDUAL_SALT_OR_HYDRATE_RE.search(inn)
        ):
            critical_salts.append((inn, uis))

        # 1b2. Inorganic salt absorbing mismatched ATC5 codes of OTHER salts of the same cation
        if len(tokens) >= 2 and tokens[0] in INORGANIC_OR_ESTER_HEAD_WORDS and atc5_list:
            mismatched_codes: list[str] = []
            for code in atc5_list:
                atc_en = builder.clean_english_inn(atc_labels.get(code, {}).get("en", ""))
                if atc_en and atc_en != inn and atc_en.startswith(tokens[0]):
                    mismatched_codes.append(f"{code}:{atc_en}")
            if mismatched_codes:
                critical_cation_collisions.append((inn, uis, mismatched_codes))

        # 1c. Latin / botanical / excipient terms
        if LATIN_OR_EXCIPIENT_RE.search(inn):
            warn_latin_excipients.append((inn, atc5_list, uis))

        # 1d. Missing ATC5
        if not atc5_list:
            no_atc5_mols.append((inn, uis))

    # 1e. Detect BAN/INN duplicate pairs within the same class (e.g. hyoscine + scopolamine)
    known_synonym_pairs = [
        ("hyoscine", "scopolamine"),
        ("adrenaline", "epinephrine"),
        ("noradrenaline", "norepinephrine"),
        ("paracetamol", "acetaminophen"),
        ("salbutamol", "albuterol"),
        ("ciclosporin", "cyclosporine"),
        ("furosemide", "frusemide"),
        ("lidocaine", "lignocaine"),
    ]
    for ui, entry in sorted(classes.items()):
        mset = {m["inn"] for m in entry["molecules"]}
        for a, b in known_synonym_pairs:
            if a in mset and b in mset:
                critical_ban_duplicates.append((ui, entry["meshLabel"], (a, b)))

    # =========================================================================
    # 2. PHARMACOLOGICAL COHERENCE (KNOWN SENTINELS + GENERIC OUTLIER SCAN)
    # =========================================================================
    known_anomalies_found: list[tuple[str, str, list[str]]] = []
    for ui, desc, forbidden in KNOWN_SENTINEL_ANOMALIES:
        entry = classes.get(ui)
        if not entry:
            continue
        present = {m["inn"] for m in entry["molecules"]}
        hits = [f for f in forbidden if f in present]
        if hits:
            known_anomalies_found.append((ui, f"{entry['meshLabel']} ({desc})", hits))

    # Polarity conflicts: agonist vs antagonist/blocker/inhibitor
    polarity_conflicts: list[tuple[str, str, str, list[str]]] = []
    for ui, entry in sorted(classes.items()):
        label_low = entry["meshLabel"].lower()
        is_agonist_class = (
            ("agonist" in label_low or "mimetic" in label_low)
            and "antagonist" not in label_low
            and "lytic" not in label_low
        )
        is_antagonist_class = any(w in label_low for w in ("antagonist", "blocker", "inhibitor")) and "agonist" not in label_low
        is_cytokine_inhib = entry["classType"] == "cytokine_target_inhibitors"

        for m in entry["molecules"]:
            atc5_list = m.get("atc5", [])
            if is_cytokine_inhib:
                if not any(c.startswith("L04AC") for c in atc5_list):
                    polarity_conflicts.append((ui, entry["meshLabel"], m["inn"], atc5_list))
                continue
            if not atc5_list:
                continue
            atc4_labels_en = [atc_labels.get(c[:5], {}).get("en", "").lower() for c in atc5_list]
            atc3_labels_en = [atc_labels.get(c[:4], {}).get("en", "").lower() for c in atc5_list]
            combined = " | ".join(atc4_labels_en + atc3_labels_en)
            if is_agonist_class and any(w in combined for w in ("blocking agents", "blocker", "antagonist")) and "agonist" not in combined:
                polarity_conflicts.append((ui, entry["meshLabel"], m["inn"], atc5_list))
            elif is_antagonist_class and "agonist" in combined and not any(w in combined for w in ("antagonist", "blocker", "inhibitor")):
                polarity_conflicts.append((ui, entry["meshLabel"], m["inn"], atc5_list))

    # Generic ATC2-chapter outlier scan across therapeutic classes (>= 4 molecules with ATC5)
    atc_outliers: list[tuple[str, str, str, float, list[tuple[str, list[str]]]]] = []
    for ui, entry in sorted(classes.items()):
        mols_with_atc = [m for m in entry["molecules"] if m.get("atc5")]
        if len(mols_with_atc) < 4:
            continue
        atc1_counts: Counter[str] = Counter()
        atc2_counts: Counter[str] = Counter()
        for m in mols_with_atc:
            for ch1 in {c[:1] for c in m["atc5"]}:
                atc1_counts[ch1] += 1
            for ch2 in {c[:3] for c in m["atc5"]}:
                atc2_counts[ch2] += 1
        top_ch2, top_ch2_n = atc2_counts.most_common(1)[0]
        top_ch1, top_ch1_n = atc1_counts.most_common(1)[0]
        dom_ratio = top_ch1_n / len(mols_with_atc)
        # Flag classes where >= 65% share a single ATC1 chapter, and list molecules with ZERO codes in that ATC1 chapter
        # (excluding topical/ophthalmic equivalents S01/D06/D07/R01/R02/A01 when systemic J01/H02/C07/M01 is dominant)
        if dom_ratio >= 0.65:
            outliers_in_class: list[tuple[str, list[str]]] = []
            for m in mols_with_atc:
                mol_ch1s = {c[:1] for c in m["atc5"]}
                if top_ch1 not in mol_ch1s:
                    # Topical/sensory equivalents are expected for anti-infectives, steroids, NSAIDs, beta-blockers
                    if top_ch1 in ("J", "M", "H", "C", "R") and mol_ch1s <= {"S", "D", "A", "R", "G"}:
                        continue
                    outliers_in_class.append((m["inn"], m["atc5"]))
            if outliers_in_class:
                atc_outliers.append((ui, entry["meshLabel"], f"{top_ch1} (top ATC2={top_ch2}:{top_ch2_n}/{len(mols_with_atc)})", round(dom_ratio, 2), outliers_in_class))

    # =========================================================================
    # 3. CLINICAL RELEVANCE OF CLASSES (NON-THERAPEUTIC D27.720.* / D27.888.*)
    # =========================================================================
    non_therapeutic_d27720_only: list[tuple[str, str, int, list[str]]] = []
    non_therapeutic_d27888_only: list[tuple[str, str, int, list[str]]] = []
    for ui, entry in sorted(classes.items()):
        trees = desc_trees.get(ui, [])
        if not trees:
            continue
        has_therapeutic_pa = any(t.startswith("D27.505.") for t in trees)
        has_d27720 = any(t.startswith("D27.720.") for t in trees)
        has_d27888 = any(t.startswith("D27.888.") for t in trees)
        if has_d27720 and not has_therapeutic_pa:
            non_therapeutic_d27720_only.append((ui, entry["meshLabel"], len(entry["molecules"]), trees))
        elif has_d27888 and not has_therapeutic_pa:
            non_therapeutic_d27888_only.append((ui, entry["meshLabel"], len(entry["molecules"]), trees))

    # =========================================================================
    # 4. UNDER-COVERAGE AUDIT (1-2 MOLECULE CLASSES WITH MISSING ATC4 SIBLINGS)
    # =========================================================================
    undercovered_classes: list[tuple[str, str, int, str, str, list[str], list[str]]] = []
    single_mol_count = sum(1 for c in classes.values() if len(c["molecules"]) == 1)
    for ui, entry in sorted(classes.items()):
        mols = entry["molecules"]
        if len(mols) > 2:
            continue
        present_inns = {m["inn"] for m in mols}
        candidate_atc4s = {c[:5] for m in mols for c in m.get("atc5", [])}
        for atc4 in sorted(candidate_atc4s):
            atc4_en = atc_labels.get(atc4, {}).get("en", "")
            low = atc4_en.lower()
            if not atc4_en or "other " in low or "combination" in low or "various" in low:
                continue
            siblings = bdpm_by_atc4.get(atc4, set())
            missing = sorted(siblings - present_inns)
            if missing and len(siblings) <= 25:
                undercovered_classes.append(
                    (ui, entry["meshLabel"], len(mols), atc4, atc4_en, sorted(present_inns), missing)
                )

    # =========================================================================
    # PRINT SEVERITY-CLASSIFIED REPORT
    # =========================================================================
    print("========================================================================")
    print(f"AUDIT COMPLET DE {index_path}")
    print(f"Classes totales : {len(classes)} | DCI uniques couvertes : {len(mol_to_classes)} | Classes 1 molécule : {single_mol_count}")
    print("========================================================================\n")

    print(f"[CRITIQUE-1] Tokens tronqués / génériques / malformés : {len(critical_truncated)}")
    for inn, uis in critical_truncated:
        print(f"  - {inn!r} (dans {len(uis)} classe(s): {uis[:5]})")

    print(f"\n[CRITIQUE-2] Résidus de sels / hydrates / esters sur DCI organiques : {len(critical_salts)}")
    for inn, uis in critical_salts:
        print(f"  - {inn!r} (dans {len(uis)} classe(s): {uis[:5]})")

    print(f"\n[CRITIQUE-3] Anomalies sentinelles NLM pa.xml connues encore présentes : {len(known_anomalies_found)}")
    for ui, desc, hits in known_anomalies_found:
        print(f"  - {ui} {desc} -> intrus: {hits}")

    print(f"\n[CRITIQUE-4] Conflits de polarité pharmacologique (agoniste <-> antagoniste / L03AC dans L04AC) : {len(polarity_conflicts)}")
    for ui, label, inn, codes in polarity_conflicts:
        print(f"  - {ui} ({label}) -> {inn!r} atc5={codes}")

    print(f"\n[CRITIQUE-5] Classes purement non thérapeutiques D27.720.* (industrielles/galéniques/matériaux) : {len(non_therapeutic_d27720_only)}")
    for ui, label, n, trees in non_therapeutic_d27720_only:
        print(f"  - {ui} | {label} ({n} DCI) trees={trees}")

    print(f"\n[CRITIQUE-6] Classes purement toxiques D27.888.* (sans arbre thérapeutique D27.505.*) : {len(non_therapeutic_d27888_only)}")
    for ui, label, n, trees in non_therapeutic_d27888_only:
        print(f"  - {ui} | {label} ({n} DCI) trees={trees}")

    print(f"\n[CRITIQUE-7] Collisions ATC5 sur sels inorganiques / cations : {len(critical_cation_collisions)}")
    for inn, uis, mismatches in critical_cation_collisions:
        print(f"  - {inn!r} (classes={uis[:5]}) absorbe: {mismatches[:6]}")

    print(f"\n[CRITIQUE-8] Doublons BAN/INN dans une même classe : {len(critical_ban_duplicates)}")
    for ui, label, pair in critical_ban_duplicates:
        print(f"  - {ui} | {label}: {pair}")

    print(f"\n[CRITIQUE-9] Collisions / absorptions ATC5 entre DCI distinctes : {len(critical_atc5_collisions)}")
    for msg in critical_atc5_collisions:
        print(f"  - {msg}")

    print(f"\n[MAJEUR-1] Outliers de chapitre ATC (classes homogènes >=65% avec molécules d'un autre chapitre ATC1) : {len(atc_outliers)}")
    for ui, label, dom, ratio, outs in atc_outliers[:40]:
        out_str = ", ".join(f"{i}({','.join(c)})" for i, c in outs[:8])
        more = f" +{len(outs) - 8}" if len(outs) > 8 else ""
        print(f"  - {ui} | {label} [dom={dom}, {int(ratio*100)}%] -> {out_str}{more}")

    print(f"\n[MAJEUR-2] Classes 1-2 DCI sous-couvertes par rapport à leur ATC4 homogène BDPM : {len(undercovered_classes)}")
    for ui, label, n, atc4, atc4_en, present, missing in undercovered_classes[:40]:
        print(f"  - {ui} | {label} ({n}) vs {atc4} ({atc4_en}): present={present} | missing_FR={missing[:8]}")

    print(f"\n[INFO-1] Termes latins / phytothérapie / excipients détectés : {len(warn_latin_excipients)}")
    for inn, codes, uis in warn_latin_excipients[:40]:
        print(f"  - {inn!r} atc5={codes} classes={len(uis)} ({uis[:3]})")

    print(f"\n[INFO-2] Molécules sans aucun code ATC5 : {len(no_atc5_mols)}")
    for inn, uis in no_atc5_mols[:60]:
        print(f"  - {inn!r} (dans {len(uis)} classe(s): {uis[:3]})")
    if len(no_atc5_mols) > 60:
        print(f"  ... (+{len(no_atc5_mols) - 60} autres)")

    total_critical = (
        len(critical_truncated)
        + len(critical_salts)
        + len(critical_cation_collisions)
        + len(critical_ban_duplicates)
        + len(critical_atc5_collisions)
        + len(known_anomalies_found)
        + len(polarity_conflicts)
        + len(non_therapeutic_d27720_only)
        + len(non_therapeutic_d27888_only)
    )
    print(f"\n=== TOTAL ANOMALIES CRITIQUES : {total_critical} ===")
    if fail_on_critical and total_critical > 0:
        return 1
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Exhaustive audit of bdpm-mesh-inn-index.json")
    parser.add_argument("--index", type=Path, default=Path("src/data/bdpm-mesh-inn-index.json"))
    parser.add_argument("--cache-dir", type=Path, default=Path("scripts/pharma/.cache"))
    parser.add_argument("--fail-on-critical", action="store_true")
    args = parser.parse_args()
    return run_audit(args.index, args.cache_dir, fail_on_critical=args.fail_on_critical)


if __name__ == "__main__":
    raise SystemExit(main())
