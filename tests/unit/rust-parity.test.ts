import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, it, expect, beforeAll } from 'vitest';
import {
  AxisCompilationInputRust,
  CompiledAxisOutputRust,
  MeshDescriptorNodeRust,
  compileAxisBlockRust,
  compileStructuredAxisRust
} from '../../src/services/rustEngineService';
import { StructuredAxis } from '../../src/types/structuredQuery';

const RUST_CLI_BIN = path.join(
  process.cwd(),
  'rust_engine',
  'target',
  'debug',
  process.platform === 'win32' ? 'compile_axis_cli.exe' : 'compile_axis_cli'
);

function invokeRustCliBatch(inputs: readonly AxisCompilationInputRust[]): CompiledAxisOutputRust[] {
  const stdout = execFileSync(RUST_CLI_BIN, [], {
    input: JSON.stringify(inputs),
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024
  });
  return JSON.parse(stdout) as CompiledAxisOutputRust[];
}

describe('Parité stricte TS (compileAxisBlockRust) <-> Rust (compile_axis_block_rust)', () => {
  beforeAll(() => {
    if (!fs.existsSync(RUST_CLI_BIN)) {
      execFileSync(
        'cargo',
        ['build', '--offline', '--manifest-path', 'rust_engine/Cargo.toml', '--bin', 'compile_axis_cli'],
        { stdio: 'inherit' }
      );
    }
  });

  it('doit produire des sorties strictement identiques champ par champ sur les cas critiques PICO/PECO', () => {
    const payloads: AxisCompilationInputRust[] = [
      // 1. Axe mixte classe pharmacologique D27 + molécules DCI
      {
        axisRole: 'drug_inn_list',
        impliedSubheadings: [],
        descriptors: [
          {
            descriptor: 'Sodium-Glucose Transporter 2 Inhibitors',
            meshId: 'D000077203',
            allowedSubheadings: ['pharmacology', 'therapeutic use'],
            selectedSubheadings: [],
            treeNumbers: ['D27.505.519.936'],
            isPharmacologicalSubstance: false,
            noExp: false,
            isMajor: false
          },
          {
            descriptor: 'Canagliflozin',
            meshId: 'D000068896',
            allowedSubheadings: ['pharmacology', 'adverse effects'],
            selectedSubheadings: [],
            treeNumbers: ['D02.078'],
            isPharmacologicalSubstance: true,
            noExp: false,
            isMajor: false
          }
        ],
        entryTerms: ['sodium-glucose transporter 2 inhibitors', 'empagliflozin', 'dapagliflozin'],
        rawClinicalTokens: ['inhibiteurs sglt2'],
        customTruncations: []
      },
      // 2. Liste de DCI pure sans classe thérapeutique
      {
        axisRole: 'drug_inn_list',
        impliedSubheadings: [],
        descriptors: [
          {
            descriptor: 'Haloperidol',
            meshId: 'D006220',
            allowedSubheadings: ['pharmacology', 'adverse effects'],
            selectedSubheadings: [],
            treeNumbers: ['D03.383.621'],
            isPharmacologicalSubstance: true,
            noExp: false,
            isMajor: false
          },
          {
            descriptor: 'Risperidone',
            meshId: 'D018967',
            allowedSubheadings: ['pharmacology', 'adverse effects'],
            selectedSubheadings: [],
            treeNumbers: ['D03.383.621'],
            isPharmacologicalSubstance: true,
            noExp: false,
            isMajor: false
          }
        ],
        entryTerms: ['Haloperidol Decanoate', 'Metoclopramide', '4-(4-chlorophenyl)-1-butanone'],
        rawClinicalTokens: ['halopéridol', 'rispéridone'],
        customTruncations: []
      },
      // 3. Cas limite : descripteur non-substance (isPharmacologicalSubstance: false) dans une liste de molécules
      {
        axisRole: 'drug_inn_list',
        impliedSubheadings: [],
        descriptors: [
          {
            descriptor: 'Chemotherapy, Adjuvant',
            meshId: 'D002624',
            allowedSubheadings: ['methods'],
            selectedSubheadings: [],
            treeNumbers: ['E02.319.162'],
            isPharmacologicalSubstance: false,
            noExp: false,
            isMajor: false
          },
          {
            descriptor: 'Cisplatin',
            meshId: 'D002945',
            allowedSubheadings: ['pharmacology'],
            selectedSubheadings: [],
            treeNumbers: ['D01.210.375'],
            isPharmacologicalSubstance: true,
            noExp: false,
            isMajor: false
          }
        ],
        entryTerms: ['adjuvant chemotherapy', 'cisplatin'],
        rawClinicalTokens: [],
        customTruncations: []
      },
      // 4. Syndrome secondaire induit chimiquement + dominance dérivationnelle + subsomption préfixielle
      {
        axisRole: 'pathology_outcome',
        impliedSubheadings: ['chemically induced'],
        descriptors: [
          {
            descriptor: 'Parkinson Disease, Secondary',
            meshId: 'D010302',
            allowedSubheadings: ['chemically induced', 'diagnosis', 'epidemiology'],
            selectedSubheadings: [],
            treeNumbers: ['C10.228.140.079.862.500'],
            isPharmacologicalSubstance: false,
            noExp: false,
            isMajor: false
          },
          {
            descriptor: 'Parkinsonian Disorders',
            meshId: 'D020734',
            allowedSubheadings: ['chemically induced', 'drug therapy'],
            selectedSubheadings: [],
            treeNumbers: ['C10.228.140.079.862'],
            isPharmacologicalSubstance: false,
            noExp: false,
            isMajor: false
          }
        ],
        entryTerms: [
          'Secondary Parkinsonism',
          'Parkinsonism, Secondary',
          'Drug-Induced Parkinsonism',
          'Parkinsonian Syndrome',
          'Parkinsonian Syndromes'
        ],
        rawClinicalTokens: ['parkinsonisme médicamenteux'],
        customTruncations: []
      },
      // 5. Sous-rubrique canonique NLM (prevention and control) vs CENTRAL (/PC)
      {
        axisRole: 'population',
        impliedSubheadings: [],
        descriptors: [
          {
            descriptor: 'Hypertension',
            meshId: 'D006973',
            allowedSubheadings: ['therapy', 'prevention and control'],
            selectedSubheadings: ['prevention & control'],
            treeNumbers: ['C14.907.489'],
            isPharmacologicalSubstance: false,
            noExp: false,
            isMajor: false
          }
        ],
        entryTerms: ['high blood pressure'],
        rawClinicalTokens: [],
        customTruncations: []
      },
      // 6. Déduplication par préfixe des troncatures
      {
        axisRole: 'pathology_outcome',
        impliedSubheadings: [],
        descriptors: [
          {
            descriptor: 'Mortality',
            meshId: 'D009026',
            allowedSubheadings: [],
            selectedSubheadings: [],
            treeNumbers: ['N06.850.505.400'],
            isPharmacologicalSubstance: false,
            noExp: false,
            isMajor: false
          }
        ],
        entryTerms: ['Mortality', 'Mortalities', 'mortality rate'],
        rawClinicalTokens: [],
        customTruncations: ['mortal*', 'mortality*', 'mortalities*']
      },
      // 7. Déduplication Embase 'descriptor'/exp lorsque plusieurs sous-descripteurs sont actifs
      {
        axisRole: 'pathology_outcome',
        impliedSubheadings: [],
        descriptors: [
          {
            descriptor: 'Parkinson Disease, Secondary',
            meshId: 'D010302',
            allowedSubheadings: ['chemically induced', 'drug therapy'],
            selectedSubheadings: ['chemically induced', 'drug therapy'],
            treeNumbers: ['C10.228.140.079.862.500'],
            isPharmacologicalSubstance: false,
            noExp: false,
            isMajor: false
          }
        ],
        entryTerms: ['secondary parkinsonism'],
        rawClinicalTokens: [],
        customTruncations: []
      },
      // 8. Embase : troncature non-quotée, :ti,ab,kw et apostrophe interne (Alzheimer's / Parkinson's)
      {
        axisRole: 'population',
        impliedSubheadings: [],
        descriptors: [
          {
            descriptor: 'Alzheimer Disease',
            meshId: 'D000544',
            allowedSubheadings: [],
            selectedSubheadings: [],
            treeNumbers: ['C10.228.140.380.100'],
            isPharmacologicalSubstance: false,
            noExp: false,
            isMajor: false
          }
        ],
        entryTerms: ["alzheimer's disease", 'alzheimer disease', "parkinson's disease", 'parkinsonism'],
        rawClinicalTokens: [],
        customTruncations: []
      }
    ];

    const tsOutputs = payloads.map((p) => compileAxisBlockRust(p));
    const rustOutputs = invokeRustCliBatch(payloads);

    expect(rustOutputs).toHaveLength(tsOutputs.length);
    for (let i = 0; i < payloads.length; i += 1) {
      expect(tsOutputs[i]).toEqual(rustOutputs[i]);
    }
  });

  it('doit garantir une parité stricte champ par champ sur les axes structurés (P multi-groupes AND + démographie Cochrane, I mixte D27 + SCR Cxxxxxx)', () => {
    const structuredPayloads: AxisCompilationInputRust[] = [
      // 8. P multi-groupes AND avec exclusion démographique Cochrane par défaut
      {
        axisRole: 'population',
        impliedSubheadings: [],
        descriptors: [],
        entryTerms: [],
        rawClinicalTokens: [],
        customTruncations: [],
        scrTerms: [],
        interGroupOperator: 'AND',
        groups: [
          {
            id: 'p-1',
            kind: 'condition',
            descriptors: [
              {
                descriptor: 'Diabetes Mellitus, Type 2',
                meshId: 'D003924',
                allowedSubheadings: ['complications', 'drug therapy', 'epidemiology'],
                selectedSubheadings: [],
                treeNumbers: ['C18.452.394.750.149', 'C19.246.300'],
                isPharmacologicalSubstance: false,
                noExp: false,
                isMajor: false
              }
            ],
            scrTerms: [],
            freeTermsEn: ['type 2 diabetes', 'type 2 diabetes mellitus'],
            excludedByCochraneDefault: false
          },
          {
            id: 'p-2',
            kind: 'condition',
            descriptors: [
              {
                descriptor: 'Renal Insufficiency, Chronic',
                meshId: 'D051436',
                allowedSubheadings: ['complications', 'drug therapy', 'epidemiology'],
                selectedSubheadings: [],
                treeNumbers: ['C12.777.419.780.750'],
                isPharmacologicalSubstance: false,
                noExp: false,
                isMajor: false
              }
            ],
            scrTerms: [],
            freeTermsEn: ['chronic kidney disease', 'ckd'],
            excludedByCochraneDefault: false
          },
          {
            id: 'p-3',
            kind: 'demographic',
            descriptors: [
              {
                descriptor: 'Aged',
                meshId: 'D000368',
                allowedSubheadings: [],
                selectedSubheadings: [],
                treeNumbers: ['M01.060.116.100'],
                isPharmacologicalSubstance: false,
                noExp: false,
                isMajor: false
              }
            ],
            scrTerms: [],
            freeTermsEn: ['elderly', 'older adults'],
            excludedByCochraneDefault: true
          }
        ]
      },
      // 9. P multi-groupes AND avec critère démographique activé manuellement en AND
      {
        axisRole: 'population',
        impliedSubheadings: [],
        descriptors: [],
        entryTerms: [],
        rawClinicalTokens: [],
        customTruncations: [],
        scrTerms: [],
        interGroupOperator: 'AND',
        groups: [
          {
            id: 'p-af',
            kind: 'condition',
            descriptors: [
              {
                descriptor: 'Atrial Fibrillation',
                meshId: 'D001281',
                allowedSubheadings: ['complications', 'drug therapy'],
                selectedSubheadings: [],
                treeNumbers: ['C14.280.067.198'],
                isPharmacologicalSubstance: false,
                noExp: false,
                isMajor: false
              }
            ],
            scrTerms: [],
            freeTermsEn: ['atrial fibrillation'],
            excludedByCochraneDefault: false
          },
          {
            id: 'p-aged',
            kind: 'demographic',
            descriptors: [
              {
                descriptor: 'Aged',
                meshId: 'D000368',
                allowedSubheadings: [],
                selectedSubheadings: [],
                treeNumbers: ['M01.060.116.100'],
                isPharmacologicalSubstance: false,
                noExp: false,
                isMajor: false
              }
            ],
            scrTerms: [],
            freeTermsEn: ['elderly', 'aged'],
            excludedByCochraneDefault: false
          }
        ]
      },
      // 10. I mixte classe pharmacologique D27 + SCR Cxxxxxx (Empagliflozin / Dapagliflozin)
      {
        axisRole: 'generic_intervention',
        impliedSubheadings: [],
        descriptors: [],
        entryTerms: [],
        rawClinicalTokens: [],
        customTruncations: [],
        scrTerms: [],
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i-sglt2',
            kind: 'drug_class',
            descriptors: [
              {
                descriptor: 'Sodium-Glucose Transporter 2 Inhibitors',
                meshId: 'D000077203',
                allowedSubheadings: ['pharmacology', 'therapeutic use'],
                selectedSubheadings: [],
                treeNumbers: ['D27.505.519.936'],
                isPharmacologicalSubstance: false,
                noExp: false,
                isMajor: false
              }
            ],
            scrTerms: [],
            freeTermsEn: ['sglt2 inhibitors'],
            excludedByCochraneDefault: false
          },
          {
            id: 'i-empa',
            kind: 'drug_inn',
            descriptors: [],
            scrTerms: ['empagliflozin', 'BI 10773'],
            freeTermsEn: ['jardiance'],
            excludedByCochraneDefault: false
          },
          {
            id: 'i-dapa',
            kind: 'drug_inn',
            descriptors: [],
            scrTerms: ['dapagliflozin'],
            freeTermsEn: [],
            excludedByCochraneDefault: false
          }
        ]
      }
    ];

    const tsOutputs = structuredPayloads.map((p) => compileAxisBlockRust(p));
    const rustOutputs = invokeRustCliBatch(structuredPayloads);

    expect(rustOutputs).toHaveLength(tsOutputs.length);
    for (let i = 0; i < structuredPayloads.length; i += 1) {
      expect(tsOutputs[i]).toEqual(rustOutputs[i]);
    }

    expect(tsOutputs[0].pubmedClause).not.toContain('Aged');
    expect(tsOutputs[0].pubmedClause).toContain('"Diabetes Mellitus, Type 2"[Mesh]');
    expect(tsOutputs[0].pubmedClause).toContain(') AND (');
    expect(tsOutputs[0].pubmedClause).toContain('"Renal Insufficiency, Chronic"[Mesh]');

    expect(tsOutputs[1].pubmedClause).toContain('"Atrial Fibrillation"[Mesh]');
    expect(tsOutputs[1].pubmedClause).toContain(') AND (');
    expect(tsOutputs[1].pubmedClause).toContain('"Aged"[Mesh]');

    expect(tsOutputs[2].meshTermsEmitted).toContain('"Sodium-Glucose Transporter 2 Inhibitors"[Mesh]');
    expect(tsOutputs[2].scrTermsEmitted).toEqual(['"empagliflozin"[nm]', '"dapagliflozin"[nm]']);
    expect(tsOutputs[2].scrTermsEmitted).not.toContain('"bi 10773"[nm]');
    expect(tsOutputs[2].tiabTermsEmitted).toContain('"empagliflozin"[tiab]');
    expect(tsOutputs[2].tiabTermsEmitted).toContain('"dapagliflozin"[tiab]');

    // Vérifie aussi compileStructuredAxisRust <-> Rust CLI sur le cas I mixte
    const structuredAxisI: StructuredAxis = {
      picoType: 'I',
      active: true,
      interGroupOperator: 'OR',
      groups: [
        {
          id: 'i-sglt2',
          labelFr: 'Inhibiteurs SGLT2',
          conceptEn: 'Sodium-Glucose Transporter 2 Inhibitors',
          kind: 'drug_class',
          meshDescriptors: ['Sodium-Glucose Transporter 2 Inhibitors'],
          scrTerms: [],
          freeTermsEn: ['sglt2 inhibitors'],
          resolutionState: 'mesh'
        },
        {
          id: 'i-empa',
          labelFr: 'Empagliflozine',
          conceptEn: 'Empagliflozin',
          kind: 'drug_inn',
          meshDescriptors: [],
          scrTerms: ['empagliflozin', 'BI 10773'],
          freeTermsEn: ['jardiance'],
          resolutionState: 'supplementary_concept',
          lockedByUser: true
        },
        {
          id: 'i-dapa',
          labelFr: 'Dapagliflozine',
          conceptEn: 'Dapagliflozin',
          kind: 'drug_inn',
          meshDescriptors: [],
          scrTerms: ['dapagliflozin'],
          freeTermsEn: [],
          resolutionState: 'supplementary_concept',
          lockedByUser: true
        }
      ]
    };
    const metaMap = new Map<string, MeshDescriptorNodeRust>([
      [
        'Sodium-Glucose Transporter 2 Inhibitors',
        {
          descriptor: 'Sodium-Glucose Transporter 2 Inhibitors',
          meshId: 'D000077203',
          allowedSubheadings: ['pharmacology', 'therapeutic use'],
          selectedSubheadings: [],
          treeNumbers: ['D27.505.519.936'],
          isPharmacologicalSubstance: false,
          noExp: false,
          isMajor: false
        }
      ]
    ]);
    const compiledFromAxis = compileStructuredAxisRust(structuredAxisI, {
      strategy: 'balanced',
      useTruncation: true,
      descriptorMetadata: metaMap
    });
    expect(compiledFromAxis).toEqual(rustOutputs[2]);
  });
});
