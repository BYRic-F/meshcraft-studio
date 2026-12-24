import { describe, it, expect } from 'vitest';
import {
  buildEffectivePipelineSettings,
  buildQuerySyntax,
  computePicoGenerationFingerprint,
  computeRefinementStateFingerprint,
  normalizeLegacyPicoFingerprint,
  normalizeSearchStrategy,
  type MappedBlock,
  type PicoInputs,
  type PipelineSettings
} from '../../src/services/multiAgentWorkflow';
import { sanitizeSearchSettings } from '../../src/services/reviewStorageService';
import { auditMultiBaseTranslationDeterministic } from '../../src/services/rustEngineService';
import { generatePrismaReportText } from '../../src/services/prismaReport';
import { aggregateNonPubMedImportSourceBadges } from '../../src/components/prisma/prismaHelpers';
import type { SourceImportBatch } from '../../src/services/studyRecordTypes';

function makeMeshBlock(
  picoType: MappedBlock['picoType'],
  descriptor: string,
  meshId: string
): MappedBlock {
  return {
    picoType,
    originalText: descriptor,
    descriptor,
    meshId,
    descriptors: [{ descriptor, meshId, noExp: false, isMajor: false }],
    entryTerms: [descriptor.toLowerCase()]
  };
}

describe('Patch v4.1.1 — Sensibilité 2 options, Embase conf. abstracts, audit multi-bases & badges RIS', () => {
  const basePico: PicoInputs = {
    p: 'Adultes en soins primaires',
    i: 'Inhibiteurs de la pompe à protons',
    c: '',
    o: 'Maladie rénale chronique',
    not: ''
  };

  describe('1. Normalisation silencieuse sensitive -> balanced sans faux isPicoStale', () => {
    it('restaure une ancienne revue avec strategy="sensitive" et picoFingerprint legacy sans déclencher isPicoStale', () => {
      expect(normalizeSearchStrategy('sensitive')).toBe('balanced');
      expect(normalizeSearchStrategy('balanced')).toBe('balanced');
      expect(normalizeSearchStrategy('specific')).toBe('specific');
      expect(normalizeSearchStrategy(undefined)).toBe('balanced');

      const legacySavedSettings: PipelineSettings = {
        approach: 'peco',
        strategy: 'sensitive',
        useTruncation: true,
        noExplode: false,
        filters: ['humans_cochrane']
      };

      // Ancien picoFingerprint persisté en IndexedDB/D1 avant v4.1.1
      const legacyPersistedFingerprint = computePicoGenerationFingerprint(basePico, {
        ...legacySavedSettings,
        strategy: 'balanced'
      }).replace('"strategy":"balanced"', '"strategy":"sensitive"');
      expect(legacyPersistedFingerprint).toContain('"strategy":"sensitive"');

      // Restauration telle que réalisée dans App.tsx (sanitizeSearchSettings + normalizeLegacyPicoFingerprint)
      const restoredSettings = sanitizeSearchSettings(legacySavedSettings);
      expect(restoredSettings.strategy).toBe('balanced');

      const restoredFingerprint = normalizeLegacyPicoFingerprint(legacyPersistedFingerprint);
      const currentFingerprint = computePicoGenerationFingerprint(basePico, restoredSettings);

      const isPicoStale = Boolean(restoredFingerprint && restoredFingerprint !== currentFingerprint);
      expect(isPicoStale).toBe(false);

      // Même invariance sur computeRefinementStateFingerprint
      expect(
        computeRefinementStateFingerprint('"Asthma"[Mesh]', { strategy: 'sensitive' })
      ).toBe(
        computeRefinementStateFingerprint('"Asthma"[Mesh]', { strategy: 'balanced' })
      );
    });
  });

  describe('2. Allowlists et exclusion des empreintes pour excludeEmbaseConferenceAbstracts', () => {
    it('préserve excludeEmbaseConferenceAbstracts dans buildEffectivePipelineSettings et sanitizeSearchSettings sans modifier les fingerprints', () => {
      const baseSettings: PipelineSettings = {
        approach: 'peco',
        strategy: 'balanced',
        useTruncation: true,
        filters: ['humans_cochrane']
      };
      const withConfExclusion: PipelineSettings = {
        ...baseSettings,
        excludeEmbaseConferenceAbstracts: true
      };

      expect(buildEffectivePipelineSettings(withConfExclusion).excludeEmbaseConferenceAbstracts).toBe(true);
      expect(sanitizeSearchSettings(withConfExclusion).excludeEmbaseConferenceAbstracts).toBe(true);

      // Ne doit jamais modifier picoFingerprint ni refinementStateFingerprint
      expect(computePicoGenerationFingerprint(basePico, withConfExclusion)).toBe(
        computePicoGenerationFingerprint(basePico, baseSettings)
      );
      expect(
        computeRefinementStateFingerprint('"Proton Pump Inhibitors"[Mesh]', withConfExclusion)
      ).toBe(
        computeRefinementStateFingerprint('"Proton Pump Inhibitors"[Mesh]', baseSettings)
      );
    });
  });

  describe('3. Embase NOT \'conference abstract\'/it : parenthésage, multiBaseAudit & Section C PRISMA', () => {
    const pBlock = makeMeshBlock('P', 'Adults', 'D000328');
    const iBlock = makeMeshBlock('I', 'Proton Pump Inhibitors', 'D054328');
    const notBlock = makeMeshBlock('NOT', 'Pediatrics', 'D010372');

    it('parenthèse exactement NOT \'conference abstract\'/it seul, avec axe NOT utilisateur et avec humans_cochrane, sans faux positif multiBaseAudit', () => {
      // Cas A : seul sans filtre animal ni NOT utilisateur
      const qSolo = buildQuerySyntax([pBlock, iBlock], {
        strategy: 'balanced',
        excludeEmbaseConferenceAbstracts: true
      });
      expect(qSolo.embaseQuery).toContain("NOT\n'conference abstract'/it");
      expect(qSolo.pubmedQuery).not.toContain('conference abstract');
      expect(qSolo.cochraneQuery).not.toContain('conference abstract');
      const auditSolo = auditMultiBaseTranslationDeterministic({
        target: 'embase',
        query: qSolo.embaseQuery
      });
      expect(auditSolo.hasWarnings).toBe(false);

      // Cas B : avec humans_cochrane (sans axe NOT utilisateur)
      const qHumans = buildQuerySyntax([pBlock, iBlock], {
        strategy: 'balanced',
        filters: ['humans_cochrane'],
        excludeEmbaseConferenceAbstracts: true
      });
      expect(qHumans.embaseQuery).toContain("NOT\n'conference abstract'/it)");
      expect(qHumans.embaseQuery).toContain("NOT (('animal'/exp OR 'nonhuman'/exp) NOT 'human'/exp)");
      const auditHumans = auditMultiBaseTranslationDeterministic({
        target: 'embase',
        query: qHumans.embaseQuery,
        hasHumansCochraneFilter: true
      });
      expect(auditHumans.hasWarnings).toBe(false);
      expect(auditHumans.checks.some((c) => c.code === 'embase_nonhuman_ok')).toBe(true);

      // Cas C : avec axe NOT utilisateur + humans_cochrane
      const qCombined = buildQuerySyntax([pBlock, iBlock, notBlock], {
        strategy: 'balanced',
        filters: ['humans_cochrane'],
        excludeEmbaseConferenceAbstracts: true
      });
      expect(qCombined.embaseQuery).toContain("'conference abstract'/it)");
      expect(qCombined.embaseQuery).toContain("'pediatrics'/exp");
      expect(qCombined.embaseQuery).toContain("NOT (('animal'/exp OR 'nonhuman'/exp) NOT 'human'/exp)");
      const auditCombined = auditMultiBaseTranslationDeterministic({
        target: 'embase',
        query: qCombined.embaseQuery,
        hasHumansCochraneFilter: true
      });
      expect(auditCombined.hasWarnings).toBe(false);
    });

    it('trace l\'exclusion des résumés de congrès en Section C selon la vérité post-compilation', () => {
      const stats = {
        identifiedTotal: 100,
        pubmedCount: 80,
        embaseCount: 20,
        duplicatesRemoved: 5,
        screened: 95,
        excludedScreening: 85,
        fullTextAssessed: 10,
        excludedFullText: 0,
        includedFinal: 10
      };

      // Présent dans embaseQuery -> tracé en Section C (FR et EN)
      const reportFr = generatePrismaReportText('"Asthma"[Mesh]', stats, {
        pico: basePico,
        locale: 'fr',
        embaseQuery: "('asthma'/exp) NOT 'conference abstract'/it",
        settings: { strategy: 'balanced', excludeEmbaseConferenceAbstracts: true }
      });
      expect(reportFr).toContain("NOT 'conference abstract'/it");

      const reportEn = generatePrismaReportText('"Asthma"[Mesh]', stats, {
        pico: basePico,
        locale: 'en',
        embaseQuery: "('asthma'/exp) NOT 'conference abstract'/it",
        settings: { strategy: 'balanced', excludeEmbaseConferenceAbstracts: true }
      });
      expect(reportEn).toContain("NOT 'conference abstract'/it");

      // Retiré manuellement de embaseQuery malgré le flag à true -> vérité post-compilation respectée (non mentionné)
      const reportRemovedManually = generatePrismaReportText('"Asthma"[Mesh]', stats, {
        pico: basePico,
        locale: 'fr',
        embaseQuery: "('asthma'/exp)",
        settings: { strategy: 'balanced', excludeEmbaseConferenceAbstracts: true }
      });
      expect(reportRemovedManually).not.toContain("NOT 'conference abstract'/it");
    });
  });

  describe('4. Regex multiBaseAudit.ts (L190 & L232) avec /exp/mj et /mj', () => {
    it('détecte les descripteurs Emtree /exp/mj et /mj sur Embase et signale leur fuite sur CENTRAL', () => {
      const embaseMjAudit = auditMultiBaseTranslationDeterministic({
        target: 'embase',
        query: "('asthma'/exp/mj OR 'dyspnea'/mj)"
      });
      expect(embaseMjAudit.hasWarnings).toBe(false);
      expect(embaseMjAudit.checks.some((c) => c.code === 'embase_emtree_candidates_info')).toBe(true);

      const centralLeakExpMj = auditMultiBaseTranslationDeterministic({
        target: 'cochrane',
        query: `([mh "Asthma"] OR 'asthma'/exp/mj)`
      });
      expect(centralLeakExpMj.hasWarnings).toBe(true);
      expect(centralLeakExpMj.checks.some((c) => c.code === 'cochrane_foreign_tag_leak')).toBe(true);

      const centralLeakMj = auditMultiBaseTranslationDeterministic({
        target: 'cochrane',
        query: `([mh "Asthma"] OR 'asthma'/mj)`
      });
      expect(centralLeakMj.hasWarnings).toBe(true);
      expect(centralLeakMj.checks.some((c) => c.code === 'cochrane_foreign_tag_leak')).toBe(true);
    });
  });

  describe('5. Agrégation des badges .ris par source à l\'Étape 3', () => {
    it('fusionne plusieurs fichiers Embase et sépare proprement un export mixte Cochrane Reviews + CENTRAL', () => {
      const batches: SourceImportBatch[] = [
        {
          batchId: 'pubmed:initial',
          source: 'pubmed',
          importedAt: 1,
          rawRecordCount: 300,
          registryRecordCount: 0,
          rawBySource: { pubmed: 300 }
        },
        {
          batchId: 'ris:embase:hash1',
          source: 'embase',
          fileName: 'embase_1.ris',
          importedAt: 2,
          rawRecordCount: 500,
          registryRecordCount: 0,
          rawBySource: { embase: 500 }
        },
        {
          batchId: 'ris:embase:hash2',
          source: 'embase',
          fileName: 'embase_2.ris',
          importedAt: 3,
          rawRecordCount: 25,
          registryRecordCount: 0,
          rawBySource: { embase: 25 }
        },
        {
          batchId: 'ris:cochrane_central:hash3',
          source: 'cochrane_central',
          fileName: 'cochrane_export.ris',
          importedAt: 4,
          rawRecordCount: 40,
          registryRecordCount: 12,
          rawBySource: { cochrane_reviews: 7, cochrane_central: 33 }
        }
      ];

      const aggregated = aggregateNonPubMedImportSourceBadges(batches);
      expect(aggregated).toEqual([
        { source: 'embase', count: 525, fileCount: 2 },
        { source: 'cochrane_reviews', count: 7, fileCount: 1 },
        { source: 'cochrane_central', count: 33, fileCount: 1 }
      ]);
    });
  });

  describe('6. Note informative PECO sur l\'onglet Cochrane CENTRAL', () => {
    it('émet cochrane_peco_observational_info en mode peco (sans warning) et ne l\'émet pas en mode pico', () => {
      const pecoAudit = auditMultiBaseTranslationDeterministic({
        target: 'cochrane',
        query: '([mh "Proton Pump Inhibitors"] AND [mh "Renal Insufficiency, Chronic"])',
        approach: 'peco'
      });
      expect(pecoAudit.hasWarnings).toBe(false);
      const pecoNote = pecoAudit.checks.find((c) => c.code === 'cochrane_peco_observational_info');
      expect(pecoNote).toEqual({ code: 'cochrane_peco_observational_info', severity: 'info' });

      const picoAudit = auditMultiBaseTranslationDeterministic({
        target: 'cochrane',
        query: '([mh "Proton Pump Inhibitors"] AND [mh "Renal Insufficiency, Chronic"])',
        approach: 'pico'
      });
      expect(picoAudit.checks.some((c) => c.code === 'cochrane_peco_observational_info')).toBe(false);
    });
  });

  describe('7. Alignement :ti sur repli pur texte libre en mode specific', () => {
    it('restreint PubMed ([Ti]), Embase (:ti) et CENTRAL (:ti) sur un bloc plat de repli sans MeSH ni entryTerms en mode specific', () => {
      const freeTextBlock: MappedBlock = {
        picoType: 'I',
        originalText: 'prescribing cascade',
        descriptor: 'prescribing cascade',
        meshId: 'Concept-Libre',
        descriptors: [],
        entryTerms: []
      };
      const notFreeBlock: MappedBlock = {
        picoType: 'NOT',
        originalText: 'animal model',
        descriptor: 'animal model',
        meshId: 'Concept-Libre',
        descriptors: [],
        entryTerms: []
      };

      const specificBuilt = buildQuerySyntax([freeTextBlock, notFreeBlock], {
        strategy: 'specific',
        useTruncation: false
      });
      expect(specificBuilt.pubmedQuery).toContain('"prescribing cascade"[Ti]');
      expect(specificBuilt.embaseQuery).toContain("'prescribing cascade':ti");
      expect(specificBuilt.embaseQuery).not.toContain("'prescribing cascade':ti,ab,kw");
      expect(specificBuilt.cochraneQuery).toContain('"prescribing cascade":ti');
      expect(specificBuilt.cochraneQuery).not.toContain('"prescribing cascade":ti,ab,kw');
      // L'axe NOT conserve [TiAb] / :ti,ab,kw même en mode specific
      expect(specificBuilt.pubmedQuery).toContain('"animal model"[TiAb]');
      expect(specificBuilt.embaseQuery).toContain("'animal model':ti,ab,kw");
      expect(specificBuilt.cochraneQuery).toContain('"animal model":ti,ab,kw');

      const balancedBuilt = buildQuerySyntax([freeTextBlock], {
        strategy: 'balanced',
        useTruncation: false
      });
      expect(balancedBuilt.pubmedQuery).toContain('"prescribing cascade"[TiAb]');
      expect(balancedBuilt.embaseQuery).toContain("'prescribing cascade':ti,ab,kw");
      expect(balancedBuilt.cochraneQuery).toContain('"prescribing cascade":ti,ab,kw');
    });
  });
});
