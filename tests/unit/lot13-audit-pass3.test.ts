import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  auditMultiBaseTranslationDeterministic,
  compileAxisBlockRust,
  compileStructuredAxisRust,
  computeDerivationalStemsRust,
  evaluatePressIndexDeterministic,
  formatEmbaseDescriptorTermRust,
  normalizeMonolexicalBaseStem,
  normalizeNlmEntryForTiabRust,
  sanitizeEmbaseLiteralRust
} from '../../src/services/rustEngineService';
import {
  applyQueryPatchTransaction,
  resolveDirtyGroupsIncrementalWithMetadata
} from '../../src/services/queryPatchEngine';
import { clearMeshResolutionCaches } from '../../src/services/meshDatabase';
import {
  applyIncrementalPatchPipeline,
  buildQuerySyntax,
  resolveEffectiveDateBounds,
  toEmbaseDate,
  type MappedBlock
} from '../../src/services/multiAgentWorkflow';
import {
  loadPharmaIndex,
  lookupPharmaClassesForBlockSync
} from '../../src/services/pharmaExpansionService';
import {
  isValidEnglishSearchTerm,
  type ConceptGroup,
  type StructuredAxis
} from '../../src/types/structuredQuery';

function makeGroup(
  overrides: Partial<ConceptGroup> & Pick<ConceptGroup, 'id' | 'conceptEn' | 'kind'>
): ConceptGroup {
  return {
    labelFr: overrides.labelFr ?? overrides.conceptEn,
    broaderMeshRoot: overrides.broaderMeshRoot,
    meshDescriptors: overrides.meshDescriptors ?? [],
    scrTerms: overrides.scrTerms ?? [],
    freeTermsEn: overrides.freeTermsEn ?? [],
    resolutionState: overrides.resolutionState ?? 'free_text',
    lockedByUser: overrides.lockedByUser,
    excludedByCochraneDefault: overrides.excludedByCochraneDefault,
    ...overrides
  };
}

