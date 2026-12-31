import { describe, expect, it } from 'vitest';
import { getRoleModelConfig } from '../../src/services/modelRegistry';
import {
  buildAiTransparencyDisclosureSection,
  generatePrismaReportText
} from '../../src/services/prismaReport';
import { buildPrisma2020FlowSvg } from '../../src/services/step4VisualExports';
import {
  buildReadingMatrixRows,
  exportReadingMatrixMarkdown
} from '../../src/services/rayyanAndMatrixService';
import type { ScreenedArticle } from '../../src/services/agentScreener';
import type { Rob2ArticleEvaluation } from '../../src/services/localAiService';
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

  it('préfixe la ligne des registres d essais par Dont / Incl. dans le diagramme PRISMA 2020 SVG (FR et EN)', () => {
    const metrics = {
      identifiedTotal: 420,
      pubmedIdentified: 250,
      embaseIdentified: 100,
      cochraneIdentified: 70,
      cochraneCentralIdentified: 70,
      registersIdentified: 66,
      duplicatesRemoved: 40,
      totalCohort: 380,
      screenedCount: 380,
      excludedCount: 350,
      fullTextAssessedCount: 30,
      maybeCount: 5,
      includedCount: 25,
      exclusionBreakdown: [{ reason: 'Population hors périmètre', count: 350 }]
    };

    const svgFr = buildPrisma2020FlowSvg(metrics, 'fr');
    expect(svgFr).toContain('Dont registres d&#39;essais : n = 66');

    const svgEn = buildPrisma2020FlowSvg(metrics, 'en');
    expect(svgEn).toContain('Incl. trial registries: n = 66');
  });

  it('préfixe les domaines par RoB 2 en plein texte (FR et EN) dans le tableau Markdown sans préfixer le pré-repérage résumé seul', () => {
    const rctFullText: ScreenedArticle = {
      id: 'pmid:1001',
      pmid: '1001',
      title: 'Randomized trial of SGLT2i in heart failure',
      authors: 'Smith J, Doe A',
      journal: 'NEJM',
      pubDate: '2025',
      abstract: 'Double-blind RCT.',
      status: 'included',
      studyDesign: 'rct'
    };
    const rctAbstractOnly: ScreenedArticle = {
      id: 'pmid:1002',
      pmid: '1002',
      title: 'Another trial without full text yet',
      authors: 'Martin P',
      journal: 'Lancet',
      pubDate: '2024',
      abstract: 'RCT abstract.',
      status: 'included',
      studyDesign: 'rct'
    };

    const robMap: Record<string, Rob2ArticleEvaluation> = {
      'pmid:1001': {
        recordId: 'pmid:1001',
        pmid: '1001',
        tool: 'rob2',
        sourceType: 'fulltext_pdf',
        studyDesign: 'rct',
        d1: 'low',
        d2: 'low',
        d3: 'moderate',
        d4: 'low',
        d5: 'low',
        overall: 'moderate'
      },
      'pmid:1002': {
        recordId: 'pmid:1002',
        pmid: '1002',
        tool: 'rob2',
        sourceType: 'abstract',
        studyDesign: 'rct',
        d1: 'moderate',
        d2: 'moderate',
        d3: 'moderate',
        d4: 'moderate',
        d5: 'moderate',
        overall: 'moderate'
      }
    };

    const mdFr = exportReadingMatrixMarkdown(
      buildReadingMatrixRows([rctFullText, rctAbstractOnly], robMap, 'fr'),
      'fr'
    );
    expect(mdFr).toContain('| RoB 2 D1:Faible / D2:Faible / D3:Modéré / D4:Faible / D5:Faible |');
    expect(mdFr).toContain('| D1:Modéré / D2:Modéré / D3:Modéré / D4:Modéré / D5:Modéré |');

    const mdEn = exportReadingMatrixMarkdown(
      buildReadingMatrixRows([rctFullText, rctAbstractOnly], robMap, 'en'),
      'en'
    );
    expect(mdEn).toContain('| RoB 2 D1:Low / D2:Low / D3:Moderate / D4:Low / D5:Low |');
    expect(mdEn).toContain('| D1:Moderate / D2:Moderate / D3:Moderate / D4:Moderate / D5:Moderate |');
  });
});
