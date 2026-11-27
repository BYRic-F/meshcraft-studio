import { describe, it, expect, vi } from 'vitest';
import { reconcileAuditWithQuery } from '../../src/services/localAiService';
import {
  applyQueryPatchTransaction,
  resolveDirtyGroupsIncremental
} from '../../src/services/queryPatchEngine';
import { computeRefinementStateFingerprint } from '../../src/services/multiAgentWorkflow';
import type {
  CompiledAxisInventory,
  ConceptGroup,
  StructuredAxis
} from '../../src/types/structuredQuery';

function makeGroup(overrides: Partial<ConceptGroup> & Pick<ConceptGroup, 'id' | 'conceptEn' | 'kind'>): ConceptGroup {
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

describe('Lot 3 · Audit vérifié & Patch atomique (6 invariants)', () => {
  it('1. reconcileAuditWithQuery supprime les recommandations/observations hallucinées déjà présentes dans pubmedQuery ou compiledInventory, et conserve celles réellement absentes', () => {
    const pubmedQuery =
      '(("Atrial Fibrillation"[Mesh] OR "atrial fibrillation"[tiab]) AND ("apixaban"[nm] OR apixaban*[tiab] OR "empagliflozin"[tiab]))';

    const compiledInventory: CompiledAxisInventory[] = [
      {
        axis: 'I',
        meshTermsEmitted: [],
        scrTermsEmitted: ['apixaban', 'empagliflozin'],
        twTermsEmitted: [],
        truncationsEmitted: ['apixaban*'],
        tiabTermsEmitted: ['apixaban*', 'empagliflozin']
      }
    ];

    const reconciled = reconcileAuditWithQuery(
      {
        observations: [
          { severity: 'warning', text: 'Ajouter apixaban*[tiab] pour capturer toutes les variantes.' },
          { severity: 'warning', text: 'Consider adding empagliflozin[tiab] to intervention axis.' },
          { severity: 'warning', text: 'Ajouter dabigatran[tiab] si les autres AOD sont inclus.' },
          { severity: 'ok', text: 'Structure PICO conforme.' }
        ],
        recommendations: [
          'Ajouter apixaban*[tiab]',
          'Consider adding empagliflozin[tiab]',
          'Ajouter dabigatran[tiab]'
        ]
      },
      pubmedQuery,
      compiledInventory
    );

    const obsTexts = reconciled.observations.map((o) => (typeof o === 'string' ? o : o.text));
    expect(obsTexts).not.toContain('Ajouter apixaban*[tiab] pour capturer toutes les variantes.');
    expect(obsTexts).not.toContain('Consider adding empagliflozin[tiab] to intervention axis.');
    expect(obsTexts).toContain('Ajouter dabigatran[tiab] si les autres AOD sont inclus.');
    expect(obsTexts).toContain('Structure PICO conforme.');

    expect(reconciled.recommendations).toEqual(['Ajouter dabigatran[tiab]']);
  });

  it('2. Verrou DCI / lockedByUser : remove_group sur rivaroxaban ou empagliflozin est rejeté dans rejectedOps et le groupe est conservé', () => {
    const axes: StructuredAxis[] = [
      {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          makeGroup({
            id: 'i-1',
            labelFr: 'rivaroxaban',
            conceptEn: 'rivaroxaban',
            kind: 'drug_inn',
            lockedByUser: true,
            scrTerms: ['rivaroxaban'],
            freeTermsEn: ['rivaroxaban'],
            resolutionState: 'supplementary_concept'
          }),
          makeGroup({
            id: 'i-2',
            labelFr: 'empagliflozine',
            conceptEn: 'empagliflozin',
            kind: 'drug_inn',
            scrTerms: ['empagliflozin'],
            freeTermsEn: ['empagliflozin'],
            resolutionState: 'supplementary_concept'
          })
        ]
      }
    ];

    const result = applyQueryPatchTransaction(axes, {
      rationaleFr: 'Test verrou DCI',
      operations: [
        { op: 'remove_group', groupId: 'i-1', reason: 'Redondant selon audit' },
        { op: 'remove_group', groupId: 'i-2', reason: 'Simplification' }
      ]
    });

    expect(result.appliedOps).toHaveLength(0);
    expect(result.rejectedOps).toHaveLength(2);
    expect(result.nextAxes[0].groups.map((g) => g.id)).toEqual(['i-1', 'i-2']);
  });

  it('3. Verrou Comparateur C actif : remove_group sur le seul groupe Warfarin de C est rejeté et l axe C reste actif', () => {
    const axes: StructuredAxis[] = [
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
            meshDescriptors: ['"Warfarin"[Mesh]'],
            freeTermsEn: ['warfarin'],
            resolutionState: 'mesh'
          })
        ]
      }
    ];

    const result = applyQueryPatchTransaction(
      axes,
      {
        rationaleFr: 'Suppression comparateur',
        operations: [{ op: 'remove_group', groupId: 'c-1', reason: 'Comparateur jugé restrictif' }]
      },
      { initialComparatorActive: true }
    );

    expect(result.appliedOps).toHaveLength(0);
    expect(result.rejectedOps).toHaveLength(1);
    expect(result.nextAxes[0].active).toBe(true);
    expect(result.nextAxes[0].groups).toHaveLength(1);
    expect(result.nextAxes[0].groups[0].conceptEn).toBe('Warfarin');
  });

  it('4. Cliquet anti-régression MeSH Dxxxxxx : update_broader_root dont le resolver échoue en free_text déclenche le rollback vers D006333', async () => {
    const previousAxes: StructuredAxis[] = [
      {
        picoType: 'P',
        active: true,
        interGroupOperator: 'AND',
        groups: [
          makeGroup({
            id: 'p-1',
            labelFr: 'insuffisance cardiaque',
            conceptEn: 'Heart Failure',
            broaderMeshRoot: 'D006333',
            kind: 'condition',
            meshDescriptors: ['"Heart Failure"[Mesh]'],
            freeTermsEn: ['heart failure'],
            resolutionState: 'mesh'
          })
        ]
      }
    ];

    const patchResult = applyQueryPatchTransaction(previousAxes, {
      rationaleFr: 'Élargissement MeSH',
      operations: [
        {
          op: 'update_broader_root',
          groupId: 'p-1',
          broaderMeshRoot: 'Nonexistent Cardiac Syndrome'
        }
      ]
    });

    expect(patchResult.appliedOps).toHaveLength(1);
    expect(patchResult.dirtyGroupIds).toEqual(['p-1']);

    const failingResolver = vi.fn(async (group: ConceptGroup): Promise<ConceptGroup> => ({
      ...group,
      meshDescriptors: [],
      scrTerms: [],
      resolutionState: 'free_text'
    }));

    const resolved = await resolveDirtyGroupsIncremental(previousAxes, patchResult, failingResolver);

    expect(failingResolver).toHaveBeenCalledTimes(1);
    expect(resolved.rolledBackGroupIds).toEqual(['p-1']);
    const finalGroup = resolved.resolvedAxes[0].groups[0];
    expect(finalGroup.resolutionState).toBe('mesh');
    expect(finalGroup.meshDescriptors).toEqual(['"Heart Failure"[Mesh]']);
    expect(finalGroup.broaderMeshRoot).toBe('D006333');
  });

  it('5. Filtre anglais strict sur patch : add_synonyms ne retient que les termes anglais valides et add_group français est rejeté', () => {
    const axes: StructuredAxis[] = [
      {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          makeGroup({
            id: 'i-1',
            labelFr: 'inhibiteurs SGLT2',
            conceptEn: 'SGLT2 inhibitors',
            kind: 'drug_class',
            meshDescriptors: ['"Sodium-Glucose Transporter 2 Inhibitors"[Mesh]'],
            freeTermsEn: ['sglt2 inhibitors'],
            resolutionState: 'mesh'
          })
        ]
      },
      {
        picoType: 'P',
        active: true,
        interGroupOperator: 'AND',
        groups: []
      }
    ];

    const result = applyQueryPatchTransaction(axes, {
      rationaleFr: 'Ajout synonymes et concept',
      operations: [
        {
          op: 'add_synonyms',
          groupId: 'i-1',
          freeTermsEn: [
            'inhibiteurs sglt2',
            'fibrillation auriculaire',
            'stroke ischemique',
            'gliflozins',
            'SGLT2i'
          ]
        },
        {
          op: 'add_group',
          axis: 'P',
          labelFr: 'insuffisance cardiaque',
          conceptEn: 'insuffisance cardiaque',
          broaderMeshRoot: null,
          kind: 'condition',
          freeTermsEn: ['insuffisance cardiaque']
        }
      ]
    });

    const updatedI1 = result.nextAxes[0].groups[0];
    expect(updatedI1.freeTermsEn).toEqual(['sglt2 inhibitors', 'gliflozins', 'SGLT2i']);
    expect(result.appliedOps).toHaveLength(1);
    expect(result.appliedOps[0]).toEqual({
      op: 'add_synonyms',
      groupId: 'i-1',
      freeTermsEn: ['gliflozins', 'SGLT2i']
    });
    expect(result.rejectedOps).toHaveLength(1);
    expect(result.rejectedOps[0].op.op).toBe('add_group');
    expect(result.nextAxes[1].groups).toHaveLength(0);
  });

  it('6. Résolution incrémentale (spy) : avec 4 groupes et 1 seul groupe dirty, le resolver est appelé exactement 1 fois', async () => {
    const previousAxes: StructuredAxis[] = [
      {
        picoType: 'P',
        active: true,
        interGroupOperator: 'AND',
        groups: [
          makeGroup({
            id: 'p-1',
            conceptEn: 'Atrial Fibrillation',
            kind: 'condition',
            meshDescriptors: ['"Atrial Fibrillation"[Mesh]'],
            resolutionState: 'mesh'
          }),
          makeGroup({
            id: 'p-2',
            conceptEn: 'Type 2 Diabetes Mellitus',
            kind: 'condition',
            meshDescriptors: ['"Diabetes Mellitus, Type 2"[Mesh]'],
            resolutionState: 'mesh'
          })
        ]
      },
      {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          makeGroup({
            id: 'i-1',
            conceptEn: 'apixaban',
            kind: 'drug_inn',
            scrTerms: ['apixaban'],
            resolutionState: 'supplementary_concept'
          })
        ]
      },
      {
        picoType: 'O',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          makeGroup({
            id: 'o-1',
            conceptEn: 'Major Bleeding',
            broaderMeshRoot: 'Hemorrhage',
            kind: 'outcome',
            meshDescriptors: ['"Hemorrhage"[Mesh]'],
            resolutionState: 'mesh'
          })
        ]
      }
    ];

    const patchResult = applyQueryPatchTransaction(previousAxes, {
      rationaleFr: 'Mise à jour racine MeSH uniquement sur o-1',
      operations: [
        {
          op: 'update_broader_root',
          groupId: 'o-1',
          broaderMeshRoot: 'Gastrointestinal Hemorrhage'
        }
      ]
    });

    expect(patchResult.dirtyGroupIds).toEqual(['o-1']);

    const resolverSpy = vi.fn(async (group: ConceptGroup): Promise<ConceptGroup> => ({
      ...group,
      meshDescriptors: ['"Gastrointestinal Hemorrhage"[Mesh]'],
      resolutionState: 'mesh'
    }));

    const resolved = await resolveDirtyGroupsIncremental(previousAxes, patchResult, resolverSpy);

    expect(resolverSpy).toHaveBeenCalledTimes(1);
    expect(resolverSpy).toHaveBeenCalledWith(expect.objectContaining({ id: 'o-1' }));
    expect(resolved.resolvedCount).toBe(1);
    expect(resolved.rolledBackGroupIds).toEqual([]);
  });

  it('7. Verrou DCI / lockedByUser sur update_broader_root : rejeté dans rejectedOps, absent de dirtyGroupIds, broaderMeshRoot inchangé', () => {
    const axes: StructuredAxis[] = [
      {
        picoType: 'I',
        active: true,
        interGroupOperator: 'OR',
        groups: [
          makeGroup({
            id: 'i-1',
            labelFr: 'apixaban',
            conceptEn: 'apixaban',
            broaderMeshRoot: 'Factor Xa Inhibitors',
            kind: 'drug_inn',
            scrTerms: ['apixaban'],
            freeTermsEn: ['apixaban'],
            resolutionState: 'supplementary_concept'
          }),
          makeGroup({
            id: 'i-2',
            labelFr: 'classe verrouillée',
            conceptEn: 'Direct Oral Anticoagulants',
            broaderMeshRoot: 'Anticoagulants',
            kind: 'drug_class',
            lockedByUser: true,
            meshDescriptors: ['"Anticoagulants"[Mesh]'],
            freeTermsEn: ['direct oral anticoagulants'],
            resolutionState: 'mesh'
          })
        ]
      }
    ];

    const result = applyQueryPatchTransaction(axes, {
      rationaleFr: 'Tentative de modification de broaderMeshRoot sur groupes verrouillés',
      operations: [
        {
          op: 'update_broader_root',
          groupId: 'i-1',
          broaderMeshRoot: 'Anticoagulants'
        },
        {
          op: 'update_broader_root',
          groupId: 'i-2',
          broaderMeshRoot: 'Fibrinolytic Agents'
        }
      ]
    });

    expect(result.appliedOps).toHaveLength(0);
    expect(result.rejectedOps).toHaveLength(2);
    expect(result.dirtyGroupIds).toEqual([]);
    expect(result.nextAxes[0].groups[0].broaderMeshRoot).toBe('Factor Xa Inhibitors');
    expect(result.nextAxes[0].groups[1].broaderMeshRoot).toBe('Anticoagulants');
  });

  it('8. reconcileAuditWithQuery préserve les recommandations de filtres, plages de dates ou opérateurs booléens (AND/OR/NOT) même si un terme de l équation est cité', () => {
    const pubmedQuery =
      '(("Atrial Fibrillation"[Mesh] OR "atrial fibrillation"[tiab]) AND ("apixaban"[nm] OR "apixaban"[tiab]))';

    const reconciled = reconcileAuditWithQuery(
      {
        observations: [
          {
            severity: 'warning',
            text: 'Ajouter un filtre Essais randomisés [pt] pour réduire le volume autour de "apixaban"[tiab].'
          },
          {
            severity: 'warning',
            text: 'Ajouter apixaban[tiab] à la stratégie.'
          }
        ],
        recommendations: [
          'Ajouter un filtre ECR [pt] ou limiter la période [dp] pour les essais sur "apixaban"[tiab].',
          'Ajouter un opérateur NOT pour exclure les résumés de congrès sur "atrial fibrillation"[tiab].',
          'Ajouter "apixaban"[tiab]'
        ]
      },
      pubmedQuery
    );

    const obsTexts = reconciled.observations.map((o) => (typeof o === 'string' ? o : o.text));
    expect(obsTexts).toContain(
      'Ajouter un filtre Essais randomisés [pt] pour réduire le volume autour de "apixaban"[tiab].'
    );
    expect(obsTexts).not.toContain('Ajouter apixaban[tiab] à la stratégie.');

    expect(reconciled.recommendations).toEqual([
      'Ajouter un filtre ECR [pt] ou limiter la période [dp] pour les essais sur "apixaban"[tiab].',
      'Ajouter un opérateur NOT pour exclure les résumés de congrès sur "atrial fibrillation"[tiab].'
    ]);
  });

  it('9. computeRefinementStateFingerprint reste stable sur état identique (arrêt des tours à vide) et s invalide si l équation ou un filtre change', () => {
    const baseQuery = '("Arthritis, Rheumatoid"[Mesh]) AND ("Tumor Necrosis Factor Inhibitors"[Mesh])';
    const fp1 = computeRefinementStateFingerprint(baseQuery, {
      strategy: 'balanced',
      filters: ['humans_cochrane', 'rct'],
      activePico: { p: true, i: true, c: false, o: true, not: false }
    });
    const fpSame = computeRefinementStateFingerprint(`  ${baseQuery}  `, {
      strategy: 'balanced',
      filters: ['rct', 'humans_cochrane'],
      activePico: { p: true, i: true, c: false, o: true, not: false }
    });
    const fpFilterChanged = computeRefinementStateFingerprint(baseQuery, {
      strategy: 'balanced',
      filters: ['humans_cochrane'],
      activePico: { p: true, i: true, c: false, o: true, not: false }
    });
    const fpQueryChanged = computeRefinementStateFingerprint(`${baseQuery} AND ("Janus Kinase Inhibitors"[Mesh])`, {
      strategy: 'balanced',
      filters: ['humans_cochrane', 'rct'],
      activePico: { p: true, i: true, c: false, o: true, not: false }
    });

    expect(fp1).toBe(fpSame);
    expect(fp1).not.toBe(fpFilterChanged);
    expect(fp1).not.toBe(fpQueryChanged);
  });
});
