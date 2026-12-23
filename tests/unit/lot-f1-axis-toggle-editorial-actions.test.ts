import { describe, expect, it } from 'vitest';
import {
  applyAxisToggleToReviewState,
  buildQuerySyntax,
  canShowDeactivateOutcomeEditorialShortcut,
  computePicoGenerationFingerprint,
  isMappedBlockActive,
  toggleBlockActiveState,
  type MappedBlock,
  type PipelineExecutionResult,
  type PipelineSettings
} from '../../src/services/multiAgentWorkflow';
import { evaluatePressIndexDeterministic } from '../../src/services/rustEngineService';

function createSampleBlocks(): MappedBlock[] {
  return [
    {
      picoType: 'I',
      originalText: 'Antipsychotiques',
      descriptor: 'Antipsychotic Agents',
      meshId: 'D014150',
      descriptors: [
        {
          descriptor: 'Antipsychotic Agents',
          meshId: 'D014150',
          allowedSubheadings: ['adverse effects', 'therapeutic use']
        }
      ],
      entryTerms: ['antipsychotics', 'neuroleptics'],
      expandedInnTerms: ['haloperidol', 'risperidone'],
      innExpansionMeta: {
        meshUi: 'D014150',
        scope: 'FR_BDPM',
        generatedAt: '2026-04-01'
      },
      innExpansionsByClass: {
        D014150: {
          terms: ['haloperidol', 'risperidone'],
          meta: {
            meshUi: 'D014150',
            scope: 'FR_BDPM',
            generatedAt: '2026-04-01'
          }
        }
      },
      truncationTerms: [],
      selectedQualifiers: [],
      allowedSubheadings: ['adverse effects', 'therapeutic use'],
      structuredAxis: {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i-1',
            labelFr: 'Antipsychotiques',
            conceptEn: 'Antipsychotic Agents',
            kind: 'drug_class',
            meshDescriptors: ['Antipsychotic Agents'],
            scrTerms: [],
            freeTermsEn: ['antipsychotics', 'neuroleptics'],
            expandedInnTerms: ['haloperidol', 'risperidone'],
            innExpansionMeta: {
              meshUi: 'D014150',
              scope: 'FR_BDPM',
              generatedAt: '2026-04-01'
            },
            innExpansionsByClass: {
              D014150: {
                terms: ['haloperidol', 'risperidone'],
                meta: {
                  meshUi: 'D014150',
                  scope: 'FR_BDPM',
                  generatedAt: '2026-04-01'
                }
              }
            },
            resolutionState: 'mesh'
          }
        ]
      },
      descriptorMetadata: {
        'Antipsychotic Agents': {
          descriptor: 'Antipsychotic Agents',
          meshId: 'D014150',
          allowedSubheadings: ['adverse effects', 'therapeutic use']
        }
      }
    },
    {
      picoType: 'O',
      originalText: 'Syndrome parkinsonien médicamenteux',
      descriptor: 'Parkinsonian Disorders',
      meshId: 'D020734',
      descriptors: [
        {
          descriptor: 'Parkinsonian Disorders',
          meshId: 'D020734',
          allowedSubheadings: ['chemically induced', 'diagnosis']
        }
      ],
      entryTerms: ['secondary parkinsonism', 'drug-induced parkinsonism'],
      truncationTerms: [],
      selectedQualifiers: ['chemically induced'],
      allowedSubheadings: ['chemically induced', 'diagnosis'],
      impliedSubheadings: ['chemically induced'],
      structuredAxis: {
        picoType: 'O',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'o-1',
            labelFr: 'Syndrome parkinsonien',
            conceptEn: 'Parkinsonian Disorders',
            kind: 'outcome',
            meshDescriptors: ['Parkinsonian Disorders'],
            scrTerms: [],
            freeTermsEn: ['secondary parkinsonism', 'drug-induced parkinsonism'],
            resolutionState: 'mesh'
          }
        ]
      },
      descriptorMetadata: {
        'Parkinsonian Disorders': {
          descriptor: 'Parkinsonian Disorders',
          meshId: 'D020734',
          allowedSubheadings: ['chemically induced', 'diagnosis']
        }
      }
    },
    {
      picoType: 'NOT',
      originalText: 'Maladie de Huntington',
      descriptor: 'Huntington Disease',
      meshId: 'D006816',
      descriptors: [{ descriptor: 'Huntington Disease', meshId: 'D006816' }],
      entryTerms: ['huntington disease'],
      truncationTerms: [],
      selectedQualifiers: [],
      allowedSubheadings: [],
      structuredAxis: {
        picoType: 'NOT',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'not-1',
            labelFr: 'Maladie de Huntington',
            conceptEn: 'Huntington Disease',
            kind: 'condition',
            meshDescriptors: ['Huntington Disease'],
            scrTerms: [],
            freeTermsEn: ['huntington disease'],
            resolutionState: 'mesh'
          }
        ]
      },
      descriptorMetadata: {
        'Huntington Disease': {
          descriptor: 'Huntington Disease',
          meshId: 'D006816'
        }
      }
    }
  ];
}