describe('Lot 13 · Audit Forensique Passe 3/3 (Moteur AST, PRESS, MeSH/SCR, Embase & Pharma)', () => {
  afterEach(() => {
    clearMeshResolutionCaches();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('1. P1-01 — Troncature morphologique sûre : ne coupe jamais les radicaux gréco-latins (-tes/-pes/-ces/-xes) ni les pluriels en -ies', () => {
    for (const term of [
      'diabetes',
      'ascites',
      'herpes',
      'caries',
      'feces',
      'faeces',
      'apices',
      'indices',
      'cortices'
    ]) {
      expect(normalizeMonolexicalBaseStem(term)).toBe(term);
    }

    for (const pluralIes of ['pregnancies', 'allergies', 'injuries', 'therapies']) {
      expect(normalizeMonolexicalBaseStem(pluralIes)).toBe(pluralIes);
    }

    const stems = computeDerivationalStemsRust(
      [],
      ['diabetes', 'type 2 diabetes', 'pregnancies', 'allergies', 'injuries', 'therapies'],
      []
    );
    expect(stems).not.toContain('diabete');
    expect(stems).not.toContain('diabetes');
    expect(stems).not.toContain('pregnancie');
    expect(stems).not.toContain('allergie');
    expect(stems).not.toContain('injurie');
    expect(stems).not.toContain('therapie');

    const compiledDiabetes = compileAxisBlockRust({
      axisRole: 'population',
      descriptors: [
        {
          descriptor: 'Diabetes Mellitus, Type 2',
          meshId: 'D003924',
          noExp: false,
          isMajor: false
        }
      ],
      entryTerms: ['diabetes', 'type 2 diabetes'],
      impliedSubheadings: []
    });
    expect(compiledDiabetes.pubmedClause).not.toContain('diabete*');
    expect(compiledDiabetes.pubmedClause).toContain('"diabetes"[tiab]');
    expect(compiledDiabetes.pubmedClause).toContain('"type 2 diabetes"[tiab]');

    const compiledIes = compileAxisBlockRust({
      axisRole: 'population',
      descriptors: [],
      entryTerms: ['pregnancies', 'allergies', 'injuries'],
      impliedSubheadings: []
    });
    expect(compiledIes.pubmedClause).not.toContain('pregnancie*');
    expect(compiledIes.pubmedClause).not.toContain('allergie*');
    expect(compiledIes.pubmedClause).not.toContain('injurie*');
    expect(compiledIes.pubmedClause).toContain('"pregnancies"[tiab]');
    expect(compiledIes.pubmedClause).toContain('"allergies"[tiab]');
    expect(compiledIes.pubmedClause).toContain('"injuries"[tiab]');
  });

  it('2. P1-02 — Rejette les no-ops silencieux de la boucle PRESS (subsomption diverticulitis*, axe inactif, groupe reporté Cochrane, opérateur inchangé)', () => {
    const axes: StructuredAxis[] = [
      {
        picoType: 'P',
        active: true,
        interGroupOperator: 'AND',
        groups: [
          makeGroup({
            id: 'p-1',
            labelFr: 'diverticulite',
            conceptEn: 'diverticulitis',
            kind: 'condition',
            meshDescriptors: ['Diverticulitis'],
            freeTermsEn: ['diverticulitis'],
            resolutionState: 'mesh'
          }),
          makeGroup({
            id: 'p-2',
            labelFr: 'adultes',
            conceptEn: 'Adult',
            kind: 'demographic',
            meshDescriptors: ['Adult'],
            freeTermsEn: ['adults'],
            resolutionState: 'mesh',
            excludedByCochraneDefault: true
          })
        ]
      },
      {
        picoType: 'O',
        active: false,
        interGroupOperator: 'OR',
        groups: [
          makeGroup({
            id: 'o-1',
            labelFr: 'récidive',
            conceptEn: 'recurrence',
            kind: 'outcome',
            meshDescriptors: ['Recurrence'],
            freeTermsEn: ['recurrence'],
            resolutionState: 'mesh'
          })
        ]
      }
    ];

    const noOpPatch = applyQueryPatchTransaction(axes, {
      rationaleFr: 'Tentative de patch absorbé par diverticulitis* et cibles inactives',
      operations: [
        {
          op: 'add_synonyms',
          groupId: 'p-1',
          freeTermsEn: ['acute diverticulitis', 'uncomplicated diverticulitis']
        },
        {
          op: 'add_synonyms',
          groupId: 'p-2',
          freeTermsEn: ['young adults']
        },
        {
          op: 'add_synonyms',
          groupId: 'o-1',
          freeTermsEn: ['clinical relapse']
        },
        {
          op: 'set_axis_operator',
          axis: 'P',
          operator: 'OR'
        }
      ]
    });

    expect(noOpPatch.appliedOps).toHaveLength(0);
    expect(noOpPatch.rejectedOps).toHaveLength(4);
    expect(noOpPatch.rejectedOps[0].reason).toMatch(/subsomption|no-op/i);

    // Contre-test positif : un synonyme non absorbé par diverticulitis* modifie réellement la clause et reste accepté
    const effectivePatch = applyQueryPatchTransaction(axes, {
      rationaleFr: 'Ajout synonyme non subsumé',
      operations: [
        {
          op: 'add_synonyms',
          groupId: 'p-1',
          freeTermsEn: ['colonic diverticular inflammation']
        }
      ]
    });
    expect(effectivePatch.appliedOps).toHaveLength(1);
    expect(effectivePatch.rejectedOps).toHaveLength(0);
  });

  it('3. P1-03 — update_broader_root élargit effectivement un concept déjà résolu et add_group démographique sur P conserve le report Cochrane sans AND "Aged"[Mesh]', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('sessionStorage', {
      get length() {
        return store.size;
      },
      clear() {
        store.clear();
      },
      getItem(k: string) {
        return store.get(k) ?? null;
      },
      key(i: number) {
        return Array.from(store.keys())[i] ?? null;
      },
      removeItem(k: string) {
        store.delete(k);
      },
      setItem(k: string, v: string) {
        store.set(k, v);
      }
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body = typeof init?.body === 'string' ? init.body : '';
        const combined = decodeURIComponent(`${url}&${body}`).toLowerCase();

        if (url.includes('esearch.fcgi')) {
          if (combined.includes('diverticulitis, colonic')) {
            return new Response(JSON.stringify({ esearchresult: { idlist: ['68004239'] } }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          if (combined.includes('diverticulitis')) {
            return new Response(JSON.stringify({ esearchresult: { idlist: ['68004238'] } }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          if (combined.includes('aged')) {
            return new Response(JSON.stringify({ esearchresult: { idlist: ['68000368'] } }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            });
          }
          return new Response(JSON.stringify({ esearchresult: { idlist: [] } }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          });
        }

        if (url.includes('esummary.fcgi')) {
          return new Response(
            JSON.stringify({
              result: {
                uids: ['68004238', '68004239', '68000368'],
                '68004239': {
                  uid: '68004239',
                  ds_recordtype: 'descriptor',
                  ds_meshui: 'D004239',
                  ds_meshterms: ['Diverticulitis, Colonic', 'Colonic Diverticulitis'],
                  ds_subheading: ['therapy', 'drug therapy'],
                  ds_treenum: ['C06.405.469.158.473']
                },
                '68004238': {
                  uid: '68004238',
                  ds_recordtype: 'descriptor',
                  ds_meshui: 'D004238',
                  ds_meshterms: ['Diverticulitis'],
                  ds_subheading: ['therapy', 'drug therapy'],
                  ds_treenum: ['C06.405.205.473']
                },
                '68000368': {
                  uid: '68000368',
                  ds_recordtype: 'descriptor',
                  ds_meshui: 'D000368',
                  ds_meshterms: ['Aged', 'Elderly'],
                  ds_subheading: [],
                  ds_treenum: ['M01.060.116.100']
                }
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        return new Response('{}', { status: 404 });
      })
    );

    const previousAxes: StructuredAxis[] = [
      {
        picoType: 'P',
        active: true,
        interGroupOperator: 'AND',
        groups: [
          makeGroup({
            id: 'p-1',
            labelFr: 'diverticulite colique',
            conceptEn: 'Diverticulitis, Colonic',
            kind: 'condition',
            meshDescriptors: ['Diverticulitis, Colonic'],
            freeTermsEn: ['colonic diverticulitis'],
            resolutionState: 'mesh'
          })
        ]
      }
    ];

    const patchResult = applyQueryPatchTransaction(previousAxes, {
      rationaleFr: 'Élargissement vers Diverticulitis et ajout groupe démographique sujets âgés',
      operations: [
        {
          op: 'update_broader_root',
          groupId: 'p-1',
          broaderMeshRoot: 'Diverticulitis'
        },
        {
          op: 'add_group',
          axis: 'P',
          labelFr: 'sujets âgés',
          conceptEn: 'Aged',
          broaderMeshRoot: null,
          kind: 'demographic',
          freeTermsEn: ['elderly']
        }
      ]
    });

    expect(patchResult.appliedOps).toHaveLength(2);
    const incremental = await resolveDirtyGroupsIncrementalWithMetadata(previousAxes, patchResult);
    expect(incremental.rolledBackGroupIds).toEqual([]);

    const pAxis = incremental.resolvedAxes[0];
    expect(pAxis.groups).toHaveLength(2);
    expect(pAxis.groups[0].meshDescriptors).toEqual(['Diverticulitis']);
    expect(pAxis.groups[0].freeTermsEn).toContain('colonic diverticulitis');

    const agedGroup = pAxis.groups[1];
    expect(agedGroup.meshDescriptors).toEqual(['Aged']);
    expect(agedGroup.excludedByCochraneDefault).toBe(true);

    const compiledP = compileStructuredAxisRust(pAxis, {
      strategy: 'balanced',
      useTruncation: true,
      descriptorMetadata: incremental.descriptorMetadataByAxis.get('P')
    });
    expect(compiledP.pubmedClause).toContain('"Diverticulitis"[Mesh]');
    expect(compiledP.pubmedClause).not.toContain('"Aged"[Mesh]');
  });

  it('4. P2-08 — allowedSubheadings inconnu après patch incrémental n injecte aucun subheading non validé NLM', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('esearch.fcgi')) {
          return new Response(
            JSON.stringify({
              esearchresult: {
                count: '42',
                idlist: ['100001'],
                querytranslation: '"Heart Failure/drug therapy"[Mesh]'
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('esummary.fcgi')) {
          return new Response(
            JSON.stringify({
              result: {
                uids: ['100001'],
                '100001': {
                  uid: '100001',
                  title: 'Sample Trial',
                  authors: [{ name: 'Doe J' }],
                  fulljournalname: 'BMJ',
                  pubdate: '2024'
                }
              }
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response('{}', { status: 404 });
      })
    );

    const initialBlock: MappedBlock = {
      picoType: 'P',
      originalText: 'Traitement médicamenteux de l insuffisance cardiaque',
      descriptor: 'Heart Failure',
      meshId: 'D006333',
      descriptors: [
        {
          descriptor: 'Heart Failure',
          meshId: 'D006333',
          allowedSubheadings: ['drug therapy', 'therapy'],
          noExp: false,
          isMajor: false
        }
      ],
      entryTerms: ['heart failure'],
      impliedSubheadings: ['drug therapy'],
      structuredAxis: {
        picoType: 'P',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          makeGroup({
            id: 'p-1',
            labelFr: 'traitement médicamenteux insuffisance cardiaque',
            conceptEn: 'Heart Failure',
            kind: 'condition',
            meshDescriptors: ['Heart Failure'],
            freeTermsEn: ['heart failure'],
            resolutionState: 'mesh'
          })
        ]
      },
      descriptorMetadata: {
        'Heart Failure': {
          descriptor: 'Heart Failure',
          meshId: 'D006333',
          allowedSubheadings: ['drug therapy', 'therapy'],
          noExp: false,
          isMajor: false
        }
      }
    };

    const patched = await applyIncrementalPatchPipeline({
      currentResult: {
        pubmedQuery: '("Heart Failure/drug therapy"[Mesh] OR "heart failure"[tiab])',
        embaseQuery: "('heart failure'/exp OR 'heart failure':ti,ab,kw)",
        cochraneQuery: '([mh "Heart Failure"/DT] OR "heart failure":ti,ab,kw)',
        mappedBlocks: [initialBlock],
        structuredAxes: [initialBlock.structuredAxis!],
        liveResult: { count: 42, articles: [], queryTranslation: '' },
        critiqueReport: { score: 95, observations: [], recommendations: [] }
      },
      picoInputs: {
        p: 'Traitement médicamenteux de l insuffisance cardiaque',
        i: '',
        c: '',
        o: ''
      },
      settings: {
        strategy: 'balanced',
        useTruncation: true,
        activePico: { p: true, i: false, c: false, o: false, not: false }
      },
      proposal: {
        rationaleFr: 'Ajout groupe dont les allowedSubheadings ne sont pas hydratés dans mergedMetaMap',
        operations: [
          {
            op: 'add_group',
            axis: 'P',
            labelFr: 'traitement médicamenteux cardiomyopathie',
            conceptEn: 'Cardiomyopathies',
            broaderMeshRoot: null,
            kind: 'condition',
            freeTermsEn: ['cardiomyopathy']
          }
        ]
      },
      // Resolver custom retournant un descripteur MeSH sans entrée dans descriptorMetadataByAxis (allowedSubheadings inconnu)
      resolverOverride: async (group) => ({
        ...group,
        meshDescriptors: ['Cardiomyopathies'],
        resolutionState: 'mesh'
      })
    });

    expect(patched.result.pubmedQuery).toContain('"Heart Failure/drug therapy"[Mesh]');
    expect(patched.result.pubmedQuery).toContain('"Cardiomyopathies"[Mesh]');
    expect(patched.result.pubmedQuery).not.toContain('"Cardiomyopathies/drug therapy"[Mesh]');
  });

  it('5. P2-09 — Préserve les locants chimiques ("3\',5\'-Cyclic-AMP...", "5\'-nucleotidase") et normalise tous les formats de dates Embase', () => {
    expect(normalizeNlmEntryForTiabRust("3',5'-Cyclic-AMP Phosphodiesterases")).toBe(
      "3',5'-cyclic-amp phosphodiesterases"
    );
    expect(normalizeNlmEntryForTiabRust('1,2-Dimethylhydrazine')).toBe('1,2-dimethylhydrazine');
    expect(normalizeNlmEntryForTiabRust('Diabetes Mellitus, Type 2')).toBe(
      'type 2 diabetes mellitus'
    );

    expect(sanitizeEmbaseLiteralRust("5'-Nucleotidase")).toBe("5'-nucleotidase");
    expect(sanitizeEmbaseLiteralRust("3',5'-Cyclic-AMP Phosphodiesterases")).toBe(
      "3',5'-cyclic-amp phosphodiesterases"
    );
    expect(sanitizeEmbaseLiteralRust("Alzheimer's Disease")).toBe('alzheimer disease');

    const embase5Prime = formatEmbaseDescriptorTermRust("5'-Nucleotidase", false, false);
    expect(embase5Prime).toContain("5'-nucleotidase");
    expect(embase5Prime).not.toContain('5 -nucleotidase');

    const embaseAudit = auditMultiBaseTranslationDeterministic({
      target: 'embase',
      query: `(${embase5Prime} OR "5'-nucleotidase":ti,ab,kw)`
    });
    expect(embaseAudit.hasWarnings).toBe(false);

    expect(toEmbaseDate('2021/06/15')).toBe('15-06-2021');
    expect(toEmbaseDate('2021-06-15')).toBe('15-06-2021');
    expect(toEmbaseDate('2021/06', 'start')).toBe('01-06-2021');
    expect(toEmbaseDate('2024-02', 'end')).toBe('29-02-2024');
    expect(toEmbaseDate('2021', 'start')).toBe('01-01-2021');
    expect(toEmbaseDate('2021', 'end')).toBe('31-12-2021');

    const ymBounds = resolveEffectiveDateBounds({
      enabled: true,
      startDate: '2020-03',
      endDate: '2023/11'
    });
    expect(ymBounds.pubmedStart).toBe('2020/03/01');
    expect(ymBounds.pubmedEnd).toBe('2023/11/30');
    expect(ymBounds.embaseStart).toBe('01-03-2020');
    expect(ymBounds.embaseEnd).toBe('30-11-2023');
  });

  it("6. P2-10 — Repli ATC4 Étape 3a : ICS/CSI ouvre R03BA post-collision I ∩ C, et les négations (pas d'AVK, sans DOAC, without anti-Xa) sont respectées", async () => {
    const artifact = await loadPharmaIndex();

    const icsPostCollision = lookupPharmaClassesForBlockSync(artifact, {
      originalText: 'ICS',
      descriptor: 'ICS',
      descriptors: [],
      entryTerms: ['ICS'],
      structuredAxis: {
        groups: [
          {
            id: 'i-1',
            labelFr: 'CSI',
            conceptEn: 'ICS',
            kind: 'drug_class',
            meshDescriptors: [],
            scrTerms: [],
            freeTermsEn: ['ics']
          }
        ]
      }
    });
    expect(icsPostCollision.map((c) => c.meshUi)).toEqual(['ATC4:R03BA']);

    const csiOnly = lookupPharmaClassesForBlockSync(artifact, {
      originalText: 'CSI à faible dose',
      descriptor: 'CSI',
      descriptors: [],
      entryTerms: []
    });
    expect(csiOnly.map((c) => c.meshUi)).toEqual(['ATC4:R03BA']);

    for (const negatedVkaText of [
      "patients sous anticoagulants, pas d'AVK",
      'patients sous anticoagulants, pas d’AVK',
      "prise en charge sans d'AVK",
      "traitement hors d'AVK"
    ]) {
      const classes = lookupPharmaClassesForBlockSync(artifact, {
        originalText: negatedVkaText,
        descriptor: 'Anticoagulants',
        descriptors: [],
        entryTerms: []
      });
      expect(classes.map((c) => c.meshUi)).not.toContain('ATC4:B01AA');
    }

    const negatedDoac = lookupPharmaClassesForBlockSync(artifact, {
      originalText: 'patients sans DOAC et without anti-Xa',
      descriptor: 'Anticoagulants',
      descriptors: [],
      entryTerms: ['without direct oral anticoagulants', 'no factor xa inhibitors']
    });
    expect(negatedDoac.map((c) => c.meshUi)).not.toContain('ATC4:B01AF');
    expect(negatedDoac.map((c) => c.meshUi)).not.toContain('ATC4:B01AE');
  });

  it("7. P2-11 — Concept-SCR (Cxxxxxx) reconnu en mesh_coverage PRESS, assemblage vide sécurisé, et isValidEnglishSearchTerm gère l'apostrophe typographique et '--'", () => {
    const pressScr = evaluatePressIndexDeterministic({
      pubmedQuery:
        '("Diabetes Mellitus, Type 2"[Mesh] OR "type 2 diabetes"[tiab]) AND ("tirzepatide"[nm] OR "tirzepatide"[tiab])',
      embaseQuery:
        "('type 2 diabetes mellitus'/exp OR 'type 2 diabetes':ti,ab,kw) AND ('tirzepatide':ti,ab,kw)",
      cochraneQuery:
        '([mh "Diabetes Mellitus, Type 2"] OR "type 2 diabetes":ti,ab,kw) AND ("tirzepatide":ti,ab,kw)',
      blocks: [
        {
          picoType: 'P',
          originalText: 'diabète de type 2',
          descriptors: [{ meshId: 'D003924', descriptor: 'Diabetes Mellitus, Type 2' }]
        },
        {
          picoType: 'I',
          meshId: 'Concept-SCR',
          originalText: 'tirzépatide',
          descriptors: [],
          structuredAxis: {
            picoType: 'I',
            active: true,
            interGroupOperator: 'OR',
            groups: [
              makeGroup({
                id: 'i-1',
                labelFr: 'tirzépatide',
                conceptEn: 'tirzepatide',
                kind: 'drug_inn',
                scrTerms: ['tirzepatide'],
                freeTermsEn: ['ly3298176'],
                resolutionState: 'supplementary_concept'
              })
            ]
          }
        }
      ],
      activeCoreAxesCount: 2,
      articleCount: 180,
      totalSynonyms: 4,
      hasActiveComparator: false,
      hasActiveNot: false,
      compiledInventory: [
        {
          axis: 'P',
          meshTermsEmitted: ['"Diabetes Mellitus, Type 2"[Mesh]'],
          scrTermsEmitted: [],
          twTermsEmitted: [],
          truncationsEmitted: [],
          tiabTermsEmitted: ['"type 2 diabetes"[tiab]']
        },
        {
          axis: 'I',
          meshTermsEmitted: [],
          scrTermsEmitted: ['"tirzepatide"[nm]'],
          twTermsEmitted: [],
          truncationsEmitted: [],
          tiabTermsEmitted: ['"tirzepatide"[tiab]']
        }
      ]
    });

    const meshCriterion = pressScr.pressBreakdown?.find((c) => c.id === 'mesh_coverage');
    expect(meshCriterion?.score).toBe(25);
    expect(meshCriterion?.status).toBe('ok');

    const emptyWithFilters = buildQuerySyntax([], {
      strategy: 'balanced',
      filters: ['rct', 'humans_cochrane']
    });
    expect(emptyWithFilters.pubmedQuery).toBe('');
    expect(emptyWithFilters.embaseQuery).toBe('');
    expect(emptyWithFilters.cochraneQuery).toBe('');

    expect(isValidEnglishSearchTerm('Alzheimer’s')).toBe(true);
    expect(isValidEnglishSearchTerm('Parkinson’s disease')).toBe(true);
    expect(isValidEnglishSearchTerm('--')).toBe(false);
    expect(isValidEnglishSearchTerm("''")).toBe(false);
    expect(isValidEnglishSearchTerm('()')).toBe(false);
  });
});
