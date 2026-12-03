import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import {
  parseClinicalAbstractNLP,
  runMultiAgentPipeline
} from '../../src/services/multiAgentWorkflow';
import {
  saveAiConfig,
  aiScreenBatchArticles,
  clearAiScreeningCache,
  type ScreeningContext
} from '../../src/services/localAiService';
import {
  runAgentScreeningDeep,
  type RawPubMedArticleInput
} from '../../src/services/agentScreener';
import { fetchArticlesDetailsForIds, setNcbiApiKey } from '../../src/services/pubmedApi';
import { clearMeshResolutionCaches } from '../../src/services/meshDatabase';

const OPENAI_API_KEY = (process.env.OPENAI_API_KEY || '').trim();
const NCBI_API_KEY = (process.env.NCBI_API_KEY || '').trim();
const HAS_OPENAI_KEY = OPENAI_API_KEY.length > 0;

if (!HAS_OPENAI_KEY) {
  console.warn(
    '[test:eval] Variable OPENAI_API_KEY absente — suite live clinical-vignettes.eval.ts ignorée.'
  );
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    }
  };
}

interface EsearchAuditResult {
  readonly count: number;
  readonly idList: readonly string[];
  readonly hasErrorList: boolean;
  readonly errorDetail?: string;
}

async function verifyPubMedEsearchLive(query: string): Promise<EsearchAuditResult> {
  const params = new URLSearchParams({
    db: 'pubmed',
    term: query,
    retmode: 'json',
    retmax: '20',
    sort: 'relevance',
    tool: 'MeshCraftStudioEval',
    email: 'contact@meshcraft-studio.org'
  });
  if (NCBI_API_KEY) {
    params.set('api_key', NCBI_API_KEY);
  }

  const res = await fetch('https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: params.toString(),
    signal: AbortSignal.timeout(20000)
  });

  if (!res.ok) {
    return {
      count: 0,
      idList: [],
      hasErrorList: true,
      errorDetail: `HTTP ${res.status}`
    };
  }

  const data = (await res.json()) as {
    esearchresult?: {
      count?: string;
      idlist?: string[];
      ERROR?: string;
      errorlist?: {
        phrasesnotfound?: string[];
        fieldsnotfound?: string[];
      };
    };
  };

  const result = data.esearchresult;
  const fieldsNotFound = result?.errorlist?.fieldsnotfound ?? [];
  const hasApiError = Boolean(result?.ERROR) || fieldsNotFound.length > 0;
  const count = Number.parseInt(result?.count || '0', 10);

  return {
    count: Number.isFinite(count) ? count : 0,
    idList: result?.idlist ?? [],
    hasErrorList: hasApiError,
    errorDetail: result?.ERROR || (fieldsNotFound.length > 0 ? `fieldsnotfound: ${fieldsNotFound.join(', ')}` : undefined)
  };
}

