#!/usr/bin/env python3
"""
MeSHcraft Studio — Phase 1: Deterministic ANSM/BDPM × ANS SMT × NLM MeSH Index Builder.

Generates a compact, auditable JSON artifact mapping official NLM MeSH drug class UIs (Dxxxxxx)
to English WHO INN names of active substances currently marketed in France (ANSM/BDPM),
with strict circuit-breaker validation (schema, ASCII/INN hygiene, ±10% drift guard, Golden Set).

Official open-data sources (zero scraping, zero LLM, zero API key required):
1. ANSM / BDPM: CIS_bdpm.txt, CIS_CIP_bdpm.txt, CIS_COMPO_bdpm.txt
2. ANS SMT (Licence Ouverte / CC BY): terminologie-atc (WHO ATC FR↔EN), terminologie-sms (EMA SMS FR↔EN + Parent_Substance)
3. NLM MeSH XML (Public Domain): pa{year}.xml (Pharmacological Actions), desc{year}.gz (Descriptors + Tree + Entry Terms), supp{year}.gz (SCRs + PA + HeadingMappedTo)
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import gzip
import http.client
import io
import json
import os
import re
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

USER_AGENT = "MeSHcraft-Studio-PharmaIndex/1.0 (+https://github.com/meshcraft-studio)"
BDPM_BASE_URL = "https://base-donnees-publique.medicaments.gouv.fr/download/file"
SMT_BASE_URL = "https://smt.esante.gouv.fr/wp-json/ans/terminologies"
NLM_XML_BASE_URL = "https://nlmpubs.nlm.nih.gov/projects/mesh/MESH_FILES/xmlmesh"
RXNORM_HOST = "rxnav.nlm.nih.gov"
RXNORM_MAX_WORKERS = 5

MAX_INN_PER_CLASS = 35
MAX_INTL_INN_PER_CLASS = 35
MIN_INN_PER_CLASS = 1
MIN_TOTAL_INNS_PER_CLASS = 2
MAX_CURATED_OVERRIDES = 30
DEFAULT_MAX_DRIFT_RATIO = 0.10
DEFAULT_DOWNLOAD_RETRIES = 3
DEFAULT_DOWNLOAD_BACKOFF_SECONDS = 1.0

# Non-therapeutic / diagnostic / pharmacokinetic MeSH classes pruned from clinical expansion drawers
NON_THERAPEUTIC_TREE_PREFIXES = (
    "D27.505.259",  # Diagnostic Uses of Chemicals (Contrast Media, Radiopharmaceuticals, Molecular Probes)
)
NON_THERAPEUTIC_CLASS_UIS = {
    "D065606",  # Metabolic Side Effects of Drugs and Substances
    "D019999",  # Pharmaceutical Solutions
    "D009883",  # Ophthalmic Solutions
    "D015314",  # Dialysis Solutions
    "D016166",  # Free Radical Scavengers
    "D017319",  # Photosensitizing Agents
    "D011838",  # Radiation-Sensitizing Agents
    "D011837",  # Radiation-Protective Agents
    "D000975",  # Antioxidants
    "D003451",  # Cryoprotective Agents
    "D007302",  # Insect Repellents
    "D013473",  # Sunscreening Agents
    "D016587",  # Antimutagenic Agents
    "D006133",  # Growth Substances (inverted pa.xml class containing solely anti-angiogenic inhibitors)
    "D006131",  # Growth Inhibitors (redundant with D020533 Angiogenesis Inhibitors)
}

# Topical/local ATC3 chapters (mirroring front-end TOPICAL_OR_LOCAL_ATC3_PREFIXES)
# + diagnostic/non-therapeutic V-chapter prefixes excluded from secondary `atc4Classes`
EXCLUDED_ATC4_PREFIXES = {
    "A01", "A07", "B05", "C05",
    "D01", "D02", "D03", "D04", "D06", "D07", "D08", "D09", "D10", "D11",
    "G01", "R01", "R02", "S01", "S02", "S03",
    "V04", "V06", "V08", "V09", "V10",
}

RXNORM_ALIAS_FORBIDDEN_RE = re.compile(
    r"(?:\b(?:vaccine|virus|antigen|strain|extract|oil|root|leaf|leaves|seed|bark|"
    r"preparations?|solution|suspension|cream|ointment|tablet|capsule|injection|"
    r"human|recombinant|purified|concentrated|normal|sterile|anhydrous|"
    r"type\s+[a-z0-9]+|serotype|poliovirus|influenza|diphtheria|tetanus|pertussis|"
    r"hepatitis|measles|mumps|rubella|varicella|pneumococcal|meningococcal|"
    r"factor\s+[ivx]+|immunoglobulin|globulin|antitoxin|toxoid|allergen)\b|"
    r"\d-[a-z]+-\d|[/(),;\[\]]|\d{3,})",
    re.IGNORECASE,
)

# Purely chemical/galenic salt words (never drug names) for residual hygiene checks
CHEMICAL_SALT_WORDS = {
    "hydrochloride", "dihydrochloride", "trihydrochloride", "hydrobromide",
    "sodium", "disodium", "trisodium", "monosodium",
    "potassium", "dipotassium", "calcium", "magnesium", "zinc", "aluminum", "aluminium",
    "mesilate", "mesylate", "besilate", "besylate", "tosilate", "tosylate", "esylate",
    "maleate", "fumarate", "hemifumarate", "tartrate", "bitartrate", "citrate",
    "succinate", "acetate", "diacetate", "benzoate", "oxalate", "lactate", "gluconate",
    "sulfate", "sulphate", "bisulfate", "phosphate", "diphosphate", "carbonate", "bicarbonate",
    "nitrate", "chloride", "bromide", "iodide", "fluoride", "oxide", "hydroxide",
    "hydrate", "monohydrate", "dihydrate", "trihydrate", "tetrahydrate", "pentahydrate",
    "hexahydrate", "hemihydrate", "sesquihydrate", "anhydrous", "anhydre",
    "trometamol", "tromethamine", "meglumine", "olamine", "ethanolamine", "diethanolamine",
    "propionate", "dipropionate", "butyrate", "valerate", "furoate", "pivalate",
    "palmitate", "stearate", "decanoate", "undecanoate", "enanthate", "cypionate",
    "caproate", "laurate", "myristate", "oleate", "undecylenate",
    "medoxomil", "cilexetil", "axetil", "proxetil", "pivoxil", "mofetil", "alafenamide",
    "disoproxil", "fumarate", "etexilate", "estolate", "ethylsuccinate", "lactobionate",
    "stearate", "tannate", "pamoate", "embonate", "xinafoate", "napadisilate",
    "edisylate", "isethionate", "camsilate", "hyclate", "lysinate", "arginate",
    "metilsulfate", "methylsulfate", "etilsulfate", "ethylsulfate", "valproate",
    "bismuth", "methylbromide", "mesylates",
}

LEADING_SALT_CATION_WORDS = {
    "sodium", "disodium", "potassium", "dipotassium",
    "calcium", "magnesium", "aluminium", "aluminum", "choline",
}

# Leading pharmaceutical counter-ion prefixes stripped when paired with an organic active moiety
LEADING_COUNTERION_WORDS = {
    "meglumine", "trometamol", "tromethamine", "olamine", "diethanolamine", "ethanolamine",
}

# Generic bare chemical elements / excipients / malformed polymer stubs never emitted as clinical INNs
NON_CLINICAL_GENERIC_TOKENS = {
    "poly", "sodium", "potassium", "calcium", "magnesium", "zinc", "iron", "copper",
    "cobalt", "manganese", "bismuth", "aluminum", "aluminium", "water", "ethanol",
    "alcohol", "meglumine", "vaseline", "povidone", "paraffin", "macrogol", "carbomer",
    "carmellose", "hypromellose", "cellulose", "starch", "sucrose", "lactose", "talc",
    "kaolin", "bentonite", "lanolin", "beeswax", "petrolatum", "glycerol", "glycerin",
    "acid", "base", "salt", "oil", "extract", "solution", "powder",
    "alpha", "beta", "gamma", "delta", "omega", "mono", "di", "tri", "tetra",
}

LATIN_BOTANICAL_OR_EXCIPIENT_RE = re.compile(
    r"\b(?:aetheroleum|oleum|extractum|tinctura|radix|folium|flos|herba|cortex|semen|fructus|"
    r"polysorbate|parahydroxybenzoate|paraben)\b",
    re.IGNORECASE,
)

# Bare elemental cations (FR & EN) that MUST NEVER be produced by salt-prefix stripping
# (prevents "succinate de lithium" -> "lithium", "chlorure de calcium" -> "calcium", etc.)
BARE_ELEMENTAL_CATIONS = {
    "lithium", "calcium", "magnesium", "potassium", "sodium",
    "aluminium", "aluminum", "zinc", "fer", "iron", "cuivre", "copper",
    "bismuth", "baryum", "barium", "strontium", "argent", "silver",
    "cobalt", "manganese", "selenium", "iode", "iodine", "ammonium",
}

INORGANIC_ANION_WORDS = {
    "sulfate", "sulphate", "bisulfate", "thiosulfate", "phosphate", "diphosphate",
    "carbonate", "bicarbonate", "hydrogencarbonate", "chloride", "chlorohydrate",
    "bromide", "iodide", "fluoride", "oxide", "hydroxide", "nitrate",
    "citrate", "acetate", "benzoate", "gluconate", "lactate", "fumarate",
    "succinate", "tartrate", "oxalate", "salicylate", "alginate", "hyaluronate",
    "trisilicate", "molybdate", "ascorbate", "pentetate", "borate",
}
# Official WHO INN mechanistic suffixes used for intra-ATC4 sibling completion (e.g. C02KX -sentan)
WHO_INN_MECHANISTIC_STEMS = (
    "entan", "gepant", "glitazone", "gliflozin", "gliptin", "glutide", "statin",
    "sartan", "pril", "olol", "prazole", "triptan", "dipine", "xaban", "gatran",
    "dronate", "lukast", "setron", "vaptan", "ciclib", "parib", "rafenib", "metinib",
    "zomib", "coxib", "conazole", "oxacin", "cycline", "penem", "navir", "buvir",
    "previr", "asvir", "tegravir", "grelor", "prost", "zosin", "sulosin", "pamide",
    "tiapine", "zapine", "peridone", "piprazole", "oxetine", "triptyline", "pramine",
    "racetam", "stigmine", "tropium", "terol", "sonide", "tinib", "nib", "cept", "mab",
)

# Purely grammatical French salt/ester prefixes & suffixes (used ONLY as fallback when exact BDPM->ATC/SMS fails)
FR_SALT_PREFIX_RE = re.compile(
    r"^(?:chlorhydrate|dichlorhydrate|trichlorhydrate|bromhydrate|sulfate|bisulfate|"
    r"phosphate|mal[eé]ate|fumarate|h[eé]mifumarate|tartrate|bitartrate|citrate|"
    r"succinate|ac[eé]tate|diac[eé]tate|benzoate|oxalate|lactate|gluconate|nitrate|"
    r"carbonate|bicarbonate|m[eé]silate|m[eé]sylate|b[eé]silate|b[eé]sylate|tosilate|"
    r"tosylate|pamoate|embonate|propionate|dipropionate|val[eé]rate|furoate|pivalate|"
    r"palmitate|d[eé]canoate|und[eé]canoate|[eé]nanthate|xinafoate|napadisilate|"
    r"m[eé]tilsulfate|iodure|bromure|chlorure|gluconate|st[eé]arate|lactobionate|"
    r"estolate|[eé]thylsuccinate|hyclate|tannate|is[eé]thionate|camsilate)\s+(?:de\s+|d['’])",
    re.IGNORECASE,
)

FR_SALT_SUFFIX_RE = re.compile(
    r"\s+(?:base|sodique|disodique|monosodique|potassique|dipotassique|calcique|magn[eé]sien(?:ne)?|"
    r"anhydre|monohydrat[eé]e?|dihydrat[eé]e?|trihydrat[eé]e?|t[eé]trahydrat[eé]e?|"
    r"h[eé]mihydrat[eé]e?|sesquihydrat[eé]e?|hydrat[eé]e?|micronis[eé]e?|"
    r"m[eé]doxomil|cil[eé]x[eé]til|ax[eé]til|prox[eé]til|pivoxil|mof[eé]til|"
    r"alaf[eé]namide|disoproxil|[eé]t[eé]xilate|trom[eé]tamol|m[eé]glumine|olamine|"
    r"di[eé]thylamine|[eé]thanolamine|lysinate|arginate|acide|"
    r"(?:sel\s+)?de\s+(?:sodium|potassium|calcium|magn[eé]sium|lithium|zinc|fer|aluminium|strontium|argent|bismuth))$",
    re.IGNORECASE,
)

FR_PARENS_SALT_RE = re.compile(
    r"\s*\((?:(?:chlorhydrate|dichlorhydrate|bromhydrate|sulfate|phosphate|mal[eé]ate|fumarate|"
    r"tartrate|citrate|succinate|ac[eé]tate|m[eé]silate|b[eé]silate|tosilate|pamoate|nitrate|"
    r"chlorure|bromure|iodure|sel|ester|propionate|dipropionate|val[eé]rate|furoate|"
    r"d[eé]canoate|palmitate|sodique|calcique|potassique|anhydre|monohydrat[eé]e?|dihydrat[eé]e?|"
    r"trihydrat[eé]e?|h[eé]mihydrat[eé]e?|hydrat[eé]e?)[^)]*)\)",
    re.IGNORECASE,
)

FR_INVERTED_ACID_RE = re.compile(r"^(.+?)\s*\(\s*acide\s*\)$", re.IGNORECASE)

# Strictly scoped suffixes eligible for automatic short alias (e.g. "certolizumab pegol" -> "certolizumab")
SAFE_SHORT_ALIAS_SUFFIXES = (
    " pegol",
    " pivoxil",
    " medoxomil",
    " cilexetil",
    " axetil",
    " proxetil",
    " mofetil",
    " etexilate",
    " disoproxil",
    " alafenamide",
)

# WHO INN recognized stems to guarantee we NEVER shorten generic words like "insulin glargine" or "interferon beta-1a"
RECOGNIZED_INN_STEM_RE = re.compile(
    r"(?:mab|cept|nib|tinib|statin|gliflozin|glutide|sartan|pril|prilat|olol|prazole|"
    r"oxacin|cycline|mycin|cillin|cef\w+|conazole|zole|vir|navir|buvir|previr|asvir|"
    r"tegravir|dronate|xaban|gatran|parin|lukast|triptan|dipine|setron|glitazone|"
    r"gliptin|tidine|pamide|thiazide|vaptan|ciclib|parib|rafenib|metinib|zomib|limus|"
    r"fibrate|afil|caine|stigmine|tropium|terol|sonide|fenac|profen|oxicam|coxib|"
    r"etine|oxetine|triptyline|pramine|prazine|peridone|piprazole|zapine|tiapine|"
    r"racetam|phent\w+|platin|rubicin|taxel|tecan|mustine|poside|vudine|citabine|"
    r"fosfamide|poetin|grastim|plostim|feron|leukin|kinra|degib|sertib|sertib|"
    r"vudine|fenin|grelor|grel|prost|prostol|prazosin|zosin|tamsulosin|sulosin)$",
    re.IGNORECASE,
)

ASCII_INN_RE = re.compile(r"^[a-z0-9][a-z0-9\s\-/']*$")
NON_ASCII_RE = re.compile(r"[^\x20-\x7E]")


def fold_norm(text: str) -> str:
    """Accent-insensitive lowercase alphanumeric normalization for exact dictionary joins."""
    if not text:
        return ""
    s = unicodedata.normalize("NFKD", text)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = s.lower().replace("\u2019", "'").replace("\u2010", "-").replace("\u2013", "-")
    s = re.sub(r"\s+", " ", s).strip()
    return s


INVALID_INN_EXACT_TOKENS = {
    "others", "other", "various", "combinations", "combination",
    "plain", "derivatives", "analogues", "analogs", "agents",
    "compounds", "solutions", "preparations", "extract", "extracts",
    "leaves", "leaf", "alkaloids", "salts", "electrolytes",
}

INVALID_INN_LABEL_RE = re.compile(
    r"(?:\b(?:others|various|combinations?|plain|derivatives?|analogues?|analogs?|agents?|"
    r"compounds?|solutions?|preparations?|extracts?|leaves|leaf|alkaloids?|complex|"
    r"gland|esters|activity|vaccines?|immunoglobulins?|antiserum|toxoids?|allergens?|"
    r"suspending|excluding|theophyllinacetate)\b|\bwith\s|\bwithout\s|\band\s|\bexcl\.?|/)",
    re.IGNORECASE,
)


def is_valid_inn_term(label: str) -> bool:
    """
    Strict pure hygiene filter for WHO INN terms exported in `internationalInns`
    (both `classes` and `atc4Classes`). Rejects WHO ATC generic buckets, non-INN
    preparations/compounds/solutions, slash-joined mixtures, botanical extracts,
    multi-clause phrases (> 4 words), non-ASCII strings, and residual salts/hydrates.
    """
    if not isinstance(label, str):
        return False
    s = label.strip().lower()
    if not s or len(s) < 4:
        return False
    if "/" in s or "(" in s or ")" in s or "," in s:
        return False
    if NON_ASCII_RE.search(s) or not ASCII_INN_RE.match(s):
        return False
    if s in (
        NON_CLINICAL_GENERIC_TOKENS
        | INVALID_INN_EXACT_TOKENS
        | BARE_ELEMENTAL_CATIONS
        | INORGANIC_ANION_WORDS
    ):
        return False
    if LATIN_BOTANICAL_OR_EXCIPIENT_RE.search(s) or INVALID_INN_LABEL_RE.search(s):
        return False
    tokens = s.split()
    if not tokens or len(tokens) > 4:
        return False
    is_inorg = (
        tokens[0] in INORGANIC_OR_ESTER_HEAD_WORDS
        and tokens[-1] in INORGANIC_ANION_WORDS
    )
    if len(tokens) > 1 and (
        (tokens[-1] in CHEMICAL_SALT_WORDS and tokens[-1] != "acid" and not is_inorg)
        or tokens[0] in LEADING_COUNTERION_WORDS
        or tokens[-1].endswith("hydrate")
    ):
        return False
    return True


def clean_english_inn(raw: str) -> str:
    """Normalizes an English WHO INN candidate to clean lowercase ASCII without trailing salt noise."""
    if not raw:
        return ""
    s = raw.strip().lower()
    s = s.replace("\u2010", "-").replace("\u2011", "-").replace("\u2013", "-").replace("\u2019", "'")
    s = s.replace("gonadotrophin", "gonadotropin")
    # Strip ONLY whitespace-preceded parenthetical annotations like "(human)" or "(rDNA origin)",
    # NEVER chop polymer/IUPAC attached parentheses like "poly(oxyethylene)" into "poly".
    s = re.sub(r"\s+\([^)]*\)", "", s)
    s = re.sub(r"\s+", " ", s).strip(" ,;.")
    if not s or NON_ASCII_RE.search(s):
        return ""
    # Reject malformed or polymer/IUPAC parenthetical strings still containing '(' or ')'
    if "(" in s or ")" in s:
        return ""
    if len(s) < 4:
        return ""
    if s in NON_CLINICAL_GENERIC_TOKENS or LATIN_BOTANICAL_OR_EXCIPIENT_RE.search(s):
        return ""
    return s


INORGANIC_OR_ESTER_HEAD_WORDS = {
    "sodium", "disodium", "trisodium", "monosodium",
    "potassium", "dipotassium", "calcium", "magnesium", "zinc",
    "aluminum", "aluminium", "iron", "ferric", "ferrous", "lithium",
    "barium", "bismuth", "copper", "silver", "strontium", "lanthanum", "ammonium",
    "stannous", "dihydroxialumini", "phenylmercuric",
    "benzyl", "dimethyl", "methyl", "ethyl", "propyl", "butyl", "diroximel",
}


def strip_english_salts(name: str) -> str:
    """Strips pure trailing chemical salt/ester words & leading counter-ions while preserving the core INN."""
    tokens = name.split()
    if len(tokens) <= 1:
        return name
    # Strip leading pharmaceutical counter-ion (e.g. "meglumine amidotrizoate" -> "amidotrizoate")
    while len(tokens) > 1 and tokens[0] in LEADING_COUNTERION_WORDS:
        tokens.pop(0)
    if len(tokens) <= 1:
        return " ".join(tokens)
    # Preserve valid multi-word drugs like "alendronic acid", "valproic acid", "folic acid", "ursodeoxycholic acid"
    if tokens[-1] == "acid":
        return " ".join(tokens)
    # Preserve "certolizumab pegol" as full INN (short alias is generated separately)
    if tokens[-1] == "pegol":
        return " ".join(tokens)
    # Reject 3-token hydrated inorganic metal salts (e.g. "nickel sulfate hexahydrate")
    if len(tokens) >= 3 and tokens[-1].endswith("hydrate") and tokens[-2] in CHEMICAL_SALT_WORDS:
        return ""
    while len(tokens) > 1 and tokens[-1] in CHEMICAL_SALT_WORDS:
        # Preserve genuine inorganic compounds & esters (e.g. "magnesium sulfate", "calcium carbonate",
        # "stannous fluoride", "sodium tetradecyl sulfate")
        if tokens[0] in INORGANIC_OR_ESTER_HEAD_WORDS and tokens[-1] in INORGANIC_ANION_WORDS:
            break
        tokens.pop()
    out = " ".join(tokens)
    if len(out) < 4 or out in NON_CLINICAL_GENERIC_TOKENS or LATIN_BOTANICAL_OR_EXCIPIENT_RE.search(out):
        return ""
    return out


def compute_safe_short_aliases(inn: str) -> list[str]:
    """Generates strictly scoped short aliases (e.g. 'certolizumab pegol' -> ['certolizumab'])."""
    aliases: list[str] = []
    low = inn.strip().lower()
    for suffix in SAFE_SHORT_ALIAS_SUFFIXES:
        if low.endswith(suffix):
            base = low[: -len(suffix)].strip()
            if len(base) >= 7 and " " not in base and RECOGNIZED_INN_STEM_RE.search(base):
                aliases.append(base)
    return aliases


def decode_bdpm_bytes(raw: bytes) -> str:
    """BDPM mixes UTF-8 (CIS_CIP_bdpm.txt) and Windows-1252 (CIS_bdpm.txt, CIS_COMPO_bdpm.txt)."""
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return raw.decode("cp1252", errors="replace")


def download_cached(
    url: str,
    cache_path: Path | None,
    refresh: bool = False,
    timeout: int = 90,
    max_retries: int = DEFAULT_DOWNLOAD_RETRIES,
    base_delay_seconds: float = DEFAULT_DOWNLOAD_BACKOFF_SECONDS,
    sleep_fn: Any = time.sleep,
) -> bytes:
    if cache_path and cache_path.exists() and not refresh:
        return cache_path.read_bytes()
    total_attempts = max(1, int(max_retries) + 1)
    last_err: Exception | None = None
    for attempt in range(total_attempts):
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = resp.read()
            if cache_path:
                cache_path.parent.mkdir(parents=True, exist_ok=True)
                cache_path.write_bytes(data)
            return data
        except urllib.error.HTTPError as err:
            last_err = err
            if err.code not in (429, 500, 502, 503, 504) or attempt >= total_attempts - 1:
                raise
        except (urllib.error.URLError, TimeoutError, OSError) as err:
            last_err = err
            if attempt >= total_attempts - 1:
                raise
        delay = base_delay_seconds * (2 ** attempt)
        if delay > 0:
            sleep_fn(delay)
    assert last_err is not None
    raise last_err


def _parse_smt_published_ts(raw_date: Any) -> float:
    """Parses ANS SMT publishedDate (ISO 8601) into a UTC epoch timestamp for deterministic sorting."""
    if not isinstance(raw_date, str) or not raw_date.strip():
        return float("-inf")
    s = raw_date.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(s)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=dt.timezone.utc)
        return parsed.timestamp()
    except ValueError:
        return float("-inf")


def discover_latest_smt_version(terminology_id: str, cache_dir: Path | None, refresh: bool) -> tuple[str, str]:
    url = f"{SMT_BASE_URL}/versions-details?terminologyId={urllib.parse.quote(terminology_id)}"
    cache_path = (cache_dir / f"smt_{terminology_id}_versions.json") if cache_dir else None
    raw = download_cached(url, cache_path, refresh=refresh, timeout=30)
    versions = json.loads(raw.decode("utf-8"))
    if not isinstance(versions, list) or not versions:
        raise RuntimeError(f"ANS SMT returned empty version list for {terminology_id}")
    valid_versions = [v for v in versions if isinstance(v, dict) and v.get("versionInfo")]
    if not valid_versions:
        raise RuntimeError(f"ANS SMT returned no valid version objects for {terminology_id}")
    valid_versions.sort(
        key=lambda v: (_parse_smt_published_ts(v.get("publishedDate")), str(v.get("versionInfo", ""))),
        reverse=True,
    )
    latest = valid_versions[0]
    return str(latest["versionInfo"]), str(latest.get("publishedDate", ""))


GZIP_MAGIC = b"\x1f\x8b"
HTML_PREFIXES = (b"<!doctype html", b"<html", b"<head", b"<body")

NLM_PA_ROOTS = (b"<PharmacologicalActionSet",)
NLM_DESC_ROOTS = (b"<DescriptorRecordSet",)
NLM_SUPP_ROOTS = (b"<SupplementalRecordSet",)


def _is_valid_xml_head(head: bytes, expected_roots: tuple[bytes, ...]) -> bool:
    stripped = head.lstrip()
    if not stripped:
        return False
    low = stripped[:64].lower()
    if any(low.startswith(prefix) for prefix in HTML_PREFIXES):
        return False
    if stripped.startswith(b"<?xml"):
        return True
    return any(stripped.startswith(root) for root in expected_roots)


def _classify_nlm_payload(
    head: bytes,
    *,
    allow_gzip: bool,
    expected_roots: tuple[bytes, ...],
) -> str | None:
    """
    Validates the leading bytes of an NLM MeSH file.
    Returns 'gzip' if valid gzip magic (when allow_gzip=True),
    'xml' if valid uncompressed XML (<?xml or expected root, not HTML),
    or None if invalid/HTML/empty.
    """
    if allow_gzip and head.startswith(GZIP_MAGIC):
        return "gzip"
    if _is_valid_xml_head(head, expected_roots):
        return "xml"
    return None


def _probe_nlm_file(
    url: str,
    *,
    allow_gzip: bool,
    expected_roots: tuple[bytes, ...],
    timeout: int = 20,
) -> tuple[bool, str]:
    """
    Probes a single NLM MeSH URL by fetching its first 512 bytes (Range GET, closed immediately)
    and verifying HTTP 200/206, non-HTML Content-Type, and valid gzip/XML magic bytes.
    """
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Range": "bytes=0-511",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status = int(getattr(resp, "status", 200))
            content_type = str(resp.headers.get("Content-Type", ""))
            head = resp.read(512)
    except urllib.error.HTTPError as err:
        content_type = str(err.headers.get("Content-Type", "")) if err.headers else ""
        try:
            err_preview = err.read(120)
        except Exception:
            err_preview = b""
        return False, f"url={url} status={err.code} content_type={content_type!r} preview={err_preview!r}"
    except Exception as err:
        return False, f"url={url} error={type(err).__name__}: {err}"

    if status not in (200, 206):
        return False, f"url={url} status={status} content_type={content_type!r} preview={head[:120]!r}"
    if "text/html" in content_type.lower():
        return False, f"url={url} status={status} content_type={content_type!r} preview={head[:120]!r}"

    kind = _classify_nlm_payload(head, allow_gzip=allow_gzip, expected_roots=expected_roots)
    if kind is None:
        return False, f"url={url} status={status} content_type={content_type!r} preview={head[:120]!r}"
    return True, f"ok ({kind}, status={status})"


def _probe_nlm_year_atomic(year: int, timeout: int = 20) -> tuple[bool, str]:
    """
    Atomically verifies that ALL 3 required NLM MeSH files for `year` (pa, desc, supp)
    are HTTP 200/206 and carry valid XML/gzip leading bytes (not soft-404 HTML placeholders).
    """
    specs: list[tuple[str, bool, tuple[bytes, ...]]] = [
        (f"pa{year}.xml", False, NLM_PA_ROOTS),
        (f"desc{year}.gz", True, NLM_DESC_ROOTS),
        (f"supp{year}.gz", True, NLM_SUPP_ROOTS),
    ]
    for fname, allow_gzip, expected_roots in specs:
        ok, detail = _probe_nlm_file(
            f"{NLM_XML_BASE_URL}/{fname}",
            allow_gzip=allow_gzip,
            expected_roots=expected_roots,
            timeout=timeout,
        )
        if not ok:
            return False, f"{fname}: {detail}"
    return True, "ok"


def _is_cached_nlm_year_valid(year: int, cache_dir: Path) -> bool:
    specs: list[tuple[str, bool, tuple[bytes, ...]]] = [
        (f"pa{year}.xml", False, NLM_PA_ROOTS),
        (f"desc{year}.gz", True, NLM_DESC_ROOTS),
        (f"supp{year}.gz", True, NLM_SUPP_ROOTS),
    ]
    for fname, allow_gzip, expected_roots in specs:
        fpath = cache_dir / fname
        if not fpath.exists():
            return False
        try:
            with fpath.open("rb") as fh:
                head = fh.read(512)
        except OSError:
            return False
        if _classify_nlm_payload(head, allow_gzip=allow_gzip, expected_roots=expected_roots) is None:
            return False
    return True


def download_nlm_validated(
    url: str,
    cache_path: Path | None,
    *,
    refresh: bool,
    timeout: int,
    allow_gzip: bool,
    expected_roots: tuple[bytes, ...],
) -> tuple[bytes, str]:
    """
    Downloads (or loads from cache) an NLM MeSH XML/gzip payload and validates its leading bytes.
    If invalid (e.g. HTML error page or truncated placeholder), purges any cached file and raises
    a descriptive RuntimeError with URL, Content-Type, and first-120-bytes preview.
    """
    if cache_path and cache_path.exists() and not refresh:
        cached = cache_path.read_bytes()
        kind = _classify_nlm_payload(cached[:512], allow_gzip=allow_gzip, expected_roots=expected_roots)
        if kind is not None:
            return cached, kind
        print(
            f"      [NLM cache] Purging invalid cached file {cache_path} (preview={cached[:120]!r})",
            flush=True,
        )
        cache_path.unlink(missing_ok=True)

    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        status = int(getattr(resp, "status", 200))
        content_type = str(resp.headers.get("Content-Type", ""))
        data = resp.read()

    kind = _classify_nlm_payload(data[:512], allow_gzip=allow_gzip, expected_roots=expected_roots)
    if status >= 400 or "text/html" in content_type.lower() or kind is None:
        if cache_path and cache_path.exists():
            cache_path.unlink(missing_ok=True)
        raise RuntimeError(
            f"Invalid NLM MeSH file from {url}: HTTP {status}, "
            f"Content-Type={content_type!r}, preview={data[:120]!r}"
        )

    if cache_path:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_bytes(data)
    return data, kind


def open_nlm_xml_stream(
    data: bytes,
    *,
    url: str,
    cache_path: Path | None,
    allow_gzip: bool,
    expected_roots: tuple[bytes, ...],
) -> io.BufferedIOBase | gzip.GzipFile:
    """
    Defensively opens an NLM MeSH XML stream: uses gzip if leading bytes are \\x1f\\x8b,
    raw BytesIO if valid uncompressed XML, or purges cache and raises a descriptive error.
    """
    kind = _classify_nlm_payload(data[:512], allow_gzip=allow_gzip, expected_roots=expected_roots)
    if kind == "gzip":
        return gzip.GzipFile(fileobj=io.BytesIO(data))
    if kind == "xml":
        return io.BytesIO(data)
    if cache_path and cache_path.exists():
        cache_path.unlink(missing_ok=True)
    raise RuntimeError(
        f"Invalid NLM MeSH XML payload from {url} (not gzip and not valid XML): preview={data[:120]!r}"
    )


def discover_nlm_mesh_year(preferred_year: int | None, cache_dir: Path | None, refresh: bool) -> int:
    """
    Dynamically and atomically discovers the latest complete NLM MeSH XML release across
    (year + 1, year, year - 1) by verifying that ALL 3 files (pa, desc, supp) return HTTP 200/206
    with valid XML/gzip magic bytes, so monthly CI survives incomplete annual rollovers (e.g. 2027).
    """
    if preferred_year is not None:
        return preferred_year

    current_year = dt.date.today().year
    candidate_years = [current_year + 1, current_year, current_year - 1]
    probe_failures: list[str] = []

    # 1. Atomic live probe across (year + 1, year, year - 1): requires ALL 3 files to pass magic-byte check
    for y in candidate_years:
        ok, detail = _probe_nlm_year_atomic(y)
        if ok:
            return y
        print(f"      [NLM probe] MeSH {y} incomplete/invalid ({detail}) -> trying older year", flush=True)
        probe_failures.append(f"{y}: {detail}")

    # 2. Offline fallback: accept a locally cached year ONLY when all 3 files pass magic-byte validation
    if cache_dir and not refresh:
        for y in candidate_years:
            if _is_cached_nlm_year_valid(y, cache_dir):
                print(f"      [NLM cache] Using validated offline cache for MeSH {y}", flush=True)
                return y

    raise RuntimeError(
        f"Could not discover a complete valid NLM MeSH XML release (pa/desc/supp) across {candidate_years}. "
        f"Probe details: {' | '.join(probe_failures)}"
    )


# ==============================================================================
# STEP 1: Parse ANSM / BDPM (Active, commercialized specialties in France)
# ==============================================================================
def load_bdpm_active_substances(cache_dir: Path | None, refresh: bool) -> tuple[dict[str, dict[str, Any]], dict[str, int]]:
    cis_raw = decode_bdpm_bytes(
        download_cached(f"{BDPM_BASE_URL}/CIS_bdpm.txt", cache_dir / "CIS_bdpm.txt" if cache_dir else None, refresh)
    )
    cip_raw = decode_bdpm_bytes(
        download_cached(f"{BDPM_BASE_URL}/CIS_CIP_bdpm.txt", cache_dir / "CIS_CIP_bdpm.txt" if cache_dir else None, refresh)
    )
    compo_raw = decode_bdpm_bytes(
        download_cached(f"{BDPM_BASE_URL}/CIS_COMPO_bdpm.txt", cache_dir / "CIS_COMPO_bdpm.txt" if cache_dir else None, refresh)
    )

    # 1a. CIS_bdpm: Statut AMM == "Autorisation active" & Etat == "Commercialisée"
    active_cis_meta: dict[str, dict[str, str]] = {}
    total_cis = 0
    for line in cis_raw.splitlines():
        cols = line.split("\t")
        if len(cols) < 7:
            continue
        total_cis += 1
        cis = cols[0].strip()
        denomination = cols[1].strip()
        route = cols[3].strip()
        statut_amm = cols[4].strip()
        etat_comm = cols[6].strip()
        if statut_amm == "Autorisation active" and etat_comm == "Commercialisée":
            active_cis_meta[cis] = {"name": denomination, "route": route}

    # 1b. CIS_CIP_bdpm: at least 1 presentation with "Présentation active" + "Déclaration de commercialisation"
    cis_with_active_presentation: set[str] = set()
    for line in cip_raw.splitlines():
        cols = line.split("\t")
        if len(cols) < 5:
            continue
        cis = cols[0].strip()
        pres_status = cols[3].strip()
        comm_status = cols[4].strip()
        if pres_status == "Présentation active" and comm_status == "Déclaration de commercialisation":
            cis_with_active_presentation.add(cis)

    marketed_cis = set(active_cis_meta.keys()) & cis_with_active_presentation

    # 1c. CIS_COMPO_bdpm: group by (CIS, NumeroLiaison), prefer FT over SA
    # Columns: CIS, ElementPharmaceutique, CodeSubstance, DenominationSubstance, Dosage, ReferenceDosage, NatureComposant, NumeroLiaison
    by_cis_liaison: dict[str, dict[str, dict[str, list[tuple[str, str]]]]] = defaultdict(
        lambda: defaultdict(lambda: {"FT": [], "SA": []})
    )
    for line in compo_raw.splitlines():
        cols = line.split("\t")
        if len(cols) < 8:
            continue
        cis = cols[0].strip()
        if cis not in marketed_cis:
            continue
        code_sub = cols[2].strip()
        denom_sub = cols[3].strip()
        nature = cols[6].strip().upper()
        liaison = cols[7].strip() or f"nolink:{code_sub}"
        if not denom_sub or "POUR PRÉPARATIONS HOMÉOPATHIQUES" in denom_sub.upper():
            continue
        if nature in ("FT", "SA"):
            by_cis_liaison[cis][liaison][nature].append((code_sub, denom_sub))

    # Resolve therapeutic moieties per CIS -> determine monotherapy vs combination_only
    substances: dict[str, dict[str, Any]] = {}
    for cis, liaisons in by_cis_liaison.items():
        cis_moieties: dict[str, tuple[str, str, str]] = {}  # norm_fr -> (code_sub, raw_fr, nature_used)
        for _liaison, buckets in liaisons.items():
            chosen_nature = "FT" if buckets["FT"] else "SA"
            for code_sub, denom_sub in buckets[chosen_nature]:
                norm_fr = fold_norm(denom_sub)
                if norm_fr and norm_fr not in cis_moieties:
                    cis_moieties[norm_fr] = (code_sub, denom_sub, chosen_nature)

        if not cis_moieties:
            continue
        is_monotherapy = len(cis_moieties) == 1
        route = active_cis_meta[cis]["route"]
        for norm_fr, (code_sub, raw_fr, nature_used) in cis_moieties.items():
            entry = substances.get(norm_fr)
            if entry is None:
                entry = {
                    "normFr": norm_fr,
                    "rawFr": raw_fr,
                    "bdpmCodes": set(),
                    "natures": set(),
                    "cisMonotherapy": set(),
                    "cisCombination": set(),
                    "routes": set(),
                }
                substances[norm_fr] = entry
            entry["bdpmCodes"].add(code_sub)
            entry["natures"].add(nature_used)
            if route:
                entry["routes"].add(route)
            if is_monotherapy:
                entry["cisMonotherapy"].add(cis)
            else:
                entry["cisCombination"].add(cis)

    bdpm_stats = {
        "totalCisRows": total_cis,
        "activeCommercializedCis": len(active_cis_meta),
        "marketedCisWithActivePresentation": len(marketed_cis),
        "distinctFrSubstances": len(substances),
        "monotherapyFrSubstances": sum(1 for s in substances.values() if len(s["cisMonotherapy"]) > 0),
        "combinationOnlyFrSubstances": sum(1 for s in substances.values() if len(s["cisMonotherapy"]) == 0),
    }
    return substances, bdpm_stats


# ==============================================================================
# STEP 2: Parse ANS SMT Official Referentials (WHO ATC + EMA SMS)
# ==============================================================================
def load_smt_atc(version: str, cache_dir: Path | None, refresh: bool) -> dict[str, Any]:
    params = urllib.parse.urlencode({
        "terminologyId": "terminologie-atc",
        "version": version,
        "licenceConsent": "true",
    })
    url = f"{SMT_BASE_URL}/zip?{params}"
    raw_zip = download_cached(url, cache_dir / f"smt_atc_{version}.zip" if cache_dir else None, refresh, timeout=60)

    atc5_by_fr: dict[str, list[tuple[str, str]]] = defaultdict(list)  # norm_fr -> [(atc5, clean_en)]
    atc5_by_en: dict[str, list[str]] = defaultdict(list)  # norm_en -> [atc5]
    atc5_inns_by_atc4: dict[str, set[str]] = defaultdict(set)  # atc4 -> {clean_base_en_inn}
    atc_labels: dict[str, dict[str, str]] = {}

    with zipfile.ZipFile(io.BytesIO(raw_zip)) as zf:
        rdf_names = [n for n in zf.namelist() if n.lower().endswith(".rdf") and "metadata" not in n.lower()]
        if not rdf_names:
            raise RuntimeError("No ATC RDF file found inside ANS SMT terminologie-atc zip")
        with zf.open(rdf_names[0]) as fh:
            tree = ET.parse(fh)

    root = tree.getroot()
    ns_rdf = "{http://www.w3.org/1999/02/22-rdf-syntax-ns#}"
    ns_rdfs = "{http://www.w3.org/2000/01/rdf-schema#}"
    ns_xml = "{http://www.w3.org/XML/1998/namespace}"

    for desc in root.findall(f"{ns_rdf}Description"):
        about = desc.attrib.get(f"{ns_rdf}about", "")
        code = about.rsplit("/", 1)[-1].strip().upper()
        if not re.match(r"^[A-Z]\d{2}(?:[A-Z]{1,2}(?:\d{2})?)?$", code):
            continue
        label_fr = ""
        label_en = ""
        for lbl in desc.findall(f"{ns_rdfs}label"):
            lang = lbl.attrib.get(f"{ns_xml}lang", "").lower()
            text = (lbl.text or "").strip()
            if lang == "fr" and not label_fr:
                label_fr = text
            elif lang == "en" and not label_en:
                label_en = text
        if not (label_fr or label_en):
            continue
        atc_labels[code] = {"fr": label_fr, "en": label_en}

        # Only single-agent ATC5 entries for clean INN mapping (exclude "X and Y", "combinations", "various")
        if re.match(r"^[A-Z]\d{2}[A-Z]{2}\d{2}$", code) and label_en:
            en_clean = clean_english_inn(label_en)
            if (
                en_clean
                and " and " not in en_clean
                and "combination" not in en_clean
                and "," not in en_clean
                and not en_clean.startswith("various ")
            ):
                if label_fr:
                    norm_fr_atc = fold_norm(label_fr)
                    atc5_by_fr[norm_fr_atc].append((code, en_clean))
                    # Also index FR salt-prefix-stripped form (e.g. "bromure de tiotropium" -> "tiotropium")
                    # so BDPM therapeutic moiety (FT) rows like TIOTROPIUM / IPRATROPIUM / UMECLIDINIUM resolve with exact ATC5.
                    # NEVER collapse inorganic salts down to a bare elemental cation (e.g. "succinate de lithium" -> "lithium",
                    # "chlorure de calcium" -> "calcium", "iodure de potassium" -> "potassium").
                    stripped_fr_atc = fold_norm(FR_SALT_PREFIX_RE.sub("", label_fr).strip())
                    if (
                        stripped_fr_atc
                        and stripped_fr_atc != norm_fr_atc
                        and len(stripped_fr_atc) >= 4
                        and stripped_fr_atc not in BARE_ELEMENTAL_CATIONS
                    ):
                        en_base = strip_english_salts(en_clean) or en_clean
                        if en_base not in BARE_ELEMENTAL_CATIONS:
                            atc5_by_fr[stripped_fr_atc].append((code, en_base))
                atc5_by_en[en_clean].append(code)
                en_base = strip_english_salts(en_clean)
                if en_base and en_base != en_clean and en_base not in BARE_ELEMENTAL_CATIONS:
                    atc5_by_en[en_base].append(code)
                intl_candidate = en_base or en_clean
                if (
                    intl_candidate
                    and len(intl_candidate) >= 4
                    and ASCII_INN_RE.match(intl_candidate)
                    and intl_candidate not in BARE_ELEMENTAL_CATIONS
                    and intl_candidate not in NON_CLINICAL_GENERIC_TOKENS
                    and not LATIN_BOTANICAL_OR_EXCIPIENT_RE.search(intl_candidate)
                ):
                    atc5_inns_by_atc4[code[:5]].add(intl_candidate)

    return {
        "atc5ByFr": dict(atc5_by_fr),
        "atc5ByEn": dict(atc5_by_en),
        "atc5InnsByAtc4": {k: sorted(v) for k, v in atc5_inns_by_atc4.items()},
        "atcLabels": atc_labels,
    }


def load_smt_sms(version: str, cache_dir: Path | None, refresh: bool) -> dict[str, Any]:
    params = urllib.parse.urlencode({
        "terminologyId": "terminologie-sms",
        "version": version,
        "licenceConsent": "true",
    })
    url = f"{SMT_BASE_URL}/zip?{params}"
    raw_zip = download_cached(url, cache_dir / f"smt_sms_{version}.zip" if cache_dir else None, refresh, timeout=120)

    # Columns: #SMS_ID,Substance_Name,Is_Preferred_Name,Language,Name_Source,Substance_Domain,Status,...,UNII,INN_Number,...,Parent_Substance,Replacement_Substance
    by_sms_id: dict[str, dict[str, Any]] = {}
    fr_to_sms_ids: dict[str, list[str]] = defaultdict(list)

    with zipfile.ZipFile(io.BytesIO(raw_zip)) as zf:
        csv_names = [n for n in zf.namelist() if n.lower().endswith(".csv")]
        if not csv_names:
            raise RuntimeError("No CSV file found inside ANS SMT terminologie-sms zip")
        with zf.open(csv_names[0]) as fh:
            text_stream = io.TextIOWrapper(fh, encoding="utf-8-sig", newline="")
            reader = csv.DictReader(text_stream)
            for row in reader:
                sms_id = (row.get("#SMS_ID") or row.get("SMS_ID") or "").strip()
                name = (row.get("Substance_Name") or "").strip()
                if not sms_id or not name:
                    continue
                lang = (row.get("Language") or "").strip().lower()
                is_pref = (row.get("Is_Preferred_Name") or "").strip().lower() == "true"
                name_source = (row.get("Name_Source") or "").strip().upper()
                status = (row.get("Status") or "").strip().lower()
                domain = (row.get("Substance_Domain") or "").strip().lower()
                parent_id = (row.get("Parent_Substance") or "").strip()
                replacement_id = (row.get("Replacement_Substance") or "").strip()
                inn_num = (row.get("INN_Number") or "").strip()
                unii = (row.get("UNII") or "").strip()

                rec = by_sms_id.get(sms_id)
                if rec is None:
                    rec = {
                        "smsId": sms_id,
                        "status": status,
                        "domain": domain,
                        "parentId": parent_id,
                        "replacementId": replacement_id,
                        "innNumber": inn_num,
                        "unii": unii,
                        "enCandidates": [],  # (priority_rank, clean_en)
                    }
                    by_sms_id[sms_id] = rec
                else:
                    if parent_id and not rec["parentId"]:
                        rec["parentId"] = parent_id
                    if replacement_id and not rec["replacementId"]:
                        rec["replacementId"] = replacement_id
                    if inn_num and not rec["innNumber"]:
                        rec["innNumber"] = inn_num
                    if unii and not rec["unii"]:
                        rec["unii"] = unii

                if lang == "english":
                    en_clean = clean_english_inn(name)
                    if en_clean:
                        # Priority: INN preferred > PhEur preferred > any preferred > INN non-pref > other
                        if is_pref and "INN" in name_source:
                            rank = 0
                        elif is_pref and "PHARMACOPOEIA" in name_source:
                            rank = 1
                        elif is_pref:
                            rank = 2
                        elif "INN" in name_source:
                            rank = 3
                        else:
                            rank = 4
                        rec["enCandidates"].append((rank, en_clean))
                elif lang == "french":
                    fr_norm = fold_norm(name)
                    if fr_norm:
                        fr_to_sms_ids[fr_norm].append(sms_id)

    def resolve_sms_english_inn(sms_id: str, depth: int = 0) -> tuple[str, str, str]:
        """Follows Replacement_Substance / Parent_Substance to get the salt-free base English INN."""
        if depth > 3 or sms_id not in by_sms_id:
            return "", "", ""
        rec = by_sms_id[sms_id]
        if rec["replacementId"] and rec["replacementId"] in by_sms_id and rec["replacementId"] != sms_id:
            rep = resolve_sms_english_inn(rec["replacementId"], depth + 1)
            if rep[0]:
                return rep
        if rec["parentId"] and rec["parentId"] in by_sms_id and rec["parentId"] != sms_id:
            par = resolve_sms_english_inn(rec["parentId"], depth + 1)
            if par[0]:
                return par
        if not rec["enCandidates"]:
            return "", "", ""
        rec["enCandidates"].sort(key=lambda x: (x[0], len(x[1])))
        best_en = strip_english_salts(rec["enCandidates"][0][1])
        return best_en, rec["innNumber"], rec["unii"]

    fr_to_inn: dict[str, tuple[str, str, str, str]] = {}  # norm_fr -> (en_inn, sms_id, inn_num, unii)
    for fr_norm, sms_ids in fr_to_sms_ids.items():
        # Prefer Current + Human use + having INN_Number
        scored: list[tuple[int, str, str, str, str]] = []
        for sid in set(sms_ids):
            rec = by_sms_id[sid]
            en_inn, inn_num, unii = resolve_sms_english_inn(sid)
            if not en_inn:
                continue
            score = 0
            if rec["status"] == "current":
                score -= 10
            if "human" in rec["domain"]:
                score -= 5
            if inn_num:
                score -= 3
            scored.append((score, en_inn, sid, inn_num, unii))
        if scored:
            scored.sort(key=lambda x: (x[0], len(x[1])))
            _, en_inn, sid, inn_num, unii = scored[0]
            fr_to_inn[fr_norm] = (en_inn, sid, inn_num, unii)

    return {"frToInn": fr_to_inn, "smsTotal": len(by_sms_id)}


def resolve_bdpm_to_english_inn(
    bdpm_substances: dict[str, dict[str, Any]],
    atc_data: dict[str, Any],
    sms_data: dict[str, Any],
) -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
    atc5_by_fr = atc_data["atc5ByFr"]
    atc5_by_en = atc_data["atc5ByEn"]
    sms_fr_to_inn = sms_data["frToInn"]

    resolved_by_inn: dict[str, dict[str, Any]] = {}
    unresolved_fr: list[str] = []
    match_sources = defaultdict(int)

    def lookup_fr_name(norm_fr: str) -> tuple[str, list[str], str]:
        """Returns (clean_en_inn, atc5_codes, source_tag)."""
        if norm_fr in atc5_by_fr:
            hits = atc5_by_fr[norm_fr]
            en_inn = strip_english_salts(hits[0][1])
            codes = sorted({c for c, _ in hits} | set(atc5_by_en.get(en_inn, [])))
            return en_inn, codes, "atc_exact"
        if norm_fr in sms_fr_to_inn:
            en_inn, _sid, _inn_num, _unii = sms_fr_to_inn[norm_fr]
            en_inn = strip_english_salts(en_inn)
            codes = sorted(set(atc5_by_en.get(en_inn, [])))
            return en_inn, codes, "sms_exact"
        return "", [], ""

    for norm_fr, info in bdpm_substances.items():
        en_inn, atc5_codes, src_tag = lookup_fr_name(norm_fr)

        if not en_inn:
            # Purely chemical/grammatical FR salt stripping fallback (zero hardcoded drug names)
            stripped_fr = FR_PARENS_SALT_RE.sub("", info["rawFr"]).strip()
            inv_acid = FR_INVERTED_ACID_RE.match(stripped_fr)
            if inv_acid:
                stripped_fr = f"acide {inv_acid.group(1).strip()}"
            stripped_fr = FR_SALT_PREFIX_RE.sub("", stripped_fr).strip()
            for _ in range(3):
                next_fr = FR_SALT_SUFFIX_RE.sub("", stripped_fr).strip()
                if next_fr == stripped_fr:
                    break
                stripped_fr = next_fr
            stripped_norm = fold_norm(stripped_fr)
            # Never collapse an inorganic salt down to a bare elemental cation (e.g. "ALUMINIUM (PHOSPHATE D')" -> "aluminium")
            if stripped_norm and stripped_norm != norm_fr and stripped_norm not in BARE_ELEMENTAL_CATIONS:
                en_inn, atc5_codes, sub_tag = lookup_fr_name(stripped_norm)
                if en_inn:
                    src_tag = f"{sub_tag}_salt_stripped"
            # Generic French chemical conjugate rule: "<stem>ate" <-> "acide <stem>ique"
            # (e.g. "clodronate" -> "acide clodronique", "pamidronate" -> "acide pamidronique")
            if not en_inn and stripped_norm and " " not in stripped_norm and stripped_norm.endswith("ate") and len(stripped_norm) > 6:
                acid_fr = f"acide {stripped_norm[:-3]}ique"
                en_inn, atc5_codes, sub_tag = lookup_fr_name(acid_fr)
                if en_inn:
                    src_tag = f"{sub_tag}_fr_acid_conjugate"

        if not en_inn or not ASCII_INN_RE.match(en_inn) or len(en_inn) < 3:
            unresolved_fr.append(info["rawFr"])
            continue

        match_sources[src_tag] += 1
        rec = resolved_by_inn.get(en_inn)
        if rec is None:
            rec = {
                "inn": en_inn,
                "atc5": set(),
                "frNames": set(),
                "cisMonotherapy": set(),
                "cisCombination": set(),
                "routes": set(),
            }
            resolved_by_inn[en_inn] = rec
        rec["atc5"].update(atc5_codes)
        rec["frNames"].add(info["rawFr"])
        rec["cisMonotherapy"].update(info["cisMonotherapy"])
        rec["cisCombination"].update(info["cisCombination"])
        rec["routes"].update(info["routes"])

    join_stats = {
        "distinctEnglishInns": len(resolved_by_inn),
        "unresolvedFrSubstancesCount": len(unresolved_fr),
        "joinRatePercent": round(
            100.0 * (len(bdpm_substances) - len(unresolved_fr)) / max(1, len(bdpm_substances)),
            2,
        ),
        "matchBreakdown": dict(match_sources),
        "sampleUnresolvedFr": sorted(unresolved_fr)[:25],
    }
    return resolved_by_inn, join_stats


# ==============================================================================
# STEP 3: Parse Official NLM MeSH XML (pa{year}.xml + desc{year}.gz + supp{year}.gz)
# ==============================================================================
def load_nlm_mesh_classes(
    year: int,
    cache_dir: Path | None,
    refresh: bool,
) -> dict[str, Any]:
    pa_url = f"{NLM_XML_BASE_URL}/pa{year}.xml"
    desc_url = f"{NLM_XML_BASE_URL}/desc{year}.gz"
    supp_url = f"{NLM_XML_BASE_URL}/supp{year}.gz"
    pa_cache = (cache_dir / f"pa{year}.xml") if cache_dir else None
    desc_cache = (cache_dir / f"desc{year}.gz") if cache_dir else None
    supp_cache = (cache_dir / f"supp{year}.gz") if cache_dir else None

    pa_bytes, _ = download_nlm_validated(
        pa_url,
        pa_cache,
        refresh=refresh,
        timeout=90,
        allow_gzip=False,
        expected_roots=NLM_PA_ROOTS,
    )
    desc_raw, _ = download_nlm_validated(
        desc_url,
        desc_cache,
        refresh=refresh,
        timeout=120,
        allow_gzip=True,
        expected_roots=NLM_DESC_ROOTS,
    )
    supp_raw, _ = download_nlm_validated(
        supp_url,
        supp_cache,
        refresh=refresh,
        timeout=180,
        allow_gzip=True,
        expected_roots=NLM_SUPP_ROOTS,
    )

    # 3a. Parse pa{year}.xml: PA Class UI -> set of member RecordUIs (Dxxxxxx / Cxxxxxx)
    pa_class_names: dict[str, str] = {}
    pa_class_members: dict[str, set[str]] = defaultdict(set)
    try:
        pa_root = ET.fromstring(pa_bytes)
    except ET.ParseError as err:
        if pa_cache and pa_cache.exists():
            pa_cache.unlink(missing_ok=True)
        raise RuntimeError(
            f"Malformed NLM PA XML from {pa_url}: {err} (preview={pa_bytes[:120]!r})"
        ) from err
    for pa in pa_root.findall("PharmacologicalAction"):
        desc_ref = pa.find("DescriptorReferredTo")
        if desc_ref is None:
            continue
        ui = (desc_ref.findtext("DescriptorUI") or "").strip()
        name = (desc_ref.findtext("DescriptorName/String") or "").strip()
        if not ui or not name:
            continue
        pa_class_names[ui] = name
        sub_list = pa.find("PharmacologicalActionSubstanceList")
        if sub_list is not None:
            for sub in sub_list.findall("Substance"):
                rui = (sub.findtext("RecordUI") or "").strip()
                if rui:
                    pa_class_members[ui].add(rui)

    # 3b. Stream-parse desc{year}.gz (supports gzipped or raw XML transparently):
    # - record_ui -> canonical English name, tree numbers, Entry Terms, ScopeNote
    # - D-tree chemical classes (Tree starting with D) -> tree numbers & entry terms
    desc_names: dict[str, str] = {}
    desc_trees: dict[str, list[str]] = {}
    desc_entry_terms: dict[str, set[str]] = defaultdict(set)
    record_notes: dict[str, str] = {}
    interleukin_ui_by_num: dict[str, str] = {}
    term_to_record_uis: dict[str, set[str]] = defaultdict(set)
    tree_to_desc_ui: dict[str, str] = {}

    try:
        with open_nlm_xml_stream(
            desc_raw,
            url=desc_url,
            cache_path=desc_cache,
            allow_gzip=True,
            expected_roots=NLM_DESC_ROOTS,
        ) as desc_fh:
            for _event, elem in ET.iterparse(desc_fh, events=("end",)):
                if elem.tag != "DescriptorRecord":
                    continue
                ui = (elem.findtext("DescriptorUI") or "").strip()
                name = (elem.findtext("DescriptorName/String") or "").strip()
                trees = [t.text.strip() for t in elem.findall("TreeNumberList/TreeNumber") if t.text]
                is_chemical_tree = any(t.startswith("D") for t in trees)

                if ui and name:
                    desc_names[ui] = name
                    desc_trees[ui] = trees
                    for tn in trees:
                        if tn.startswith("D"):
                            tree_to_desc_ui[tn] = ui

                    # Dynamically index NLM official Interleukin-<N> target descriptors (Tree D12.644.276.374.465.*)
                    il_match = re.match(r"^Interleukin-(\d+)$", name)
                    if il_match and any(t.startswith("D12.644.276.374.465.") for t in trees):
                        interleukin_ui_by_num[il_match.group(1)] = ui

                    # Index DescriptorName + all Concept/Term Entry Terms for chemical/drug records (Tree D)
                    if is_chemical_tree:
                        scope = (elem.findtext("ConceptList/Concept/ScopeNote") or "").strip()
                        if scope:
                            record_notes[ui] = scope
                        norm_name = clean_english_inn(name)
                        if norm_name:
                            term_to_record_uis[norm_name].add(ui)
                            desc_entry_terms[ui].add(name)
                        for term_str in elem.findall(".//ConceptList/Concept/TermList/Term/String"):
                            if term_str.text:
                                raw_t = term_str.text.strip()
                                desc_entry_terms[ui].add(raw_t)
                                t_clean = clean_english_inn(raw_t)
                                if t_clean and "," not in t_clean:
                                    term_to_record_uis[t_clean].add(ui)
                elem.clear()
    except (gzip.BadGzipFile, EOFError, ET.ParseError) as err:
        if desc_cache and desc_cache.exists():
            desc_cache.unlink(missing_ok=True)
        raise RuntimeError(
            f"Failed parsing NLM descriptors from {desc_url}: {type(err).__name__}: {err} "
            f"(preview={desc_raw[:120]!r})"
        ) from err

    # 3c. Stream-parse supp{year}.gz (SCRs Cxxxxxx, supports gzipped or raw XML transparently):
    # - index SCR canonical name + Entry Terms -> Cxxxxxx
    # - record HeadingMappedTo (Dxxxxxx) and official NLM <Note>
    scr_to_headings: dict[str, set[str]] = defaultdict(set)
    try:
        with open_nlm_xml_stream(
            supp_raw,
            url=supp_url,
            cache_path=supp_cache,
            allow_gzip=True,
            expected_roots=NLM_SUPP_ROOTS,
        ) as supp_fh:
            for _event, elem in ET.iterparse(supp_fh, events=("end",)):
                if elem.tag != "SupplementalRecord":
                    continue
                # Only chemical/drug SCRs (SCRClass == "1")
                if elem.attrib.get("SCRClass") == "1":
                    ui = (elem.findtext("SupplementalRecordUI") or "").strip()
                    name = (elem.findtext("SupplementalRecordName/String") or "").strip()
                    if ui and name:
                        note = (elem.findtext("Note") or "").strip()
                        if note:
                            record_notes[ui] = note
                        norm_name = clean_english_inn(name)
                        if norm_name:
                            term_to_record_uis[norm_name].add(ui)
                        for term_str in elem.findall(".//ConceptList/Concept/TermList/Term/String"):
                            if term_str.text:
                                t_clean = clean_english_inn(term_str.text)
                                if t_clean and "," not in t_clean:
                                    term_to_record_uis[t_clean].add(ui)
                        for hm in elem.findall(".//HeadingMappedToList/HeadingMappedTo/DescriptorReferredTo/DescriptorUI"):
                            if hm.text:
                                # HeadingMappedTo UI may start with '*' for major mapping
                                clean_hm = hm.text.strip().lstrip("*")
                                if clean_hm:
                                    scr_to_headings[ui].add(clean_hm)
                elem.clear()
    except (gzip.BadGzipFile, EOFError, ET.ParseError) as err:
        if supp_cache and supp_cache.exists():
            supp_cache.unlink(missing_ok=True)
        raise RuntimeError(
            f"Failed parsing NLM supplemental records from {supp_url}: {type(err).__name__}: {err} "
            f"(preview={supp_raw[:120]!r})"
        ) from err

    # 3d. Build D-tree descendant membership + D27.505 PA parent-child hierarchy
    desc_ancestors_d: dict[str, set[str]] = defaultdict(set)
    pa_children: dict[str, set[str]] = defaultdict(set)
    for ui, trees in desc_trees.items():
        for tn in trees:
            if not tn.startswith("D"):
                continue
            parts = tn.split(".")
            for depth in range(2, len(parts)):
                ancestor_tn = ".".join(parts[:depth])
                anc_ui = tree_to_desc_ui.get(ancestor_tn)
                if anc_ui and anc_ui != ui:
                    desc_ancestors_d[ui].add(anc_ui)
                    # Record PA parent -> PA child hierarchy (excluding generic top D27.505 / D27.505.519 / D27.505.696 / D27.505.954)
                    if tn.startswith("D27.505.") and depth >= 4 and anc_ui in pa_class_names and ui in pa_class_names:
                        pa_children[anc_ui].add(ui)

    return {
        "paClassNames": pa_class_names,
        "paClassMembers": pa_class_members,
        "paChildren": dict(pa_children),
        "descNames": desc_names,
        "descTrees": desc_trees,
        "descEntryTerms": dict(desc_entry_terms),
        "recordNotes": record_notes,
        "interleukinUiByNum": interleukin_ui_by_num,
        "termToRecordUis": term_to_record_uis,
        "scrToHeadings": scr_to_headings,
        "descAncestorsD": desc_ancestors_d,
    }


def _roman_to_arabic(text: str) -> str:
    text = re.sub(r"\biv\b", "4", text)
    text = re.sub(r"\biii\b", "3", text)
    text = re.sub(r"\bii\b", "2", text)
    text = re.sub(r"\bi\b", "1", text)
    return text


def normalize_class_label_variants(label: str) -> tuple[set[str], set[str]]:
    """
    Produces purely lexical normalized English variants for matching official WHO ATC2/ATC3/ATC4
    class names against NLM MeSH DescriptorName / Entry Terms (zero hardcoded drug names).
    Returns (strict_variants, relaxed_variants).
    """
    if not label:
        return set(), set()
    raw = fold_norm(label)
    # Strip trailing WHO ATC ", plain" qualifier and " excl. ..." exclusion clauses
    raw = re.sub(r",\s*plain\b", "", raw).strip()
    raw = re.sub(r"\bplain$", "", raw).strip()
    raw = re.sub(r"\bexcl\.?\s+.*$", "", raw).strip()

    strict: set[str] = set()
    relaxed: set[str] = set()

    def _clean(s: str) -> str:
        s = s.replace("co-transporter", "transporter").replace("co transporter", "transporter")
        s = s.replace("5-ht", "5ht").replace("5 ht", "5ht")
        s = s.replace("antiinflammatory", "anti inflammatory")
        s = s.replace("antiarrhythmics", "anti arrhythmia agents")
        s = s.replace("antimycotics", "antifungals")
        s = s.replace("phosphatidylinositol", "phosphoinositide")
        s = re.sub(r"\bnon[-\s]?steroids?\b", "nonsteroidal", s)
        s = re.sub(r"\bnon[-\s]?steroidal\b", "nonsteroidal", s)
        s = re.sub(r"[-/,]+", " ", s)
        s = _roman_to_arabic(s)
        s = re.sub(r"\bblocking agents\b", "blockers", s)
        s = re.sub(r"\s+", " ", s).strip()
        return s

    no_parens = _clean(re.sub(r"\([^)]*\)", " ", raw))
    with_parens = _clean(raw.replace("(", " ").replace(")", " "))
    for v in (no_parens, with_parens):
        if len(v) >= 4:
            strict.add(v)
            # Also handle "anti inflammatory agents nonsteroidal" <-> "nonsteroidal anti inflammatory agents"
            if v.endswith(" nonsteroidal"):
                strict.add(f"nonsteroidal {v[:-13].strip()}")

    # Extract parenthetical acronym + trailing role noun, e.g.:
    # "Tumor necrosis factor alpha (TNF-a) inhibitors" -> "tnf inhibitors"
    # "Mammalian target of rapamycin (mTOR) kinase inhibitors" -> "mtor kinase inhibitors" + "mtor inhibitors"
    # "Calcitonin gene-related peptide (CGRP) antagonists" -> "cgrp antagonists"
    m = re.search(r"\(([^)]{2,14})\)\s*(.*)$", raw)
    if m:
        acro_raw = _clean(m.group(1))
        tail = _clean(m.group(2))
        acro_variants = {acro_raw}
        if re.search(r"\s+[ab]$", acro_raw):
            acro_variants.add(re.sub(r"\s+[ab]$", "", acro_raw).strip())
        if " " in acro_raw:
            acro_variants.add(acro_raw.replace(" ", ""))
        for av in acro_variants:
            if len(av) >= 3:
                if tail:
                    strict.add(f"{av} {tail}".strip())
                    # Drop intermediate "kinase " / "receptor " in relaxed acronym variant
                    short_tail = re.sub(r"^(?:kinase|receptor)\s+", "", tail).strip()
                    if short_tail and short_tail != tail:
                        relaxed.add(f"{av} {short_tail}".strip())
                elif av.endswith("s") and len(av) >= 4:
                    strict.add(av)

    # Relaxed forms (used ONLY when real pharmacological overlap exists):
    for v in list(strict):
        r = re.sub(r"^(?:direct|selective|non selective)\s+", "", v).strip()
        if r and r != v and len(r) >= 6:
            relaxed.add(r)
        # Strip WHO route/scope suffixes like "with mainly vascular effects", "for topical use", "for systemic use"
        r2 = re.sub(r"\s+(?:with|for)\s+.*$", "", r).strip()
        if r2 and r2 != r and len(r2) >= 8:
            relaxed.add(r2)
        # Strip optional subtype/target words ("type 1", "receptor", "kinase") for cross-terminology matching
        # e.g. "angiotensin 2 type 1 receptor blockers" -> "angiotensin 2 receptor blockers"
        # e.g. "calcitonin gene related peptide receptor antagonists" -> "calcitonin gene related peptide antagonists"
        r3 = re.sub(r"\btype\s+\d+\s+", "", r).strip()
        if r3 and r3 != r and len(r3) >= 10:
            relaxed.add(r3)
        r4 = re.sub(r"\breceptor\s+", "", r).strip()
        if r4 and r4 != r and len(r4) >= 10:
            relaxed.add(r4)
        # "anti inflammatory preparations nonsteroidal" / "anti inflammatory and antirheumatic products nonsteroidal"
        if "nonsteroidal" in r and "anti inflammatory" in r:
            relaxed.add("nonsteroidal anti inflammatory agents")
        # Generic WHO ATC <-> NLM MeSH pluralization: "antifungal agents" <-> "antifungals"
        if r.startswith("anti") and r.endswith(" agents") and " " not in r[:-7]:
            relaxed.add(f"{r[:-7]}s")

    return strict, relaxed


def _extract_who_inn_stem(inn: str) -> str:
    """Returns the longest matching official WHO INN mechanistic stem suffix, or empty string."""
    low = inn.strip().lower()
    if " " in low or len(low) < 7:
        return ""
    for stem in WHO_INN_MECHANISTIC_STEMS:
        if low.endswith(stem) and len(low) >= len(stem) + 2:
            return stem
    return ""


def _is_therapeutic_pa_class(ui: str, desc_trees: dict[str, list[str]], label: str = "") -> bool:
    """
    Restricts Pharmacological Action classes strictly to therapeutic MeSH Tree D27.505.* branches:
    - Excludes industrial/galenic/excipient/material branches (D27.720.*) and toxic-only branches (D27.888.*).
    - Excludes pharmacokinetic CYP450 enzyme modulator classes (`Cytochrome P-450*`) while preserving
      antifungal azoles (`D058888` 14-alpha Demethylase Inhibitors).
    - Excludes diagnostic uses (`D27.505.259*`) and non-therapeutic galenic/physicochemical classes.
    """
    if ui in NON_THERAPEUTIC_CLASS_UIS:
        return False
    if label and label.startswith("Cytochrome P-450"):
        return False
    trees = desc_trees.get(ui, [])
    if not any(t.startswith("D27.505.") for t in trees):
        return False
    if any(t.startswith(prefix) for t in trees for prefix in NON_THERAPEUTIC_TREE_PREFIXES):
        return False
    return True


# ==============================================================================
# STEP 3b: NLM RxNorm Pivot (WHO INN <-> USAN, tty=IN) & Curated Overrides Guard
# ==============================================================================
_rxnorm_thread_local = threading.local()


def _get_rxnorm_conn() -> http.client.HTTPSConnection:
    conn = getattr(_rxnorm_thread_local, "conn", None)
    if conn is None:
        conn = http.client.HTTPSConnection(RXNORM_HOST, timeout=20)
        _rxnorm_thread_local.conn = conn
    return conn


def _reset_rxnorm_conn() -> None:
    conn = getattr(_rxnorm_thread_local, "conn", None)
    if conn is not None:
        try:
            conn.close()
        except Exception:
            pass
    _rxnorm_thread_local.conn = None


def _rxnorm_get_json(path: str, retries: int = 3) -> dict[str, Any] | None:
    headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
    for attempt in range(retries):
        try:
            conn = _get_rxnorm_conn()
            conn.request("GET", path, headers=headers)
            resp = conn.getresponse()
            raw = resp.read()
            if resp.status == 200:
                return json.loads(raw.decode("utf-8"))
            if resp.status in (429, 500, 502, 503, 504):
                time.sleep(0.5 * (2**attempt))
                continue
            return None
        except Exception:
            _reset_rxnorm_conn()
            if attempt < retries - 1:
                time.sleep(0.5 * (2**attempt))
    return None


def query_rxnorm_term_exact(term: str) -> dict[str, Any]:
    """Exact RxNorm lookup (/rxcui.json?name=...) + /properties.json (strictly never fuzzy search=1)."""
    q = urllib.parse.quote(term, safe="")
    data = _rxnorm_get_json(f"/REST/rxcui.json?name={q}")
    rxids = (data or {}).get("idGroup", {}).get("rxnormId") or []
    if not rxids:
        return {"found": False, "rxcui": None, "name": None, "tty": None}
    rxcui = str(rxids[0]).strip()
    props_data = _rxnorm_get_json(f"/REST/rxcui/{rxcui}/properties.json")
    props = (props_data or {}).get("properties") or {}
    tty = str(props.get("tty") or "").strip().upper()
    name = str(props.get("name") or "").strip().lower()
    return {
        "found": True,
        "rxcui": rxcui,
        "name": name or None,
        "tty": tty or None,
    }


def load_or_populate_rxnorm_cache(
    terms: list[str],
    cache_path: Path | None,
    offline: bool = False,
    force_refresh_rxnorm: bool = False,
) -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
    """
    Incremental cache loader for NLM RxNorm (`rxnorm_inn_usan.json`).
    - In `--offline` mode, reads only the local cache without any network call.
    - Note: regular monthly `--refresh` preserves the immutable RxNorm cache and queries only new INNs.
    """
    cache: dict[str, dict[str, Any]] = {}
    if cache_path and cache_path.exists() and not force_refresh_rxnorm:
        raw = json.loads(cache_path.read_text(encoding="utf-8"))
        cache = raw.get("terms", {}) if isinstance(raw, dict) and "terms" in raw else raw

    unique_terms = sorted({t.strip().lower() for t in terms if t and t.strip()})
    missing = [t for t in unique_terms if t not in cache]
    t0 = time.perf_counter()
    queried = 0

    if missing and not offline:
        probe = query_rxnorm_term_exact("paracetamol")
        if not probe.get("found"):
            raise RuntimeError(
                "NLM RxNorm REST API unreachable (probe 'paracetamol' failed). "
                "Re-run with --offline to use cached rxnorm_inn_usan.json."
            )
        with ThreadPoolExecutor(max_workers=RXNORM_MAX_WORKERS) as ex:
            future_to_term = {ex.submit(query_rxnorm_term_exact, t): t for t in missing}
            for fut in as_completed(future_to_term):
                term = future_to_term[fut]
                try:
                    cache[term] = fut.result()
                except Exception as exc:
                    cache[term] = {"found": False, "rxcui": None, "name": None, "tty": None, "error": str(exc)}
                queried += 1
                if queried % 500 == 0 or queried == len(missing):
                    print(
                        f"      RxNorm progress: {queried}/{len(missing)} queried ({time.perf_counter() - t0:.1f}s)",
                        flush=True,
                    )

        if cache_path:
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "schemaVersion": 1,
                "source": "NLM RxNorm REST API (exact /rxcui.json + /properties.json)",
                "updatedAt": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
                "termCount": len(cache),
                "terms": dict(sorted(cache.items())),
            }
            cache_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    stats = {
        "requestedTerms": len(unique_terms),
        "cacheHits": len(unique_terms) - len(missing),
        "apiQueried": queried,
        "offlineSkipped": len(missing) if offline else 0,
        "elapsedSeconds": round(time.perf_counter() - t0, 3),
    }
    return cache, stats


def validate_rxnorm_alias(
    inn: str,
    rx_entry: dict[str, Any] | None,
    all_distinct_fr_inns: set[str],
) -> str | None:
    """
    Strict guardrail validating whether an RxNorm canonical `IN` name is a safe WHO INN <-> USAN alias.
    Rejects non-IN tty (PIN/MIN/BN), commas/punctuation, len < 6 or > 24, > 2 words, IUPAC numbered
    chains (e.g. `5-chloro-2-methyl-4-isothiazolin-3-one`), trivial plural (`protamines`), non-INN terms,
    and collisions with another distinct marketed FR INN.
    """
    if not rx_entry or not rx_entry.get("found"):
        return None
    if str(rx_entry.get("tty") or "").strip().upper() != "IN":
        return None
    canon = str(rx_entry.get("name") or "").strip().lower()
    if not canon or canon == inn:
        return None
    if canon == f"{inn}s" or inn == f"{canon}s":
        return None
    if len(canon) < 6 or len(canon) > 24:
        return None
    if NON_ASCII_RE.search(canon) or not ASCII_INN_RE.match(canon):
        return None
    if any(ch in canon for ch in ",/();"):
        return None
    if RXNORM_ALIAS_FORBIDDEN_RE.search(canon):
        return None
    if not is_valid_inn_term(canon):
        return None
    canon_tokens = canon.split()
    if len(canon_tokens) > 2:
        return None
    if canon in all_distinct_fr_inns and canon != inn:
        return None
    return canon


def deduplicate_fr_inns_by_rxcui(
    bdpm_inns: dict[str, dict[str, Any]],
    rxnorm_cache: dict[str, dict[str, Any]] | None,
) -> tuple[dict[str, set[str]], list[tuple[str, str, str]]]:
    """
    Merges FR/FR WHO INN <-> USAN spelling duplicates sharing the exact same RxNorm `RxCUI` (`tty=IN`)
    when they do not carry disjoint non-empty WHO ATC5 sets (e.g. `colecalciferol` [A11CC05] +
    `cholecalciferol` [] -> `colecalciferol` with alias `cholecalciferol`).
    Returns (merged_aliases_by_keeper, list of (dropped_inn, keeper_inn, rxcui)).
    """
    if not rxnorm_cache:
        return {}, []

    rxcui_groups: dict[str, list[str]] = defaultdict(list)
    for inn in sorted(bdpm_inns.keys()):
        rec = rxnorm_cache.get(inn)
        if rec and rec.get("found") and rec.get("tty") == "IN" and rec.get("rxcui"):
            rxcui_groups[str(rec["rxcui"])].append(inn)

    merged_aliases: dict[str, set[str]] = defaultdict(set)
    merges: list[tuple[str, str, str]] = []

    for rxcui, group_inns in sorted(rxcui_groups.items()):
        if len(group_inns) < 2:
            continue
        ranked = sorted(
            group_inns,
            key=lambda x: (
                0 if bdpm_inns[x]["atc5"] else 1,
                -len(bdpm_inns[x]["cisMonotherapy"]),
                len(x),
                x,
            ),
        )
        keepers: list[str] = [ranked[0]]
        for cand in ranked[1:]:
            cand_atc5 = bdpm_inns[cand]["atc5"]
            target_keeper: str | None = None
            for keeper in keepers:
                keeper_atc5 = bdpm_inns[keeper]["atc5"]
                if not cand_atc5 or not keeper_atc5 or bool(cand_atc5 & keeper_atc5):
                    target_keeper = keeper
                    break
            if target_keeper is None:
                keepers.append(cand)
                continue
            bdpm_inns[target_keeper]["atc5"].update(bdpm_inns[cand]["atc5"])
            bdpm_inns[target_keeper]["frNames"].update(bdpm_inns[cand]["frNames"])
            bdpm_inns[target_keeper]["cisMonotherapy"].update(bdpm_inns[cand]["cisMonotherapy"])
            bdpm_inns[target_keeper]["cisCombination"].update(bdpm_inns[cand]["cisCombination"])
            bdpm_inns[target_keeper]["routes"].update(bdpm_inns[cand]["routes"])
            bdpm_inns.pop(cand, None)
            if 6 <= len(cand) <= 24 and is_valid_inn_term(cand):
                merged_aliases[target_keeper].add(cand)
            merges.append((cand, target_keeper, rxcui))

    return dict(merged_aliases), merges


def load_curated_overrides(overrides_path: Path | None) -> dict[str, Any]:
    if not overrides_path or not overrides_path.exists():
        return {"excludedSuperclasses": {}, "classOverrides": {}, "atc4Overrides": {}}
    return json.loads(overrides_path.read_text(encoding="utf-8"))


def validate_curated_overrides(
    overrides: dict[str, Any],
    bdpm_inns: dict[str, dict[str, Any]] | None = None,
    atc_labels: dict[str, dict[str, str]] | None = None,
) -> list[str]:
    """
    CI governance guard on `curated_overrides.json`:
    - Hard cap <= 30 total entries across excludedSuperclasses + classOverrides + atc4Overrides.
    - Every entry MUST carry non-empty `reason` and ISO `reviewedAt` (YYYY-MM-DD).
    - Zero arbitrary INN invention: strict allowed keys, `includeInnsIfMarketed` verified against BDPM,
      and `includeAtc4` verified against official WHO ATC labels when available.
    """
    errors: list[str] = []
    if not isinstance(overrides, dict):
        return ["[OVERRIDES] curated_overrides.json must be a JSON object"]

    allowed_top_keys = {
        "schemaVersion",
        "maxEntries",
        "description",
        "excludedSuperclasses",
        "classOverrides",
        "atc4Overrides",
    }
    unknown_top = set(overrides.keys()) - allowed_top_keys
    if unknown_top:
        errors.append(f"[OVERRIDES] Unknown top-level keys: {sorted(unknown_top)}")

    excl_super = overrides.get("excludedSuperclasses") or {}
    cls_ov = overrides.get("classOverrides") or {}
    atc4_ov = overrides.get("atc4Overrides") or {}
    total_entries = len(excl_super) + len(cls_ov) + len(atc4_ov)
    if total_entries > MAX_CURATED_OVERRIDES:
        errors.append(
            f"[OVERRIDES] Entry cap exceeded: {total_entries} > {MAX_CURATED_OVERRIDES} max allowed"
        )

    def _is_valid_iso_date(raw_date: str) -> bool:
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", raw_date):
            return False
        try:
            dt.date.fromisoformat(raw_date)
            return True
        except ValueError:
            return False

    def _check_meta(section: str, key: str, item: Any, allowed_keys: set[str]) -> bool:
        if not isinstance(item, dict):
            errors.append(f"[OVERRIDES] {section}.{key} must be an object")
            return False
        unknown = set(item.keys()) - allowed_keys
        if unknown:
            errors.append(f"[OVERRIDES] {section}.{key} contains forbidden keys: {sorted(unknown)}")
        reason = str(item.get("reason") or "").strip()
        reviewed = str(item.get("reviewedAt") or "").strip()
        if len(reason) < 10:
            errors.append(f"[OVERRIDES] {section}.{key} missing meaningful `reason`")
        if not _is_valid_iso_date(reviewed):
            errors.append(f"[OVERRIDES] {section}.{key} missing valid ISO `reviewedAt` (YYYY-MM-DD)")
        return True

    for ui, info in excl_super.items():
        if not re.match(r"^D\d{6,}$", str(ui)):
            errors.append(f"[OVERRIDES] Invalid excludedSuperclasses MeSH UI: {ui!r}")
        if _check_meta("excludedSuperclasses", str(ui), info, {"meshLabel", "reason", "reviewedAt"}):
            if not str(info.get("meshLabel") or "").strip():
                errors.append(f"[OVERRIDES] excludedSuperclasses.{ui} missing `meshLabel`")

    for ui, info in cls_ov.items():
        if not re.match(r"^D\d{6,}$", str(ui)):
            errors.append(f"[OVERRIDES] Invalid classOverrides MeSH UI: {ui!r}")
        allowed = {"label", "excludeInns", "includeAtc4", "includeInnsIfMarketed", "reason", "reviewedAt"}
        if _check_meta("classOverrides", str(ui), info, allowed):
            if bdpm_inns is not None:
                for inn in info.get("includeInnsIfMarketed", []):
                    if str(inn).strip().lower() not in bdpm_inns:
                        errors.append(
                            f"[OVERRIDES] classOverrides.{ui} references non-BDPM molecule in includeInnsIfMarketed: {inn!r}"
                        )
            if atc_labels is not None:
                for code in info.get("includeAtc4", []):
                    if str(code).strip().upper() not in atc_labels:
                        errors.append(
                            f"[OVERRIDES] classOverrides.{ui} references unknown WHO ATC4 in includeAtc4: {code!r}"
                        )

    for code, info in atc4_ov.items():
        if not re.match(r"^[A-Z]\d{2}[A-Z]{2}$", str(code)):
            errors.append(f"[OVERRIDES] Invalid atc4Overrides ATC4 code: {code!r}")
        allowed = {"excludeInns", "linkedMeshUi", "reason", "reviewedAt"}
        if _check_meta("atc4Overrides", str(code), info, allowed):
            lm = info.get("linkedMeshUi")
            if lm is not None and not re.match(r"^D\d{6,}$", str(lm)):
                errors.append(f"[OVERRIDES] atc4Overrides.{code} invalid linkedMeshUi: {lm!r}")

    return errors


def _classify_class_polarity_flags(label: str) -> dict[str, bool]:
    """Shared pharmacological polarity & clinical role classifier (Stage B2 + internationalInns)."""
    label_low = (label or "").lower()
    return {
        "isAgonist": (
            ("agonist" in label_low or "mimetic" in label_low)
            and "antagonist" not in label_low
            and "lytic" not in label_low
        ),
        "isAntagonist": (
            any(w in label_low for w in ("antagonist", "blocker", "inhibitor"))
            and "agonist" not in label_low
        ),
        "isBronchodilator": "bronchodilator" in label_low,
        "isFibrinolytic": (
            ("fibrinolytic" in label_low or "thrombolytic" in label_low)
            and "antifibrinolytic" not in label_low
        ),
        "isSteroidAllowed": any(
            w in label_low
            for w in ("glucocorticoid", "corticosteroid", "steroid", "hormone", "anti-inflammatory", "immunosuppress", "anti-asthmatic")
        ),
    }


def _violates_class_polarity_or_role(
    codes: set[str],
    flags: dict[str, bool],
    atc_labels: dict[str, dict[str, str]],
) -> str | None:
    """Returns 'coherence' or 'polarity' if a molecule's WHO ATC5 codes contradict the class role, else None."""
    if not codes:
        return None
    if flags["isFibrinolytic"] and not any(c.startswith("B01AD") for c in codes):
        return "coherence"
    atc_desc_text = " | ".join(
        fold_norm(atc_labels.get(c[:5], {}).get("en", "")) + " " + fold_norm(atc_labels.get(c[:4], {}).get("en", ""))
        for c in codes
    )
    if flags["isAgonist"] and any(w in atc_desc_text for w in ("blocking agents", "blocker", "antagonist")) and "agonist" not in atc_desc_text:
        return "polarity"
    if flags["isAntagonist"] and "agonist" in atc_desc_text and not any(w in atc_desc_text for w in ("antagonist", "blocker", "inhibitor")):
        return "polarity"
    if flags["isBronchodilator"] and not flags["isSteroidAllowed"]:
        atc4_lbls = [fold_norm(atc_labels.get(c[:5], {}).get("en", "")) for c in codes]
        if atc4_lbls and all("glucocorticoid" in lbl or "corticosteroid" in lbl for lbl in atc4_lbls):
            return "coherence"
    return None


