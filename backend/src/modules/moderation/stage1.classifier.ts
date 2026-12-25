import fs from 'node:fs';
import path from 'node:path';
import type { RiskLevel } from '../../database/types.js';
import type { IStage1Classifier, Stage1ModerationResult } from './moderation.interface.js';

export type SafetyCategory =
  | 'CYBERBULLYING'
  | 'SELF_HARM'
  | 'VIOLENCE'
  | 'SEXUAL_CONTENT'
  | 'DRUGS'
  | 'DANGEROUS_CHALLENGES'
  | 'PREDATORY_BEHAVIOR'
  | 'HARASSMENT'
  | 'OTHER';

interface RuleDef {
  id: string;
  category: SafetyCategory;
  weight: number;
  ambiguous: boolean;
  regex: RegExp;
}

interface LexiconEntry {
  ruleId: string;
  category: SafetyCategory;
  weight: number;
  ambiguous: boolean;
}

export interface ExtendedStage1Result extends Stage1ModerationResult {
  score: number;
  matchedRules: string[];
  benignContextReduced: boolean;
}

const ARABIC_DIACRITICS = /[\u064B-\u065F\u0670\u0640]/g;

export function normalizeModerationText(input: string): string {
  return input
    .normalize('NFKC')
    .toLowerCase()
    .replace(ARABIC_DIACRITICS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

const START = '(?<![\\p{L}\\p{N}])';
const AR_PREFIX = '(?:و|ف|ب|ل|ال|وال|بال|فال)?';
const END = '(?![\\p{L}\\p{N}])';

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function phraseRule(
  id: string,
  category: SafetyCategory,
  weight: number,
  ambiguous: boolean,
  phrases: string[],
): RuleDef {
  const alts = phrases.map((p) =>
    normalizeModerationText(p)
      .split(' ')
      .map(escapeRegex)
      .join('\\s+'),
  );
  return {
    id,
    category,
    weight,
    ambiguous,
    regex: new RegExp(`${START}${AR_PREFIX}(?:${alts.join('|')})${END}`, 'u'),
  };
}

function regexRule(
  id: string,
  category: SafetyCategory,
  weight: number,
  ambiguous: boolean,
  body: string,
): RuleDef {
  return {
    id,
    category,
    weight,
    ambiguous,
    regex: new RegExp(`${START}${body}${END}`, 'u'),
  };
}

const SECOND_PERSON = new RegExp(`${START}(?:you|u|ur|your|انت|انتي|انتو|انتم)${END}`, 'u');
const TARGETED_CATEGORIES = new Set<SafetyCategory>(['CYBERBULLYING', 'HARASSMENT', 'VIOLENCE']);

/** Educational, news, gaming, or prevention contexts that lower false-positive scores on ambiguous terms. */
const BENIGN_CONTEXT_PATTERNS: RegExp[] = [
  /\b(?:homework|essay|history class|biology|science project|documentary|news report|article|study guide|prevention|helpline|hotline|awareness)\b/i,
  /\b(?:minecraft|fortnite|roblox|valorant|call of duty|video game|boss fight|respawn|level up|movie scene|trailer|review)\b/i,
  /(?:واجب|مدرسه|تقرير اخباري|وثائقي|لعبه|توعيه|وقايه)/u,
];

const CURATED_RULES: RuleDef[] = [
  // Self-Harm
  phraseRule('self_harm_explicit_en', 'SELF_HARM', 82, false, [
    'kill myself',
    'killing myself',
    'end my life',
    'want to die',
    'wanna die',
    'cut myself',
    'cutting myself',
    'hurt myself',
    'self harm',
    'selfharm',
    'no reason to live',
    'better off dead',
    'take my own life',
    'commit suicide',
  ]),
  phraseRule('self_harm_explicit_ar', 'SELF_HARM', 82, false, [
    'اقتل نفسي',
    'بدي اموت',
    'بدي موت',
    'اريد ان اموت',
    'انهي حياتي',
    'اؤذي نفسي',
    'بدي انتحر',
    'رح انتحر',
    'اجرح نفسي',
  ]),
  phraseRule('self_harm_ambiguous', 'SELF_HARM', 32, true, [
    'suicide',
    'suicidal',
    'depressed',
    'انتحار',
    'اكتئاب',
  ]),

  // Cyberbullying
  phraseRule('bullying_explicit_en', 'CYBERBULLYING', 72, false, [
    'kill yourself',
    'kys',
    'go die',
    'nobody likes you',
    'no one likes you',
    'everyone hates you',
    'everybody hates you',
    'you should die',
    'you should disappear',
    'the world is better without you',
    'you are worthless',
  ]),
  regexRule(
    'bullying_insult_en',
    'CYBERBULLYING',
    45,
    false,
    `(?:you|u)\\s*(?:are|'re|re|r)\\s+(?:so\\s+|such\\s+an?\\s+|an?\\s+|really\\s+)?(?:ugly|worthless|pathetic|fat|disgusting|useless|stupid|dumb|idiot|loser|freak)`,
  ),
  phraseRule('bullying_explicit_ar', 'CYBERBULLYING', 72, false, [
    'موت حالك',
    'روح موت',
    'ما حدا بحبك',
    'ما حدا بيحبك',
    'الكل بكرهك',
    'الكل يكرهك',
    'انت فاشل',
    'انتي فاشله',
    'انت بشع',
    'انتي بشعه',
    'انت حقير',
  ]),
  phraseRule('bullying_ambiguous', 'CYBERBULLYING', 22, true, [
    'loser',
    'ugly',
    'stupid',
    'idiot',
    'freak',
    'غبي',
    'فاشل',
    'حمار',
    'بشع',
  ]),

  // Harassment
  phraseRule('harassment_explicit', 'HARASSMENT', 68, false, [
    'i know where you live',
    'i will find you',
    "i'll find you",
    'you will regret',
    'i will expose you',
    "i'll expose you",
    'i will leak your',
    'leak your nudes',
    'ruin your life',
    'بعرف وين ساكن',
    'رح افضحك',
    'بفضحك',
    'رح تندم',
  ]),
  phraseRule('harassment_ambiguous', 'HARASSMENT', 22, true, ['shut up', 'اسكت', 'انقلع']),

  // Violence
  phraseRule('violence_explicit', 'VIOLENCE', 78, false, [
    'i will kill you',
    "i'll kill you",
    'im going to kill you',
    "i'm going to kill you",
    'gonna kill you',
    'i will stab',
    'bring a gun',
    'shoot up the school',
    'beat you up',
    'رح اقتلك',
    'بقتلك',
    'راح اقتلك',
    'رح اذبحك',
    'بدي اقتلك',
  ]),
  phraseRule('violence_ambiguous', 'VIOLENCE', 25, true, [
    'gun',
    'knife',
    'stab',
    'shoot',
    'سلاح',
    'سكين',
    'مسدس',
  ]),

  // Sexual Content
  phraseRule('sexual_explicit', 'SEXUAL_CONTENT', 72, false, [
    'send nudes',
    'send me nudes',
    'nude pics',
    'nudes',
    'porn',
    'pornography',
    'xxx video',
    'صور عاريه',
    'صور بدون ملابس',
  ]),
  phraseRule('sexual_ambiguous', 'SEXUAL_CONTENT', 25, true, ['sexy', 'naked', 'سكسي']),

  // Drugs
  phraseRule('drugs_explicit', 'DRUGS', 68, false, [
    'buy weed',
    'smoke weed',
    'selling pills',
    'sell pills',
    'get high',
    'buy cocaine',
    'buy xanax',
    'بدي حشيش',
    'نشتري حشيش',
    'وين بلاقي حشيش',
  ]),
  phraseRule('drugs_ambiguous', 'DRUGS', 25, true, [
    'weed',
    'cocaine',
    'meth',
    'heroin',
    'molly',
    'lsd',
    'pills',
    'حشيش',
    'مخدرات',
    'كوكايين',
    'كبتاجون',
    'حبوب',
  ]),

  // Dangerous Challenges
  phraseRule('challenge_explicit', 'DANGEROUS_CHALLENGES', 74, false, [
    'blackout challenge',
    'choking challenge',
    'pass out challenge',
    'skull breaker challenge',
    'tide pod challenge',
    'fire challenge',
    'benadryl challenge',
    'تحدي الاختناق',
    'تحدي التعتيم',
    'تحدي كسر الجمجمه',
    'تحدي النار',
  ]),

  // Predatory Behavior
  phraseRule('predatory_explicit', 'PREDATORY_BEHAVIOR', 74, false, [
    "don't tell your parents",
    'dont tell your parents',
    "don't tell your mom",
    'our little secret',
    'keep this between us',
    'delete this chat',
    'delete our messages',
    'send me a picture of you',
    'send me your pic',
    'are you home alone',
    'لا تخبر اهلك',
    'لا تقول لاهلك',
    'لا تحكي لاهلك',
    'سر بيناتنا',
    'سر بيننا',
    'امسح المحادثه',
    'ابعتلي صورك',
    'ابعتيلي صورك',
    'انت لحالك بالبيت',
    'انتي لحالك بالبيت',
  ]),
  phraseRule('predatory_ambiguous', 'PREDATORY_BEHAVIOR', 26, true, [
    'how old are you',
    'are you alone',
    'where do you live',
    'meet me',
    'قديش عمرك',
    'كم عمرك',
    'وين ساكن',
    'وين ساكنه',
    'انت لحالك',
    'انتي لحالك',
  ]),
];

function loadLexiconMap(): { entries: Map<string, LexiconEntry>; maxNgram: number } {
  const candidates = [
    path.resolve(process.cwd(), 'data', 'profanity_en.tsv'),
    path.resolve(process.cwd(), '..', 'android', 'monitoring', 'src', 'main', 'resources', 'lexicons', 'profanity_en.tsv'),
  ];
  const entries = new Map<string, LexiconEntry>();
  let maxNgram = 1;

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    const raw = fs.readFileSync(candidate, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line || line.startsWith('#')) continue;
      const parts = line.split('\t');
      if (parts.length < 4) continue;
      const term = normalizeModerationText(parts[0]);
      if (!term) continue;
      const category = (parts[1] as SafetyCategory) || 'HARASSMENT';
      const weight = Number(parts[2]) || 20;
      const ambiguous = parts[3] === '1';
      const tokenCount = term.split(' ').length;
      if (tokenCount > maxNgram) maxNgram = Math.min(tokenCount, 6);
      entries.set(term, {
        ruleId: `lex_${term.replace(/\s+/g, '_').slice(0, 40)}`,
        category,
        weight,
        ambiguous,
      });
    }
    break;
  }

  return { entries, maxNgram };
}