describe.skipIf(!HAS_OPENAI_KEY)(
  'Évaluation Live Opt-In · 4 Vignettes Cliniques + Mini-Dépouillement (OpenAI + PubMed)',
  () => {
    let vignette3Pmids: readonly string[] = [];

    beforeAll(() => {
      vi.stubGlobal('sessionStorage', createMemoryStorage());
      vi.stubGlobal('localStorage', createMemoryStorage());
      clearAiScreeningCache();
      clearMeshResolutionCaches();
      if (NCBI_API_KEY) {
        setNcbiApiKey(NCBI_API_KEY);
      }
      saveAiConfig({
        provider: 'openai',
        apiKey: OPENAI_API_KEY,
        fastModel: 'gpt-4.1-mini',
        reasoningModel: 'gpt-4.1'
      });
    });

    afterAll(() => {
      vi.unstubAllGlobals();
    });

    it('Vignette 1 — PICO médicamenteux avec comparateur (statines vs placebo en prévention cardiovasculaire)', async () => {
      const pipeline = await runMultiAgentPipeline(
        {
          p: 'Patients en prévention cardiovasculaire primaire ou secondaire',
          i: 'Statines',
          c: 'Placebo',
          o: 'Événements cardiovasculaires majeurs et mortalité'
        },
        {
          strategy: 'balanced',
          useTruncation: true,
          filters: ['humans_cochrane'],
          activePico: { p: true, i: true, c: false, o: true, not: false }
        }
      );

      expect(pipeline.pubmedQuery.trim().length).toBeGreaterThan(10);
      const check = await verifyPubMedEsearchLive(pipeline.pubmedQuery);
      expect(check.hasErrorList, check.errorDetail).toBe(false);
      expect(check.count).toBeGreaterThan(10);
    }, 180_000);

    it('Vignette 2 — PECO observationnel (IPP vs anti-H2 et insuffisance rénale chronique)', async () => {
      const question =
        "Chez les adultes traités par inhibiteurs de la pompe à protons comparés aux antihistaminiques H2, quel est le risque de survenue d'une insuffisance rénale chronique ?";
      const extracted = await parseClinicalAbstractNLP(question);
      expect(extracted.approach).toBe('peco');

      const pipeline = await runMultiAgentPipeline(
        {
          p: extracted.p,
          i: extracted.i,
          c: extracted.c,
          o: extracted.o,
          not: extracted.not
        },
        {
          strategy: 'balanced',
          useTruncation: true,
          filters: ['humans_cochrane'],
          qualifications: extracted.qualifications,
          activePico: { p: Boolean(extracted.p), i: true, c: Boolean(extracted.c), o: true, not: false }
        }
      );

      expect(pipeline.pubmedQuery.trim().length).toBeGreaterThan(10);
      const check = await verifyPubMedEsearchLive(pipeline.pubmedQuery);
      expect(check.hasErrorList, check.errorDetail).toBe(false);
      expect(check.count).toBeGreaterThan(5);
    }, 180_000);

    it('Vignette 3 — PICO non médicamenteux sans comparateur (C vide) avec « chez l’adulte » (lombalgie chronique)', async () => {
      const question =
        "Chez les adultes atteints de lombalgie chronique non spécifique, quel est l'impact de l'éducation thérapeutique du patient sur la douleur et la qualité de vie ?";
      const extracted = await parseClinicalAbstractNLP(question);
      expect(extracted.c.trim()).toBe('');

      const pipeline = await runMultiAgentPipeline(
        {
          p: extracted.p || 'Adultes atteints de lombalgie chronique non spécifique',
          i: extracted.i || 'Éducation thérapeutique du patient',
          c: '',
          o: extracted.o || 'Douleur et qualité de vie',
          not: ''
        },
        {
          strategy: 'balanced',
          useTruncation: true,
          filters: ['humans_cochrane'],
          activePico: { p: true, i: true, c: false, o: true, not: false }
        }
      );

      expect(pipeline.pubmedQuery).toMatch(/"Low Back Pain"\[Mesh\]/i);

      const queryWithoutCochraneFilter = pipeline.pubmedQuery.replace(
        /NOT\s*\("Animals"\[Mesh\]\s+NOT\s+"Humans"\[Mesh\]\)/gi,
        ''
      );
      expect(queryWithoutCochraneFilter).not.toMatch(/"Adult"\[Mesh\]/i);
      expect(queryWithoutCochraneFilter).not.toMatch(/"Humans"\[Mesh\]/i);
      expect(queryWithoutCochraneFilter).not.toMatch(/"Middle Aged"\[Mesh\]/i);

      const check = await verifyPubMedEsearchLive(pipeline.pubmedQuery);
      expect(check.hasErrorList, check.errorDetail).toBe(false);
      expect(check.count).toBeGreaterThan(5);
      expect(check.count).toBeLessThan(3500);

      vignette3Pmids = check.idList.slice(0, 12);
    }, 180_000);

    it('Vignette 4 — PICO avec sous-population spécifique (enfant asthmatique + corticoïdes inhalés)', async () => {
      const question =
        "Chez l'enfant asthmatique, efficacité des corticoïdes inhalés sur les exacerbations";
      const extracted = await parseClinicalAbstractNLP(question);

      const pipeline = await runMultiAgentPipeline(
        {
          p: extracted.p || 'Enfant asthmatique',
          i: extracted.i || 'Corticoïdes inhalés',
          c: '',
          o: extracted.o || 'Exacerbations',
          not: ''
        },
        {
          strategy: 'balanced',
          useTruncation: true,
          filters: ['humans_cochrane'],
          activePico: { p: true, i: true, c: false, o: true, not: false }
        }
      );

      // Aucune fusion en OR direct entre un descripteur d'âge pédiatrique et "Asthma"[Mesh] dans un même bloc
      const blocks = pipeline.pubmedQuery.split(/\nAND\n/i);
      const asthmaBlock = blocks.find((b) => /"Asthma"\[Mesh\]/i.test(b)) || '';
      expect(asthmaBlock).not.toBe('');
      expect(asthmaBlock).not.toMatch(/"(?:Child|Child, Preschool|Infant|Adolescent|Pediatrics)"\[Mesh\]/i);

      const check = await verifyPubMedEsearchLive(pipeline.pubmedQuery);
      expect(check.hasErrorList, check.errorDetail).toBe(false);
      expect(check.count).toBeGreaterThan(10);
    }, 180_000);

    it('Vignette 5 — Mini-dépouillement réel sur 12 notices de la vignette 3 via aiScreenBatchArticles', async () => {
      expect(vignette3Pmids.length).toBeGreaterThan(0);
      const targetPmids = vignette3Pmids.slice(0, 12);
      const fetched = await fetchArticlesDetailsForIds(targetPmids, { chunkSize: 12 });
      const withAbstract = fetched.filter((a) => a.abstract && a.abstract.trim().length >= 25);
      expect(withAbstract.length).toBeGreaterThan(0);

      const expectedSet = new Set(withAbstract.map((a) => String(a.pmid).trim()));
      const decisions = await aiScreenBatchArticles(
        withAbstract.map((a) => ({
          pmid: a.pmid,
          title: a.title,
          abstract: a.abstract,
          meshHeadings: a.meshHeadings
        })),
        {
          p: 'Adultes atteints de lombalgie chronique non spécifique',
          i: 'Éducation thérapeutique du patient',
          c: '',
          o: 'Douleur et qualité de vie'
        }
      );

      expect(decisions.length).toBeGreaterThan(0);
      for (const d of decisions) {
        expect(expectedSet.has(d.pmid)).toBe(true);
        expect(['included', 'maybe', 'excluded']).toContain(d.status);
      }
    }, 180_000);

    it('Vignette 6 — Screening contextuel Lot 6 via runAgentScreeningDeep (exclusions hors, filtre RCT, abstract long, Cochrane anti-faux-négatif)', async () => {
      const longStructuredAbstract = [
        'BACKGROUND: Chronic heart failure in adult patients remains a leading cause of morbidity, impaired functional capacity, recurrent clinical decompensation, and substantial health care expenditure worldwide. Despite contemporary neurohormonal blockade including angiotensin receptor-neprilysin inhibitors, beta-blockers, and mineralocorticoid receptor antagonists, residual clinical risk persists across both reduced and preserved left ventricular ejection fraction phenotypes. Identifying complementary pharmacologic pathways with durable hemodynamic, renal, and metabolic benefits remains a major priority in adult cardiology practice across outpatient clinics and tertiary referral centers globally.',
        'METHODS: We conducted an international, multicenter, double-blind, randomized, parallel-group, placebo-controlled phase 3 trial across 265 cardiology centers in 24 countries. Eligible participants were adults aged 18 years or older with symptomatic chronic heart failure (New York Heart Association functional class II to IV), elevated natriuretic peptide concentrations, and stable guideline-directed medical therapy for at least 4 weeks before screening. Patients were randomly assigned in a 1:1 ratio via central interactive web response system, stratified by geographic region and baseline renal function, to receive either once-daily oral active study medication or matching placebo in addition to standard background therapy. Follow-up visits occurred every 3 months over a median duration of 26 months with blinded central adjudication of all clinical events.',
        'RESULTS: A total of 3,730 adult patients with heart failure (mean age 67 years, 24% women) were randomized to the SGLT2 inhibitor empagliflozin 10 mg daily (n=1,863) or matching placebo (n=1,867). Over a median follow-up of 26 months, empagliflozin significantly reduced the primary composite of cardiovascular death or heart failure hospitalization (19.4% vs 24.7%; hazard ratio 0.75, 95% CI 0.65 to 0.86, p<0.001) and lowered first and recurrent heart failure hospitalizations by 30% (HR 0.70, 95% CI 0.58 to 0.85, p<0.001) compared with placebo.',
        'CONCLUSIONS: Among adults with chronic heart failure receiving standard therapy, the SGLT2 inhibitor empagliflozin significantly reduced heart failure hospitalization compared with placebo with a favorable safety profile.'
      ].join(' ');
      expect(longStructuredAbstract.length).toBeGreaterThanOrEqual(2100);
      expect(longStructuredAbstract.length).toBeLessThanOrEqual(2700);

      const syntheticNotices: RawPubMedArticleInput[] = [
        {
          pmid: '90000001',
          title: 'Cardiovascular and clinical outcomes in adult chronic heart failure: a phase 3 double-blind randomized placebo-controlled trial',
          authors: 'Packer M, Anker SD, Butler J',
          source: 'New England Journal of Medicine',
          pubDate: '2024',
          abstract: longStructuredAbstract,
          publicationTypes: ['Journal Article', 'Randomized Controlled Trial', 'Multicenter Study'],
          meshHeadings: ['Heart Failure', 'Adult', 'Sodium-Glucose Transporter 2 Inhibitors']
        },
        {
          pmid: '90000002',
          title: 'Dapagliflozin versus placebo in adults with congenital heart disease and systemic right ventricular heart failure: a randomized controlled trial',
          authors: 'van der Meer P, Roos-Hesselink JW',
          source: 'European Heart Journal',
          pubDate: '2024',
          abstract:
            'BACKGROUND: Adults with congenital heart disease (ACHD), including transposition of the great arteries and Fontan circulation, frequently develop systemic right ventricular heart failure. METHODS: In this randomized double-blind placebo-controlled trial, 240 adults with congenital heart disease and heart failure received dapagliflozin 10 mg daily or placebo for 12 months. RESULTS: Dapagliflozin reduced heart failure hospitalizations compared with placebo in this congenital heart disease cohort. CONCLUSIONS: SGLT2 inhibition is feasible in adult congenital heart disease.',
          publicationTypes: ['Journal Article', 'Randomized Controlled Trial'],
          meshHeadings: ['Heart Defects, Congenital', 'Heart Failure', 'Sodium-Glucose Transporter 2 Inhibitors']
        },
        {
          pmid: '90000003',
          title: 'Real-world effectiveness of SGLT2 inhibitors on heart failure hospitalization: a nationwide retrospective observational cohort study',
          authors: 'Kosiborod M, Birkeland KI',
          source: 'Circulation',
          pubDate: '2024',
          abstract:
            'BACKGROUND: Real-world data complement clinical trials in chronic heart failure. METHODS: Using national administrative claims registries from 2018 to 2023, we conducted a retrospective observational cohort study of 48,500 adults with chronic heart failure initiating SGLT2 inhibitors versus propensity-score-matched non-users (no randomization). RESULTS: SGLT2 inhibitor initiation was associated with lower rates of heart failure hospitalization (adjusted HR 0.74, 95% CI 0.69-0.80). CONCLUSIONS: In routine observational practice, SGLT2 inhibitors were associated with fewer heart failure hospitalizations.',
          publicationTypes: ['Journal Article', 'Observational Study'],
          meshHeadings: ['Heart Failure', 'Retrospective Studies', 'Sodium-Glucose Transporter 2 Inhibitors']
        },
        {
          pmid: '90000004',
          title: 'Effect of dapagliflozin versus placebo on NT-proBNP and quality of life in adults with chronic heart failure: a 12-week randomized controlled trial',
          authors: 'Nassif ME, Windsor SL',
          source: 'Circulation',
          pubDate: '2024',
          abstract:
            'BACKGROUND: Short-term symptomatic and biomarker effects of SGLT2 inhibition in adult chronic heart failure warrant evaluation. METHODS: We performed a multicenter double-blind randomized controlled trial assigning 263 adults with chronic heart failure (ejection fraction <= 40%) to dapagliflozin 10 mg daily or matching placebo for 12 weeks. RESULTS: Dapagliflozin significantly improved Kansas City Cardiomyopathy Questionnaire total symptom score (+4.8 points, p=0.004) and lowered plasma NT-proBNP concentrations compared with placebo; clinical adverse events were balanced across arms. CONCLUSIONS: Over 12 weeks, dapagliflozin improved symptoms and natriuretic peptides in adults with chronic heart failure.',
          publicationTypes: ['Journal Article', 'Randomized Controlled Trial'],
          meshHeadings: ['Heart Failure', 'Natriuretic Peptide, Brain', 'Sodium-Glucose Transporter 2 Inhibitors']
        },
        {
          id: 'cochrane:CN-09999999',
          pmid: '',
          identifiers: {
            cochraneId: 'CN-09999999',
            registryIds: ['NCT05999999']
          },
          sources: ['cochrane_central'],
          title: 'Empagliflozin versus placebo in adults with chronic heart failure: randomized multicenter trial',
          authors: 'Investigator Group',
          source: 'Cochrane Central Register of Controlled Trials',
          pubDate: '2025',
          abstract:
            'Trial registry record NCT05999999 evaluating once-daily empagliflozin versus placebo on heart failure hospitalization in 600 adults with chronic heart failure. Recruitment status: recruiting; no clinical outcomes reported yet.',
          publicationTypes: ['Journal Article'],
          meshHeadings: ['Heart Failure', 'Sodium-Glucose Transporter 2 Inhibitors']
        },
        {
          pmid: '90000006',
          title: 'SGLT2 inhibitors versus placebo for preventing heart failure hospitalizations in adults: trial report',
          authors: 'Martin L, Dupont J',
          source: 'European Journal of Heart Failure',
          pubDate: '2025',
          abstract: '',
          publicationTypes: ['Journal Article', 'Randomized Controlled Trial'],
          meshHeadings: ['Heart Failure', 'Sodium-Glucose Transporter 2 Inhibitors']
        }
      ];

      const screeningContext: ScreeningContext = {
        approach: 'pico',
        rawClinicalQuestion:
          "Chez les adultes atteints d'insuffisance cardiaque (hors cardiopathies congénitales et patients pédiatriques), efficacité des inhibiteurs SGLT2 vs placebo sur les hospitalisations",
        activeFilters: ['rct']
      };

      const report = await runAgentScreeningDeep(
        syntheticNotices,
        {
          p: 'Heart failure in adults',
          i: 'SGLT2 inhibitors',
          c: 'Placebo',
          o: 'Heart failure hospitalization',
          not: ''
        },
        undefined,
        undefined,
        undefined,
        undefined,
        screeningContext
      );

      expect(report.screenedArticles).toHaveLength(6);

      const byPmidOrId = (target: string) =>
        report.screenedArticles.find((a) => a.pmid === target || a.id === target);

      // 1. ECR éligible avec abstract structuré long (~2 400 car.)
      const art1 = byPmidOrId('90000001');
      expect(art1).toBeDefined();
      expect(art1?.status).toBe('included');
      expect((art1?.evidenceSnippet || '').trim().length).toBeGreaterThan(0);
      expect(art1?.evidenceSnippet?.trim()).not.toBe('Conforme aux critères PICO');

      // 2. ECR sur population exclue par clause inline (hors cardiopathies congénitales)
      const art2 = byPmidOrId('90000002');
      expect(art2).toBeDefined();
      expect(art2?.status).toBe('excluded');

      // 3. Cohorte observationnelle rétrospective exclue sous filtre activeFilters: ['rct']
      const art3 = byPmidOrId('90000003');
      expect(art3).toBeDefined();
      expect(art3?.status).toBe('excluded');

      // 4. ECR sans mention explicite de l'outcome hospitalisation -> règle Cochrane anti-faux-négatif (jamais excluded)
      const art4 = byPmidOrId('90000004');
      expect(art4).toBeDefined();
      expect(['maybe', 'included']).toContain(art4?.status);

      // 5. Fiche registre CENTRAL (NCT05999999 sans PMID/DOI) -> jamais included
      const art5 = byPmidOrId('cochrane:CN-09999999');
      expect(art5).toBeDefined();
      expect(['maybe', 'excluded']).toContain(art5?.status);

      // 6. Notice sans résumé -> maybe + evaluatedBy: 'local_guardrail'
      const art6 = byPmidOrId('90000006');
      expect(art6).toBeDefined();
      expect(art6?.status).toBe('maybe');
      expect(art6?.evaluatedBy).toBe('local_guardrail');
    }, 60_000);
  }
);
