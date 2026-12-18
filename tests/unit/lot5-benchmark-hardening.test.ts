import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { resolveStructuredAxisMesh } from '../../src/services/meshDatabase';
import {
  buildDeterministicProsperoData,
  isPecoExposureReview,
  resolveEffectiveProsperoComparatorMode
} from '../../src/services/prosperoService';
import {
  DEFAULT_FAST_MODEL,
  isPassiveComparatorConcept,
  inferStudyDesignFromText
} from '../../src/services/localAiService';
import { applyQueryPatchTransaction } from '../../src/services/queryPatchEngine';
import { deduplicateAndMergeCorpus } from '../../src/services/deduplicationService';
import { applyScreeningPrecautionGuardrail } from '../../src/services/agentScreener';
import type { StructuredAxis } from '../../src/types/structuredQuery';
import type { MappedBlock, PipelineSettings } from '../../src/services/multiAgentWorkflow';
import type { CanonicalStudyRecord } from '../../src/services/studyRecordTypes';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

describe('LOT 5 — Durcissement post-benchmark (Parité PROSPERO, PICO, AST, Embase, RoB 2 & Screening)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('1. Menopause (G08) préservé sur P & parité stricte pubmedQuery ↔ PROSPERO Section 12.3', () => {
    it('ne marque pas Menopause (G08) comme excludedByCochraneDefault même étiqueté demographic par le LLM', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const body = String(init?.body ?? '');
          const combined = `${url} ${body}`;

          if (combined.includes('esearch.fcgi')) {
            if (/menopause/i.test(combined)) {
              return jsonResponse({ esearchresult: { idlist: ['68008593'] } });
            }
            if (/osteoporosis/i.test(combined)) {
              return jsonResponse({ esearchresult: { idlist: ['68010024'] } });
            }
            if (/aged/i.test(combined)) {
              return jsonResponse({ esearchresult: { idlist: ['68000368'] } });
            }
            return jsonResponse({ esearchresult: { idlist: [] } });
          }

          if (combined.includes('esummary.fcgi')) {
            if (combined.includes('68008593')) {
              return jsonResponse({
                result: {
                  uids: ['68008593'],
                  '68008593': {
                    uid: '68008593',
                    ds_meshui: 'D008593',
                    ds_meshterms: ['Menopause', 'Postmenopause'],
                    ds_idxlinks: [{ treenum: 'G08.686.157.500' }]
                  }
                }
              });
            }
            if (combined.includes('68010024')) {
              return jsonResponse({
                result: {
                  uids: ['68010024'],
                  '68010024': {
                    uid: '68010024',
                    ds_meshui: 'D010024',
                    ds_meshterms: ['Osteoporosis'],
                    ds_idxlinks: [{ treenum: 'C05.116.198.579' }]
                  }
                }
              });
            }
            if (combined.includes('68000368')) {
              return jsonResponse({
                result: {
                  uids: ['68000368'],
                  '68000368': {
                    uid: '68000368',
                    ds_meshui: 'D000368',
                    ds_meshterms: ['Aged'],
                    ds_idxlinks: [{ treenum: 'M01.060.116.100' }]
                  }
                }
              });
            }
          }

          return jsonResponse({});
        })
      );

      const resolved = await resolveStructuredAxisMesh(
        'Femmes ménopausées âgées présentant une ostéoporose',
        'P',
        undefined,
        [
          { conceptFr: 'Ménopause', conceptEn: 'Menopause', kind: 'demographic', synonymsTiab: ['postmenopausal'] },
          { conceptFr: 'Ostéoporose', conceptEn: 'Osteoporosis', kind: 'condition', synonymsTiab: ['osteoporotic'] },
          { conceptFr: 'Sujet âgé', conceptEn: 'Aged', kind: 'demographic', synonymsTiab: ['elderly'] }
        ]
      );

      const menopauseGroup = resolved.structuredAxis.groups.find((g) => g.meshDescriptors.includes('Menopause'));
      const agedGroup = resolved.structuredAxis.groups.find((g) => g.meshDescriptors.includes('Aged'));

      expect(menopauseGroup).toBeDefined();
      expect(menopauseGroup?.excludedByCochraneDefault).toBeFalsy();
      expect(menopauseGroup?.kind).toBe('condition');

      expect(agedGroup).toBeDefined();
      expect(agedGroup?.excludedByCochraneDefault).toBe(true);
    });

    it('filtre PROSPERO Section 12.3 et Similar reviews pour ne conserver que les descripteurs actifs présents dans pubmedQuery', () => {
      const blocks: MappedBlock[] = [
        {
          picoType: 'P',
          originalText: 'Femmes ménopausées',
          descriptor: 'Osteoporosis',
          meshId: 'D010024',
          descriptors: [
            { descriptor: 'Osteoporosis', meshId: 'D010024', noExp: false, isMajor: false },
            { descriptor: 'Menopause', meshId: 'D008593', noExp: false, isMajor: false },
            { descriptor: 'Aged', meshId: 'D000368', noExp: false, isMajor: false }
          ],
          entryTerms: ['osteoporosis'],
          structuredAxis: {
            picoType: 'P',
            active: true,
            interGroupOperator: 'AND',
            groups: [
              {
                id: 'p-1',
                labelFr: 'Ostéoporose',
                conceptEn: 'Osteoporosis',
                kind: 'condition',
                meshDescriptors: ['Osteoporosis'],
                scrTerms: [],
                freeTermsEn: ['osteoporosis'],
                resolutionState: 'mesh'
              },
              {
                id: 'p-2',
                labelFr: 'Ménopause',
                conceptEn: 'Menopause',
                kind: 'condition',
                meshDescriptors: ['Menopause'],
                scrTerms: [],
                freeTermsEn: ['menopause'],
                resolutionState: 'mesh'
              },
              {
                id: 'p-3',
                labelFr: 'Sujet âgé',
                conceptEn: 'Aged',
                kind: 'demographic',
                excludedByCochraneDefault: true,
                meshDescriptors: ['Aged'],
                scrTerms: [],
                freeTermsEn: [],
                resolutionState: 'mesh'
              }
            ]
          }
        },
        {
          picoType: 'I',
          originalText: 'Traitement hormonal substitutif',
          descriptor: 'Hormone Replacement Therapy',
          meshId: 'D015914',
          descriptors: [
            { descriptor: 'Hormone Replacement Therapy', meshId: 'D015914', noExp: false, isMajor: false }
          ],
          entryTerms: ['hormone replacement therapy']
        },
        {
          picoType: 'C',
          originalText: 'Placebo',
          descriptor: 'Placebos',
          meshId: 'D010919',
          descriptors: [{ descriptor: 'Placebos', meshId: 'D010919', noExp: false, isMajor: false }],
          entryTerms: ['placebo']
        }
      ];

      // Cas où Menopause aurait été retiré manuellement de pubmedQuery et C décoché
      const data = buildDeterministicProsperoData({
        picoInputs: {
          p: 'Femmes ménopausées atteintes d\'ostéoporose',
          i: 'Traitement hormonal substitutif',
          c: 'Aucun comparateur',
          o: 'Fractures vertébrales et événements thromboemboliques'
        },
        settings: {
          approach: 'pico',
          activePico: { p: true, i: true, c: false, o: true, not: false }
        },
        mappedBlocks: blocks,
        pubmedQuery: '("Osteoporosis"[Mesh]) AND ("Hormone Replacement Therapy"[Mesh])',
        reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
      });

      expect(data.section12.meshHeadings).toEqual(['Osteoporosis', 'Hormone Replacement Therapy']);
      expect(data.section12.meshHeadings).not.toContain('Menopause');
      expect(data.section12.meshHeadings).not.toContain('Aged');
      expect(data.section12.meshHeadings).not.toContain('Placebos');
      expect(data.section3.antecedentQueryTerms).toBe('Osteoporosis AND Hormone Replacement Therapy');
      expect(data.section2.hasComparator).toBe(false);
      expect(data.section2.comparatorMode).toBe(
        'This review does not have any comparator(s) or control(s)'
      );
    });
  });

  describe('2. Verrou approach === "pico" dans isPecoExposureReview & radio Comparator cohérent', () => {
    it('maintient une revue PICO en mode interventionnel (RoB 2 + Randomised studies) même avec induced_syndrome / adverse effects', () => {
      const picoAdverseSettings: PipelineSettings = {
        approach: 'pico',
        strategy: 'balanced',
        filters: ['humans_cochrane'],
        qualifications: {
          o: {
            axisRole: 'induced_syndrome',
            impliedSubheadings: ['chemically induced', 'adverse effects'],
            coreClinicalConcept: 'Breast Neoplasms',
            englishCoreTerms: ['Breast Neoplasms']
          }
        }
      };

      expect(isPecoExposureReview(picoAdverseSettings)).toBe(false);

      const deterministic = buildDeterministicProsperoData({
        picoInputs: {
          p: 'Femmes ménopausées',
          i: 'Traitement hormonal de la ménopause',
          c: 'Placebo ou surveillance active (soins usuels)',
          o: 'Cancer du sein et thromboembolie veineuse'
        },
        settings: picoAdverseSettings,
        mappedBlocks: [],
        pubmedQuery: '("Menopause"[Mesh]) AND ("Hormone Replacement Therapy"[Mesh])',
        reviewProgress: { corpusLoadedCount: 0, totalScreened: 0, robEvaluatedCount: 0 }
      });

      expect(deterministic.section1.reviewType).toContain('Intervention review');
      expect(deterministic.section2.studyDesignCheckboxes).toContain('Randomised studies');
      expect(deterministic.section7.tools).toContain('Cochrane RoB-2');
      expect(deterministic.section7.tools).not.toContain('ROBINS-E / ROBINS-I');

      // Cohérence radio Comparator si un brouillon IA laisse comparatorInclusion vide
      const effectiveEmpty = resolveEffectiveProsperoComparatorMode(deterministic, {
        generatedAt: new Date().toISOString(),
        sourceFingerprint: deterministic.sourceFingerprint,
        modelUsed: DEFAULT_FAST_MODEL,
        fields: {
          reviewTitle: 'Hormone replacement therapy in postmenopausal women',
          conditionTags: [],
          conditionClarification: '',
          rationaleTemplate: 'Rationale text.',
          reviewObjectives: 'Objectives text.',
          topicTags: ['Menopause', 'Hormone therapy', 'Breast cancer'],
          populationInclusion: 'Postmenopausal women.',
          populationExclusion: '',
          interventionTags: [],
          interventionInclusion: 'Hormone replacement therapy.',
          interventionExclusion: '',
          comparatorTags: [],
          comparatorInclusion: '',
          comparatorExclusion: '',
          studyDesignIncluded: 'RCTs and cohort studies.',
          studyDesignExcluded: 'Animal models.',
          context: 'Any setting.',
          mainOutcomes: 'Breast cancer incidence.',
          additionalOutcomes: 'Venous thromboembolism.'
        }
      });
      expect(effectiveEmpty.hasComparator).toBe(false);
      expect(effectiveEmpty.comparatorMode).toBe(
        'This review does not have any comparator(s) or control(s)'
      );
    });
  });

  describe('3. Comparateurs passifs avec parenthèses (isPassiveComparatorConcept)', () => {
    it('reconnaît "placebo ou surveillance active (soins usuels)" et "placebo ou abstention hormonale (suivi habituel)" comme passifs mais rejette "placebo ou soins usuels (warfarine)"', () => {
      expect(isPassiveComparatorConcept('placebo ou surveillance active (soins usuels)')).toBe(true);
      expect(isPassiveComparatorConcept('surveillance active (placebo ou soins usuels)')).toBe(true);
      expect(isPassiveComparatorConcept('placebo ou abstention hormonale (suivi habituel)')).toBe(true);
      expect(isPassiveComparatorConcept('abstention thérapeutique ou suivi usuel')).toBe(true);
      expect(isPassiveComparatorConcept('placebo ou soins usuels (warfarine)')).toBe(false);
      expect(isPassiveComparatorConcept('soins usuels (anticoagulation par warfarine)')).toBe(false);
    });
  });

  describe('4. Primitives AST remove_synonyms & deactivate_axis (queryPatchEngine)', () => {
    const baseAxes: StructuredAxis[] = [
      {
        picoType: 'P',
        active: true,
        interGroupOperator: 'AND',
        groups: [
          {
            id: 'p-1',
            labelFr: 'Insuffisance cardiaque',
            conceptEn: 'Heart Failure',
            kind: 'condition',
            meshDescriptors: ['Heart Failure'],
            scrTerms: [],
            freeTermsEn: ['heart failure', 'cardiac failure', 'broad noisy term'],
            resolutionState: 'mesh'
          }
        ]
      },
      {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'i-1',
            labelFr: 'Empagliflozine',
            conceptEn: 'empagliflozin',
            kind: 'drug_inn',
            lockedByUser: true,
            meshDescriptors: [],
            scrTerms: ['empagliflozin'],
            freeTermsEn: ['empagliflozin', 'jardiance', 'noisy alias'],
            resolutionState: 'supplementary_concept'
          },
          {
            id: 'i-2',
            labelFr: 'Thérapie libre',
            conceptEn: 'custom protocol',
            kind: 'procedure',
            meshDescriptors: [],
            scrTerms: [],
            freeTermsEn: ['only free term'],
            resolutionState: 'free_text'
          }
        ]
      },
      {
        picoType: 'C',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'c-1',
            labelFr: 'Warfarine',
            conceptEn: 'warfarin',
            kind: 'drug_inn',
            lockedByUser: true,
            meshDescriptors: ['Warfarin'],
            scrTerms: [],
            freeTermsEn: ['warfarin'],
            resolutionState: 'mesh'
          }
        ]
      },
      {
        picoType: 'O',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          {
            id: 'o-1',
            labelFr: 'Mortalité',
            conceptEn: 'Mortality',
            kind: 'outcome',
            meshDescriptors: ['Mortality'],
            scrTerms: [],
            freeTermsEn: ['mortality'],
            resolutionState: 'mesh'
          }
        ]
      }
    ];

    it('applique remove_synonyms et bloque le retrait qui vide le groupe ou supprime la DCI canonique', () => {
      const res = applyQueryPatchTransaction(baseAxes, {
        rationaleFr: 'Nettoyage de synonymes bruyants',
        operations: [
          { op: 'remove_synonyms', groupId: 'p-1', freeTermsEn: ['BROAD NOISY TERM'] },
          { op: 'remove_synonyms', groupId: 'i-1', freeTermsEn: ['empagliflozin'] },
          { op: 'remove_synonyms', groupId: 'i-2', freeTermsEn: ['only free term'] }
        ]
      });

      expect(res.appliedOps).toHaveLength(1);
      expect(res.appliedOps[0].op).toBe('remove_synonyms');
      const p1 = res.nextAxes.find((a) => a.picoType === 'P')?.groups[0];
      expect(p1?.freeTermsEn).toEqual(['heart failure', 'cardiac failure']);

      expect(res.rejectedOps).toHaveLength(2);
      expect(res.rejectedOps[0].reason).toMatch(/DCI canonique/i);
      expect(res.rejectedOps[1].reason).toMatch(/viderait totalement/i);
    });

    it('autorise update_broader_root avec virgule NLM anglaise ("Nephritis, Interstitial") et rejette les accents français / balises', () => {
      const okRes = applyQueryPatchTransaction(baseAxes, {
        rationaleFr: 'Élargissement vers racine NLM inversée',
        operations: [
          { op: 'update_broader_root', groupId: 'p-1', broaderMeshRoot: 'Nephritis, Interstitial' }
        ]
      });
      expect(okRes.appliedOps).toHaveLength(1);
      expect(okRes.rejectedOps).toHaveLength(0);
      expect(okRes.nextAxes.find((a) => a.picoType === 'P')?.groups[0].broaderMeshRoot).toBe(
        'Nephritis, Interstitial'
      );

      const badRes = applyQueryPatchTransaction(baseAxes, {
        rationaleFr: 'Rejet accents et balise',
        operations: [
          { op: 'update_broader_root', groupId: 'p-1', broaderMeshRoot: 'Néphrite, Interstitielle' },
          { op: 'update_broader_root', groupId: 'p-1', broaderMeshRoot: 'Nephritis[Mesh]' }
        ]
      });
      expect(badRes.appliedOps).toHaveLength(0);
      expect(badRes.rejectedOps).toHaveLength(2);
    });

    it('autorise deactivate_axis sur O à 300 notices (< 2500), le bloque sur C actif à 300 notices et toujours sur P/I', () => {
      // Silence documentaire (8 notices) : autorisé sur C et O (groupes préservés)
      const silenceRes = applyQueryPatchTransaction(
        baseAxes,
        {
          rationaleFr: 'Élargissement pour silence documentaire',
          operations: [
            { op: 'deactivate_axis', axis: 'O', reason: 'Volume trop faible (< 25 notices)' },
            { op: 'deactivate_axis', axis: 'C', reason: 'Comparateur trop restrictif (< 25 notices)' }
          ]
        },
        { articleCount: 8 }
      );
      expect(silenceRes.appliedOps).toHaveLength(2);
      const oAxis = silenceRes.nextAxes.find((a) => a.picoType === 'O');
      const cAxis = silenceRes.nextAxes.find((a) => a.picoType === 'C');
      expect(oAxis?.active).toBe(false);
      expect(oAxis?.groups).toHaveLength(1);
      expect(cAxis?.active).toBe(false);
      expect(cAxis?.groups).toHaveLength(1);

      // Volume modéré (300 notices) : autorisé sur O (< 2500), mais toujours bloqué sur C actif (>= 25)
      const midVolRes = applyQueryPatchTransaction(
        baseAxes,
        {
          rationaleFr: 'Retrait méthodologique Cochrane de O',
          operations: [
            { op: 'deactivate_axis', axis: 'O', reason: 'Axe Outcome trop restrictif' },
            { op: 'deactivate_axis', axis: 'C', reason: 'Comparateur actif ne doit pas être désactivé à 300 notices' }
          ]
        },
        { articleCount: 300 }
      );
      expect(midVolRes.appliedOps).toHaveLength(1);
      expect(midVolRes.appliedOps[0]).toMatchObject({ op: 'deactivate_axis', axis: 'O' });
      expect(midVolRes.nextAxes.find((a) => a.picoType === 'O')?.active).toBe(false);
      expect(midVolRes.rejectedOps).toHaveLength(1);
      expect(midVolRes.rejectedOps[0].reason).toMatch(/silence documentaire|passifs/i);

      // Volume excessif (>= 2500 notices) : bloqué même sur O
      const excessiveVolRes = applyQueryPatchTransaction(
        baseAxes,
        {
          rationaleFr: 'Tentative sur volume élevé',
          operations: [{ op: 'deactivate_axis', axis: 'O', reason: 'Trop de bruit' }]
        },
        { articleCount: 2600 }
      );
      expect(excessiveVolRes.appliedOps).toHaveLength(0);
      expect(excessiveVolRes.rejectedOps).toHaveLength(1);

      // Axes P / I : toujours bloqués même si volume < 25
      const forbiddenAxisRes = applyQueryPatchTransaction(
        baseAxes,
        {
          rationaleFr: 'Tentative sur P/I',
          operations: [
            { op: 'deactivate_axis', axis: 'P' as 'C', reason: 'Interdit' },
            { op: 'deactivate_axis', axis: 'I' as 'O', reason: 'Interdit' }
          ]
        },
        { articleCount: 5 }
      );
      expect(forbiddenAxisRes.appliedOps).toHaveLength(0);
      expect(forbiddenAxisRes.rejectedOps).toHaveLength(2);
    });
  });

  describe('5. Déduplication de deux doublons Embase (L70303334 & L70186921)', () => {
    it('fusionne deux notices Embase aux accession numbers distincts mais au titre identique (casse différente)', () => {
      const recA: CanonicalStudyRecord = {
        id: 'embase:70303334',
        pmid: '',
        identifiers: { embaseId: '70303334', embasePui: 'L70303334' },
        sources: ['embase'],
        recordKind: 'article',
        title: 'Phase II evaluation of targeted immunotherapy in refractory asthma',
        authors: 'Dupont M',
        source: 'European Respiratory Journal',
        pubDate: '2024',
        abstract: 'Background: patients with severe refractory asthma.',
        meshHeadings: [],
        publicationTypes: ['Conference Abstract'],
        url: '',
        status: 'pending'
      };
      const recB: CanonicalStudyRecord = {
        id: 'embase:70186921',
        pmid: '',
        identifiers: { embaseId: '70186921', embasePui: 'L70186921' },
        sources: ['embase'],
        recordKind: 'article',
        title: 'PHASE II EVALUATION OF TARGETED IMMUNOTHERAPY IN REFRACTORY ASTHMA',
        authors: 'Dupont M',
        source: 'Eur Respir J',
        pubDate: '2024',
        abstract: 'Background: patients with severe refractory asthma. Methods: prospective open-label cohort.',
        meshHeadings: [],
        publicationTypes: ['Conference Abstract'],
        url: '',
        status: 'pending'
      };

      const merged = deduplicateAndMergeCorpus([recA], [recB]);
      expect(merged.records).toHaveLength(1);
      expect(merged.mergedDuplicatesCount).toBe(1);
    });
  });

  describe('6. Inférence de design étendue (inferStudyDesignFromText)', () => {
    it('classe Phase II trial, feasibility study et retrospective cohort en observational, et Systematic Review [Review] en review', () => {
      expect(
        inferStudyDesignFromText(
          'A single-arm phase II trial of oral biologic in severe eosinophilic asthma',
          'Open-label non-randomized multicenter clinical evaluation.',
          ['Journal Article']
        )
      ).toBe('observational');

      expect(
        inferStudyDesignFromText(
          'Feasibility study of home-based pulmonary rehabilitation',
          'Pilot study assessing adherence over 12 weeks.',
          ['Journal Article']
        )
      ).toBe('observational');

      expect(
        inferStudyDesignFromText(
          'Outcomes in elderly patients: a retrospective cohort analysis',
          'Multicenter longitudinal registry.',
          ['Journal Article']
        )
      ).toBe('observational');

      expect(
        inferStudyDesignFromText(
          'Efficacy of SGLT2 inhibitors: a systematic review and meta-analysis',
          'We searched PubMed, Embase and CENTRAL.',
          ['Journal Article', 'Review']
        )
      ).toBe('review');
    });
  });

  describe('7. Garde-fou Screening protocoles sans résultats & Conference Abstract', () => {
    it('plafonne included → maybe sur un protocole (Rationale for...) et un Conference Abstract, mais laisse passer un ECR complet publié', () => {
      const protocolRes = applyScreeningPrecautionGuardrail(
        {
          id: 'pmid:39123456',
          pmid: '39123456',
          doi: '10.1001/jama.2025.0001',
          title: 'Rationale and design for a multicenter randomized trial of drug X',
          publicationTypes: ['Journal Article']
        },
        { status: 'included', evidenceSnippet: 'Conforme aux critères PICO' }
      );
      expect(protocolRes.status).toBe('maybe');
      expect(protocolRes.evidenceSnippet).toMatch(/Protocole/i);

      const confRes = applyScreeningPrecautionGuardrail(
        {
          id: 'embase:70303334',
          pmid: '',
          identifiers: { embaseId: '70303334' },
          title: 'Long-term efficacy of biologic Y in severe asthma',
          publicationTypes: ['Conference Abstract']
        },
        { status: 'included', evidenceSnippet: 'Conforme aux critères PICO' }
      );
      expect(confRes.status).toBe('maybe');
      expect(confRes.evidenceSnippet).toMatch(/congrès/i);

      const fullRctRes = applyScreeningPrecautionGuardrail(
        {
          id: 'pmid:39999999',
          pmid: '39999999',
          doi: '10.1056/NEJMoa2500001',
          title: 'Randomized double-blind trial of drug X versus placebo in adult asthma',
          publicationTypes: ['Journal Article', 'Randomized Controlled Trial']
        },
        { status: 'included', evidenceSnippet: 'ECR conforme PICO' }
      );
      expect(fullRctRes.status).toBe('included');
      expect(fullRctRes.evidenceSnippet).toBe('ECR conforme PICO');
    });

    it('plafonne included → maybe sur une revue narrative sans données primaires, mais laisse passer Systematic Review et cohorte observationnelle', () => {
      const narrativeRes = applyScreeningPrecautionGuardrail(
        {
          id: 'pmid:41111111',
          pmid: '41111111',
          title: 'Drug-induced acute interstitial nephritis: an updated clinical overview',
          abstract: 'We summarize pathophysiological mechanisms and general diagnostic concepts.',
          publicationTypes: ['Journal Article', 'Review']
        },
        { status: 'included', evidenceSnippet: 'Mentionne la néphrite interstitielle' }
      );
      expect(narrativeRes.status).toBe('maybe');
      expect(narrativeRes.evidenceSnippet).toMatch(/Revue narrative/i);

      const sysRevDefaultRes = applyScreeningPrecautionGuardrail(
        {
          id: 'pmid:41111112',
          pmid: '41111112',
          title: 'Proton pump inhibitors and acute interstitial nephritis: a systematic review',
          abstract: 'Systematic review and meta-analysis of 14 observational studies.',
          publicationTypes: ['Journal Article', 'Review', 'Systematic Review']
        },
        { status: 'included', evidenceSnippet: 'Revue systématique éligible' }
      );
      expect(sysRevDefaultRes.status).toBe('excluded');
      expect(sysRevDefaultRes.exclusionCategory).toBe('study_design');

      const sysRevAllowedRes = applyScreeningPrecautionGuardrail(
        {
          id: 'pmid:41111112',
          pmid: '41111112',
          title: 'Proton pump inhibitors and acute interstitial nephritis: a systematic review',
          abstract: 'Systematic review and meta-analysis of 14 observational studies.',
          publicationTypes: ['Journal Article', 'Review', 'Systematic Review']
        },
        { status: 'included', evidenceSnippet: 'Revue systématique éligible' },
        { activeFilters: ['systematic'] }
      );
      expect(sysRevAllowedRes.status).toBe('included');

      const cohortRes = applyScreeningPrecautionGuardrail(
        {
          id: 'pmid:41111113',
          pmid: '41111113',
          title: 'Proton pump inhibitor exposure and acute interstitial nephritis in a population-based cohort',
          abstract: 'Retrospective cohort study of 290,592 older adults.',
          publicationTypes: ['Journal Article', 'Observational Study']
        },
        { status: 'included', evidenceSnippet: 'Cohorte observationnelle éligible' }
      );
      expect(cohortRes.status).toBe('included');
    });
  });
});
