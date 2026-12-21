import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../src/services/hetopService', () => ({
  isHetopConfigured: () => false,
  searchHetopMesh: vi.fn(async () => null)
}));

import {
  clearMeshResolutionCaches,
  isShortPharmaLabCode,
  isTooBroadFallbackTree,
  resolveConceptGroupOfficial,
  resolveStructuredAxisMesh
} from '../../src/services/meshDatabase';
import {
  compileStructuredAxisRust,
  computeDerivationalStemsRust,
  isIupacOrLabCodeTerm
} from '../../src/services/rustEngineService';
import {
  DEFAULT_FAST_MODEL,
  aiExtractClinicalPico,
  canUnlockAllPrerequisites,
  isPassiveComparatorConcept,
  resolveActivePicoFromExtraction,
  saveAiConfig
} from '../../src/services/localAiService';
import {
  buildQuerySyntax,
  deduplicatePopulationOutcomeMeshOverlap,
  type MappedBlock
} from '../../src/services/multiAgentWorkflow';
import { queryPubMedLive, testNcbiConnection } from '../../src/services/pubmedApi';
import { applyQueryPatchTransaction } from '../../src/services/queryPatchEngine';
import type { ConceptGroup, StructuredAxis } from '../../src/types/structuredQuery';

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  });
}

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

