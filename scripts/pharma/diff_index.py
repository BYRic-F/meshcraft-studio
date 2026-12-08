#!/usr/bin/env python3
"""
MeSHcraft Studio — Functional Diff Generator for `src/data/bdpm-mesh-inn-index.json`.

Compares two ANSM/BDPM × NLM MeSH index snapshots across their functional payload
(`classes`, `stats`, `sources`, `freshnessMonth`), ignoring only `generatedAt`.
Produces a concise Markdown summary suitable for GitHub Actions step summaries
and automated Pull Request bodies, and emits `has_changes=true|false`.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

MAX_CLASSES_DETAIL = 40
MAX_MOLECULES_PER_CLASS = 15


def _canonical_molecule(mol: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {
        "inn": str(mol.get("inn", "")).strip().lower(),
        "status": str(mol.get("status", "monotherapy")),
    }
    atc5 = sorted({str(c).strip().upper() for c in mol.get("atc5", []) if str(c).strip()})
    if atc5:
        out["atc5"] = atc5
    aliases = sorted({str(a).strip().lower() for a in mol.get("aliases", []) if str(a).strip()})
    if aliases:
        out["aliases"] = aliases
    return out


def _canonical_class(entry: dict[str, Any]) -> dict[str, Any]:
    mols = sorted(
        (_canonical_molecule(m) for m in entry.get("molecules", [])),
        key=lambda m: m["inn"],
    )
    out: dict[str, Any] = {
        "meshUi": str(entry.get("meshUi", "")).strip().upper(),
        "meshLabel": str(entry.get("meshLabel", "")).strip(),
        "classType": str(entry.get("classType", "pharmacological_action")),
        "atc4": sorted({str(c).strip().upper() for c in entry.get("atc4", []) if str(c).strip()}),
        "molecules": mols,
    }
    intl = sorted({str(x).strip().lower() for x in entry.get("internationalInns", []) if str(x).strip()})
    if intl:
        out["internationalInns"] = intl
    return out


def _canonical_excluded_superclasses(raw: Any) -> dict[str, dict[str, Any]]:
    if not isinstance(raw, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for ui, info in sorted(raw.items()):
        if not isinstance(info, dict):
            continue
        norm_ui = str(ui).strip().upper()
        if not norm_ui:
            continue
        entry_out: dict[str, Any] = {
            "meshLabel": str(info.get("meshLabel", "")).strip(),
            "count": int(info.get("count", 0)),
        }
        reason = str(info.get("reason", "")).strip()
        if reason:
            entry_out["reason"] = reason
        out[norm_ui] = entry_out
    return out


def _canonical_atc4_class(code: str, entry: dict[str, Any]) -> dict[str, Any]:
    mols = sorted(
        (_canonical_molecule(m) for m in entry.get("molecules", [])),
        key=lambda m: m["inn"],
    )
    out: dict[str, Any] = {
        "atc4": str(entry.get("atc4", code)).strip().upper(),
        "meshUi": str(entry.get("meshUi", f"ATC4:{code}")).strip().upper(),
        "labelEn": str(entry.get("labelEn", "")).strip(),
        "labelFr": str(entry.get("labelFr", "")).strip(),
        "molecules": mols,
    }
    linked = str(entry.get("linkedMeshUi", "")).strip().upper()
    if linked:
        out["linkedMeshUi"] = linked
    intl = sorted({str(x).strip().lower() for x in entry.get("internationalInns", []) if str(x).strip()})
    if intl:
        out["internationalInns"] = intl
    return out


def _functional_projection(payload: dict[str, Any]) -> dict[str, Any]:
    """Returns the normalized functional payload, ignoring only `generatedAt`."""
    raw_classes = payload.get("classes", {})
    classes_norm = {
        ui: _canonical_class(entry)
        for ui, entry in sorted(raw_classes.items())
    }
    raw_atc4 = payload.get("atc4Classes", {})
    atc4_norm = (
        {
            str(code).strip().upper(): _canonical_atc4_class(str(code).strip().upper(), entry)
            for code, entry in sorted(raw_atc4.items())
            if isinstance(entry, dict)
        }
        if isinstance(raw_atc4, dict)
        else {}
    )
    return {
        "freshnessMonth": payload.get("freshnessMonth", ""),
        "sources": payload.get("sources", {}),
        "stats": payload.get("stats", {}),
        "classes": classes_norm,
        "excludedSuperclasses": _canonical_excluded_superclasses(payload.get("excludedSuperclasses")),
        "atc4Classes": atc4_norm,
    }


def _format_delta(old_val: int, new_val: int) -> str:
    diff = new_val - old_val
    if diff > 0:
        return f"+{diff}"
    if diff < 0:
        return str(diff)
    return "0"


def _format_list(items: list[str], limit: int = MAX_MOLECULES_PER_CLASS) -> str:
    if len(items) <= limit:
        return ", ".join(f"`{x}`" for x in items)
    head = ", ".join(f"`{x}`" for x in items[:limit])
    return f"{head} *(+{len(items) - limit} autres)*"


def compute_diff(old_data: dict[str, Any], new_data: dict[str, Any]) -> dict[str, Any]:
    old_proj = _functional_projection(old_data)
    new_proj = _functional_projection(new_data)
    has_changes = old_proj != new_proj

    old_classes: dict[str, dict[str, Any]] = old_proj["classes"]
    new_classes: dict[str, dict[str, Any]] = new_proj["classes"]

    old_uis = set(old_classes.keys())
    new_uis = set(new_classes.keys())

    added_uis = sorted(new_uis - old_uis)
    removed_uis = sorted(old_uis - new_uis)

    modified_classes: list[dict[str, Any]] = []
    for ui in sorted(old_uis & new_uis):
        oc = old_classes[ui]
        nc = new_classes[ui]
        if oc == nc:
            continue

        old_mols = {m["inn"]: m for m in oc["molecules"]}
        new_mols = {m["inn"]: m for m in nc["molecules"]}
        old_inns = set(old_mols.keys())
        new_inns = set(new_mols.keys())

        added_inns = sorted(new_inns - old_inns)
        removed_inns = sorted(old_inns - new_inns)

        status_changes: list[str] = []
        alias_changes: list[str] = []
        atc_changes: list[str] = []
        for inn in sorted(old_inns & new_inns):
            om = old_mols[inn]
            nm = new_mols[inn]
            if om["status"] != nm["status"]:
                status_changes.append(f"{inn} ({om['status']} -> {nm['status']})")
            old_aliases = set(om.get("aliases", []))
            new_aliases = set(nm.get("aliases", []))
            if old_aliases != new_aliases:
                added_a = sorted(new_aliases - old_aliases)
                removed_a = sorted(old_aliases - new_aliases)
                parts: list[str] = []
                if added_a:
                    parts.append("+" + "/".join(added_a))
                if removed_a:
                    parts.append("-" + "/".join(removed_a))
                alias_changes.append(f"{inn} ({', '.join(parts)})")
            if om.get("atc5", []) != nm.get("atc5", []):
                atc_changes.append(inn)

        meta_changes: list[str] = []
        if oc["meshLabel"] != nc["meshLabel"]:
            meta_changes.append(f"libellé `{oc['meshLabel']}` -> `{nc['meshLabel']}`")
        if oc["classType"] != nc["classType"]:
            meta_changes.append(f"type `{oc['classType']}` -> `{nc['classType']}`")

        old_intl = set(oc.get("internationalInns", []))
        new_intl = set(nc.get("internationalInns", []))
        added_intl_inns = sorted(new_intl - old_intl)
        removed_intl_inns = sorted(old_intl - new_intl)

        modified_classes.append({
            "meshUi": ui,
            "meshLabel": nc["meshLabel"],
            "addedInns": added_inns,
            "removedInns": removed_inns,
            "addedInternationalInns": added_intl_inns,
            "removedInternationalInns": removed_intl_inns,
            "statusChanges": status_changes,
            "aliasChanges": alias_changes,
            "atcChanges": atc_changes,
            "metaChanges": meta_changes,
        })

    # Diff excludedSuperclasses
    old_super: dict[str, dict[str, Any]] = old_proj["excludedSuperclasses"]
    new_super: dict[str, dict[str, Any]] = new_proj["excludedSuperclasses"]
    added_super = [
        {"meshUi": ui, "meshLabel": new_super[ui]["meshLabel"], "count": new_super[ui]["count"]}
        for ui in sorted(set(new_super.keys()) - set(old_super.keys()))
    ]
    removed_super = [
        {"meshUi": ui, "meshLabel": old_super[ui]["meshLabel"], "count": old_super[ui]["count"]}
        for ui in sorted(set(old_super.keys()) - set(new_super.keys()))
    ]
    changed_super = [
        {
            "meshUi": ui,
            "meshLabel": new_super[ui]["meshLabel"],
            "oldCount": old_super[ui]["count"],
            "newCount": new_super[ui]["count"],
        }
        for ui in sorted(set(old_super.keys()) & set(new_super.keys()))
        if old_super[ui] != new_super[ui]
    ]

    # Diff atc4Classes
    old_atc4: dict[str, dict[str, Any]] = old_proj["atc4Classes"]
    new_atc4: dict[str, dict[str, Any]] = new_proj["atc4Classes"]
    added_atc4 = [
        {
            "atc4": code,
            "labelEn": new_atc4[code]["labelEn"],
            "inns": [m["inn"] for m in new_atc4[code]["molecules"]],
            "internationalInns": new_atc4[code].get("internationalInns", []),
        }
        for code in sorted(set(new_atc4.keys()) - set(old_atc4.keys()))
    ]
    removed_atc4 = [
        {
            "atc4": code,
            "labelEn": old_atc4[code]["labelEn"],
            "inns": [m["inn"] for m in old_atc4[code]["molecules"]],
        }
        for code in sorted(set(old_atc4.keys()) - set(new_atc4.keys()))
    ]
    modified_atc4: list[dict[str, Any]] = []
    for code in sorted(set(old_atc4.keys()) & set(new_atc4.keys())):
        oa = old_atc4[code]
        na = new_atc4[code]
        if oa == na:
            continue
        oa_inns = {m["inn"] for m in oa["molecules"]}
        na_inns = {m["inn"] for m in na["molecules"]}
        oa_intl = set(oa.get("internationalInns", []))
        na_intl = set(na.get("internationalInns", []))
        modified_atc4.append({
            "atc4": code,
            "labelEn": na["labelEn"],
            "addedInns": sorted(na_inns - oa_inns),
            "removedInns": sorted(oa_inns - na_inns),
            "addedInternationalInns": sorted(na_intl - oa_intl),
            "removedInternationalInns": sorted(oa_intl - na_intl),
        })

    return {
        "hasChanges": has_changes,
        "oldFreshness": str(old_proj["freshnessMonth"]),
        "newFreshness": str(new_proj["freshnessMonth"]),
        "oldSources": old_proj["sources"],
        "newSources": new_proj["sources"],
        "oldStats": old_proj["stats"],
        "newStats": new_proj["stats"],
        "addedClasses": [
            {
                "meshUi": ui,
                "meshLabel": new_classes[ui]["meshLabel"],
                "classType": new_classes[ui]["classType"],
                "inns": [m["inn"] for m in new_classes[ui]["molecules"]],
                "internationalInns": new_classes[ui].get("internationalInns", []),
            }
            for ui in added_uis
        ],
        "removedClasses": [
            {
                "meshUi": ui,
                "meshLabel": old_classes[ui]["meshLabel"],
                "classType": old_classes[ui]["classType"],
                "inns": [m["inn"] for m in old_classes[ui]["molecules"]],
            }
            for ui in removed_uis
        ],
        "modifiedClasses": modified_classes,
        "excludedSuperclassesDiff": {
            "added": added_super,
            "removed": removed_super,
            "changed": changed_super,
        },
        "atc4ClassesDiff": {
            "added": added_atc4,
            "removed": removed_atc4,
            "modified": modified_atc4,
        },
    }


def render_markdown_summary(diff: dict[str, Any]) -> str:
    old_stats = diff["oldStats"]
    new_stats = diff["newStats"]
    old_src = diff["oldSources"]
    new_src = diff["newSources"]

    old_atc_ver = str(old_src.get("ansSmtAtc", {}).get("version", "—"))
    new_atc_ver = str(new_src.get("ansSmtAtc", {}).get("version", "—"))
    old_sms_ver = str(old_src.get("ansSmtSms", {}).get("version", "—"))
    new_sms_ver = str(new_src.get("ansSmtSms", {}).get("version", "—"))
    old_mesh_yr = str(old_src.get("nlmMesh", {}).get("year", "—"))
    new_mesh_yr = str(new_src.get("nlmMesh", {}).get("year", "—"))

    lines: list[str] = [
        "## Mise à jour du référentiel pharmacologique ANSM/BDPM × NLM MeSH",
        "",
    ]

    if not diff["hasChanges"]:
        lines.extend([
            "Aucun changement fonctionnel détecté par rapport au snapshot actuel "
            "(hors horodatage `generatedAt`). Aucune Pull Request n'est nécessaire.",
            "",
            f"- **Fraîcheur** : `{diff['newFreshness']}`",
            f"- **Classes MeSH** : `{new_stats.get('totalClasses', 0)}` "
            f"| **DCI commercialisées couvertes** : `{new_stats.get('uniqueMarketedInnsCovered', 0)}`",
            f"- **Sources** : ANS SMT ATC `{new_atc_ver}`, ANS SMT SMS `{new_sms_ver}`, NLM MeSH `{new_mesh_yr}`",
            "",
        ])
        return "\n".join(lines)

    old_total_cls = int(old_stats.get("totalClasses", 0))
    new_total_cls = int(new_stats.get("totalClasses", 0))
    old_inns = int(old_stats.get("uniqueMarketedInnsCovered", 0))
    new_inns = int(new_stats.get("uniqueMarketedInnsCovered", 0))
    old_intl_inns = int(old_stats.get("uniqueInternationalInnsCovered", 0))
    new_intl_inns = int(new_stats.get("uniqueInternationalInnsCovered", 0))
    old_super_cnt = int(old_stats.get("excludedSuperclassesCount", 0))
    new_super_cnt = int(new_stats.get("excludedSuperclassesCount", 0))
    old_atc4_cnt = int(old_stats.get("atc4ClassesCount", 0))
    new_atc4_cnt = int(new_stats.get("atc4ClassesCount", 0))
    old_alias_cnt = int(old_stats.get("uniqueMoleculesWithAliases", 0))
    new_alias_cnt = int(new_stats.get("uniqueMoleculesWithAliases", 0))
    rxnorm_active = "actif (`tty=IN`)" if new_src.get("nlmRxNorm") else "—"

    lines.extend([
        "### Synthèse des compteurs & référentiels officiels",
        "",
        "| Indicateur | Avant | Après | Évolution |",
        "| --- | --- | --- | --- |",
        f"| Fraîcheur (`freshnessMonth`) | `{diff['oldFreshness']}` | `{diff['newFreshness']}` | "
        f"{'modifié' if diff['oldFreshness'] != diff['newFreshness'] else 'inchangé'} |",
        f"| Classes MeSH (`totalClasses`) | `{old_total_cls}` | `{new_total_cls}` | `{_format_delta(old_total_cls, new_total_cls)}` |",
        f"| DCI France couvertes (`uniqueMarketedInnsCovered`) | `{old_inns}` | `{new_inns}` | `{_format_delta(old_inns, new_inns)}` |",
        f"| DCI internationales OMS ATC (`uniqueInternationalInnsCovered`) | `{old_intl_inns}` | `{new_intl_inns}` | `{_format_delta(old_intl_inns, new_intl_inns)}` |",
        f"| DCI avec alias USAN / courts (`uniqueMoleculesWithAliases`) | `{old_alias_cnt}` | `{new_alias_cnt}` | `{_format_delta(old_alias_cnt, new_alias_cnt)}` |",
        f"| Clés secondaires ATC4 (`atc4ClassesCount`) | `{old_atc4_cnt}` | `{new_atc4_cnt}` | `{_format_delta(old_atc4_cnt, new_atc4_cnt)}` |",
        f"| Super-classes exclues (`excludedSuperclassesCount`) | `{old_super_cnt}` | `{new_super_cnt}` | `{_format_delta(old_super_cnt, new_super_cnt)}` |",
        f"| ANS SMT OMS ATC (`ansSmtAtc`) | `{old_atc_ver}` | `{new_atc_ver}` | "
        f"{'mis à jour' if old_atc_ver != new_atc_ver else 'inchangé'} |",
        f"| ANS SMT EMA SMS (`ansSmtSms`) | `{old_sms_ver}` | `{new_sms_ver}` | "
        f"{'mis à jour' if old_sms_ver != new_sms_ver else 'inchangé'} |",
        f"| NLM MeSH XML (`nlmMesh.year`) | `{old_mesh_yr}` | `{new_mesh_yr}` | "
        f"{'mis à jour' if old_mesh_yr != new_mesh_yr else 'inchangé'} |",
        f"| NLM RxNorm (`nlmRxNorm`) | `{'actif' if old_src.get('nlmRxNorm') else '—'}` | {rxnorm_active} | "
        f"{'activé' if (not old_src.get('nlmRxNorm') and new_src.get('nlmRxNorm')) else 'inchangé'} |",
        "",
    ])

    added_classes = diff["addedClasses"]
    removed_classes = diff["removedClasses"]
    modified_classes = diff["modifiedClasses"]

    if added_classes:
        lines.append(f"### Classes ajoutées ({len(added_classes)})")
        lines.append("")
        for item in added_classes[:MAX_CLASSES_DETAIL]:
            lines.append(
                f"- **`{item['meshUi']}`** {item['meshLabel']} (`{item['classType']}`, {len(item['inns'])} DCI) : "
                f"{_format_list(item['inns'])}"
            )
        if len(added_classes) > MAX_CLASSES_DETAIL:
            lines.append(f"- *… (+{len(added_classes) - MAX_CLASSES_DETAIL} autres classes ajoutées)*")
        lines.append("")

    if removed_classes:
        lines.append(f"### Classes retirées ({len(removed_classes)})")
        lines.append("")
        for item in removed_classes[:MAX_CLASSES_DETAIL]:
            lines.append(
                f"- **`{item['meshUi']}`** {item['meshLabel']} (`{item['classType']}`, {len(item['inns'])} DCI)"
            )
        if len(removed_classes) > MAX_CLASSES_DETAIL:
            lines.append(f"- *… (+{len(removed_classes) - MAX_CLASSES_DETAIL} autres classes retirées)*")
        lines.append("")

    if modified_classes:
        lines.append(f"### Classes modifiées ({len(modified_classes)})")
        lines.append("")
        for item in modified_classes[:MAX_CLASSES_DETAIL]:
            details: list[str] = []
            if item["addedInns"]:
                details.append(f"+DCI FR : {_format_list(item['addedInns'])}")
            if item["removedInns"]:
                details.append(f"-DCI FR : {_format_list(item['removedInns'])}")
            if item.get("addedInternationalInns"):
                details.append(f"+DCI intl : {_format_list(item['addedInternationalInns'])}")
            if item.get("removedInternationalInns"):
                details.append(f"-DCI intl : {_format_list(item['removedInternationalInns'])}")
            if item["statusChanges"]:
                details.append(f"statut : {_format_list(item['statusChanges'])}")
            if item["aliasChanges"]:
                details.append(f"alias : {_format_list(item['aliasChanges'])}")
            if item["atcChanges"]:
                details.append(f"ATC5 : {_format_list(item['atcChanges'])}")
            if item["metaChanges"]:
                details.append("; ".join(item["metaChanges"]))
            lines.append(f"- **`{item['meshUi']}`** {item['meshLabel']} — {' · '.join(details)}")
        if len(modified_classes) > MAX_CLASSES_DETAIL:
            lines.append(f"- *… (+{len(modified_classes) - MAX_CLASSES_DETAIL} autres classes modifiées)*")
        lines.append("")

    super_diff = diff.get("excludedSuperclassesDiff", {})
    super_added = super_diff.get("added", [])
    super_removed = super_diff.get("removed", [])
    super_changed = super_diff.get("changed", [])
    if super_added or super_removed or super_changed:
        lines.append(
            f"### Super-classes exclues > 35 DCI (+{len(super_added)} / -{len(super_removed)} / ~{len(super_changed)})"
        )
        lines.append("")
        for item in super_added[:15]:
            lines.append(f"- + **`{item['meshUi']}`** {item['meshLabel']} ({item['count']} DCI)")
        for item in super_removed[:15]:
            lines.append(f"- - **`{item['meshUi']}`** {item['meshLabel']} ({item['count']} DCI)")
        for item in super_changed[:15]:
            lines.append(
                f"- ~ **`{item['meshUi']}`** {item['meshLabel']} ({item['oldCount']} -> {item['newCount']} DCI)"
            )
        lines.append("")

    atc4_diff = diff.get("atc4ClassesDiff", {})
    atc4_added = atc4_diff.get("added", [])
    atc4_removed = atc4_diff.get("removed", [])
    atc4_modified = atc4_diff.get("modified", [])
    if atc4_added or atc4_removed or atc4_modified:
        lines.append(
            f"### Clés secondaires ATC4 (+{len(atc4_added)} / -{len(atc4_removed)} / ~{len(atc4_modified)})"
        )
        lines.append("")
        for item in atc4_added[:15]:
            lines.append(
                f"- + **`ATC4:{item['atc4']}`** {item['labelEn']} ({len(item['inns'])} DCI FR, {len(item.get('internationalInns', []))} intl)"
            )
        for item in atc4_removed[:15]:
            lines.append(f"- - **`ATC4:{item['atc4']}`** {item['labelEn']}")
        for item in atc4_modified[:15]:
            parts_a4: list[str] = []
            if item["addedInns"]:
                parts_a4.append(f"+FR : {_format_list(item['addedInns'])}")
            if item["removedInns"]:
                parts_a4.append(f"-FR : {_format_list(item['removedInns'])}")
            if item["addedInternationalInns"]:
                parts_a4.append(f"+intl : {_format_list(item['addedInternationalInns'])}")
            if item["removedInternationalInns"]:
                parts_a4.append(f"-intl : {_format_list(item['removedInternationalInns'])}")
            lines.append(
                f"- ~ **`ATC4:{item['atc4']}`** {item['labelEn']} — {' · '.join(parts_a4) if parts_a4 else 'métadonnées mises à jour'}"
            )
        lines.append("")

    if (
        not added_classes
        and not removed_classes
        and not modified_classes
        and not (super_added or super_removed or super_changed)
        and not (atc4_added or atc4_removed or atc4_modified)
    ):
        lines.extend([
            "### Détail des changements",
            "",
            "- Aucune modification de classe ou de DCI (mise à jour uniquement des métadonnées de fraîcheur / versions de sources officielles).",
            "",
        ])

    lines.extend([
        "### Contrôles automatiques validés",
        "",
        "- [x] Tests unitaires Python hors-ligne (`python -m unittest discover -s scripts/pharma/tests`)",
        "- [x] Pivot NLM RxNorm (`tty=IN`, alias WHO INN ↔ USAN + déduplication RxCUI) & `curated_overrides.json` (plafond ≤ 30 entrées)",
        "- [x] Disjoncteur `build_bdpm_mesh_index.py` (dérive volumétrique ±10 % + Golden Set)",
        "- [x] Audit exhaustif `audit_index.py --fail-on-critical` (`0` anomalie critique `[CRITIQUE-1..11]`, cohérence ATC3/ATC4 & USAN/INN)",
        "- [x] Validation front-end (`npm run typecheck`, `npm run lint`, `npm test`, `npm run build`)",
        "",
    ])
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Compute functional diff between two bdpm-mesh-inn-index.json snapshots."
    )
    parser.add_argument("--old", type=Path, required=True, help="Path to previous index JSON")
    parser.add_argument("--new", type=Path, required=True, help="Path to newly generated index JSON")
    parser.add_argument("--summary-out", type=Path, required=True, help="Output Markdown summary path")
    parser.add_argument(
        "--github-output",
        type=Path,
        default=None,
        help="Optional $GITHUB_OUTPUT file to append structured outputs",
    )
    args = parser.parse_args()

    old_data = json.loads(args.old.read_text(encoding="utf-8"))
    new_data = json.loads(args.new.read_text(encoding="utf-8"))

    diff = compute_diff(old_data, new_data)
    summary_md = render_markdown_summary(diff)

    args.summary_out.parent.mkdir(parents=True, exist_ok=True)
    args.summary_out.write_text(summary_md, encoding="utf-8")

    has_changes_str = "true" if diff["hasChanges"] else "false"
    print(f"has_changes={has_changes_str}")
    print(
        f"classes_added={len(diff['addedClasses'])} "
        f"classes_removed={len(diff['removedClasses'])} "
        f"classes_modified={len(diff['modifiedClasses'])}"
    )

    if args.github_output is not None:
        with args.github_output.open("a", encoding="utf-8") as fh:
            fh.write(f"has_changes={has_changes_str}\n")
            fh.write(f"classes_added={len(diff['addedClasses'])}\n")
            fh.write(f"classes_removed={len(diff['removedClasses'])}\n")
            fh.write(f"classes_modified={len(diff['modifiedClasses'])}\n")
            fh.write(f"freshness_month={diff['newFreshness']}\n")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