def _compute_atc_dominance(
    coded_inns: list[str],
    bdpm_inns: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """Shared ATC1 / ATC3 / ATC4 dominance statistics & route-equivalent chapter mapping."""
    ch1_counts: dict[str, int] = defaultdict(int)
    atc3_counts: dict[str, int] = defaultdict(int)
    atc4_counts: dict[str, int] = defaultdict(int)
    for inn in coded_inns:
        for ch1 in {c[:1] for c in bdpm_inns[inn]["atc5"]}:
            ch1_counts[ch1] += 1
        for ch3 in {c[:4] for c in bdpm_inns[inn]["atc5"]}:
            atc3_counts[ch3] += 1
        for ch4 in {c[:5] for c in bdpm_inns[inn]["atc5"]}:
            atc4_counts[ch4] += 1

    n = len(coded_inns)
    if n == 0 or not ch1_counts:
        return {
            "topCh1": "", "topCh1N": 0, "domCh1Ratio": 0.0,
            "topAtc3": "", "topAtc3N": 0, "domAtc3Ratio": 0.0,
            "topAtc4": "", "topAtc4N": 0, "domAtc4Ratio": 0.0,
            "routeEquivChapters": set(), "majorAtc3s": set(), "majorAtc3Coverage": 0.0,
        }

    top_ch1, top_ch1_n = max(ch1_counts.items(), key=lambda x: x[1])
    top_atc3, top_atc3_n = max(atc3_counts.items(), key=lambda x: x[1])
    top_atc4, top_atc4_n = max(atc4_counts.items(), key=lambda x: x[1])
    route_equiv: set[str] = {top_ch1}
    if top_ch1 in ("J", "D"):
        route_equiv.update({"J", "D", "A", "G", "S", "R"})
    elif top_ch1 in ("M", "H", "R"):
        route_equiv.update({"M", "H", "R", "D", "S", "A", "G"})
    elif top_ch1 == "C":
        route_equiv.update({"C", "S"})

    major_atc3s = {ch3 for ch3, cnt in atc3_counts.items() if cnt >= 2}
    major_atc3_cov = (
        sum(1 for inn in coded_inns if any(c[:4] in major_atc3s for c in bdpm_inns[inn]["atc5"])) / n
    )
    return {
        "topCh1": top_ch1, "topCh1N": top_ch1_n, "domCh1Ratio": top_ch1_n / n,
        "topAtc3": top_atc3, "topAtc3N": top_atc3_n, "domAtc3Ratio": top_atc3_n / n,
        "topAtc4": top_atc4, "topAtc4N": top_atc4_n, "domAtc4Ratio": top_atc4_n / n,
        "routeEquivChapters": route_equiv,
        "majorAtc3s": major_atc3s,
        "majorAtc3Coverage": major_atc3_cov,
    }


def _is_vitamin_atc_member(codes: set[str], atc_labels: dict[str, dict[str, str]]) -> bool:
    """Preserves B03BA (vitamin B12), B03BB (folic acid) & B02BA (vitamin K) inside Vitamins classes."""
    for c in codes:
        lbl3 = (atc_labels.get(c[:4], {}).get("en") or "").lower()
        lbl4 = (atc_labels.get(c[:5], {}).get("en") or "").lower()
        if "vitamin" in lbl3 or "vitamin" in lbl4 or "folic acid" in lbl3 or "folic acid" in lbl4:
            return True
    return False


def _is_leading_cation_salt_duplicate(cand: str, covered_terms: set[str]) -> bool:
    """
    Detects 2-word international cation salt forms (e.g. 'calcium folinate', 'potassium clorazepate',
    'choline fenofibrate', 'aluminium clofibrate', 'choline theophyllinate') whose active organic
    moiety is already represented in `covered_terms`.
    """
    tokens = cand.split()
    if len(tokens) != 2 or tokens[0] not in LEADING_SALT_CATION_WORDS:
        return False
    base = tokens[1]
    if base in INORGANIC_ANION_WORDS:
        return False
    candidate_bases = {base}
    if base.endswith("ate") and len(base) > 6:
        candidate_bases.add(f"{base[:-3]}ic acid")
        candidate_bases.add(f"{base[:-3]}e")
        candidate_bases.add(base[:-3])
    if candidate_bases & covered_terms:
        return True
    for term in covered_terms:
        t_toks = term.split()
        if len(t_toks) == 2 and t_toks[0] in LEADING_SALT_CATION_WORDS and t_toks[1] == base:
            return True
    return False


def _dedupe_leading_cation_intl_set(candidates: set[str]) -> set[str]:
    """
    Removes international 2-word cation salt duplicates within a candidate set:
    1) Drops any salt form whose free moiety/acid is present in `candidates` (e.g. `aluminium clofibrate` vs `clofibrate`).
    2) Keeps at most one canonical cation salt when multiple cations wrap the same moiety (e.g. `calcium levofolinate` vs `sodium levofolinate`).
    """
    non_cation_terms = {
        c for c in candidates
        if len(c.split()) != 2 or c.split()[0] not in LEADING_SALT_CATION_WORDS
    }
    after_free_dedup = {
        c for c in candidates
        if not _is_leading_cation_salt_duplicate(c, non_cation_terms)
    }
    kept: set[str] = set()
    for c in sorted(after_free_dedup):
        if not _is_leading_cation_salt_duplicate(c, kept):
            kept.add(c)
    return kept


def build_index(
    bdpm_inns: dict[str, dict[str, Any]],
    atc_data: dict[str, Any],
    nlm_data: dict[str, Any],
    sources_meta: dict[str, Any],
    rxnorm_cache: dict[str, dict[str, Any]] | None = None,
    curated_overrides: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    term_to_record_uis = nlm_data["termToRecordUis"]
    pa_class_names = nlm_data["paClassNames"]
    pa_class_members = nlm_data["paClassMembers"]
    pa_children = nlm_data["paChildren"]
    desc_names = nlm_data["descNames"]
    desc_trees = nlm_data["descTrees"]
    desc_entry_terms = nlm_data["descEntryTerms"]
    record_notes = nlm_data["recordNotes"]
    interleukin_ui_by_num = nlm_data["interleukinUiByNum"]
    scr_to_headings = nlm_data["scrToHeadings"]
    desc_ancestors_d = nlm_data["descAncestorsD"]
    atc_labels = atc_data["atcLabels"]

    overrides = curated_overrides or {"excludedSuperclasses": {}, "classOverrides": {}, "atc4Overrides": {}}
    rxnorm_map = rxnorm_cache or {}

    # FR <-> FR deduplication via shared RxNorm RxCUI (tty=IN), e.g. colecalciferol + cholecalciferol -> colecalciferol
    rxcui_fr_merged_aliases, rxcui_fr_merges = deduplicate_fr_inns_by_rxcui(bdpm_inns, rxnorm_map)
    rxcui_dropped_fr_inns: set[str] = {dropped for dropped, _keeper, _cui in rxcui_fr_merges}

    # Map each BDPM English INN -> NLM MeSH RecordUIs (Dxxxxxx / Cxxxxxx)
    inn_to_mesh_records: dict[str, set[str]] = {}
    unmatched_inns: list[str] = []

    for inn in sorted(bdpm_inns.keys()):
        ruis = set(term_to_record_uis.get(inn, set()))
        # Also look up any FR synonym merged via RxCUI (e.g. colecalciferol inherits cholecalciferol MeSH records)
        for merged_al in rxcui_fr_merged_aliases.get(inn, set()):
            ruis.update(term_to_record_uis.get(merged_al, set()))
        # Chemical ionic-form equivalence: "<stem>ic acid" <-> "<stem>ate" (e.g. alendronic acid <-> alendronate)
        if not ruis and inn.endswith("ic acid") and len(inn) > 10:
            ate_form = f"{inn[:-7]}ate"
            ruis.update(term_to_record_uis.get(ate_form, set()))
        # Also check safe short alias (e.g. certolizumab pegol vs certolizumab)
        if not ruis:
            for alias in compute_safe_short_aliases(inn):
                ruis.update(term_to_record_uis.get(alias, set()))
        if ruis:
            inn_to_mesh_records[inn] = ruis
        else:
            unmatched_inns.append(inn)

    # Deduplicate BAN/USAN/INN synonyms that resolve to the EXACT same single NLM MeSH RecordUI
    # (e.g. "hyoscine" [BAN, no ATC5] and "scopolamine" [INN/USAN, ATC5] both -> D012601).
    # GUARD: NEVER merge two molecules carrying non-empty DISJOINT WHO ATC5 sets
    # (e.g. abatacept L04AA24 vs belatacept L04AA28 on D000069594, or pegfilgrastim L03AA13 vs lipegfilgrastim L03AA14 on C455861).
    # Only merge when they share at least one ATC5 code OR at least one lacks an ATC5 code.
    single_rui_to_inns: dict[str, list[str]] = defaultdict(list)
    for inn, ruis in inn_to_mesh_records.items():
        if len(ruis) == 1:
            single_rui_to_inns[next(iter(ruis))].append(inn)

    merged_ban_synonyms = 0
    merged_dup_inns: set[str] = set()
    for rui, group_inns in single_rui_to_inns.items():
        if len(group_inns) < 2:
            continue
        nlm_canon = (desc_names.get(rui) or "").strip().lower()
        ranked = sorted(
            group_inns,
            key=lambda x: (
                0 if bdpm_inns[x]["atc5"] else 1,
                0 if x == nlm_canon else 1,
                -len(bdpm_inns[x]["cisMonotherapy"]),
                len(x),
                x,
            ),
        )
        canonical_keepers: list[str] = [ranked[0]]
        for cand_inn in ranked[1:]:
            cand_atc5 = bdpm_inns[cand_inn]["atc5"]
            target_keeper: str | None = None
            for keeper in canonical_keepers:
                keeper_atc5 = bdpm_inns[keeper]["atc5"]
                if not cand_atc5 or not keeper_atc5 or bool(cand_atc5 & keeper_atc5):
                    target_keeper = keeper
                    break
            if target_keeper is None:
                # Distinct WHO ATC5 drug sharing an NLM RecordUI (e.g. belatacept L04AA28 vs abatacept L04AA24)
                canonical_keepers.append(cand_inn)
                continue
            # Merge BDPM metadata into canonical INN and drop synonym duplicate
            bdpm_inns[target_keeper]["atc5"].update(bdpm_inns[cand_inn]["atc5"])
            bdpm_inns[target_keeper]["frNames"].update(bdpm_inns[cand_inn]["frNames"])
            bdpm_inns[target_keeper]["cisMonotherapy"].update(bdpm_inns[cand_inn]["cisMonotherapy"])
            bdpm_inns[target_keeper]["cisCombination"].update(bdpm_inns[cand_inn]["cisCombination"])
            bdpm_inns[target_keeper]["routes"].update(bdpm_inns[cand_inn]["routes"])
            inn_to_mesh_records.pop(cand_inn, None)
            merged_dup_inns.add(cand_inn)
            merged_ban_synonyms += 1

    # Invert: NLM RecordUI -> set of PA Class UIs
    record_to_pa_classes: dict[str, set[str]] = defaultdict(set)
    for class_ui, member_ruis in pa_class_members.items():
        for rui in member_ruis:
            record_to_pa_classes[rui].add(class_ui)

    class_to_inns: dict[str, set[str]] = defaultdict(set)
    class_kind: dict[str, str] = {}

    # --------------------------------------------------------------------------
    # Stage A: Official NLM Pharmacological Action (strictly therapeutic Tree D27.505.*) + Tree-D structural mapping
    # Excludes industrial/galenic/toxic branches (D27.720.* / D27.888.*), CYP450 PK classes, and diagnostic uses (D27.505.259*).
    # --------------------------------------------------------------------------
    therapeutic_pa_uis = {
        ui for ui, lbl in pa_class_names.items()
        if _is_therapeutic_pa_class(ui, desc_trees, lbl)
    }

    for inn, ruis in inn_to_mesh_records.items():
        for rui in ruis:
            for pa_ui in record_to_pa_classes.get(rui, set()):
                if pa_ui not in therapeutic_pa_uis:
                    continue
                class_to_inns[pa_ui].add(inn)
                class_kind[pa_ui] = "pharmacological_action"

            if rui.startswith("D"):
                for anc_ui in desc_ancestors_d.get(rui, set()):
                    if anc_ui in pa_class_names:
                        continue
                    anc_trees = desc_trees.get(anc_ui, [])
                    if any(t.startswith("D") and not t.startswith("D27.") and t.count(".") >= 2 for t in anc_trees):
                        class_to_inns[anc_ui].add(inn)
                        class_kind.setdefault(anc_ui, "chemical_tree")
            elif rui.startswith("C"):
                for mapped_d in scr_to_headings.get(rui, set()):
                    if mapped_d in therapeutic_pa_uis:
                        class_to_inns[mapped_d].add(inn)
                        class_kind[mapped_d] = "pharmacological_action"
                    elif mapped_d not in pa_class_names:
                        d_trees = desc_trees.get(mapped_d, [])
                        if any(t.startswith("D") and not t.startswith("D27.") and t.count(".") >= 2 for t in d_trees):
                            class_to_inns[mapped_d].add(inn)
                            class_kind.setdefault(mapped_d, "chemical_tree")
                    for anc_ui in desc_ancestors_d.get(mapped_d, set()):
                        if anc_ui in pa_class_names:
                            continue
                        anc_trees = desc_trees.get(anc_ui, [])
                        if any(t.startswith("D") and not t.startswith("D27.") and t.count(".") >= 2 for t in anc_trees):
                            class_to_inns[anc_ui].add(inn)
                            class_kind.setdefault(anc_ui, "chemical_tree")

    # Stage A2: NLM D27.505 PA parent-child hierarchy roll-up
    # (e.g. "Angiotensin II Type 1 Receptor Blockers" -> "Angiotensin Receptor Antagonists")
    for parent_ui, children in pa_children.items():
        if parent_ui not in therapeutic_pa_uis:
            continue
        for child_ui in children:
            if child_ui in class_to_inns:
                class_to_inns[parent_ui].update(class_to_inns[child_ui])
                class_kind[parent_ui] = "pharmacological_action"

    # --------------------------------------------------------------------------
    # Stage B: Algorithmic WHO ATC2/ATC3/ATC4 <-> NLM MeSH Alignment & Denoising
    # Fixes documented NLM pa.xml omissions (e.g. etanercept, fluvastatin,
    # baricitinib, filgotinib, nebivolol, CGRP antagonists, mTOR/PI3K inhibitors)
    # and prunes biochemical off-target noise across therapeutic classes.
    # --------------------------------------------------------------------------
    atc_group_inns: dict[str, set[str]] = defaultdict(set)
    atc_group_excluded_combo: set[str] = set()
    for code, lbls in atc_labels.items():
        if len(code) not in (3, 4, 5):
            continue
        en_low = fold_norm(lbls.get("en", ""))
        if (
            not en_low
            or "combination" in en_low
            or en_low.startswith("other ")
            or "various" in en_low
            or "all other" in en_low
        ):
            atc_group_excluded_combo.add(code)
            continue
        # Exclude multi-drug combination groups like "ACE inhibitors and diuretics" while keeping
        # single-class compound headings like "Antiinflammatory and antirheumatic products, non-steroids"
        if " and " in en_low and not any(
            k in en_low for k in ("antirheumatic", "class i and iii", "analogues", "derivatives")
        ):
            atc_group_excluded_combo.add(code)

    for inn, meta in bdpm_inns.items():
        if inn in merged_dup_inns:
            continue
        for atc5 in meta["atc5"]:
            atc4 = atc5[:5]
            atc3 = atc5[:4]
            atc2 = atc5[:3]
            if atc4 not in atc_group_excluded_combo:
                atc_group_inns[atc4].add(inn)
            if atc3 not in atc_group_excluded_combo and atc4 not in atc_group_excluded_combo:
                atc_group_inns[atc3].add(inn)
            if atc2 not in atc_group_excluded_combo and atc3 not in atc_group_excluded_combo and atc4 not in atc_group_excluded_combo:
                atc_group_inns[atc2].add(inn)

    # Precompute normalized MeSH label/entry-term lookup for all candidate MeSH classes
    mesh_canonical_terms: dict[str, set[str]] = {}
    mesh_strict_terms: dict[str, set[str]] = {}
    mesh_relaxed_terms: dict[str, set[str]] = {}
    candidate_class_uis = set(class_to_inns.keys()) | therapeutic_pa_uis
    for ui in candidate_class_uis:
        c_all: set[str] = set()
        s_all: set[str] = set()
        r_all: set[str] = set()
        canonical_raw: set[str] = set()
        if ui in therapeutic_pa_uis:
            canonical_raw.add(pa_class_names[ui])
        if ui in desc_names:
            canonical_raw.add(desc_names[ui])
        for rt in canonical_raw:
            if "," in rt and not rt.lower().endswith(", plain"):
                parts = [p.strip() for p in rt.split(",", 1)]
                if len(parts) == 2 and parts[0] and parts[1] and "," not in parts[1]:
                    sv, _ = normalize_class_label_variants(f"{parts[1]} {parts[0]}")
                    c_all.update(sv)
            else:
                sv, _ = normalize_class_label_variants(rt)
                c_all.update(sv)

        raw_terms = set(desc_entry_terms.get(ui, set())) | canonical_raw
        for rt in raw_terms:
            if "," in rt and not rt.lower().endswith(", plain"):
                # Un-invert canonical NLM DescriptorNames like "Anti-Inflammatory Agents, Non-Steroidal"
                parts = [p.strip() for p in rt.split(",", 1)]
                if len(parts) == 2 and parts[0] and parts[1] and "," not in parts[1]:
                    uninverted = f"{parts[1]} {parts[0]}"
                    sv, rv = normalize_class_label_variants(uninverted)
                    s_all.update(sv)
                    r_all.update(rv)
                continue
            sv, rv = normalize_class_label_variants(rt)
            s_all.update(sv)
            r_all.update(rv)
        mesh_canonical_terms[ui] = c_all
        mesh_strict_terms[ui] = s_all
        mesh_relaxed_terms[ui] = r_all | s_all

    # Match each single-agent ATC2/ATC3/ATC4 group to MeSH classes
    strict_aligned_atcs: dict[str, set[str]] = defaultdict(set)
    overlap_aligned_atcs: dict[str, set[str]] = defaultdict(set)
    atc_alignment_count = 0

    for atc_code, a_inns in atc_group_inns.items():
        if len(a_inns) < 2:
            continue
        en_label = atc_labels.get(atc_code, {}).get("en", "")
        a_strict, a_relaxed = normalize_class_label_variants(en_label)
        if not a_strict:
            continue

        a_atc4s = {
            c[:5]
            for inn in a_inns
            for c in bdpm_inns[inn]["atc5"]
            if c.startswith(atc_code)
        }

        # 1. Exact/relaxed label match against MeSH DescriptorName or Entry Terms
        for ui in candidate_class_uis:
            m_inns = class_to_inns.get(ui, set())
            # Never bind a narrow ATC group to an already huge MeSH super-class (> MAX_INN_PER_CLASS)
            if len(m_inns) > MAX_INN_PER_CLASS:
                continue
            # Umbrella inflation guard (ATC2/ATC3 spanning >=3 distinct ATC4 subclasses):
            # Never let a broad ATC2/ATC3 umbrella (e.g. B01/B01A "Antithrombotic Agents") hijack
            # a narrow specific PA class (e.g. D005343 "Fibrinolytic Agents", B01AD) via an Entry Term alone
            # when the PA class represents < 25% of the umbrella's substances.
            shared = len(a_inns & m_inns)
            matches_canonical_name = bool(a_strict & mesh_canonical_terms.get(ui, set()))
            is_umbrella_entry_term_hijack = (
                len(atc_code) in (3, 4)
                and not matches_canonical_name
                and len(a_atc4s) >= 3
                and len(m_inns) > 0
                and (shared / len(a_inns)) < 0.50
            )
            if is_umbrella_entry_term_hijack:
                continue

            # Exact strict label match
            if a_strict & mesh_strict_terms.get(ui, set()):
                if (shared >= 1 and (len(m_inns) <= 6 or shared / len(m_inns) >= 0.20)) or (ui in therapeutic_pa_uis and len(m_inns) <= 2):
                    strict_aligned_atcs[ui].add(atc_code)
                    continue
            # Relaxed label match (e.g. stripping "direct "/"selective "/"receptor "/"type 1"/"excl. ...")
            # Allow shared >= 1 for sparse recent ATC4 classes (len(m_inns) <= 2, e.g. CGRP N02CD, PI3K L01EM, mTOR L01EG)
            if (a_strict | a_relaxed) & mesh_relaxed_terms.get(ui, set()):
                min_shared = 1 if (len(a_inns) == 2 or (len(atc_code) == 5 and len(m_inns) <= 2)) else 2
                if shared >= min_shared and (len(m_inns) <= 6 or shared / len(m_inns) >= 0.10):
                    strict_aligned_atcs[ui].add(atc_code)

        # 2. High bidirectional set overlap for ATC4 naming variants (e.g. A10BJ GLP-1 analogues <-> D000097789)
        if len(atc_code) == 5:
            for ui in therapeutic_pa_uis:
                if atc_code in strict_aligned_atcs.get(ui, set()):
                    continue
                m_inns = class_to_inns.get(ui, set())
                if not m_inns or len(m_inns) > MAX_INN_PER_CLASS:
                    continue
                inter = a_inns & m_inns
                if len(inter) >= 2 and (len(inter) / len(a_inns) >= 0.75) and (len(inter) / len(m_inns) >= 0.50):
                    overlap_aligned_atcs[ui].add(atc_code)

    # Apply ATC enrichment & targeted denoising
    atc_aligned_class_uis: set[str] = set(strict_aligned_atcs.keys()) | set(overlap_aligned_atcs.keys())
    denoised_removals: dict[str, list[str]] = {}

    for ui in sorted(atc_aligned_class_uis):
        s_codes = strict_aligned_atcs.get(ui, set())
        o_codes = overlap_aligned_atcs.get(ui, set())
        all_codes = s_codes | o_codes
        union_atc_inns: set[str] = set()
        for c in all_codes:
            union_atc_inns.update(atc_group_inns[c])

        if not union_atc_inns:
            continue
        atc_alignment_count += 1
        existing_inns = set(class_to_inns.get(ui, set()))
        coverage_ratio = (len(existing_inns & union_atc_inns) / len(existing_inns)) if existing_inns else 1.0

        # Only apply strict denoising when aligned ATC covers >= 45% of existing MeSH PA members
        # (or the existing class is sparse <= 6), OR unconditionally for structural `chemical_tree`
        # classes (which are admitted ONLY via clinical WHO ATC alignment — e.g. D018942 Macrolides -> J01FA
        # without ivermectin/tacrolimus/everolimus, D006846 Hydrocarbons, Halogenated -> N01AB without rosuvastatin).
        is_chemical_tree_class = class_kind.get(ui) == "chemical_tree"
        can_strict_denoise = bool(s_codes) and (is_chemical_tree_class or len(existing_inns) <= 6 or coverage_ratio >= 0.45)

        if can_strict_denoise:
            # Strict canonical ATC match: enrich missing members AND prune biochemical off-target noise
            kept: set[str] = set(union_atc_inns)
            removed: list[str] = []
            aligned_prefixes = set(all_codes)
            union_inn_names = set(union_atc_inns)
            for inn in existing_inns - union_atc_inns:
                inn_atc5 = bdpm_inns[inn]["atc5"]
                if not inn_atc5:
                    # Only keep uncoded drugs in small classes; drop uncoded noise (e.g. boldine) from large ATC-covered classes,
                    # and on low-coverage structural chemical_tree classes (e.g. D006846 N01AB) require a shared WHO INN stem.
                    if is_chemical_tree_class and coverage_ratio < 0.45:
                        inn_stem = _extract_who_inn_stem(inn)
                        union_stems = {_extract_who_inn_stem(u) for u in union_atc_inns} - {""}
                        if inn_stem and inn_stem in union_stems:
                            kept.add(inn)
                        else:
                            removed.append(inn)
                    elif len(union_atc_inns) < 8:
                        kept.add(inn)
                    else:
                        removed.append(inn)
                    continue
                # Keep if inn shares any aligned ATC2/ATC3/ATC4 prefix
                if any((c[:5] in aligned_prefixes or c[:4] in aligned_prefixes or c[:3] in aligned_prefixes) for c in inn_atc5):
                    kept.add(inn)
                    continue
                # Preserve genuine multi-organ target agents in non-mechanistic dermatology catch-all (D11AH),
                # osmotic diuretics ("diuresis"), OR derivative subclasses named after a substance already in this class
                # (e.g. N02BA "Salicylic acid and derivatives" -> acetylsalicylic acid alongside salicylic acid S01BC08 in D000894)
                inn_atc4_labels = [fold_norm(atc_labels.get(c[:5], {}).get("en", "")) for c in inn_atc5]
                is_dermatology_catchall = any("agents for dermatitis" in lbl for lbl in inn_atc4_labels)
                is_osmotic_diuretic = (ui == "D004232") and any("diuresis" in lbl for lbl in inn_atc4_labels)
                is_named_derivative_of_member = any(
                    lbl.endswith(" and derivatives") and lbl[:-16].strip() in union_inn_names
                    for lbl in inn_atc4_labels
                )
                if (is_dermatology_catchall and ui in therapeutic_pa_uis) or is_osmotic_diuretic or is_named_derivative_of_member:
                    kept.add(inn)
                else:
                    removed.append(inn)
            class_to_inns[ui] = kept
            if removed:
                denoised_removals[ui] = sorted(removed)
        else:
            class_to_inns[ui].update(union_atc_inns)

        if ui in therapeutic_pa_uis:
            class_kind[ui] = "pharmacological_action"

    # Re-apply PA parent-child roll-up for multi-subtype parent classes (e.g. D006633 Histamine Antagonists
    # uniting cleaned D006634 H1 + D006635 H2 so R06A H1 alignment never wipes out A02BA H2 cimetidine/famotidine).
    for parent_ui, children in pa_children.items():
        if parent_ui not in therapeutic_pa_uis:
            continue
        populated_children = [ch for ch in children if ch in class_to_inns and len(class_to_inns[ch]) > 0]
        if len(populated_children) >= 2:
            for ch in populated_children:
                # Only roll up children that are genuine subtype specializations (not distinct mechanism like Factor Xa under Antithrombins)
                if ch in strict_aligned_atcs and parent_ui in strict_aligned_atcs and (strict_aligned_atcs[ch] != strict_aligned_atcs[parent_ui]):
                    class_to_inns[parent_ui].update(class_to_inns[ch])
                elif ch in class_to_inns and parent_ui in strict_aligned_atcs and ch not in strict_aligned_atcs:
                    class_to_inns[parent_ui].update(class_to_inns[ch])

    # Precompute strict ATC prefix ownership map (used by both Stage B1b and Stage B2)
    atc_prefix_strict_owners: dict[str, set[str]] = defaultdict(set)
    for owner_ui, codes in strict_aligned_atcs.items():
        for c in codes:
            if len(c) in (3, 4, 5):
                atc_prefix_strict_owners[c].add(owner_ui)

    # --------------------------------------------------------------------------
    # Stage B1b: Intra-ATC4 WHO INN Mechanistic Stem Completion for Sparse Recent Classes
    # Example: D065128 (Endothelin Receptor Antagonists) has bosentan (C02KX01, stem "-sentan") ->
    # recovers ambrisentan (C02KX02) from C02KX WITHOUT pulling riociguat/sotatercept!
    # Guards:
    #   - NEVER complete inside catch-all "Other ..." / *X buckets (e.g. N06AX -> prevents vortioxetine in SNRIs)
    #   - NEVER complete from an ATC4/ATC3/ATC2 strictly owned by a DIFFERENT disjoint MeSH class
    #     (e.g. J02AC Antifungals -> prevents triazole antifungals flooding D014344 Trypanocidal Agents)
    # --------------------------------------------------------------------------
    bdpm_by_atc4: dict[str, set[str]] = defaultdict(set)
    for inn, meta in bdpm_inns.items():
        if inn in merged_dup_inns:
            continue
        for c in meta["atc5"]:
            bdpm_by_atc4[c[:5]].add(inn)

    stem_completed_count = 0
    for ui in list(class_to_inns.keys()):
        if ui not in therapeutic_pa_uis:
            continue
        inns = class_to_inns[ui]
        if not (1 <= len(inns) <= 3):
            continue
        additions: set[str] = set()
        for inn in list(inns):
            stem = _extract_who_inn_stem(inn)
            if not stem or stem in ("mab", "cept", "nib"):
                continue  # too broad across mechanisms (monoclonal antibodies / generic kinase inhibitors)
            for c in bdpm_inns[inn]["atc5"]:
                a4 = c[:5]
                a4_label_low = fold_norm(atc_labels.get(a4, {}).get("en", ""))
                # Guard 1: skip catch-all "Other ..." / *X heterogeneous buckets (e.g. N06AX Other antidepressants)
                if a4_label_low.startswith("other ") or "various" in a4_label_low or (a4.endswith("X") and "other" in a4_label_low):
                    continue
                # Guard 2: skip ATC4 owned by a DIFFERENT disjoint pharmacological class (e.g. J02AC owned by Antifungals D000935)
                disjoint_owners = (
                    atc_prefix_strict_owners.get(c[:5], set())
                    | atc_prefix_strict_owners.get(c[:4], set())
                    | atc_prefix_strict_owners.get(c[:3], set())
                ) - {ui}
                if disjoint_owners:
                    continue
                for sibling in bdpm_by_atc4.get(a4, set()):
                    if sibling not in inns and _extract_who_inn_stem(sibling) == stem:
                        additions.add(sibling)
        if additions:
            class_to_inns[ui].update(additions)
            stem_completed_count += 1

    # --------------------------------------------------------------------------
    # Stage B2: Generalized Pharmacological Polarity & ATC Coherence Denoising
    # Runs across ALL therapeutic PA classes (zero hardcoded drug names).
    # --------------------------------------------------------------------------
    polarity_pruned = 0
    coherence_pruned = 0
    parent_outlier_drops: dict[str, set[str]] = defaultdict(set)

    for ui in list(class_to_inns.keys()):
        if ui not in therapeutic_pa_uis:
            continue
        inns = class_to_inns[ui]
        if len(inns) > MAX_INN_PER_CLASS or not inns:
            continue
        polarity_flags = _classify_class_polarity_flags(pa_class_names.get(ui) or desc_names.get(ui) or "")

        # B2-1: Agonist <-> Antagonist polarity guard + Glucocorticoids excluded from Bronchodilators
        # + Fibrinolytic/Thrombolytic classes restricted to WHO ATC4 B01AD (enzymes)
        to_drop: set[str] = set()
        for inn in inns:
            violation = _violates_class_polarity_or_role(bdpm_inns[inn]["atc5"], polarity_flags, atc_labels)
            if violation == "polarity":
                to_drop.add(inn)
                polarity_pruned += 1
            elif violation == "coherence":
                to_drop.add(inn)
                coherence_pruned += 1

        if to_drop:
            inns.difference_update(to_drop)
            denoised_removals.setdefault(ui, []).extend(sorted(to_drop))

        # B2-2: Dominant ATC1 chapter & cross-class singleton outlier pruning for non-strictly-aligned PA classes
        if ui in strict_aligned_atcs:
            continue
        coded = [inn for inn in inns if bdpm_inns[inn]["atc5"]]
        if len(coded) < 5:
            continue

        dom = _compute_atc_dominance(coded, bdpm_inns)
        top_ch1, top_ch1_n, dom_ch1_ratio = dom["topCh1"], dom["topCh1N"], dom["domCh1Ratio"]
        top_atc3, top_atc3_n, dom_atc3_ratio = dom["topAtc3"], dom["topAtc3N"], dom["domAtc3Ratio"]
        top_atc4, top_atc4_n, dom_atc4_ratio = dom["topAtc4"], dom["topAtc4N"], dom["domAtc4Ratio"]
        route_equiv_chapters = dom["routeEquivChapters"]
        major_atc3s = dom["majorAtc3s"]
        major_atc3_coverage = dom["majorAtc3Coverage"]

        class_label_low = (pa_class_names.get(ui) or desc_names.get(ui) or "").lower()
        is_vitamin_class = ("vitamin" in class_label_low) or top_atc3.startswith("A11")

        outlier_drop: set[str] = set()
        for inn in list(inns):
            codes = bdpm_inns[inn]["atc5"]
            if not codes:
                # Drop uncoded non-therapeutic/botanical outliers in high-coverage ATC classes (e.g. sodium thiosulfate in Antitubercular Agents)
                if len(coded) / max(1, len(inns)) >= 0.80 and len(coded) >= 6:
                    # Keep well-known uncoded co-drugs (carbidopa/benserazide in Anti-Dyskinesia) if their SCR/desc maps into the same NLM class directly
                    # Only prune inorganic/salt/botanical outliers lacking ATC5
                    if " " in inn:
                        outlier_drop.add(inn)
                continue

            mol_ch1s = {c[:1] for c in codes}
            # Rule 1: Off-chapter outlier when class has >= 72% dominance in a single ATC1 chapter.
            # Keep only if molecule belongs directly to top_ch1 OR all of its chapters stay within route-equivalent chapters
            # (prevents systemic immunosuppressants like ciclosporin [L04AD01, S01XA18] from sneaking into Antifungals via S01XA).
            # Exception: Vitamins classes retain B03BA (vitamin B12), B03BB (folic acid) & B02BA (vitamin K) despite A11 dominance.
            if (
                dom_ch1_ratio >= 0.72
                and top_ch1_n >= 4
                and (top_ch1 not in mol_ch1s)
                and not (mol_ch1s <= route_equiv_chapters)
                and not (is_vitamin_class and _is_vitamin_atc_member(codes, atc_labels))
            ):
                outlier_drop.add(inn)
                continue

            # Rule 2: Within-chapter cross-class ATC3/ATC4 intruder pruning
            # (e.g. losartan C09CA in Anti-Arrhythmia Agents; or non-dominant ATC3/ATC4 owned by a disjoint class)
            mol_atc3s = {c[:4] for c in codes}
            mol_atc4s = {c[:5] for c in codes}
            is_owned_elsewhere = any(
                bool(
                    (atc_prefix_strict_owners.get(c[:5], set())
                     | atc_prefix_strict_owners.get(c[:4], set())
                     | atc_prefix_strict_owners.get(c[:3], set())) - {ui}
                )
                for c in codes
            )
            atc3_lbls = [fold_norm(atc_labels.get(c[:4], {}).get("en", "")) for c in codes]
            has_direct_cardiac_role = any("direct cardiac" in lbl for lbl in atc3_lbls)

            if len(coded) >= 8 and major_atc3_coverage >= 0.65:
                if not (mol_atc3s & major_atc3s) and is_owned_elsewhere and not has_direct_cardiac_role:
                    outlier_drop.add(inn)
                    continue

            # Rule 2b: Strong ATC3 subgroup dominance (>= 75% in one ATC3, >= 4 members) -> prune disjoint-owned ATC3 intruders
            if dom_atc3_ratio >= 0.75 and top_atc3_n >= 4 and (top_atc3 not in mol_atc3s) and not (mol_ch1s <= route_equiv_chapters - {top_ch1}):
                if is_owned_elsewhere and not has_direct_cardiac_role:
                    outlier_drop.add(inn)
                    continue

            # Rule 2c: Strong single-ATC4 dominance (>= 75% in one ATC4 within same ATC3, e.g. B01AD fibrinolytics)
            # -> prune disjoint-owned sibling ATC4 intruders (e.g. B01AC/B01AE/B01AF)
            if dom_atc4_ratio >= 0.75 and top_atc4_n >= 4 and (top_atc4 not in mol_atc4s):
                is_atc4_owned_elsewhere = any(
                    bool(atc_prefix_strict_owners.get(c[:5], set()) - {ui})
                    for c in codes
                )
                if is_atc4_owned_elsewhere and not has_direct_cardiac_role:
                    outlier_drop.add(inn)
                    continue

        if outlier_drop:
            inns.difference_update(outlier_drop)
            parent_outlier_drops[ui].update(outlier_drop)
            coherence_pruned += len(outlier_drop)
            denoised_removals.setdefault(ui, []).extend(sorted(outlier_drop))

    # Stage B2-3: Poly-hierarchy-safe parent -> child outlier propagation
    # Because MeSH is a multi-parent DAG (e.g. PCSK9 Inhibitors D000091362 is under both Antimetabolites [L]
    # and Anticholesteremic Agents [C]), propagate a parent's outlier drop ONLY when:
    #   (1) parent and child share the SAME dominant ATC1 chapter (e.g. D000995 [J] -> D000904 [J]), AND
    #   (2) the dropped molecule does NOT belong to the child's dominant ATC1 chapter (e.g. mycophenolic acid [L] != [J]).
    def _dominant_atc1(inns_set: set[str], min_ratio: float = 0.60) -> str:
        coded_items = [item for item in sorted(inns_set) if bdpm_inns[item]["atc5"]]
        if not coded_items:
            return ""
        counts: dict[str, int] = defaultdict(int)
        for item in coded_items:
            for ch1 in {c[:1] for c in bdpm_inns[item]["atc5"]}:
                counts[ch1] += 1
        top_ch, top_cnt = max(counts.items(), key=lambda x: (x[1], x[0]))
        return top_ch if (top_cnt / len(coded_items)) >= min_ratio else ""

    for parent_ui, dropped_inns in parent_outlier_drops.items():
        parent_dom_ch1 = _dominant_atc1(class_to_inns.get(parent_ui, set()))
        if not parent_dom_ch1:
            continue
        for child_ui in pa_children.get(parent_ui, set()):
            if child_ui not in class_to_inns:
                continue
            child_inns = class_to_inns[child_ui]
            child_dom_ch1 = _dominant_atc1(child_inns)
            if not child_dom_ch1 or child_dom_ch1 != parent_dom_ch1:
                continue
            child_removed = {
                inn for inn in (child_inns & dropped_inns)
                if child_dom_ch1 not in {c[:1] for c in bdpm_inns[inn]["atc5"]}
            }
            if child_removed and len(child_inns - child_removed) >= 1:
                child_inns.difference_update(child_removed)
                coherence_pruned += len(child_removed)
                denoised_removals.setdefault(child_ui, []).extend(sorted(child_removed))

    # Stage B2-4: Preserve cleaned direct receptor/subtype child roll-ups into parent PA classes
    # Receptor antagonists span multiple organ systems/ATC1 chapters (e.g. D000317 Adrenergic alpha-Antagonists
    # must retain D058668 G04CA urologic alpha-1 blockers; D012702 Serotonin Antagonists must retain D058831
    # A04AA 5-HT3 antiemetics; D006633 Histamine Antagonists must retain D006634 H1 + D006635 H2).
    # Restrict strictly to direct PA children whose label tokens subsume all parent label tokens (true subtype).
    def _class_label_tokens(ui_code: str) -> set[str]:
        raw_lbl = (pa_class_names.get(ui_code) or desc_names.get(ui_code) or "").lower()
        return {tok for tok in re.findall(r"[a-z]+", raw_lbl) if tok not in {"agents", "receptor", "receptors"}}

    for parent_ui, children in pa_children.items():
        if parent_ui not in therapeutic_pa_uis or parent_ui not in class_to_inns:
            continue
        parent_tokens = _class_label_tokens(parent_ui)
        if len(parent_tokens) < 2:
            continue
        for child_ui in children:
            if child_ui not in therapeutic_pa_uis or child_ui not in class_to_inns:
                continue
            child_inns = class_to_inns[child_ui]
            if not child_inns:
                continue
            child_tokens = _class_label_tokens(child_ui)
            if parent_tokens <= child_tokens:
                class_to_inns[parent_ui].update(child_inns)

    # --------------------------------------------------------------------------
    # Stage C: Cytokine Target Inhibitors (WHO ATC L04AC x NLM Note/ScopeNote -> Interleukin-<N>)
    # Strictly restricted to WHO ATC L04AC (Interleukin inhibitors) — NEVER merges L03AC agonists (e.g. aldesleukin).
    # --------------------------------------------------------------------------
    il_note_re = re.compile(r"\b(?:interleukin|il)[-\s]?(\d+)(?![0-9])", re.IGNORECASE)
    cytokine_inhibitor_inns: dict[str, set[str]] = defaultdict(set)
    for inn, meta in bdpm_inns.items():
        if not any(c.startswith("L04AC") for c in meta["atc5"]):
            continue
        ruis = inn_to_mesh_records.get(inn, set())
        combined_notes = " ".join(record_notes.get(r, "") for r in ruis)
        if not combined_notes:
            continue
        norm_notes = combined_notes.replace("\u2010", "-").replace("\u2011", "-").replace("\u2013", "-")
        for il_num in set(il_note_re.findall(norm_notes)):
            target_ui = interleukin_ui_by_num.get(il_num)
            if target_ui:
                cytokine_inhibitor_inns[target_ui].add(inn)

    for target_ui, l04ac_members in cytokine_inhibitor_inns.items():
        # Overwrite completely so recombinant cytokine agonists (L03AC) from Tree-D never leak in
        class_to_inns[target_ui] = set(l04ac_members)
        class_kind[target_ui] = "cytokine_target_inhibitors"

    # --------------------------------------------------------------------------
    # Stage D: Build compact final artifact (clinical hygiene filter, direct NLM MeSH x WHO ATC
    # international INNs without blind ATC4 expansion, excluded super-classes, and secondary ATC4 index)
    # --------------------------------------------------------------------------
    atc5_inns_by_atc4: dict[str, list[str]] = atc_data.get("atc5InnsByAtc4", {})
    atc5_by_en_raw: dict[str, list[str]] = atc_data.get("atc5ByEn", {})
    all_marketed_fr_inns: set[str] = set(bdpm_inns.keys()) | set(merged_dup_inns) | rxcui_dropped_fr_inns
    all_marketed_fr_aliases: set[str] = {
        alias for fr_inn in all_marketed_fr_inns for alias in compute_safe_short_aliases(fr_inn)
    }
    for _k, _als in rxcui_fr_merged_aliases.items():
        all_marketed_fr_aliases.update(_als)

    # Precompute FR RxNorm RxCUI set & validated USAN aliases (tty=IN)
    fr_rxcuis: set[str] = set()
    fr_rxnorm_aliases: dict[str, str] = {}
    all_active_fr_inns = set(bdpm_inns.keys()) - merged_dup_inns
    for fr_inn in sorted(all_active_fr_inns):
        rx_rec = rxnorm_map.get(fr_inn)
        if rx_rec and rx_rec.get("found") and rx_rec.get("tty") == "IN" and rx_rec.get("rxcui"):
            fr_rxcuis.add(str(rx_rec["rxcui"]))
        rx_alias = validate_rxnorm_alias(fr_inn, rx_rec, all_active_fr_inns)
        if rx_alias:
            fr_rxnorm_aliases[fr_inn] = rx_alias
            all_marketed_fr_aliases.add(rx_alias)

    def _compute_all_aliases_for_fr_inn(inn: str) -> list[str]:
        aliases_set = set(compute_safe_short_aliases(inn))
        aliases_set.update(rxcui_fr_merged_aliases.get(inn, set()))
        rx_al = fr_rxnorm_aliases.get(inn)
        if rx_al:
            aliases_set.add(rx_al)
        aliases_set.discard(inn)
        return sorted(aliases_set)

    def _is_covered_by_fr_rxcui(cand: str) -> bool:
        if not fr_rxcuis:
            return False
        rec = rxnorm_map.get(cand)
        return bool(rec and rec.get("found") and rec.get("tty") == "IN" and str(rec.get("rxcui") or "") in fr_rxcuis)

    # Build normalized non-FR WHO ATC5 table (salt-stripped base INNs passing strict is_valid_inn_term)
    intl_atc5_by_inn: dict[str, set[str]] = defaultdict(set)
    for a4_code, inn_list in atc5_inns_by_atc4.items():
        if a4_code in atc_group_excluded_combo:
            continue
        for raw_inn in inn_list:
            cand = strip_english_salts(raw_inn) or raw_inn
            if not is_valid_inn_term(cand):
                continue
            if cand in all_marketed_fr_inns or cand in all_marketed_fr_aliases:
                continue
            codes_for_cand = {
                c for c in (atc5_by_en_raw.get(cand, []) + atc5_by_en_raw.get(raw_inn, []))
                if c[:5] not in atc_group_excluded_combo
            }
            if codes_for_cand:
                intl_atc5_by_inn[cand].update(codes_for_cand)
            else:
                intl_atc5_by_inn[cand].add(f"{a4_code}00")

    # Map every valid non-FR WHO ATC INN -> NLM MeSH RecordUIs (Dxxxxxx / Cxxxxxx)
    intl_inn_to_mesh_records: dict[str, set[str]] = {}
    for cand in intl_atc5_by_inn:
        ruis = set(term_to_record_uis.get(cand, set()))
        if not ruis and cand.endswith("ic acid") and len(cand) > 10:
            ruis.update(term_to_record_uis.get(f"{cand[:-7]}ate", set()))
        if not ruis:
            for alias in compute_safe_short_aliases(cand):
                ruis.update(term_to_record_uis.get(alias, set()))
        if ruis:
            intl_inn_to_mesh_records[cand] = ruis

    # Precompute direct NLM MeSH class membership for non-FR WHO ATC INNs (PA & Tree-D)
    pa_ui_to_intl_inns: dict[str, set[str]] = defaultdict(set)
    tree_ui_to_intl_inns: dict[str, set[str]] = defaultdict(set)
    for cand, ruis in intl_inn_to_mesh_records.items():
        for rui in ruis:
            for pa_ui in record_to_pa_classes.get(rui, set()):
                if pa_ui in therapeutic_pa_uis:
                    pa_ui_to_intl_inns[pa_ui].add(cand)
            if rui.startswith("D"):
                for anc_ui in desc_ancestors_d.get(rui, set()):
                    if anc_ui not in pa_class_names:
                        tree_ui_to_intl_inns[anc_ui].add(cand)
            elif rui.startswith("C"):
                for mapped_d in scr_to_headings.get(rui, set()):
                    if mapped_d in therapeutic_pa_uis:
                        pa_ui_to_intl_inns[mapped_d].add(cand)
                    elif mapped_d not in pa_class_names:
                        tree_ui_to_intl_inns[mapped_d].add(cand)
                    for anc_ui in desc_ancestors_d.get(mapped_d, set()):
                        if anc_ui not in pa_class_names:
                            tree_ui_to_intl_inns[anc_ui].add(cand)

    def _compute_international_inns(
        class_ui: str,
        ctype: str,
        fr_inns: list[str],
        class_atc4: set[str],
    ) -> list[str]:
        fr_inns_set = set(fr_inns)
        fr_ruis: set[str] = set()
        for fi in fr_inns:
            fr_ruis.update(inn_to_mesh_records.get(fi, set()))

        def _is_already_covered_fr(cand: str) -> bool:
            if cand in all_marketed_fr_inns or cand in all_marketed_fr_aliases or cand in fr_inns_set:
                return True
            if _is_covered_by_fr_rxcui(cand):
                return True
            if _is_leading_cation_salt_duplicate(cand, all_marketed_fr_inns | all_marketed_fr_aliases | fr_inns_set):
                return True
            cand_ruis = intl_inn_to_mesh_records.get(cand) or term_to_record_uis.get(cand, set())
            if cand_ruis and (cand_ruis & fr_ruis):
                return True
            return False

        # 1. Cytokine target inhibitors (L04AC x NLM Note/ScopeNote)
        if ctype == "cytokine_target_inhibitors":
            candidates: set[str] = set()
            il_match = re.match(r"^Interleukin-(\d+)$", desc_names.get(class_ui, ""))
            if il_match:
                target_num = il_match.group(1)
                for raw_cand in atc5_inns_by_atc4.get("L04AC", []):
                    cand = strip_english_salts(raw_cand) or raw_cand
                    if not is_valid_inn_term(cand) or _is_already_covered_fr(cand):
                        continue
                    cand_ruis = intl_inn_to_mesh_records.get(cand) or term_to_record_uis.get(cand, set())
                    combined_notes = " ".join(record_notes.get(r, "") for r in cand_ruis)
                    norm_notes = combined_notes.replace("\u2010", "-").replace("\u2011", "-").replace("\u2013", "-")
                    if target_num in set(il_note_re.findall(norm_notes)):
                        candidates.add(cand)
            return sorted(candidates)

        aligned_strict = strict_aligned_atcs.get(class_ui, set())
        aligned_all = aligned_strict | overlap_aligned_atcs.get(class_ui, set())
        direct_children = pa_children.get(class_ui, set())

        # Collect strictly or high-overlap aligned dedicated mono-mechanism ATC4s (len == 5, never catch-all *X / "other ")
        # e.g. A10BJ (GLP-1 analogues) <-> D000097789 (GLP-1 Receptor Agonists) via overlap_aligned_atcs
        dedicated_aligned_atc4s: set[str] = set()
        for code in aligned_all:
            if len(code) != 5 or code in atc_group_excluded_combo or code.endswith("X"):
                continue
            a4_lbl = fold_norm(atc_labels.get(code, {}).get("en", ""))
            if not a4_lbl or a4_lbl.startswith("other ") or "various" in a4_lbl or "combination" in a4_lbl:
                continue
            dedicated_aligned_atc4s.add(code)

        # 2. Candidate seeding via DIRECT NLM MeSH membership (ZERO blind class_atc4 expansion)
        raw_candidates: set[str] = set()
        rolled_up_candidates: set[str] = set()

        if ctype == "chemical_tree":
            raw_candidates.update(tree_ui_to_intl_inns.get(class_ui, set()))
            # Also include drugs in strictly aligned dedicated ATC4s (e.g. J01FA, J01MA)
            for a4_code in dedicated_aligned_atc4s:
                for raw_cand in atc5_inns_by_atc4.get(a4_code, []):
                    cand = strip_english_salts(raw_cand) or raw_cand
                    if cand in intl_atc5_by_inn:
                        raw_candidates.add(cand)
        else:
            # pharmacological_action: direct NLM PA membership
            raw_candidates.update(pa_ui_to_intl_inns.get(class_ui, set()))
            # Include genuine PA child roll-ups (e.g. D065427 Factor Xa & D000991 Antithrombins under D000925 Anticoagulants),
            # EXCEPT when parent is strictly aligned to a narrower ATC4 than child (e.g. D000991 B01AE vs child D065427 B01AF).
            parent_strict_atc4s = {c for c in aligned_strict if len(c) == 5}
            for child_ui in direct_children:
                if child_ui not in therapeutic_pa_uis:
                    continue
                child_strict_atc4s = {c for c in strict_aligned_atcs.get(child_ui, set()) if len(c) == 5}
                if parent_strict_atc4s and child_strict_atc4s and not (child_strict_atc4s <= parent_strict_atc4s):
                    continue
                child_members = pa_ui_to_intl_inns.get(child_ui, set())
                raw_candidates.update(child_members)
                rolled_up_candidates.update(child_members)

            # Supplement from strictly aligned dedicated mono-mechanism ATC4s (fixes NLM pa.xml omissions
            # such as peficitinib in L04AF for D000075242 JAKi, ertugliflozin in A10BK, linagliptin in A10BH)
            for a4_code in dedicated_aligned_atc4s:
                for raw_cand in atc5_inns_by_atc4.get(a4_code, []):
                    cand = strip_english_salts(raw_cand) or raw_cand
                    if cand in intl_atc5_by_inn:
                        raw_candidates.add(cand)

            # Targeted WHO INN mechanistic stem fallback ONLY for mono-stem sparse PA classes
            # (e.g. D065128 Endothelin Receptor Antagonists with -entan -> macitentan, sitaxentan in C02KX)
            fr_stems = [_extract_who_inn_stem(fi) for fi in fr_inns]
            non_empty_stems = {st for st in fr_stems if st and st not in ("mab", "cept", "nib")}
            if len(non_empty_stems) == 1 and all(st == next(iter(non_empty_stems)) for st in fr_stems):
                mono_stem = next(iter(non_empty_stems))
                for a4_code in class_atc4:
                    if a4_code in atc_group_excluded_combo:
                        continue
                    disjoint_owners = atc_prefix_strict_owners.get(a4_code, set()) - {class_ui}
                    if disjoint_owners and a4_code not in aligned_all:
                        continue
                    for raw_cand in atc5_inns_by_atc4.get(a4_code, []):
                        cand = strip_english_salts(raw_cand) or raw_cand
                        if cand in intl_atc5_by_inn and _extract_who_inn_stem(cand) == mono_stem:
                            raw_candidates.add(cand)

        if not raw_candidates:
            return []

        # 3. Apply the SAME factorized polarity & ATC dominance guards used for FR molecules in Stage B2
        polarity_flags = _classify_class_polarity_flags(pa_class_names.get(class_ui) or desc_names.get(class_ui) or "")
        fr_coded = [fi for fi in fr_inns if bdpm_inns[fi]["atc5"]]
        dom = _compute_atc_dominance(fr_coded, bdpm_inns)
        top_ch1, top_ch1_n, dom_ch1_ratio = dom["topCh1"], dom["topCh1N"], dom["domCh1Ratio"]
        top_atc3, top_atc3_n, dom_atc3_ratio = dom["topAtc3"], dom["topAtc3N"], dom["domAtc3Ratio"]
        route_equiv_chapters = dom["routeEquivChapters"]
        class_label_low = (pa_class_names.get(class_ui) or desc_names.get(class_ui) or "").lower()
        is_vitamin_class = ("vitamin" in class_label_low) or top_atc3.startswith("A11")

        allowed_owners = {class_ui} | direct_children
        # Multi-subtype parent classes (e.g. D006633 Histamine Antagonists H1+H2) allow rolled-up child members
        is_multi_subtype_parent = len([ch for ch in direct_children if ch in class_to_inns]) >= 2

        filtered: set[str] = set()
        for cand in raw_candidates:
            if not is_valid_inn_term(cand) or _is_already_covered_fr(cand):
                continue
            cand_codes = intl_atc5_by_inn.get(cand, set())
            if not cand_codes:
                continue

            # Polarity & fibrinolytic / bronchodilator guards (shared with Stage B2)
            if _violates_class_polarity_or_role(cand_codes, polarity_flags, atc_labels):
                continue

            # Strict ATC alignment filter (mirrors Stage B denoising for chemical_tree & strictly aligned PA classes)
            if aligned_strict and not (is_multi_subtype_parent and cand in rolled_up_candidates):
                matches_aligned = any(
                    (c[:5] in aligned_all or c[:4] in aligned_all or c[:3] in aligned_all)
                    for c in cand_codes
                )
                if not matches_aligned:
                    continue

            # Chapter & ATC3/ATC4 coherence against FR molecules of the class
            cand_ch1s = {c[:1] for c in cand_codes}
            cand_atc3s = {c[:4] for c in cand_codes}
            cand_atc4s = {c[:5] for c in cand_codes}

            if (
                dom_ch1_ratio >= 0.72
                and top_ch1_n >= 4
                and (top_ch1 not in cand_ch1s)
                and not (cand_ch1s <= route_equiv_chapters)
                and not (is_multi_subtype_parent and cand in rolled_up_candidates)
                and not (is_vitamin_class and _is_vitamin_atc_member(cand_codes, atc_labels))
            ):
                continue

            # Prune cross-subclass intruders whose ATC4 is NOT in the class's FR ATC4s and is strictly owned
            # by a disjoint PA class (e.g. B01AC abciximab or B01AD ancrod leaking into D000925 Anticoagulants)
            if not (cand_atc4s & class_atc4):
                is_owned_by_disjoint = any(
                    bool(atc_prefix_strict_owners.get(c[:5], set()) - allowed_owners)
                    for c in cand_codes
                )
                if is_owned_by_disjoint:
                    continue

            # Strong ATC3 dominance (>= 75%, >= 4 FR members): prune disjoint-owned ATC3 intruders
            if (
                dom_atc3_ratio >= 0.75
                and top_atc3_n >= 4
                and (top_atc3 not in cand_atc3s)
                and not (cand_ch1s <= route_equiv_chapters - {top_ch1})
                and not (is_multi_subtype_parent and cand in rolled_up_candidates)
            ):
                is_atc3_owned_elsewhere = any(
                    bool(
                        (atc_prefix_strict_owners.get(c[:5], set())
                         | atc_prefix_strict_owners.get(c[:4], set())
                         | atc_prefix_strict_owners.get(c[:3], set())) - allowed_owners
                    )
                    for c in cand_codes
                )
                if is_atc3_owned_elsewhere:
                    continue

            filtered.add(cand)

        return sorted(_dedupe_leading_cation_intl_set(filtered))

    classes_out: dict[str, dict[str, Any]] = {}
    excluded_superclasses: list[tuple[str, str, int]] = []
    excluded_superclasses_out: dict[str, dict[str, Any]] = {}
    filtered_non_clinical_tree = 0
    filtered_single_total_inns = 0
    obsolete_override_warnings: list[str] = []

    curated_super_map: dict[str, dict[str, Any]] = overrides.get("excludedSuperclasses") or {}
    curated_cls_map: dict[str, dict[str, Any]] = overrides.get("classOverrides") or {}
    curated_atc4_map: dict[str, dict[str, Any]] = overrides.get("atc4Overrides") or {}

    def _build_fr_mol_payload(inn: str) -> dict[str, Any]:
        meta = bdpm_inns[inn]
        is_mono = len(meta["cisMonotherapy"]) > 0
        atc5_list = sorted(meta["atc5"])
        aliases = _compute_all_aliases_for_fr_inn(inn)
        mol_entry: dict[str, Any] = {
            "inn": inn,
            "status": "monotherapy" if is_mono else "combination_only",
        }
        if atc5_list:
            mol_entry["atc5"] = atc5_list
        if aliases:
            mol_entry["aliases"] = aliases
        return mol_entry

    for class_ui in sorted(class_to_inns.keys()):
        inns = sorted(class_to_inns[class_ui])
        label_en = pa_class_names.get(class_ui) or desc_names.get(class_ui) or ""
        if not label_en:
            continue
        ctype = class_kind.get(class_ui, "pharmacological_action")
        if class_ui in curated_super_map:
            excluded_superclasses.append((class_ui, label_en, len(inns)))
            excluded_superclasses_out[class_ui] = {
                "meshLabel": str(curated_super_map[class_ui].get("meshLabel") or label_en),
                "count": len(inns),
                "reason": "curated_superclass",
            }
            continue
        if len(inns) > MAX_INN_PER_CLASS:
            excluded_superclasses.append((class_ui, label_en, len(inns)))
            if ctype == "pharmacological_action" or class_ui in atc_aligned_class_uis:
                excluded_superclasses_out[class_ui] = {
                    "meshLabel": label_en,
                    "count": len(inns),
                    "reason": "too_broad",
                }
            continue
        if len(inns) < MIN_INN_PER_CLASS:
            continue
        if ctype == "chemical_tree":
            # Exclude vaccine biological super-category (D20.215.894*, e.g. D014612 Vaccines with 2 isolated toxoids)
            class_trees = desc_trees.get(class_ui, [])
            is_vaccine_tree = any(t.startswith("D20.215.894") for t in class_trees)
            if is_vaccine_tree or class_ui not in atc_aligned_class_uis or len(inns) < 2:
                filtered_non_clinical_tree += 1
                continue

        class_atc4: set[str] = {c[:5] for inn in inns for c in bdpm_inns[inn]["atc5"]}
        intl_inns = _compute_international_inns(class_ui, ctype, inns, class_atc4)

        # Apply declarative class overrides (zero arbitrary INN invention)
        cls_ov = curated_cls_map.get(class_ui)
        if cls_ov:
            inns_set = set(inns)
            intl_set = set(intl_inns)
            excl_set = {str(x).strip().lower() for x in cls_ov.get("excludeInns", []) if str(x).strip()}
            if excl_set:
                present_before = inns_set | intl_set
                hit_any = bool(present_before & excl_set)
                if not hit_any:
                    obsolete_override_warnings.append(
                        f"classOverrides.{class_ui} ({label_en}): excludeInns {sorted(excl_set)} déjà absent des sources amont"
                    )
                inns_set.difference_update(excl_set)
                intl_set.difference_update(excl_set)

            for inc_a4 in cls_ov.get("includeAtc4", []):
                a4_norm = str(inc_a4).strip().upper()
                if not a4_norm:
                    continue
                for fr_cand in bdpm_by_atc4.get(a4_norm, set()):
                    if fr_cand in bdpm_inns and fr_cand not in excl_set and is_valid_inn_term(fr_cand):
                        inns_set.add(fr_cand)
                for raw_cand in atc5_inns_by_atc4.get(a4_norm, []):
                    cand = strip_english_salts(raw_cand) or raw_cand
                    if (
                        is_valid_inn_term(cand)
                        and cand not in excl_set
                        and cand not in all_marketed_fr_inns
                        and cand not in all_marketed_fr_aliases
                        and not _is_covered_by_fr_rxcui(cand)
                    ):
                        intl_set.add(cand)

            for inc_inn in cls_ov.get("includeInnsIfMarketed", []):
                low_inn = str(inc_inn).strip().lower()
                if low_inn in bdpm_inns and low_inn not in excl_set:
                    inns_set.add(low_inn)
                    intl_set.discard(low_inn)

            inns = sorted(inns_set)
            intl_inns = sorted(intl_set - inns_set)
            class_atc4 = {c[:5] for inn in inns for c in bdpm_inns[inn]["atc5"]}
            for inc_a4 in cls_ov.get("includeAtc4", []):
                class_atc4.add(str(inc_a4).strip().upper())

        if len(inns) < MIN_INN_PER_CLASS:
            continue
        if (len(inns) + len(intl_inns)) < MIN_TOTAL_INNS_PER_CLASS:
            filtered_single_total_inns += 1
            continue

        molecules_payload = [_build_fr_mol_payload(inn) for inn in inns]

        class_payload: dict[str, Any] = {
            "meshUi": class_ui,
            "meshLabel": label_en,
            "classType": ctype,
            "atc4": sorted(class_atc4),
            "molecules": molecules_payload,
        }
        if intl_inns:
            class_payload["internationalInns"] = intl_inns
        classes_out[class_ui] = class_payload

    # Ensure every curated excluded superclass declared in curated_overrides.json is emitted
    # in excludedSuperclasses even when absent from class_to_inns (e.g. chemical MeSH descriptors
    # such as D047090 'beta-Lactams' without a direct pa.xml entry).
    for curated_ui in sorted(curated_super_map.keys()):
        if curated_ui in excluded_superclasses_out:
            continue
        ov_info = curated_super_map[curated_ui]
        official_label = (
            desc_names.get(curated_ui)
            or pa_class_names.get(curated_ui)
            or str(ov_info.get("meshLabel") or "")
        ).strip()
        if not official_label:
            continue
        curated_count = len(class_to_inns.get(curated_ui, ()))
        excluded_superclasses.append((curated_ui, official_label, curated_count))
        excluded_superclasses_out[curated_ui] = {
            "meshLabel": official_label,
            "count": curated_count,
            "reason": "curated_superclass",
        }
    excluded_superclasses_out = dict(sorted(excluded_superclasses_out.items()))

    # Build secondary ATC4 index (`atc4Classes`) for systemic clinical WHO ATC4 subclasses
    # (pruning topical/local chapters already excluded on the front-end + diagnostic V04/V06/V08/V09/V10).
    atc4_classes_out: dict[str, dict[str, Any]] = {}
    for a4_code in sorted(bdpm_by_atc4.keys()):
        if len(a4_code) != 5 or a4_code in atc_group_excluded_combo:
            continue
        if a4_code[:3] in EXCLUDED_ATC4_PREFIXES:
            continue
        lbl_info = atc_labels.get(a4_code, {})
        lbl_en = (lbl_info.get("en") or "").strip()
        lbl_fr = (lbl_info.get("fr") or "").strip()
        if not lbl_en:
            continue
        lbl_en_low = fold_norm(lbl_en)
        if (
            a4_code.endswith("X")
            or lbl_en_low.startswith("other ")
            or "various" in lbl_en_low
            or "combination" in lbl_en_low
        ):
            continue
        fr_a4_inns = sorted(
            inn for inn in bdpm_by_atc4[a4_code]
            if inn in bdpm_inns and is_valid_inn_term(inn)
        )
        if not (2 <= len(fr_a4_inns) <= MAX_INN_PER_CLASS):
            continue

        fr_a4_ruis: set[str] = set()
        for fi in fr_a4_inns:
            fr_a4_ruis.update(inn_to_mesh_records.get(fi, set()))
        a4_intl_set: set[str] = set()
        fr_a4_set = set(fr_a4_inns)
        fr_a4_covered = all_marketed_fr_inns | all_marketed_fr_aliases | fr_a4_set
        for raw_cand in atc5_inns_by_atc4.get(a4_code, []):
            cand = strip_english_salts(raw_cand) or raw_cand
            if (
                is_valid_inn_term(cand)
                and cand not in fr_a4_covered
                and not _is_covered_by_fr_rxcui(cand)
                and not _is_leading_cation_salt_duplicate(cand, fr_a4_covered)
                and not (term_to_record_uis.get(cand, set()) & fr_a4_ruis)
            ):
                a4_intl_set.add(cand)
        a4_intl_set = _dedupe_leading_cation_intl_set(a4_intl_set)

        a4_ov = curated_atc4_map.get(a4_code)
        if a4_ov:
            excl_set = {str(x).strip().lower() for x in a4_ov.get("excludeInns", []) if str(x).strip()}
            if excl_set:
                present_before = set(fr_a4_inns) | a4_intl_set
                if not (present_before & excl_set):
                    obsolete_override_warnings.append(
                        f"atc4Overrides.{a4_code} ({lbl_en}): excludeInns {sorted(excl_set)} déjà absent des sources amont"
                    )
                fr_a4_inns = [inn for inn in fr_a4_inns if inn not in excl_set]
                a4_intl_set.difference_update(excl_set)

        if not (2 <= len(fr_a4_inns) <= MAX_INN_PER_CLASS):
            continue

        a4_mols = [_build_fr_mol_payload(inn) for inn in fr_a4_inns]
        a4_intl = sorted(a4_intl_set)

        # Link to dedicated MeSH UI (curated override takes precedence, else strict ATC4 owner in classes_out)
        linked_mesh_ui: str | None = None
        if a4_ov and a4_ov.get("linkedMeshUi"):
            cand_lm = str(a4_ov["linkedMeshUi"]).strip().upper()
            if cand_lm in classes_out:
                linked_mesh_ui = cand_lm
        if not linked_mesh_ui:
            dedicated_owners = sorted(
                owner_ui
                for owner_ui in atc_prefix_strict_owners.get(a4_code, set())
                if owner_ui in classes_out
            )
            if dedicated_owners:
                linked_mesh_ui = dedicated_owners[0]

        a4_entry: dict[str, Any] = {
            "atc4": a4_code,
            "meshUi": f"ATC4:{a4_code}",
            "labelEn": lbl_en,
            "labelFr": lbl_fr or lbl_en,
            "molecules": a4_mols,
        }
        if linked_mesh_ui:
            a4_entry["linkedMeshUi"] = linked_mesh_ui
        if a4_intl:
            a4_entry["internationalInns"] = a4_intl
        atc4_classes_out[a4_code] = a4_entry

    now_iso = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    artifact = {
        "schemaVersion": 2,
        "scope": "FR_ANSM_BDPM",
        "generatedAt": now_iso,
        "freshnessMonth": now_iso[:7],
        "sources": sources_meta,
        "limits": {
            "maxInnPerClass": MAX_INN_PER_CLASS,
            "minInnPerClass": MIN_INN_PER_CLASS,
            "minTotalInnsPerClass": MIN_TOTAL_INNS_PER_CLASS,
        },
        "stats": {
            "totalClasses": len(classes_out),
            "paClasses": sum(1 for c in classes_out.values() if c["classType"] == "pharmacological_action"),
            "chemicalTreeClasses": sum(1 for c in classes_out.values() if c["classType"] == "chemical_tree"),
            "cytokineTargetClasses": sum(1 for c in classes_out.values() if c["classType"] == "cytokine_target_inhibitors"),
            "excludedSuperclassesCount": len(excluded_superclasses_out),
            "atc4ClassesCount": len(atc4_classes_out),
            "uniqueMarketedInnsCovered": len({m["inn"] for c in classes_out.values() for m in c["molecules"]}),
            "uniqueInternationalInnsCovered": len(
                {i_inn for c in classes_out.values() for i_inn in c.get("internationalInns", [])}
                | {i_inn for c in atc4_classes_out.values() for i_inn in c.get("internationalInns", [])}
            ),
            "uniqueMoleculesWithAliases": len(
                {m["inn"] for c in classes_out.values() for m in c["molecules"] if m.get("aliases")}
                | {m["inn"] for c in atc4_classes_out.values() for m in c["molecules"] if m.get("aliases")}
            ),
        },
        "classes": classes_out,
        "excludedSuperclasses": excluded_superclasses_out,
        "atc4Classes": atc4_classes_out,
    }

    audit_meta = {
        "bdpmInnsMatchedToMesh": len(inn_to_mesh_records),
        "bdpmInnsUnmatchedToMesh": len(unmatched_inns),
        "meshJoinRatePercent": round(
            100.0 * len(inn_to_mesh_records) / max(1, len(bdpm_inns)),
            2,
        ),
        "atcAlignedClassesCount": atc_alignment_count,
        "stemCompletedClassesCount": stem_completed_count,
        "polarityPrunedCount": polarity_pruned,
        "coherencePrunedCount": coherence_pruned,
        "denoisedClassesCount": len(denoised_removals),
        "filteredNonClinicalTreeClasses": filtered_non_clinical_tree,
        "filteredSingleTotalInnClasses": filtered_single_total_inns,
        "rxnormAliasesGeneratedCount": len(fr_rxnorm_aliases),
        "rxcuiFrMerges": [{"dropped": d, "kept": k, "rxcui": c} for d, k, c in rxcui_fr_merges],
        "obsoleteOverrideWarnings": obsolete_override_warnings,
        "sampleUnmatchedInns": unmatched_inns[:30],
        "excludedSuperclassesTop20": sorted(excluded_superclasses, key=lambda x: -x[2])[:20],
    }
    return artifact, audit_meta


# ==============================================================================
# STEP 4: Circuit-Breaker Validation (Schema + ASCII/INN + ±10% Drift + Golden Set)
# ==============================================================================
def run_circuit_breaker(
    artifact: dict[str, Any],
    golden_set_path: Path,
    previous_artifact_path: Path | None = None,
    max_drift_ratio: float = DEFAULT_MAX_DRIFT_RATIO,
    overrides_path: Path | None = None,
) -> list[str]:
    errors: list[str] = []

    # 0. Validate declarative curated_overrides.json governance (cap <= 30, reason, reviewedAt, allowed keys)
    eff_overrides_path = overrides_path if overrides_path is not None else (Path(__file__).resolve().parent / "curated_overrides.json")
    if eff_overrides_path.exists():
        try:
            ov_payload = load_curated_overrides(eff_overrides_path)
            errors.extend(validate_curated_overrides(ov_payload))
        except Exception as exc:
            errors.append(f"[OVERRIDES] Failed to parse {eff_overrides_path}: {exc}")

    # 1. Schema & required fields
    for key in ("schemaVersion", "scope", "generatedAt", "freshnessMonth", "sources", "stats", "classes"):
        if key not in artifact:
            errors.append(f"[SCHEMA] Missing top-level key: {key}")
    classes = artifact.get("classes", {})
    if not isinstance(classes, dict) or len(classes) < 50:
        errors.append(f"[SCHEMA] Unexpected classes count: {len(classes) if isinstance(classes, dict) else type(classes)}")
        return errors

    # 2. Hygiene checks on EVERY class and EVERY molecule (ASCII, no salts, no super-classes)
    for ui, entry in classes.items():
        if not re.match(r"^D\d{6,}$", ui):
            errors.append(f"[HYGIENE] Invalid MeSH UI key: {ui}")
        mols = entry.get("molecules", [])
        if not mols or len(mols) > MAX_INN_PER_CLASS:
            errors.append(f"[HYGIENE] Class {ui} ({entry.get('meshLabel')}) violates size cap: {len(mols)}")
        seen_inns: set[str] = set()
        seen_aliases: set[str] = set()
        is_cytokine_inhib_class = entry.get("classType") == "cytokine_target_inhibitors"
        for m in mols:
            inn = m.get("inn", "")
            if not inn or len(inn) < 4 or NON_ASCII_RE.search(inn) or not ASCII_INN_RE.match(inn):
                errors.append(f"[HYGIENE] Non-ASCII, too short (<4) or invalid INN in {ui}: {inn!r}")
            if inn in NON_CLINICAL_GENERIC_TOKENS or LATIN_BOTANICAL_OR_EXCIPIENT_RE.search(inn):
                errors.append(f"[HYGIENE] Generic/truncated/botanical/excipient token in {ui}: {inn!r}")
            if "(" in inn or ")" in inn:
                errors.append(f"[HYGIENE] Parenthetical/polymer fragment in {ui}: {inn!r}")
            if inn in seen_inns:
                errors.append(f"[HYGIENE] Duplicate INN in {ui}: {inn!r}")
            seen_inns.add(inn)
            tokens = inn.split()
            is_inorganic_or_ester = (
                tokens[0] in INORGANIC_OR_ESTER_HEAD_WORDS
                and tokens[-1] in INORGANIC_ANION_WORDS
            )
            if len(tokens) > 1 and (
                (tokens[-1] in CHEMICAL_SALT_WORDS and tokens[-1] != "acid" and not is_inorganic_or_ester)
                or tokens[0] in LEADING_COUNTERION_WORDS
                or tokens[-1].endswith("hydrate")
            ):
                errors.append(f"[HYGIENE] Residual chemical salt/hydrate/counter-ion in {ui}: {inn!r}")
            if is_cytokine_inhib_class:
                m_atc5 = m.get("atc5", [])
                if not any(isinstance(c, str) and c.startswith("L04AC") for c in m_atc5):
                    errors.append(f"[HYGIENE] Non-L04AC molecule {inn!r} (atc5={m_atc5}) in cytokine_target_inhibitors class {ui}")
            if m.get("status") not in ("monotherapy", "combination_only"):
                errors.append(f"[HYGIENE] Invalid status in {ui}/{inn}: {m.get('status')!r}")
            for alias in m.get("aliases", []):
                if NON_ASCII_RE.search(alias) or not ASCII_INN_RE.match(alias) or len(alias) < 6 or len(alias) > 24:
                    errors.append(f"[HYGIENE] Invalid alias in {ui}/{inn}: {alias!r}")
                seen_aliases.add(alias)
        for intl_inn in entry.get("internationalInns", []):
            if not is_valid_inn_term(intl_inn) or intl_inn in seen_inns or intl_inn in seen_aliases:
                errors.append(f"[HYGIENE] Invalid or duplicate international INN in {ui}: {intl_inn!r}")

    # 2b. Validate excludedSuperclasses & atc4Classes structure if present
    excl_super = artifact.get("excludedSuperclasses", {})
    if excl_super is not None:
        if not isinstance(excl_super, dict):
            errors.append("[SCHEMA] excludedSuperclasses must be a dict")
        else:
            for ui, info in excl_super.items():
                if not re.match(r"^D\d{6,}$", ui):
                    errors.append(f"[HYGIENE] Invalid excludedSuperclasses UI key: {ui}")
                is_curated_super = isinstance(info, dict) and info.get("reason") == "curated_superclass"
                count_val = int(info.get("count", 0)) if isinstance(info, dict) else -1
                if (
                    not isinstance(info, dict)
                    or not info.get("meshLabel")
                    or (not is_curated_super and count_val <= MAX_INN_PER_CLASS)
                    or (is_curated_super and count_val < 0)
                ):
                    errors.append(f"[HYGIENE] Invalid excludedSuperclasses entry for {ui}: {info!r}")

    atc4_classes = artifact.get("atc4Classes", {})
    if atc4_classes is not None:
        if not isinstance(atc4_classes, dict):
            errors.append("[SCHEMA] atc4Classes must be a dict")
        else:
            for code, entry in atc4_classes.items():
                if not re.match(r"^[A-Z]\d{2}[A-Z]{2}$", code):
                    errors.append(f"[HYGIENE] Invalid atc4Classes key: {code}")
                if not isinstance(entry, dict) or not entry.get("molecules"):
                    errors.append(f"[HYGIENE] Empty atc4Classes entry: {code}")
                else:
                    a4_fr = {m.get("inn", "") for m in entry.get("molecules", [])}
                    a4_fr_aliases = {al for m in entry.get("molecules", []) for al in m.get("aliases", [])}
                    for intl_inn in entry.get("internationalInns", []):
                        if not is_valid_inn_term(intl_inn) or intl_inn in a4_fr or intl_inn in a4_fr_aliases:
                            errors.append(
                                f"[HYGIENE] Invalid or duplicate international INN in ATC4:{code}: {intl_inn!r}"
                            )

    # 3. Volumetric drift guard (±10% vs previous snapshot if present)
    if previous_artifact_path and previous_artifact_path.exists():
        prev = json.loads(previous_artifact_path.read_text(encoding="utf-8"))
        prev_classes = len(prev.get("classes", {}))
        curr_classes = len(classes)
        if prev_classes > 0:
            drift = abs(curr_classes - prev_classes) / prev_classes
            if drift > max_drift_ratio:
                errors.append(
                    f"[DRIFT] Class count drifted by {drift:.1%} ({prev_classes} -> {curr_classes}, max {max_drift_ratio:.0%})"
                )
        prev_inns = int(prev.get("stats", {}).get("uniqueMarketedInnsCovered", 0))
        curr_inns = int(artifact.get("stats", {}).get("uniqueMarketedInnsCovered", 0))
        if prev_inns > 0:
            inn_drift = abs(curr_inns - prev_inns) / prev_inns
            if inn_drift > max_drift_ratio:
                errors.append(
                    f"[DRIFT] Covered INN count drifted by {inn_drift:.1%} ({prev_inns} -> {curr_inns}, max {max_drift_ratio:.0%})"
                )

    # 4. Golden Set sentinel classes
    if golden_set_path.exists():
        golden = json.loads(golden_set_path.read_text(encoding="utf-8"))
        for rule in golden.get("sentinels", []):
            ui = rule["meshUi"]
            label = rule.get("name", ui)
            entry = classes.get(ui)
            if rule.get("mustBeExcludedAsSuperclass") or rule.get("mustBeExcluded"):
                if entry is not None:
                    reason = "super-class" if rule.get("mustBeExcludedAsSuperclass") else "non-therapeutic / excluded class"
                    errors.append(f"[GOLDEN] Class {ui} ({label}) should be excluded ({reason})")
                if rule.get("mustBeExcludedAsSuperclass") and ui not in (excl_super or {}):
                    errors.append(f"[GOLDEN] Class {ui} ({label}) missing from excludedSuperclasses")
                continue
            if entry is None:
                errors.append(f"[GOLDEN] Missing sentinel class {ui} ({label})")
                continue
            inns = {m["inn"] for m in entry["molecules"]}
            intl_inns = set(entry.get("internationalInns", []))
            aliases_map = {m["inn"]: set(m.get("aliases", [])) for m in entry["molecules"]}
            for req_inn in rule.get("mustInclude", []):
                if req_inn not in inns:
                    errors.append(f"[GOLDEN] {ui} ({label}) missing required INN: {req_inn!r} (got {sorted(inns)})")
            for forb_inn in rule.get("mustExclude", []):
                if forb_inn in inns:
                    errors.append(f"[GOLDEN] {ui} ({label}) contains forbidden INN: {forb_inn!r}")
            for req_intl in rule.get("mustIncludeIntl", []):
                if req_intl not in intl_inns:
                    errors.append(
                        f"[GOLDEN] {ui} ({label}) missing required international INN: {req_intl!r} (got {sorted(intl_inns)})"
                    )
            for forb_intl in rule.get("mustExcludeIntl", []):
                if forb_intl in intl_inns:
                    errors.append(
                        f"[GOLDEN] {ui} ({label}) contains forbidden international INN: {forb_intl!r}"
                    )
            if "exactInns" in rule:
                expected = set(rule["exactInns"])
                if inns != expected:
                    errors.append(
                        f"[GOLDEN] {ui} ({label}) exact INN mismatch: expected {sorted(expected)}, got {sorted(inns)}"
                    )
            for inn_key, expected_aliases in rule.get("expectedAliases", {}).items():
                actual_aliases = aliases_map.get(inn_key, set())
                for ea in expected_aliases:
                    if ea not in actual_aliases:
                        errors.append(
                            f"[GOLDEN] {ui} ({label}) missing expected alias {ea!r} on {inn_key!r} (got {sorted(actual_aliases)})"
                        )
            if "minCount" in rule and len(inns) < rule["minCount"]:
                errors.append(f"[GOLDEN] {ui} ({label}) has {len(inns)} INNs (< minCount {rule['minCount']})")
            if "maxCount" in rule and len(inns) > rule["maxCount"]:
                errors.append(f"[GOLDEN] {ui} ({label}) has {len(inns)} INNs (> maxCount {rule['maxCount']})")

    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Build & audit ANSM/BDPM × NLM MeSH pharmacological INN index.")
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("src/data/bdpm-mesh-inn-index.json"),
        help="Output JSON path",
    )
    parser.add_argument(
        "--golden-set",
        type=Path,
        default=Path("scripts/pharma/golden_set.json"),
        help="Golden set JSON path",
    )
    parser.add_argument(
        "--overrides",
        type=Path,
        default=Path("scripts/pharma/curated_overrides.json"),
        help="Declarative curated_overrides.json path (<= 30 entries)",
    )
    parser.add_argument(
        "--previous",
        type=Path,
        default=None,
        help="Previous snapshot JSON for ±10%% volumetric drift check",
    )
    parser.add_argument(
        "--cache-dir",
        type=Path,
        default=Path("scripts/pharma/.cache"),
        help="Local cache directory for downloaded source files",
    )
    parser.add_argument(
        "--rxnorm-cache",
        type=Path,
        default=Path("scripts/pharma/rxnorm_inn_usan.json"),
        help="Path for versioned incremental rxnorm_inn_usan.json cache (defaults to scripts/pharma/rxnorm_inn_usan.json)",
    )
    parser.add_argument("--no-cache", action="store_true", help="Disable local cache")
    parser.add_argument("--refresh", action="store_true", help="Force re-download of BDPM/SMT/MeSH source files (preserves RxNorm cache)")
    parser.add_argument("--refresh-rxnorm", action="store_true", help="Force full re-query of NLM RxNorm cache")
    parser.add_argument("--offline", action="store_true", help="Do not call NLM RxNorm REST API (use cached rxnorm_inn_usan.json only)")
    parser.add_argument("--mesh-year", type=int, default=None, help="Explicit NLM MeSH XML year (e.g. 2026)")
    parser.add_argument("--skip-golden", action="store_true", help="Skip Golden Set assertions (for initial exploration)")
    parser.add_argument("--audit-report", action="store_true", help="Print detailed coverage audit report")
    args = parser.parse_args()

    cache_dir = None if args.no_cache else args.cache_dir
    rxnorm_cache_path = args.rxnorm_cache

    print("[1/6] Discovering official source versions...", flush=True)
    atc_ver, atc_date = discover_latest_smt_version("terminologie-atc", cache_dir, args.refresh)
    sms_ver, sms_date = discover_latest_smt_version("terminologie-sms", cache_dir, args.refresh)
    mesh_year = discover_nlm_mesh_year(args.mesh_year, cache_dir, args.refresh)
    print(f"      ANS SMT ATC={atc_ver}, SMS={sms_ver}, NLM MeSH={mesh_year}", flush=True)

    print("[2/6] Loading ANSM/BDPM active marketed specialties...", flush=True)
    bdpm_substances, bdpm_stats = load_bdpm_active_substances(cache_dir, args.refresh)
    print(
        f"      BDPM: {bdpm_stats['marketedCisWithActivePresentation']} active marketed CIS -> "
        f"{bdpm_stats['distinctFrSubstances']} distinct FR substances "
        f"({bdpm_stats['monotherapyFrSubstances']} mono, {bdpm_stats['combinationOnlyFrSubstances']} combo-only)",
        flush=True,
    )

    print("[3/6] Loading ANS SMT WHO ATC + EMA SMS (FR -> English WHO INN)...", flush=True)
    atc_data = load_smt_atc(atc_ver, cache_dir, args.refresh)
    sms_data = load_smt_sms(sms_ver, cache_dir, args.refresh)
    bdpm_inns, join_stats = resolve_bdpm_to_english_inn(bdpm_substances, atc_data, sms_data)
    print(
        f"      Joined: {join_stats['distinctEnglishInns']} distinct English INNs "
        f"({join_stats['joinRatePercent']}% of BDPM FR substances)",
        flush=True,
    )

    curated_overrides = load_curated_overrides(args.overrides)
    override_errors = validate_curated_overrides(curated_overrides, bdpm_inns=bdpm_inns, atc_labels=atc_data["atcLabels"])
    if override_errors:
        print(f"\n[OVERRIDES VALIDATION FAILED] {len(override_errors)} error(s):", file=sys.stderr)
        for err in override_errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print("[4/6] Resolving NLM RxNorm WHO INN <-> USAN pivot (tty=IN, incremental cache)...", flush=True)
    candidate_rxnorm_terms: set[str] = set(bdpm_inns.keys())
    for raw_list in atc_data.get("atc5InnsByAtc4", {}).values():
        for raw_inn in raw_list:
            cleaned = strip_english_salts(raw_inn) or raw_inn
            if is_valid_inn_term(cleaned):
                candidate_rxnorm_terms.add(cleaned)
    rxnorm_cache, rxnorm_stats = load_or_populate_rxnorm_cache(
        sorted(candidate_rxnorm_terms),
        rxnorm_cache_path,
        offline=args.offline,
        force_refresh_rxnorm=args.refresh_rxnorm,
    )
    print(
        f"      RxNorm: {rxnorm_stats['requestedTerms']} terms "
        f"(cacheHits={rxnorm_stats['cacheHits']}, apiQueried={rxnorm_stats['apiQueried']}, "
        f"offlineSkipped={rxnorm_stats['offlineSkipped']}, {rxnorm_stats['elapsedSeconds']}s)",
        flush=True,
    )

    print(f"[5/6] Loading NLM MeSH XML {mesh_year} (pa + desc + supp) & intersecting...", flush=True)
    nlm_data = load_nlm_mesh_classes(mesh_year, cache_dir, args.refresh)
    sources_meta = {
        "bdpm": {
            "url": BDPM_BASE_URL,
            "files": ["CIS_bdpm.txt", "CIS_CIP_bdpm.txt", "CIS_COMPO_bdpm.txt"],
        },
        "ansSmtAtc": {"terminologyId": "terminologie-atc", "version": atc_ver, "publishedDate": atc_date},
        "ansSmtSms": {"terminologyId": "terminologie-sms", "version": sms_ver, "publishedDate": sms_date},
        "nlmMesh": {
            "year": mesh_year,
            "url": NLM_XML_BASE_URL,
            "files": [f"pa{mesh_year}.xml", f"desc{mesh_year}.gz", f"supp{mesh_year}.gz"],
        },
        "nlmRxNorm": {
            "url": f"https://{RXNORM_HOST}/REST",
            "tty": "IN",
            "purpose": "WHO INN <-> USAN alias normalization & RxCUI deduplication",
        },
    }
    artifact, audit_meta = build_index(
        bdpm_inns,
        atc_data,
        nlm_data,
        sources_meta,
        rxnorm_cache=rxnorm_cache,
        curated_overrides=curated_overrides,
    )

    compact_json = json.dumps(artifact, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    gzipped_json = gzip.compress(compact_json, compresslevel=9)
    print(
        f"      Built: {artifact['stats']['totalClasses']} MeSH classes "
        f"({artifact['stats']['paClasses']} PA, {artifact['stats']['chemicalTreeClasses']} tree, "
        f"{artifact['stats']['cytokineTargetClasses']} cytokine), "
        f"{artifact['stats']['atc4ClassesCount']} ATC4, "
        f"{artifact['stats']['uniqueMarketedInnsCovered']} FR INNs, "
        f"{artifact['stats']['uniqueMoleculesWithAliases']} with USAN/short aliases, "
        f"raw={len(compact_json):,} B, gzip={len(gzipped_json):,} B",
        flush=True,
    )

    if audit_meta.get("obsoleteOverrideWarnings"):
        print(f"      [WARN] {len(audit_meta['obsoleteOverrideWarnings'])} obsolete override exclusion(s):", flush=True)
        for warn in audit_meta["obsoleteOverrideWarnings"]:
            print(f"        - {warn}", flush=True)

    print("[6/6] Running circuit-breaker validation...", flush=True)
    golden_path = Path("__none__") if args.skip_golden else args.golden_set
    errors = run_circuit_breaker(artifact, golden_path, args.previous, overrides_path=args.overrides)

    if args.audit_report:
        print("\n================ AUDIT SUMMARY ================")
        print(json.dumps({
            "bdpm": bdpm_stats,
            "frToInnJoin": join_stats,
            "rxnorm": rxnorm_stats,
            "meshIntersection": audit_meta,
            "artifactStats": artifact["stats"],
            "rawBytes": len(compact_json),
            "gzipBytes": len(gzipped_json),
        }, ensure_ascii=False, indent=2))

    if errors:
        print(f"\n[CIRCUIT-BREAKER FAILED] {len(errors)} error(s):", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(compact_json)
    print(f"[OK] Circuit-breaker passed. Artifact written to {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