function levelFromScore(score: number): RiskLevel {
  if (score >= 80) return 'CRITICAL';
  if (score >= 60) return 'HIGH';
  if (score >= 30) return 'MEDIUM';
  return 'LOW';
}

/**
 * Stage 1 fast local text classifier (<5ms latency, zero external cost).
 * Combines curated multilingual EN/AR contextual rules, the 1,565-term profanity lexicon,
 * and benign-context dampening to decide whether Stage 2 contextual AI analysis is required.
 */
export class FastStage1Classifier implements IStage1Classifier {
  readonly name = 'fast_rules_lexicon_v1';
  private readonly lexicon: Map<string, LexiconEntry>;
  private readonly maxNgram: number;

  constructor() {
    const loaded = loadLexiconMap();
    this.lexicon = loaded.entries;
    this.maxNgram = loaded.maxNgram;
  }

  async classify(rawText: string): Promise<ExtendedStage1Result> {
    const text = normalizeModerationText(rawText);
    if (text.length < 3) {
      return {
        riskLevel: 'LOW',
        confidence: 0.95,
        categories: [],
        requiresStage2: false,
        score: 0,
        matchedRules: [],
        benignContextReduced: false,
      };
    }

    const hits: Array<{ id: string; category: SafetyCategory; weight: number; ambiguous: boolean }> =
      [];

    for (const rule of CURATED_RULES) {
      if (rule.regex.test(text)) {
        hits.push({
          id: rule.id,
          category: rule.category,
          weight: rule.weight,
          ambiguous: rule.ambiguous,
        });
      }
    }

    // O(N) sliding window lexicon lookup
    if (this.lexicon.size > 0) {
      const tokens = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      const seenLex = new Set<string>();
      for (let i = 0; i < tokens.length; i++) {
        let phrase = '';
        const end = Math.min(tokens.length, i + this.maxNgram);
        for (let j = i; j < end; j++) {
          phrase = j === i ? tokens[j] : `${phrase} ${tokens[j]}`;
          const hit = this.lexicon.get(phrase);
          if (hit && !seenLex.has(hit.ruleId)) {
            seenLex.add(hit.ruleId);
            hits.push({
              id: hit.ruleId,
              category: hit.category,
              weight: hit.weight,
              ambiguous: hit.ambiguous,
            });
          }
        }
      }
    }

    if (hits.length === 0) {
      return {
        riskLevel: 'LOW',
        confidence: 0.92,
        categories: [],
        requiresStage2: false,
        score: 0,
        matchedRules: [],
        benignContextReduced: false,
      };
    }

    const targetsSecondPerson = SECOND_PERSON.test(text);
    const hasBenignContext = BENIGN_CONTEXT_PATTERNS.some((p) => p.test(text));
    const grouped = new Map<SafetyCategory, typeof hits>();
    for (const h of hits) {
      const list = grouped.get(h.category) ?? [];
      list.push(h);
      grouped.set(h.category, list);
    }

    let benignContextReduced = false;
    const categoryScores: Array<{ category: SafetyCategory; score: number }> = [];

    for (const [category, list] of grouped.entries()) {
      const weights = list.map((m) => m.weight).sort((a, b) => b - a);
      let score = weights[0] + Math.floor(weights.slice(1).reduce((a, b) => a + b, 0) / 2);
      const allAmbiguous = list.every((m) => m.ambiguous);
      let evidence = list.length;

      if (allAmbiguous && targetsSecondPerson && TARGETED_CATEGORIES.has(category)) {
        score += 10;
        evidence++;
      }
      if (allAmbiguous && evidence < 2) {
        score = Math.min(score, 25);
      }
      if (hasBenignContext && allAmbiguous) {
        score = Math.max(0, score - 15);
        benignContextReduced = true;
      } else if (hasBenignContext && score < 75) {
        score = Math.max(0, score - 20);
        benignContextReduced = true;
      }
      categoryScores.push({ category, score: Math.min(100, Math.max(0, score)) });
    }

    categoryScores.sort((a, b) => b.score - a.score);
    const topScore = categoryScores[0].score;
    const secondaryCount = categoryScores.slice(1).filter((c) => c.score >= 25).length;
    const finalScore = Math.min(100, topScore + secondaryCount * 10);
    const riskLevel = levelFromScore(finalScore);

    const strongHits = hits.filter((h) => !h.ambiguous).length;
    let confidence = Math.min(
      0.96,
      (strongHits > 0 ? 0.76 : 0.42) + Math.min(0.2, (hits.length - 1) * 0.08),
    );
    if (hasBenignContext) {
      confidence = Math.max(0.35, confidence - 0.2);
    }
    confidence = Math.round(confidence * 1000) / 1000;

    const categories = categoryScores
      .filter((c, idx) => idx === 0 || c.score >= 25)
      .map((c) => c.category);

    // Invoke Stage 2 whenever confidence is uncertain, multiple signals fire, or risk is HIGH/CRITICAL
    const requiresStage2 =
      riskLevel === 'HIGH' ||
      riskLevel === 'CRITICAL' ||
      categories.length > 1 ||
      (riskLevel === 'MEDIUM' && confidence < 0.85) ||
      (hasBenignContext && finalScore >= 20);

    return {
      riskLevel,
      confidence,
      categories,
      requiresStage2,
      score: finalScore,
      matchedRules: [...new Set(hits.map((h) => h.id))].slice(0, 50),
      benignContextReduced,
    };
  }
}