describe('Vague 1 (Lots 2–5) · Garde-fous déterministes SCR, Troncatures, Replis MeSH, Patcher & Axe P', () => {
  beforeEach(() => {
    clearMeshResolutionCaches();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearMeshResolutionCaches();
  });

  // =========================================================================
  // LOT 2 : SCR 1 [nm], plafond [tiab], filtres IUPAC/labo, troncature >= 6
  // =========================================================================
  describe('Lot 2 · Nettoyage Entry Terms / SCR / Troncatures', () => {
    it('SCR (Cxxxxxx) : émet exactement 1 nom canonique en [nm], plafonne [tiab] (<= 8) en priorisant validSyns et filtre sr-38 / sl 80.0750 / parenthèses', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = new URL(
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
            'http://localhost'
          );
          if (url.pathname.endsWith('esearch.fcgi')) {
            return jsonResponse({ esearchresult: { idlist: ['522181'] } });
          }
          if (url.pathname.endsWith('esummary.fcgi')) {
            return jsonResponse({
              result: {
                '522181': {
                  uid: '522181',
                  ds_recordtype: 'scr',
                  ds_meshui: 'C522181',
                  ds_meshterms: [
                    'apixaban',
                    'sr-38',
                    'sl 80.0750',
                    '(r)-apixaban',
                    'bms-562247-01',
                    'apixabanum',
                    'synonym one',
                    'synonym two',
                    'synonym three',
                    'synonym four',
                    'synonym five',
                    'synonym six',
                    'synonym seven',
                    'synonym eight'
                  ],
                  ds_subheading: []
                }
              }
            });
          }
          throw new Error(`Unexpected URL: ${url.toString()}`);
        })
      );

      const resolved = await resolveConceptGroupOfficial(
        {
          conceptFr: 'apixaban',
          conceptEn: 'apixaban',
          kind: 'drug_inn',
          synonymsTiab: ['eliquis', 'direct factor xa inhibitor', 'sr-38']
        },
        'I',
        'i-1'
      );

      expect(resolved.group.resolutionState).toBe('supplementary_concept');
      expect(resolved.group.scrTerms).toEqual(['apixaban']);
      expect(resolved.group.freeTermsEn.length).toBeLessThanOrEqual(7);
      expect(resolved.group.freeTermsEn[0]).toBe('eliquis');
      expect(resolved.group.freeTermsEn[1]).toBe('direct factor xa inhibitor');
      expect(resolved.group.freeTermsEn).not.toContain('sr-38');
      expect(resolved.group.freeTermsEn).not.toContain('sl 80.0750');
      expect(resolved.group.freeTermsEn).not.toContain('(r)-apixaban');
      expect(resolved.group.freeTermsEn).not.toContain('bms-562247-01');

      const compiled = compileStructuredAxisRust(
        {
          picoType: 'I',
          active: true,
          interGroupOperator: 'OR',
          groups: [resolved.group]
        },
        { strategy: 'balanced', useTruncation: true }
      );
      expect(compiled.scrTermsEmitted).toEqual(['"apixaban"[nm]']);
      expect(compiled.truncationsEmitted).toEqual([]);
      expect(compiled.tiabTermsEmitted.length).toBeLessThanOrEqual(8);
      expect(compiled.tiabTermsEmitted).toContain('"apixaban"[tiab]');
      expect(compiled.tiabTermsEmitted).toContain('"eliquis"[tiab]');
    });

    it('Filtres IUPAC / labo : rejette parenthèses et codes décimaux (sl 80.0750), isole sr-38 sur pharma sans rejeter covid-19 / il-17 / cd20 / t2dm / b12', () => {
      expect(isIupacOrLabCodeTerm('(r)-warfarin')).toBe(true);
      expect(isIupacOrLabCodeTerm('vitamin b(12)')).toBe(true);
      expect(isIupacOrLabCodeTerm('sl 80.0750')).toBe(true);
      expect(isIupacOrLabCodeTerm('sl-80.0750')).toBe(true);

      // Termes cliniques légitimes préservés dans isIupacOrLabCodeTerm
      expect(isIupacOrLabCodeTerm('covid-19')).toBe(false);
      expect(isIupacOrLabCodeTerm('il-17')).toBe(false);
      expect(isIupacOrLabCodeTerm('cd20')).toBe(false);
      expect(isIupacOrLabCodeTerm('t2dm')).toBe(false);
      expect(isIupacOrLabCodeTerm('b12')).toBe(false);

      // Filtre 2 chiffres strictement réservé aux substances pharma/SCR
      expect(isShortPharmaLabCode('sr-38')).toBe(true);
      expect(isShortPharmaLabCode('sr38')).toBe(true);
      expect(isShortPharmaLabCode('covid-19')).toBe(false);
    });

    it('MeSH pharma (Dxxxxxx) : plafonne les entryTerms à <= 10 en gardant le descripteur canonique en tête et filtre sr-38', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = new URL(
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
            'http://localhost'
          );
          if (url.pathname.endsWith('esearch.fcgi')) {
            return jsonResponse({ esearchresult: { idlist: ['68014859'] } });
          }
          if (url.pathname.endsWith('esummary.fcgi')) {
            return jsonResponse({
              result: {
                '68014859': {
                  uid: '68014859',
                  ds_recordtype: 'descriptor',
                  ds_meshui: 'D014859',
                  ds_meshterms: [
                    'Warfarin',
                    'sr-38',
                    'coumadin',
                    'marevan',
                    'aldokumar',
                    'warfant',
                    'panwarfin',
                    'prothromadin',
                    'sofarin',
                    'tintorane',
                    'warfilone',
                    'extra syn 1',
                    'extra syn 2',
                    'extra syn 3'
                  ],
                  ds_subheading: ['pharmacology', 'administration and dosage', 'adverse effects'],
                  ds_idxlinks: [{ treenum: 'D03.438.150.446.520.914' }]
                }
              }
            });
          }
          throw new Error(`Unexpected URL: ${url.toString()}`);
        })
      );

      const resolved = await resolveConceptGroupOfficial(
        {
          conceptFr: 'warfarine',
          conceptEn: 'Warfarin',
          kind: 'drug_inn'
        },
        'C',
        'c-1'
      );

      expect(resolved.group.resolutionState).toBe('mesh');
      expect(resolved.group.freeTermsEn.length).toBeLessThanOrEqual(10);
      expect(resolved.group.freeTermsEn[0]).toBe('warfarin');
      expect(resolved.group.freeTermsEn).not.toContain('sr-38');
    });

    it('Auto-troncature monolexicale : seuil >= 6 caractères (benzo non tronqué, mortal conservé) et désactivée sur kind === drug_inn', () => {
      const stems = computeDerivationalStemsRust([], ['benzo', 'nsaid', 'mortal', 'delirium'], []);
      expect(stems).not.toContain('benzo');
      expect(stems).not.toContain('nsaid');
      expect(stems).toContain('mortal');
      expect(stems).toContain('delirium');

      const compiledDrug = compileStructuredAxisRust(
        {
          picoType: 'I',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            makeGroup({
              id: 'i-1',
              conceptEn: 'empagliflozin',
              kind: 'drug_inn',
              scrTerms: ['empagliflozin'],
              freeTermsEn: ['jardiance'],
              resolutionState: 'supplementary_concept'
            })
          ]
        },
        { strategy: 'balanced', useTruncation: true }
      );
      expect(compiledDrug.truncationsEmitted).toEqual([]);
      expect(compiledDrug.tiabTermsEmitted).toContain('"jardiance"[tiab]');
    });
  });

  // =========================================================================
  // LOT 3 : Garde-fous sur les replis MeSH
  // =========================================================================
  describe('Lot 3 · Garde-fous sur les replis MeSH (broaderMeshRoot)', () => {
    it('isTooBroadFallbackTree bloque les racines de profondeur <= 1 (E01, C06, C08, D27) sans casser les profondeurs >= 2 ni les tableaux vides', () => {
      expect(isTooBroadFallbackTree(['E01'], 'I')).toBe(true);
      expect(isTooBroadFallbackTree(['C06'], 'P')).toBe(true);
      expect(isTooBroadFallbackTree(['C08'], 'O')).toBe(true);
      expect(isTooBroadFallbackTree(['D27'], 'I')).toBe(true);

      expect(isTooBroadFallbackTree(['D27.505.519.936'], 'I')).toBe(false);
      expect(isTooBroadFallbackTree(['C10.597.617.152.500'], 'P')).toBe(false);
      expect(isTooBroadFallbackTree([], 'P')).toBe(false);
      expect(isTooBroadFallbackTree(undefined, 'I')).toBe(false);
    });

    it('Rejette un repli broaderMeshRoot de profondeur <= 1 (C08) -> bascule en free_text et enregistre la racine dans unresolvedMeshTerms', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
            'http://localhost'
          );
          if (url.pathname.endsWith('esearch.fcgi')) {
            const bodyParams = typeof init?.body === 'string' ? new URLSearchParams(init.body) : null;
            const term = (bodyParams?.get('term') || url.searchParams.get('term') || '').toLowerCase();
            if (term.includes('cardiovascular diseases')) {
              return jsonResponse({ esearchresult: { idlist: ['68002318'] } });
            }
            return jsonResponse({ esearchresult: { idlist: [] } });
          }
          if (url.pathname.endsWith('esummary.fcgi')) {
            return jsonResponse({
              result: {
                '68002318': {
                  uid: '68002318',
                  ds_recordtype: 'descriptor',
                  ds_meshui: 'D002318',
                  ds_meshterms: ['Cardiovascular Diseases'],
                  ds_subheading: ['epidemiology'],
                  ds_idxlinks: [{ treenum: 'C08' }]
                }
              }
            });
          }
          throw new Error(`Unexpected URL: ${url.toString()}`);
        })
      );

      const resolved = await resolveConceptGroupOfficial(
        {
          conceptFr: 'événement cardiovasculaire composite',
          conceptEn: 'composite cardiovascular event',
          broaderMeshRoot: 'Cardiovascular Diseases',
          kind: 'outcome',
          synonymsTiab: ['MACE']
        },
        'O',
        'o-1'
      );

      expect(resolved.group.resolutionState).toBe('free_text');
      expect(resolved.group.meshDescriptors).toEqual([]);
      expect(resolved.group.freeTermsEn).toContain('composite cardiovascular event');
      expect(resolved.group.freeTermsEn).toContain('mace');
      expect(resolved.unresolvedMeshTerms).toContain('Cardiovascular Diseases');
    });

    it('Sur fellBackToBroader valide (profondeur >= 2, ex. Telemedicine) : n injecte PAS les entryTerms du parent dans freeTermsEn', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
            'http://localhost'
          );
          if (url.pathname.endsWith('esearch.fcgi')) {
            const bodyParams = typeof init?.body === 'string' ? new URLSearchParams(init.body) : null;
            const term = (bodyParams?.get('term') || url.searchParams.get('term') || '').toLowerCase();
            if (term.includes('telemedicine')) {
              return jsonResponse({ esearchresult: { idlist: ['68017216'] } });
            }
            return jsonResponse({ esearchresult: { idlist: [] } });
          }
          if (url.pathname.endsWith('esummary.fcgi')) {
            return jsonResponse({
              result: {
                '68017216': {
                  uid: '68017216',
                  ds_recordtype: 'descriptor',
                  ds_meshui: 'D017216',
                  ds_meshterms: ['Telemedicine', 'Mobile Health', 'mHealth', 'Telehealth', 'eHealth'],
                  ds_subheading: ['methods'],
                  ds_idxlinks: [{ treenum: 'N04.590.374.800' }]
                }
              }
            });
          }
          throw new Error(`Unexpected URL: ${url.toString()}`);
        })
      );

      const resolved = await resolveConceptGroupOfficial(
        {
          conceptFr: 'téléconsultation vidéo',
          conceptEn: 'video teleconsultation',
          broaderMeshRoot: 'Telemedicine',
          kind: 'procedure',
          synonymsTiab: ['video consultation']
        },
        'I',
        'i-1'
      );

      expect(resolved.group.resolutionState).toBe('mesh');
      expect(resolved.group.meshDescriptors).toEqual(['Telemedicine']);
      expect(resolved.group.freeTermsEn).toContain('video teleconsultation');
      expect(resolved.group.freeTermsEn).toContain('video consultation');
      expect(resolved.group.freeTermsEn).not.toContain('mobile health');
      expect(resolved.group.freeTermsEn).not.toContain('mhealth');
      expect(resolved.group.freeTermsEn).not.toContain('ehealth');
    });
  });

  // =========================================================================
  // LOT 4 : Garde-fous AST / Comparateur C / Patcher
  // =========================================================================
  describe('Lot 4 · Garde-fous AST, Comparateur C & Patcher', () => {
    it('isPassiveComparatorConcept reconnaît les préfixes négatifs sans faux positif sur alternative active, et reste borné à l axe C dans resolveStructuredAxisMesh', async () => {
      expect(isPassiveComparatorConcept('pas de traitement')).toBe(true);
      expect(isPassiveComparatorConcept('sans antibiotique')).toBe(true);
      expect(isPassiveComparatorConcept('without anticoagulation')).toBe(true);
      expect(isPassiveComparatorConcept('no statin')).toBe(true);
      expect(isPassiveComparatorConcept('aucune intervention')).toBe(true);

      // Alternatives actives explicites -> NON passives
      expect(isPassiveComparatorConcept('pas de statine, ézétimibe seul')).toBe(false);
      expect(isPassiveComparatorConcept('no aspirin vs clopidogrel')).toBe(false);

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse({ esearchresult: { idlist: [] } }))
      );

      // Ne vide PAS un axe P ("Patients sans diabète") ni un axe O ("Survie sans récidive")
      const pAxis = await resolveStructuredAxisMesh('Patients sans diabète', 'P', undefined, [
        { conceptFr: 'patients sans diabète', conceptEn: 'nondiabetic patients', kind: 'condition' }
      ]);
      expect(pAxis.structuredAxis.active).toBe(true);
      expect(pAxis.structuredAxis.groups).toHaveLength(1);

      const oAxis = await resolveStructuredAxisMesh('Survie sans récidive', 'O', undefined, [
        { conceptFr: 'survie sans récidive', conceptEn: 'recurrence-free survival', kind: 'outcome' }
      ]);
      expect(oAxis.structuredAxis.active).toBe(true);
      expect(oAxis.structuredAxis.groups).toHaveLength(1);
    });

    it('applyQueryPatchTransaction : lève le deadlock sur comparateur C passif ou silence Cochrane hors drug_inn, mais conserve le verrou Warfarin (drug_inn)', () => {
      const passiveCAxes: StructuredAxis[] = [
        {
          picoType: 'C',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            makeGroup({
              id: 'c-1',
              labelFr: 'sans traitement actif',
              conceptEn: 'no active treatment',
              kind: 'procedure',
              freeTermsEn: ['no active treatment']
            })
          ]
        }
      ];

      const resPassive = applyQueryPatchTransaction(
        passiveCAxes,
        {
          rationaleFr: 'Désactiver comparateur passif',
          operations: [{ op: 'remove_group', groupId: 'c-1', reason: 'Comparateur passif' }]
        },
        { initialComparatorActive: true, articleCount: 180 }
      );
      expect(resPassive.appliedOps).toHaveLength(1);
      expect(resPassive.nextAxes[0].active).toBe(false);
      expect(resPassive.nextAxes[0].groups).toHaveLength(0);

      const silenceProcedureAxes: StructuredAxis[] = [
        {
          picoType: 'C',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            makeGroup({
              id: 'c-1',
              labelFr: 'kinésithérapie conventionnelle',
              conceptEn: 'conventional physiotherapy',
              kind: 'procedure',
              freeTermsEn: ['conventional physiotherapy']
            })
          ]
        }
      ];
      const resSilence = applyQueryPatchTransaction(
        silenceProcedureAxes,
        {
          rationaleFr: 'Silence Cochrane (< 25 notices)',
          operations: [{ op: 'remove_group', groupId: 'c-1', reason: 'Volume trop faible' }]
        },
        { initialComparatorActive: true, articleCount: 8 }
      );
      expect(resSilence.appliedOps).toHaveLength(1);
      expect(resSilence.nextAxes[0].active).toBe(false);

      // Verrou strict sur drug_inn (Warfarin) même en silence Cochrane
      const warfarinAxes: StructuredAxis[] = [
        {
          picoType: 'C',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            makeGroup({
              id: 'c-1',
              labelFr: 'warfarine',
              conceptEn: 'Warfarin',
              kind: 'drug_inn',
              meshDescriptors: ['Warfarin'],
              freeTermsEn: ['warfarin'],
              resolutionState: 'mesh'
            })
          ]
        }
      ];
      const resWarfarin = applyQueryPatchTransaction(
        warfarinAxes,
        {
          rationaleFr: 'Tentative suppression Warfarin',
          operations: [{ op: 'remove_group', groupId: 'c-1', reason: 'Silence' }]
        },
        { initialComparatorActive: true, articleCount: 5 }
      );
      expect(resWarfarin.appliedOps).toHaveLength(0);
      expect(resWarfarin.rejectedOps).toHaveLength(1);
      expect(resWarfarin.nextAxes[0].active).toBe(true);
    });

    it('set_axis_operator : bloque AND sur I avec 2 DCI substitutives (Diclofenac / Ketoprofen), mais autorise AND sur P (comorbidités)', () => {
      const axes: StructuredAxis[] = [
        {
          picoType: 'P',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            makeGroup({ id: 'p-1', conceptEn: 'Type 2 Diabetes', kind: 'condition' }),
            makeGroup({ id: 'p-2', conceptEn: 'Chronic Kidney Disease', kind: 'condition' })
          ]
        },
        {
          picoType: 'I',
          active: true,
          interGroupOperator: 'OR',
          groups: [
            makeGroup({ id: 'i-1', conceptEn: 'Diclofenac', kind: 'drug_inn' }),
            makeGroup({ id: 'i-2', conceptEn: 'Ketoprofen', kind: 'drug_inn' })
          ]
        }
      ];

      const result = applyQueryPatchTransaction(axes, {
        rationaleFr: 'Test opérateur inter-groupes',
        operations: [
          { op: 'set_axis_operator', axis: 'I', operator: 'AND' },
          { op: 'set_axis_operator', axis: 'P', operator: 'AND' }
        ]
      });

      expect(result.rejectedOps).toHaveLength(1);
      expect(result.rejectedOps[0].op).toEqual({ op: 'set_axis_operator', axis: 'I', operator: 'AND' });
      expect(result.appliedOps).toEqual([{ op: 'set_axis_operator', axis: 'P', operator: 'AND' }]);
      expect(result.nextAxes.find((a) => a.picoType === 'I')?.interGroupOperator).toBe('OR');
      expect(result.nextAxes.find((a) => a.picoType === 'P')?.interGroupOperator).toBe('AND');
    });
  });

  // =========================================================================
  // LOT 5 : Protection de l'axe P contre la disparition silencieuse
  // =========================================================================
  describe('Lot 5 · Protection de l axe P gériatrique', () => {
    it('Maintient l axe P gériatrique (> 75 ans vivant à domicile) actif avec interGroupOperator = OR', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
            'http://localhost'
          );
          if (url.pathname.endsWith('esearch.fcgi')) {
            const bodyParams = typeof init?.body === 'string' ? new URLSearchParams(init.body) : null;
            const term = (bodyParams?.get('term') || url.searchParams.get('term') || '').toLowerCase();
            if (term.includes('aged')) {
              return jsonResponse({ esearchresult: { idlist: ['68000368'] } });
            }
            return jsonResponse({ esearchresult: { idlist: [] } });
          }
          if (url.pathname.endsWith('esummary.fcgi')) {
            return jsonResponse({
              result: {
                '68000368': {
                  uid: '68000368',
                  ds_recordtype: 'descriptor',
                  ds_meshui: 'D000368',
                  ds_meshterms: ['Aged', 'Elderly'],
                  ds_subheading: [],
                  ds_idxlinks: [{ treenum: 'M01.060.116.100' }]
                }
              }
            });
          }
          throw new Error(`Unexpected URL: ${url.toString()}`);
        })
      );

      const resolved = await resolveStructuredAxisMesh(
        'Personnes âgées de plus de 75 ans vivant à domicile',
        'P',
        undefined,
        [
          {
            conceptFr: 'personnes âgées',
            conceptEn: 'Aged',
            kind: 'demographic',
            synonymsTiab: ['elderly', 'older adults']
          }
        ]
      );

      expect(resolved.structuredAxis.active).toBe(true);
      expect(resolved.structuredAxis.interGroupOperator).toBe('OR');
      expect(resolved.structuredAxis.groups).toHaveLength(1);
      expect(resolved.structuredAxis.groups[0].excludedByCochraneDefault).toBeFalsy();
      expect(resolved.structuredAxis.groups[0].meshDescriptors).toEqual(['Aged']);
    });

    it('Verrou déterministe demographic_unrestricted : empêche le LLM de désactiver une population gériatrique spécifique (> 75 ans vivant à domicile)', async () => {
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

      saveAiConfig({ provider: 'openai', apiKey: 'sk-test-lot5-geriatric-0001' });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          jsonResponse({
            model: 'gpt-4.1-mini',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    approach: 'pico',
                    p: 'Personnes âgées de plus de 75 ans vivant à domicile',
                    i: 'Télésuivi infirmier',
                    c: 'Soins courants',
                    o: 'Hospitalisation non programmée',
                    not: '',
                    qualifications: {
                      p: {
                        axisRole: 'demographic_unrestricted',
                        impliedSubheadings: [],
                        coreClinicalConcept: '',
                        atomicConcepts: [
                          {
                            conceptFr: 'personnes âgées',
                            conceptEn: 'Aged',
                            broaderMeshRoot: null,
                            kind: 'demographic',
                            synonymsTiab: ['elderly', 'older adults']
                          }
                        ]
                      },
                      i: {
                        axisRole: 'clinical_condition',
                        impliedSubheadings: [],
                        coreClinicalConcept: 'Télésuivi infirmier',
                        atomicConcepts: []
                      },
                      c: {
                        axisRole: 'passive_comparator',
                        impliedSubheadings: [],
                        coreClinicalConcept: '',
                        atomicConcepts: []
                      },
                      o: {
                        axisRole: 'clinical_condition',
                        impliedSubheadings: [],
                        coreClinicalConcept: 'Hospitalisation non programmée',
                        atomicConcepts: []
                      },
                      not: {
                        axisRole: 'clinical_condition',
                        impliedSubheadings: [],
                        coreClinicalConcept: '',
                        atomicConcepts: []
                      },
                      recommendedActivePico: { p: true, i: true, c: false, o: true, not: false }
                    },
                    confidence: 92,
                    reasoning: 'Question gériatrique ciblée.'
                  })
                }
              }
            ]
          })
        )
      );

      const extracted = await aiExtractClinicalPico(
        'Chez les personnes âgées de plus de 75 ans vivant à domicile, quel est l impact du télésuivi infirmier sur les hospitalisations non programmées ?'
      );

      expect(extracted.qualifications?.p?.axisRole).not.toBe('demographic_unrestricted');
      expect(extracted.qualifications?.recommendedActivePico?.p).toBe(true);
      expect(extracted.qualifications?.p?.coreClinicalConcept).toContain('75 ans');
    });

    it('Maintient P coché (recommendedActivePico.p = true) sur population mixte pathologie + démographie même si le LLM renvoie false', async () => {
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

      saveAiConfig({ provider: 'openai', apiKey: 'sk-test-mixed-p-0001' });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          jsonResponse({
            model: DEFAULT_FAST_MODEL,
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    approach: 'pico',
                    p: 'Patients adultes atteints de diabète de type 2 suivis en soins primaires',
                    i: 'Inhibiteurs SGLT2',
                    c: '',
                    o: 'Mortalité cardiovasculaire',
                    not: '',
                    qualifications: {
                      p: {
                        axisRole: 'clinical_condition',
                        impliedSubheadings: [],
                        coreClinicalConcept: 'Diabète de type 2',
                        atomicConcepts: [
                          {
                            conceptFr: 'diabète de type 2',
                            conceptEn: 'Diabetes Mellitus, Type 2',
                            broaderMeshRoot: null,
                            kind: 'condition',
                            synonymsTiab: ['type 2 diabetes']
                          }
                        ]
                      },
                      i: {
                        axisRole: 'clinical_condition',
                        impliedSubheadings: [],
                        coreClinicalConcept: 'Inhibiteurs SGLT2',
                        atomicConcepts: []
                      },
                      c: {
                        axisRole: 'passive_comparator',
                        impliedSubheadings: [],
                        coreClinicalConcept: '',
                        atomicConcepts: []
                      },
                      o: {
                        axisRole: 'clinical_condition',
                        impliedSubheadings: [],
                        coreClinicalConcept: 'Mortalité cardiovasculaire',
                        atomicConcepts: []
                      },
                      not: {
                        axisRole: 'clinical_condition',
                        impliedSubheadings: [],
                        coreClinicalConcept: '',
                        atomicConcepts: []
                      },
                      recommendedActivePico: { p: false, i: true, c: false, o: true, not: false }
                    },
                    confidence: 94,
                    reasoning: 'Population mixte avec diabète de type 2.'
                  })
                }
              }
            ]
          })
        )
      );

      const extracted = await aiExtractClinicalPico(
        'Chez les patients adultes atteints de diabète de type 2 suivis en soins primaires, quel est l effet des inhibiteurs SGLT2 sur la mortalité cardiovasculaire ?'
      );

      expect(extracted.qualifications?.recommendedActivePico?.p).toBe(true);
    });

    it('esearch.fcgi utilise GET pour les requêtes courtes (< 1800 car.) et POST form-urlencoded pour les requêtes longues', async () => {
      const calls: Array<{ url: string; method: string; contentType: string | null; body: string | null }> = [];
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          const headers = new Headers(init?.headers);
          calls.push({
            url,
            method: (init?.method || 'GET').toUpperCase(),
            contentType: headers.get('Content-Type'),
            body: typeof init?.body === 'string' ? init.body : null
          });
          if (url.includes('esearch.fcgi')) {
            return jsonResponse({ esearchresult: { count: '42', idlist: ['12345678'], querytranslation: 'test' } });
          }
          return jsonResponse({ result: { uids: [] } });
        })
      );

      await queryPubMedLive('("Diabetes Mellitus, Type 2"[Mesh])');
      expect(calls[0].method).toBe('GET');
      expect(calls[0].url).toContain('esearch.fcgi?');
      expect(calls[0].url).toContain('retmode=json');

      calls.length = 0;
      const longQuery = Array.from({ length: 80 }, (_, idx) => `"term${idx}"[tiab]`).join(' OR ');
      await queryPubMedLive(`(${longQuery})`);
      expect(calls[0].method).toBe('POST');
      expect(calls[0].contentType).toBe('application/x-www-form-urlencoded');
      expect(calls[0].body).toContain('retmode=json');
      expect(calls[0].body).toContain('db=pubmed');
    });

    it('testNcbiConnection et canUnlockAllPrerequisites exigent OpenAI + NCBI PubMed + HeTOP et testent la clé NCBI', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          expect(url).toBe('/api/secrets/ncbi/test');
          expect(url).not.toContain('api_key=');
          expect(init?.method).toBe('POST');
          const bodyStr = String(init?.body ?? '');
          if (!bodyStr) {
            return jsonResponse({
              ok: false,
              code: 'not_configured',
              message: 'Aucune clé API NCBI PubMed enregistrée.'
            });
          }
          if (bodyStr.includes('invalid-ncbi-key')) {
            return jsonResponse({
              ok: false,
              code: 'invalid_key',
              httpStatus: 400,
              message: 'Clé API NCBI invalide ou refusée (HTTP 400).'
            });
          }
          return jsonResponse({
            ok: true,
            latencyMs: 15,
            httpStatus: 200,
            message: 'Connecté · NCBI PubMed (15 ms)'
          });
        })
      );

      const missingRes = await testNcbiConnection('');
      expect(missingRes.ok).toBe(false);

      const badRes = await testNcbiConnection('invalid-ncbi-key');
      expect(badRes.ok).toBe(false);
      expect(badRes.httpStatus).toBe(400);

      const okRes = await testNcbiConnection('valid-ncbi-key-123456');
      expect(okRes.ok).toBe(true);
      expect(okRes.httpStatus).toBe(200);
      expect(okRes.message).toContain('NCBI PubMed');

      // Déverrouillage bloqué si l'un des 3 accès manque ou a échoué
      expect(
        canUnlockAllPrerequisites({
          activeKey: 'sk-proj-ValidKey123456',
          testedStatus: null,
          ncbiKey: '',
          ncbiTestedStatus: null,
          hetopUser: 'user',
          hetopPass: 'pass',
          hetopTestedStatus: null
        })
      ).toBe(false);

      expect(
        canUnlockAllPrerequisites({
          activeKey: 'sk-proj-ValidKey123456',
          testedStatus: null,
          ncbiKey: 'valid-ncbi-key-123456',
          ncbiTestedStatus: null,
          hetopUser: '',
          hetopPass: '',
          hetopTestedStatus: null
        })
      ).toBe(false);

      expect(
        canUnlockAllPrerequisites({
          activeKey: 'sk-proj-ValidKey123456',
          testedStatus: null,
          ncbiKey: 'valid-ncbi-key-123456',
          ncbiTestedStatus: badRes,
          hetopUser: 'user',
          hetopPass: 'pass',
          hetopTestedStatus: null
        })
      ).toBe(false);

      expect(
        canUnlockAllPrerequisites({
          activeKey: 'sk-proj-ValidKey123456',
          testedStatus: null,
          ncbiKey: 'valid-ncbi-key-123456',
          ncbiTestedStatus: okRes,
          hetopUser: 'user',
          hetopPass: 'pass',
          hetopTestedStatus: { ok: true }
        })
      ).toBe(true);
    });

    it('recommendedActivePico & resolveActivePicoFromExtraction : applique c=false (Soins usuels) et p=false (Adultes > 65 ans) sans hériter d un état précédent', async () => {
      expect(isPassiveComparatorConcept('Soins usuels')).toBe(true);
      expect(isPassiveComparatorConcept('Prise en charge usuelle')).toBe(true);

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

      saveAiConfig({ provider: 'openai', apiKey: 'sk-test-rec-active-0001' });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          jsonResponse({
            model: DEFAULT_FAST_MODEL,
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    approach: 'pico',
                    p: 'Adultes > 65 ans',
                    i: 'Vaccination antigrippale haute dose',
                    c: 'Soins usuels',
                    o: 'Hospitalisation pour grippe',
                    not: '',
                    qualifications: {
                      p: {
                        axisRole: 'demographic_unrestricted',
                        impliedSubheadings: [],
                        coreClinicalConcept: '',
                        atomicConcepts: [
                          {
                            conceptFr: 'adultes > 65 ans',
                            conceptEn: 'Aged',
                            broaderMeshRoot: null,
                            kind: 'demographic',
                            synonymsTiab: ['elderly']
                          }
                        ]
                      },
                      i: {
                        axisRole: 'clinical_condition',
                        impliedSubheadings: [],
                        coreClinicalConcept: 'Vaccination antigrippale haute dose',
                        atomicConcepts: []
                      },
                      c: {
                        axisRole: 'passive_comparator',
                        impliedSubheadings: [],
                        coreClinicalConcept: '',
                        atomicConcepts: []
                      },
                      o: {
                        axisRole: 'clinical_condition',
                        impliedSubheadings: [],
                        coreClinicalConcept: 'Hospitalisation pour grippe',
                        atomicConcepts: []
                      },
                      not: {
                        axisRole: 'clinical_condition',
                        impliedSubheadings: [],
                        coreClinicalConcept: '',
                        atomicConcepts: []
                      },
                      recommendedActivePico: { p: false, i: true, c: false, o: true, not: false }
                    },
                    confidence: 95,
                    reasoning: 'Population purement démographique et comparateur passif.'
                  })
                }
              }
            ]
          })
        )
      );

      const extracted = await aiExtractClinicalPico(
        'Chez les adultes > 65 ans, quel est l effet du vaccin antigrippal haute dose par rapport aux soins usuels sur les hospitalisations ?'
      );

      expect(extracted.qualifications?.recommendedActivePico).toEqual({
        p: false,
        i: true,
        c: false,
        o: true,
        not: false
      });

      const appliedActive = resolveActivePicoFromExtraction(extracted);
      expect(appliedActive).toEqual({ p: false, i: true, c: false, o: true, not: false });
    });

    it('Axe P disjonctif : "maladie d Alzheimer ou de maladie de Parkinson" génère interGroupOperator = OR (et AND pour comorbidités cumulatives "et")', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = new URL(
            typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url,
            'http://localhost'
          );
          if (url.pathname.endsWith('esearch.fcgi')) {
            const bodyParams = typeof init?.body === 'string' ? new URLSearchParams(init.body) : null;
            const term = (bodyParams?.get('term') || url.searchParams.get('term') || '').toLowerCase();
            if (term.includes('alzheimer')) {
              return jsonResponse({ esearchresult: { idlist: ['68000544'] } });
            }
            if (term.includes('parkinson')) {
              return jsonResponse({ esearchresult: { idlist: ['68010300'] } });
            }
            return jsonResponse({ esearchresult: { idlist: [] } });
          }
          if (url.pathname.endsWith('esummary.fcgi')) {
            if (url.searchParams.get('id')?.includes('68000544')) {
              return jsonResponse({
                result: {
                  '68000544': {
                    uid: '68000544',
                    ds_recordtype: 'descriptor',
                    ds_meshui: 'D000544',
                    ds_meshterms: ['Alzheimer Disease', "Alzheimer's Disease"],
                    ds_subheading: ['therapy'],
                    ds_idxlinks: [{ treenum: 'C10.228.140.380.100' }]
                  }
                }
              });
            }
            return jsonResponse({
              result: {
                '68010300': {
                  uid: '68010300',
                  ds_recordtype: 'descriptor',
                  ds_meshui: 'D010300',
                  ds_meshterms: ['Parkinson Disease', "Parkinson's Disease"],
                  ds_subheading: ['therapy'],
                  ds_idxlinks: [{ treenum: 'C10.228.140.079.862.500' }]
                }
              }
            });
          }
          throw new Error(`Unexpected URL: ${url.toString()}`);
        })
      );

      const disjunctive = await resolveStructuredAxisMesh(
        "Patients atteints de maladie d'Alzheimer ou de maladie de Parkinson",
        'P',
        undefined,
        [
          { conceptFr: "maladie d'Alzheimer", conceptEn: 'Alzheimer Disease', kind: 'condition' },
          { conceptFr: 'maladie de Parkinson', conceptEn: 'Parkinson Disease', kind: 'condition' }
        ]
      );
      expect(disjunctive.structuredAxis.interGroupOperator).toBe('OR');

      clearMeshResolutionCaches();
      const conjunctive = await resolveStructuredAxisMesh(
        "Patients atteints de maladie d'Alzheimer et de maladie de Parkinson",
        'P',
        undefined,
        [
          { conceptFr: "maladie d'Alzheimer", conceptEn: 'Alzheimer Disease', kind: 'condition' },
          { conceptFr: 'maladie de Parkinson', conceptEn: 'Parkinson Disease', kind: 'condition' }
        ]
      );
      expect(conjunctive.structuredAxis.interGroupOperator).toBe('AND');
    });

    it('Déduplication MeSH P / O : retire "Migraine Disorders"[Mesh] redondant de O en conservant les [tiab] spécifiques d O', () => {
      const blocks: MappedBlock[] = [
        {
          picoType: 'P',
          originalText: 'Adultes souffrant de migraine',
          descriptor: 'Migraine Disorders',
          meshId: 'D008881',
          descriptors: [
            { descriptor: 'Migraine Disorders', meshId: 'D008881', noExp: false, isMajor: false }
          ],
          entryTerms: ['migraine', 'migraine disorders'],
          truncationTerms: [],
          structuredAxis: {
            picoType: 'P',
            active: true,
            interGroupOperator: 'AND',
            groups: [
              makeGroup({
                id: 'p-1',
                labelFr: 'migraine',
                conceptEn: 'Migraine Disorders',
                kind: 'condition',
                meshDescriptors: ['Migraine Disorders'],
                freeTermsEn: ['migraine'],
                resolutionState: 'mesh'
              })
            ]
          }
        },
        {
          picoType: 'O',
          originalText: 'Fréquence des crises de migraine',
          descriptor: 'Migraine Disorders',
          meshId: 'D008881',
          descriptors: [
            { descriptor: 'Migraine Disorders', meshId: 'D008881', noExp: false, isMajor: false }
          ],
          entryTerms: ['migraine disorders', 'migraine attack frequency', 'monthly migraine days'],
          truncationTerms: [],
          structuredAxis: {
            picoType: 'O',
            active: true,
            interGroupOperator: 'OR',
            groups: [
              makeGroup({
                id: 'o-1',
                labelFr: 'fréquence des crises de migraine',
                conceptEn: 'migraine attack frequency',
                kind: 'outcome',
                meshDescriptors: ['Migraine Disorders'],
                freeTermsEn: ['migraine disorders', 'migraine attack frequency', 'monthly migraine days'],
                resolutionState: 'mesh'
              })
            ]
          }
        }
      ];

      const deduped = deduplicatePopulationOutcomeMeshOverlap(blocks);
      const oBlock = deduped.find((b) => b.picoType === 'O')!;
      expect(oBlock.descriptors).toEqual([]);
      expect(oBlock.structuredAxis?.groups[0].meshDescriptors).toEqual([]);
      expect(oBlock.structuredAxis?.groups[0].resolutionState).toBe('free_text');
      expect(oBlock.structuredAxis?.groups[0].freeTermsEn).toEqual([
        'migraine attack frequency',
        'monthly migraine days'
      ]);

      const { pubmedQuery, embaseQuery } = buildQuerySyntax(blocks, {
        strategy: 'balanced',
        useTruncation: false,
        filters: []
      });
      const meshMatches = pubmedQuery.match(/"Migraine Disorders"\[Mesh\]/g) || [];
      expect(meshMatches).toHaveLength(1);
      expect(pubmedQuery).toContain('"migraine attack frequency"[tiab]');
      expect(pubmedQuery).toContain('"monthly migraine days"[tiab]');
      expect(embaseQuery).not.toContain(':ti,ab,kw,de');
    });
  });
});
