import { describe, it, expect } from 'vitest';
import {
  compileAxisBlockRust,
  subheadingToCentralCodeRust,
  formatEmbaseDescriptorTermRust
} from '../../src/services/rustEngineService';
import { buildQuerySyntax, type MappedBlock } from '../../src/services/multiAgentWorkflow';
import { buildDeterministicProsperoData } from '../../src/services/prosperoService';
import { resolveDirtyGroupsIncrementalWithMetadata } from '../../src/services/queryPatchEngine';
import { generatePrismaReportText } from '../../src/services/prismaReport';
import type { StructuredAxis } from '../../src/types/structuredQuery';

describe('Lot 1 · Validité multi-bases, dates, PROSPERO, cliquet SCR & PRISMA', () => {
  it('1. CENTRAL : traduit diet therapy/surgery/diagnostic imaging/therapeutic use/administration and dosage et émet [mh "Descriptor"] sans /CI pour un qualificateur inconnu', () => {
    expect(subheadingToCentralCodeRust('diet therapy')).toBe('DH');
    expect(subheadingToCentralCodeRust('diagnostic imaging')).toBe('DG');
    expect(subheadingToCentralCodeRust('surgery')).toBe('SU');
    expect(subheadingToCentralCodeRust('therapeutic use')).toBe('TU');
    expect(subheadingToCentralCodeRust('administration and dosage')).toBe('AD');
    expect(subheadingToCentralCodeRust('unknown custom qualifier')).toBeNull();

    const compiled = compileAxisBlockRust({
      axisRole: 'population',
      descriptors: [
        {
          descriptor: 'Obesity',
          meshId: 'D009765',
          allowedSubheadings: ['diet therapy', 'unknown custom qualifier'],
          selectedSubheadings: ['diet therapy', 'unknown custom qualifier'],
          noExp: false,
          isMajor: false
        }
      ],
      entryTerms: ['obesity']
    });

    expect(compiled.centralClause).toContain('[mh "Obesity"/DH]');
    expect(compiled.centralClause).toContain('[mh "Obesity"]');
    expect(compiled.centralClause).not.toContain('/CI');
  });

  it('2. Dates : dateRange.enabled = false avec startDate/endDate renseignés n’émet aucun filtre de date et last5 est mappé sur Embase + PROSPERO', () => {
    const blocks: MappedBlock[] = [
      {
        picoType: 'P',
        originalText: 'Migraine',
        descriptor: 'Migraine Disorders',
        meshId: 'D008881',
        descriptors: [{ descriptor: 'Migraine Disorders', meshId: 'D008881', noExp: false, isMajor: false }],
        entryTerms: ['migraine'],
        truncationTerms: []
      }
    ];

    const disabledDatesSettings = {
      strategy: 'balanced' as const,
      filters: [],
      dateRange: {
        enabled: false,
        startDate: '2020/01/01',
        endDate: '2025/12/31',
        startYear: 2020,
        endYear: 2025
      }
    };

    const queriesDisabled = buildQuerySyntax(blocks, disabledDatesSettings);
    expect(queriesDisabled.pubmedQuery).not.toContain('[dp]');
    expect(queriesDisabled.embaseQuery).not.toContain('/pd');
    expect(queriesDisabled.pubmedQuery).not.toContain('2006/10/29');
    expect(queriesDisabled.pubmedQuery).not.toContain('2026/10/28');

    const prosperoDisabled = buildDeterministicProsperoData({
      picoInputs: { p: 'Migraine', i: 'Triptans', c: '', o: 'Douleur', not: 'Enfants' },
      settings: disabledDatesSettings,
      mappedBlocks: blocks,
      pubmedQuery: queriesDisabled.pubmedQuery,
      embaseQuery: queriesDisabled.embaseQuery,
      cochraneQuery: queriesDisabled.cochraneQuery,
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });
    expect(prosperoDisabled.section6.hasDateRestriction).toBe(false);
    expect(prosperoDisabled.section6.dateRestrictions).toBe('There are no search date restrictions');

    // Vérifie aussi last5 sur Embase et PROSPERO
    const last5Settings = {
      strategy: 'balanced' as const,
      filters: ['last5'],
      dateRange: { enabled: false }
    };
    const queriesLast5 = buildQuerySyntax(blocks, last5Settings);
    expect(queriesLast5.pubmedQuery).toContain('"last 5 years"[dp]');
    expect(queriesLast5.embaseQuery).toMatch(/\[\d{2}-\d{2}-\d{4} to \d{2}-\d{2}-\d{4}\]\/pd/);

    const prosperoLast5 = buildDeterministicProsperoData({
      picoInputs: { p: 'Migraine', i: 'Triptans', c: '', o: 'Douleur' },
      settings: last5Settings,
      mappedBlocks: blocks,
      pubmedQuery: queriesLast5.pubmedQuery,
      embaseQuery: queriesLast5.embaseQuery,
      cochraneQuery: queriesLast5.cochraneQuery,
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });
    expect(prosperoLast5.section6.hasDateRestriction).toBe(true);
    expect(prosperoLast5.section6.dateStartBound).toBe('last 5 years');
  });

  it('3. PROSPERO Section 12.3 : exclut strictement meshId "Concept-Libre" / placeholders et conserve uniquement les Dxxxxxx', () => {
    const blocks: MappedBlock[] = [
      {
        picoType: 'P',
        originalText: 'Migraine',
        descriptor: 'Migraine Disorders',
        meshId: 'D008881',
        descriptors: [{ descriptor: 'Migraine Disorders', meshId: 'D008881', noExp: false, isMajor: false }],
        entryTerms: ['migraine']
      },
      {
        picoType: 'I',
        originalText: 'Molécule expérimentale XYZ',
        descriptor: 'Experimental Molecule Xyz',
        meshId: 'Concept-Libre',
        descriptors: [{ descriptor: 'Experimental Molecule Xyz', meshId: 'Concept-Libre', noExp: false, isMajor: false }],
        entryTerms: ['experimental molecule xyz']
      }
    ];

    const data = buildDeterministicProsperoData({
      picoInputs: { p: 'Migraine', i: 'Molécule expérimentale XYZ', c: '', o: 'Céphalées', not: 'Enfants' },
      mappedBlocks: blocks,
      pubmedQuery: '("Migraine Disorders"[Mesh]) AND ("experimental molecule xyz"[tiab])',
      reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
    });

    expect(data.section12.meshHeadings).toEqual(['Migraine Disorders']);
    expect(data.section12.meshHeadings).not.toContain('Experimental Molecule Xyz');
    expect(data.section2.defaultInterventionTags).not.toContain('Experimental Molecule Xyz');
    expect(data.section12.originalLanguageNote).toContain('Exclusions (NOT) : Enfants');
  });

  it('4. Cliquet anti-régression SCR : restaure un groupe supplementary_concept si la ré-résolution dégrade en free_text', async () => {
    const previousAxes: StructuredAxis[] = [
      {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i-1',
            labelFr: 'apixaban',
            conceptEn: 'apixaban',
            kind: 'drug_inn',
            meshDescriptors: [],
            scrTerms: ['apixaban'],
            freeTermsEn: ['apixaban'],
            resolutionState: 'supplementary_concept'
          }
        ]
      }
    ];

    const patchResult = {
      nextAxes: [
        {
          picoType: 'I' as const,
          active: true,
          interGroupOperator: 'OR' as const,
          groups: [
            {
              id: 'i-1',
              labelFr: 'apixaban',
              conceptEn: 'apixaban',
              kind: 'drug_inn' as const,
              meshDescriptors: [],
              scrTerms: ['apixaban'],
              freeTermsEn: ['apixaban', 'eliquis'],
              resolutionState: 'supplementary_concept' as const
            }
          ]
        }
      ],
      appliedOps: [],
      rejectedOps: [],
      dirtyGroupIds: ['i-1']
    };

    const resolved = await resolveDirtyGroupsIncrementalWithMetadata(
      previousAxes,
      patchResult,
      async (g) => ({
        ...g,
        scrTerms: [],
        freeTermsEn: ['eliquis'],
        resolutionState: 'free_text'
      })
    );

    expect(resolved.rolledBackGroupIds).toEqual(['i-1']);
    const restoredGroup = resolved.resolvedAxes[0].groups[0];
    expect(restoredGroup.resolutionState).toBe('supplementary_concept');
    expect(restoredGroup.scrTerms).toEqual(['apixaban']);
    expect(restoredGroup.freeTermsEn).toContain('eliquis');
  });

  it('5. Embase : désinverse "Diabetes Mellitus, Type 2" et propage /mj et /exp/mj lorsque isMajor = true', () => {
    expect(formatEmbaseDescriptorTermRust('Diabetes Mellitus, Type 2', false, false)).toBe(
      "'type 2 diabetes mellitus'/exp"
    );
    expect(formatEmbaseDescriptorTermRust('Diabetes Mellitus, Type 2', false, true)).toBe(
      "'type 2 diabetes mellitus'/exp/mj"
    );
    expect(formatEmbaseDescriptorTermRust('Diabetes Mellitus, Type 2', true, true)).toBe(
      "'type 2 diabetes mellitus'/mj"
    );
  });

  it('6. Parenthésage (positifs AND filtres) NOT (exclusions), humans sur CENTRAL & alignement PRISMA ↔ PROSPERO', () => {
    const blocks: MappedBlock[] = [
      {
        picoType: 'P',
        originalText: 'Parkinsonisme',
        descriptor: 'Parkinsonian Disorders',
        meshId: 'D020734',
        descriptors: [{ descriptor: 'Parkinsonian Disorders', meshId: 'D020734', noExp: false, isMajor: false }],
        entryTerms: ['parkinsonism']
      },
      {
        picoType: 'I',
        originalText: 'Neuroleptiques',
        descriptor: 'Antipsychotic Agents',
        meshId: 'D014150',
        descriptors: [{ descriptor: 'Antipsychotic Agents', meshId: 'D014150', noExp: false, isMajor: false }],
        entryTerms: ['antipsychotics']
      },
      {
        picoType: 'NOT',
        originalText: 'Enfants',
        descriptor: 'Child',
        meshId: 'D002648',
        descriptors: [{ descriptor: 'Child', meshId: 'D002648', noExp: false, isMajor: false }],
        entryTerms: ['child']
      }
    ];

    const compiled = buildQuerySyntax(blocks, {
      strategy: 'balanced',
      approach: 'peco',
      filters: ['humans', 'humans_cochrane']
    });

    // PubMed place (positifs AND filtres) AVANT NOT
    expect(compiled.pubmedQuery).toMatch(
      /^\(\([\s\S]+\nAND\n[\s\S]+\nAND\n"Humans"\[mh\]\)\nNOT\n\([\s\S]+\)\)\nNOT \("Animals"\[Mesh\] NOT "Humans"\[Mesh\]\)$/
    );
    // CENTRAL inclut [mh "Humans"] avant NOT
    expect(compiled.cochraneQuery).toContain('[mh "Humans"]');

    // PRISMA : pas de restriction FR/EN codée en dur, pas de comparateur inventé si pico.c vide, ROBINS-E en PECO
    const prismaReport = generatePrismaReportText(
      compiled.pubmedQuery,
      {
        identifiedTotal: 100,
        pubmedCount: 100,
        embaseCount: 0,
        duplicatesRemoved: 0,
        screened: 100,
        excludedScreening: 80,
        fullTextAssessed: 20,
        excludedFullText: 0,
        includedFinal: 20
      },
      {
        pico: { p: 'Adultes', i: 'Neuroleptiques', c: '', o: 'Parkinsonisme', not: 'Enfants' },
        settings: { approach: 'peco', filters: ['humans_cochrane'] }
      }
    );

    expect(prismaReport).not.toContain('Texte intégral accessible en langue française ou anglaise');
    expect(prismaReport).not.toContain('Sans restriction / Soins habituels / Placebo');
    expect(prismaReport).toContain('Aucune restriction linguistique');
    expect(prismaReport).toContain('Aucun comparateur spécifié');
    expect(prismaReport).toContain('ROBINS-E / ROBINS-I');
  });
});
