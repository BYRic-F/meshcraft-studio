import { describe, expect, it } from 'vitest';
import { getRoleModelConfig } from '../../src/services/modelRegistry';
import {
  buildAiTransparencyDisclosureSection,
  generatePrismaReportText
} from '../../src/services/prismaReport';
import { enDictionary, frDictionary } from '../../src/i18n';

describe('Micro-lot Transparence, Traçabilité IA & CI', () => {
  const baseStats = {
    identifiedTotal: 120,
    pubmedCount: 120,
    embaseCount: 0,
    cochraneCount: 0,
    duplicatesRemoved: 5,
    screened: 115,
    excludedScreening: 100,
    fullTextAssessed: 15,
    excludedFullText: 5,
    includedFinal: 10
  };

  const basePico = {
    p: 'Adultes insuffisants cardiaques',
    i: 'Inhibiteurs de SGLT2',
    c: 'Placebo',
    o: 'Hospitalisation pour insuffisance cardiaque'
  };

  it('inclut dynamiquement le fournisseur OpenAI et tous les modèles de src/config/models.json dans le rapport PRISMA FR et EN (ICMJE / PRISMA-trAIce)', () => {
    const expectedModels = Array.from(
      new Set([
        getRoleModelConfig('extract_pico').primary,
        getRoleModelConfig('normalize_pico').primary,
        getRoleModelConfig('audit_press').primary,
        getRoleModelConfig('patch_ast').primary,
        getRoleModelConfig('screen_batch').primary,
        getRoleModelConfig('rob_batch').primary,
        getRoleModelConfig('rob_fulltext').primary,
        getRoleModelConfig('extract_study_data').primary
      ])
    );

    const frReport = generatePrismaReportText('("Heart Failure"[Mesh])', baseStats, {
      pico: basePico,
      locale: 'fr'
    });
    const enReport = generatePrismaReportText('("Heart Failure"[Mesh])', baseStats, {
      pico: basePico,
      locale: 'en'
    });

    expect(frReport).toContain('ICMJE / PRISMA-trAIce');
    expect(frReport).toContain('OpenAI');
    expect(frReport).toContain('responsabilité de l\'équipe de revue humaine');
    expect(enReport).toContain('ICMJE / PRISMA-trAIce');
    expect(enReport).toContain('OpenAI');
    expect(enReport).toContain('responsibility of the human review team');

    for (const modelId of expectedModels) {
      expect(frReport).toContain(modelId);
      expect(enReport).toContain(modelId);
      expect(buildAiTransparencyDisclosureSection('fr')).toContain(modelId);
      expect(buildAiTransparencyDisclosureSection('en')).toContain(modelId);
    }
  });

  it('expose un libellé transparent sur la transmission du texte PDF à OpenAI et la synchronisation compte dans Mes revues (FR/EN)', () => {
    // PDF dropzone disclosure
    expect(frDictionary.step4.pdfDropzonePrivacyNote).toContain('OpenAI');
    expect(frDictionary.step4.pdfDropzonePrivacyNote).toContain('60 000');
    expect(frDictionary.step4.pdfDropzonePrivacyNote).not.toContain('100 % local');

    expect(enDictionary.step4.pdfDropzonePrivacyNote).toContain('OpenAI');
    expect(enDictionary.step4.pdfDropzonePrivacyNote).toContain('60,000');
    expect(enDictionary.step4.pdfDropzonePrivacyNote).not.toContain('100% local');

    // Reviews drawer synced persistence wording
    expect(frDictionary.reviewsDrawer.subtitle).toContain('synchronisée');
    expect(frDictionary.reviewsDrawer.subtitle).not.toContain('Sauvegarde locale complète');
    expect(frDictionary.reviewsDrawer.savedFeedback).not.toContain('localement');

    expect(enDictionary.reviewsDrawer.subtitle).toContain('synced');
    expect(enDictionary.reviewsDrawer.subtitle).not.toContain('Full local persistence');
    expect(enDictionary.reviewsDrawer.savedFeedback).not.toContain('locally');
  });
});