describe('Sous-lot F1 · Toggle réversible des axes (P/I/C/O/NOT) & raccourcis déterministes encart ambre', () => {
  it('(a) toggleBlockActiveState désactive puis réactive O en préservant intégralement MeSH, synonymes, BDPM et les 3 équations exactes', () => {
    const initialBlocks = createSampleBlocks();
    const settings: PipelineSettings = { strategy: 'balanced', useTruncation: true };

    const initialBuilt = buildQuerySyntax(initialBlocks, settings);
    expect(initialBuilt.pubmedQuery).toContain('Parkinsonian Disorders/chemically induced');
    expect(initialBuilt.pubmedQuery).toContain('"haloperidol"[tiab]');

    // Désactivation de O
    const disabled = toggleBlockActiveState(initialBlocks, 'O', false);
    expect(disabled.changed).toBe(true);
    const oDisabled = disabled.blocks.find((b) => b.picoType === 'O')!;
    expect(isMappedBlockActive(oDisabled)).toBe(false);
    expect(oDisabled.active).toBe(false);
    expect(oDisabled.structuredAxis?.active).toBe(false);
    // Intégrité des données préservée (MeSH, synonymes, qualificateurs, et BDPM sur I)
    expect(oDisabled.descriptors).toHaveLength(1);
    expect(oDisabled.entryTerms).toEqual(['secondary parkinsonism', 'drug-induced parkinsonism']);
    expect(disabled.blocks.find((b) => b.picoType === 'I')?.expandedInnTerms).toEqual([
      'haloperidol',
      'risperidone'
    ]);

    const withoutOBuilt = buildQuerySyntax(disabled.blocks, settings);
    expect(withoutOBuilt.pubmedQuery).not.toContain('Parkinsonian Disorders');
    expect(withoutOBuilt.embaseQuery).not.toContain('parkinsonian disorders');
    expect(withoutOBuilt.cochraneQuery).not.toContain('Parkinsonian Disorders');
    expect(withoutOBuilt.compiledInventory.some((inv) => inv.axis === 'O')).toBe(false);

    // Réactivation de O -> restauration à l'identique des 3 bases
    const reenabled = toggleBlockActiveState(disabled.blocks, 'O', true);
    expect(reenabled.changed).toBe(true);
    const restoredBuilt = buildQuerySyntax(reenabled.blocks, settings);
    expect(restoredBuilt.pubmedQuery).toBe(initialBuilt.pubmedQuery);
    expect(restoredBuilt.embaseQuery).toBe(initialBuilt.embaseQuery);
    expect(restoredBuilt.cochraneQuery).toBe(initialBuilt.cochraneQuery);
  });

  it('(b) garde-fou last_positive_axis bloque la désactivation du dernier axe positif actif mais autorise toujours NOT', () => {
    const blocks = createSampleBlocks();
    // Désactive O -> il reste I (positif) et NOT
    const step1 = toggleBlockActiveState(blocks, 'O', false);
    expect(step1.changed).toBe(true);

    // Tenter de désactiver I (dernier axe positif actif) -> bloqué
    const blocked = toggleBlockActiveState(step1.blocks, 'I', false);
    expect(blocked.changed).toBe(false);
    expect(blocked.blockedReason).toBe('last_positive_axis');
    expect(isMappedBlockActive(blocked.blocks.find((b) => b.picoType === 'I')!)).toBe(true);

    // NOT reste librement désactivable puis réactivable même avec 1 seul axe positif
    const disableNot = toggleBlockActiveState(step1.blocks, 'NOT', false);
    expect(disableNot.changed).toBe(true);
    expect(isMappedBlockActive(disableNot.blocks.find((b) => b.picoType === 'NOT')!)).toBe(false);
    const reenableNot = toggleBlockActiveState(disableNot.blocks, 'NOT', true);
    expect(reenableNot.changed).toBe(true);
    expect(isMappedBlockActive(reenableNot.blocks.find((b) => b.picoType === 'NOT')!)).toBe(true);
  });

  it('(c) buildQuerySyntax et evaluatePressIndexDeterministic ignorent les blocs inactifs (zéro clause vide, zéro inventory fantôme, activeCoreAxesCount exact)', () => {
    const blocks = createSampleBlocks();
    const disabledO = toggleBlockActiveState(blocks, 'O', false);
    const built = buildQuerySyntax(disabledO.blocks, { strategy: 'balanced', useTruncation: true });

    expect(built.compiledInventory.map((inv) => inv.axis)).toEqual(['I', 'NOT']);
    expect(built.pubmedQuery).not.toContain('()');
    expect(built.pubmedQuery).not.toContain('AND\nAND');

    const press = evaluatePressIndexDeterministic({
      pubmedQuery: built.pubmedQuery,
      embaseQuery: built.embaseQuery,
      cochraneQuery: built.cochraneQuery,
      blocks: disabledO.blocks,
      activeCoreAxesCount: disabledO.blocks.filter(
        (b) => b.picoType !== 'NOT' && isMappedBlockActive(b)
      ).length,
      articleCount: 480,
      totalSynonyms: 4,
      hasActiveComparator: false,
      hasActiveNot: true,
      compiledInventory: built.compiledInventory
    });

    const meshCriterion = press.pressBreakdown?.find((c) => c.id === 'mesh_coverage');
    expect(meshCriterion?.status).toBe('ok');
    expect(meshCriterion?.score).toBe(25);
    expect(meshCriterion?.detail).toContain('(1)');
  });

  it('(d) applyAxisToggleToReviewState synchronise activePico et picoFingerprint (isPicoStale reste false) et nettoie previousAudit', () => {
    const initialBlocks = createSampleBlocks();
    const picoInputs = {
      p: '',
      i: 'Antipsychotiques',
      c: '',
      o: 'Syndrome parkinsonien médicamenteux',
      not: 'Maladie de Huntington'
    };
    const initialSettings: PipelineSettings = {
      strategy: 'balanced',
      useTruncation: true,
      activePico: { p: false, i: true, c: false, o: true, not: true },
      previousAudit: {
        iteration: 2,
        previousWarnings: ['Warning test']
      }
    };
    const initialBuilt = buildQuerySyntax(initialBlocks, initialSettings);
    const currentResult: PipelineExecutionResult = {
      pubmedQuery: initialBuilt.pubmedQuery,
      embaseQuery: initialBuilt.embaseQuery,
      cochraneQuery: initialBuilt.cochraneQuery,
      lastCountedPubMedQuery: initialBuilt.pubmedQuery,
      picoFingerprint: computePicoGenerationFingerprint(picoInputs, initialSettings),
      mappedBlocks: initialBlocks,
      structuredAxes: initialBlocks.map((b) => b.structuredAxis!),
      compiledInventory: initialBuilt.compiledInventory,
      liveResult: { count: 3100, queryTranslation: '', articles: [], error: null },
      usedFallback: false,
      critiqueReport: { score: 82, observations: [], recommendations: [] }
    };

    const outcome = applyAxisToggleToReviewState({
      currentResult,
      picoInputs,
      currentSettings: initialSettings,
      picoType: 'O',
      nextActive: false
    });

    expect(outcome.changed).toBe(true);
    expect(outcome.nextSettings.activePico?.o).toBe(false);
    expect(outcome.nextSettings.previousAudit).toBeUndefined();

    // Vérification stricte anti-isPicoStale
    const recomputedFp = computePicoGenerationFingerprint(picoInputs, outcome.nextSettings);
    expect(outcome.nextResult.picoFingerprint).toBe(recomputedFp);
    const isPicoStale = Boolean(
      outcome.nextResult.picoFingerprint && outcome.nextResult.picoFingerprint !== recomputedFp
    );
    expect(isPicoStale).toBe(false);

    // Le volume PubMed est invalidé (lastCountedPubMedQuery remis à undefined) pour garantir le recalcul en 1 clic
    expect(outcome.nextResult.lastCountedPubMedQuery).toBeUndefined();
    expect(outcome.nextResult.pubmedQuery).not.toBe(initialBuilt.pubmedQuery);
  });

  it('(e) canShowDeactivateOutcomeEditorialShortcut ne s active que si O est actif, non unique et qu une recommandation éditoriale mentionne sa désactivation', () => {
    const blocks = createSampleBlocks();

    // Cas positif : O actif + I actif + texte éditorial mentionnant la désactivation de O
    expect(
      canShowDeactivateOutcomeEditorialShortcut({
        blocks,
        editorialDecisionTexts: [
          "Arbitrage éditorial toujours ouvert : tester une version sans l'axe O pour comparer la sensibilité."
        ]
      })
    ).toBe(true);

    // Cas négatif 1 : texte éditorial portant uniquement sur l'axe I (pas sur la désactivation de O)
    expect(
      canShowDeactivateOutcomeEditorialShortcut({
        blocks,
        editorialDecisionTexts: [
          'Définir la liste de classes thérapeutiques cibles sur l axe I via les tiroirs BDPM.'
        ]
      })
    ).toBe(false);

    // Cas négatif 2 : axe O déjà désactivé
    const withoutO = toggleBlockActiveState(blocks, 'O', false).blocks;
    expect(
      canShowDeactivateOutcomeEditorialShortcut({
        blocks: withoutO,
        editorialDecisionTexts: ["Désactiver l'axe O pour tester."]
      })
    ).toBe(false);

    // Cas négatif 3 : axe O est le seul axe positif actif
    const onlyO = toggleBlockActiveState(blocks, 'I', false).blocks;
    expect(
      canShowDeactivateOutcomeEditorialShortcut({
        blocks: onlyO,
        editorialDecisionTexts: ["Désactiver l'axe O pour tester."]
      })
    ).toBe(false);
  });
});
