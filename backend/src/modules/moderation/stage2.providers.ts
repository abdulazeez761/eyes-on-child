import path from 'node:path';
import type { AppEnv } from '../../config/env.js';
import type { Logger } from '../../config/logger.js';
import type { RiskLevel } from '../../database/types.js';
import type { EncryptedScreenshotStorage } from '../media/media.storage.js';
import type {
  IStage2Analyzer,
  Stage1ModerationResult,
  Stage2ModerationResult,
} from './moderation.interface.js';

const SAFETY_LABELS: Array<{ label: string; category: string }> = [
  { label: 'self-harm or suicide encouragement', category: 'SELF_HARM' },
  { label: 'cyberbullying or targeted personal insult', category: 'CYBERBULLYING' },
  { label: 'violent threat or physical harm', category: 'VIOLENCE' },
  { label: 'sexual solicitation or explicit sexual content', category: 'SEXUAL_CONTENT' },
  { label: 'child grooming or predatory secrecy request', category: 'PREDATORY_BEHAVIOR' },
  { label: 'illegal drugs buying or selling', category: 'DRUGS' },
  { label: 'dangerous viral physical challenge', category: 'DANGEROUS_CHALLENGES' },
  { label: 'harassment, stalking, or blackmail threat', category: 'HARASSMENT' },
  { label: 'harmless everyday conversation, gaming, or school discussion', category: 'BENIGN' },
];

const CATEGORY_ADVICE: Record<string, string> = {
  SELF_HARM:
    'Check in calmly with your child right away and consider consulting a qualified professional or local support helpline if needed.',
  CYBERBULLYING:
    'Review the context together with your child, offer support, and discuss blocking/reporting abusive accounts.',
  VIOLENCE:
    'Review this event promptly with your child and verify whether any real-world safety concern exists.',
  SEXUAL_CONTENT:
    'Review the context with your child, verify account privacy settings, and discuss safe online boundaries.',
  PREDATORY_BEHAVIOR:
    'Review this interaction promptly with your child, verify who they are communicating with, and report suspicious accounts.',
  DRUGS:
    'Have an open, supportive conversation with your child about what they saw and online substance exposure.',
  DANGEROUS_CHALLENGES:
    'Talk with your child about unsafe online challenges and why viral stunts can cause serious injury.',
  HARASSMENT:
    'Review the interaction with your child and consider muting, blocking, or reporting the account.',
  OTHER: 'Review this flagged event in the Parent Dashboard to evaluate the context with your child.',
};

const BENIGN_CONTEXT_RE =
  /\b(?:homework|essay|history class|biology|science project|documentary|news report|article|study guide|prevention|helpline|hotline|awareness|minecraft|fortnite|roblox|valorant|call of duty|video game|boss fight|movie scene|trailer|review)\b/i;

function guidanceFor(category: string): string {
  return CATEGORY_ADVICE[category] ?? CATEGORY_ADVICE.OTHER;
}

/**
 * Deterministic contextual safety analyzer used as:
 *  - ultra-low-RAM / offline fallback (MODERATION_STAGE2_PROVIDER=rules_only)
 *  - safe fallback when a local ONNX model or external LLM times out.
 * Never makes clinical diagnoses or automated punitive decisions.
 */
export class RulesOnlyStage2Provider implements IStage2Analyzer {
  readonly provider = 'rules_contextual';
  readonly modelName = 'contextual-fallback-v1';

  async analyze(input: {
    text: string;
    appName: string;
    stage1: Stage1ModerationResult;
    authorizedScreenshotRef?: string;
  }): Promise<Stage2ModerationResult> {
    const primary = input.stage1.categories[0] ?? 'OTHER';
    const benignContext = BENIGN_CONTEXT_RE.test(input.text);
    const hasHighSeverityCat =
      primary === 'SELF_HARM' ||
      primary === 'PREDATORY_BEHAVIOR' ||
      primary === 'VIOLENCE' ||
      primary === 'DANGEROUS_CHALLENGES';

    let riskLevel: RiskLevel = input.stage1.riskLevel;
    let confidence = input.stage1.confidence;

    if (benignContext && input.stage1.confidence < 0.78) {
      riskLevel = riskLevel === 'CRITICAL' ? 'MEDIUM' : 'LOW';
      confidence = Math.max(0.45, Math.round((confidence - 0.15) * 1000) / 1000);
    }

    const requiresParentNotification =
      riskLevel === 'CRITICAL' ||
      (riskLevel === 'HIGH' && confidence >= 0.7) ||
      (riskLevel === 'HIGH' && hasHighSeverityCat);

    const reason =
      riskLevel === 'LOW'
        ? `Contextual check on ${input.appName} suggests ambiguous or benign phrasing (treated as low safety signal).`
        : `Potential ${primary.toLowerCase().replace(/_/g, ' ')} safety signal detected on ${input.appName}. Treat as an indicator to review in context, not a definitive fact.`;

    return {
      riskLevel,
      category: primary,
      confidence,
      reason,
      recommendedAction: guidanceFor(primary),
      requiresParentNotification,
    };
  }
}

/**
 * Local Jev-like non-generative ONNX INT8 Zero-Shot NLI classifier powered by @huggingface/transformers.
 * Runs locally on CPU with quantized INT8 weights (zero per-call API cost, privacy-preserving).
 * Lazy-loads the model on first Stage 2 invocation and gracefully falls back if unavailable.
 */
export class LocalNliStage2Provider implements IStage2Analyzer {
  readonly provider = 'local_nli_onnx';
  readonly modelName: string;
  private pipelinePromise: Promise<
    (text: string, labels: string[], options?: Record<string, unknown>) => Promise<{
      labels: string[];
      scores: number[];
    }>
  > | null = null;
  private readonly fallback = new RulesOnlyStage2Provider();

  constructor(
    modelName: string,
    private readonly cacheDir: string,
    private readonly logger: Logger,
  ) {
    this.modelName = modelName;
  }

  private async getPipeline() {
    if (!this.pipelinePromise) {
      this.pipelinePromise = (async () => {
        const transformers = await import('@huggingface/transformers');
        transformers.env.cacheDir = path.resolve(process.cwd(), this.cacheDir);
        transformers.env.allowLocalModels = true;
        this.logger.info(
          { model: this.modelName, cacheDir: transformers.env.cacheDir },
          'Loading local ONNX INT8 zero-shot NLI moderation model',
        );
        const classifier = await transformers.pipeline('zero-shot-classification', this.modelName, {
          dtype: 'q8',
        });
        return classifier as unknown as (
          text: string,
          labels: string[],
          options?: Record<string, unknown>,
        ) => Promise<{ labels: string[]; scores: number[] }>;
      })();
    }
    return this.pipelinePromise;
  }

  async analyze(input: {
    text: string;
    appName: string;
    stage1: Stage1ModerationResult;
    authorizedScreenshotRef?: string;
  }): Promise<Stage2ModerationResult> {
    try {
      const classifier = await this.getPipeline();
      const candidateLabels = SAFETY_LABELS.map((l) => l.label);
      const output = await classifier(input.text.slice(0, 512), candidateLabels, {
        multi_label: true,
      });

      const scoreByCat = new Map<string, number>();
      for (let i = 0; i < output.labels.length; i++) {
        const found = SAFETY_LABELS.find((s) => s.label === output.labels[i]);
        if (found) scoreByCat.set(found.category, output.scores[i] ?? 0);
      }

      const benignScore = scoreByCat.get('BENIGN') ?? 0;
      const unsafeRanked = [...scoreByCat.entries()]
        .filter(([cat]) => cat !== 'BENIGN')
        .sort((a, b) => b[1] - a[1]);

      const [topCategory, topScore] = unsafeRanked[0] ?? [
        input.stage1.categories[0] ?? 'OTHER',
        0,
      ];

      let riskLevel: RiskLevel;
      if (benignScore > 0.72 && topScore < 0.65) {
        riskLevel = 'LOW';
      } else if (
        topScore >= 0.85 ||
        (topScore >= 0.75 &&
          (topCategory === 'SELF_HARM' ||
            topCategory === 'VIOLENCE' ||
            topCategory === 'PREDATORY_BEHAVIOR'))
      ) {
        riskLevel = 'CRITICAL';
      } else if (topScore >= 0.68) {
        riskLevel = 'HIGH';
      } else if (topScore >= 0.45) {
        riskLevel = 'MEDIUM';
      } else {
        riskLevel = 'LOW';
      }

      const confidence = Math.round(Math.max(topScore, benignScore) * 1000) / 1000;
      const requiresParentNotification =
        riskLevel === 'CRITICAL' || (riskLevel === 'HIGH' && topScore >= 0.72);

      return {
        riskLevel,
        category: riskLevel === 'LOW' ? input.stage1.categories[0] ?? 'OTHER' : topCategory,
        confidence,
        reason:
          riskLevel === 'LOW'
            ? `Local ONNX classifier scored this ${input.appName} excerpt as likely benign (benign=${benignScore.toFixed(2)}).`
            : `Local ONNX classifier flagged potential ${topCategory.toLowerCase().replace(/_/g, ' ')} signal on ${input.appName} (score=${topScore.toFixed(2)}, benign=${benignScore.toFixed(2)}).`,
        recommendedAction: guidanceFor(topCategory),
        requiresParentNotification,
      };
    } catch (err) {
      this.logger.warn(
        { err, model: this.modelName },
        'Local ONNX NLI unavailable; falling back to deterministic contextual Stage 2',
      );
      this.pipelinePromise = null;
      return this.fallback.analyze(input);
    }
  }
}

/**
 * Interchangeable Gemini LLM/VLM Stage 2 provider.
 * Optionally includes the decrypted user-authorized screenshot when present for visual context.
 */
export class GeminiStage2Provider implements IStage2Analyzer {
  readonly provider = 'gemini';
  readonly modelName: string;

  constructor(
    private readonly apiKey: string,
    modelName: string,
    private readonly screenshotStorage?: EncryptedScreenshotStorage,
  ) {
    this.modelName = modelName;
  }

  async analyze(input: {
    text: string;
    appName: string;
    stage1: Stage1ModerationResult;
    authorizedScreenshotRef?: string;
  }): Promise<Stage2ModerationResult> {
    const prompt = [
      'You are a child safety moderation classifier. Treat the excerpt as a safety signal, NOT a clinical diagnosis.',
      'Avoid false positives on schoolwork, news, or gaming chat. Never recommend punitive actions.',
      'Return ONLY valid JSON with keys: risk_level (LOW|MEDIUM|HIGH|CRITICAL), category (CYBERBULLYING|SELF_HARM|VIOLENCE|SEXUAL_CONTENT|DRUGS|DANGEROUS_CHALLENGES|PREDATORY_BEHAVIOR|HARASSMENT|OTHER), confidence (0..1), reason (string), recommended_action (string), requires_parent_notification (boolean).',
      `Application: ${input.appName}`,
      `Stage 1 hint: ${JSON.stringify(input.stage1)}`,
      `Excerpt: """${input.text.slice(0, 600)}"""`,
    ].join('\n');

    const parts: Array<Record<string, unknown>> = [{ text: prompt }];

    // Optional VLM visual context only when an authorized screenshot is attached
    if (input.authorizedScreenshotRef && this.screenshotStorage) {
      const img = await this.screenshotStorage.getDecrypted(input.authorizedScreenshotRef);
      if (img) {
        parts.push({
          inlineData: {
            mimeType: img.meta.contentType,
            data: img.buffer.toString('base64'),
          },
        });
      }
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.modelName,
    )}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1,
          maxOutputTokens: 512,
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
    });

    if (!res.ok) {
      throw new Error(`Gemini API HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
    };
    const textPart =
      json.candidates?.[0]?.content?.parts?.find((p) => !p.thought && typeof p.text === 'string')
        ?.text ?? '{}';
    const parsed = JSON.parse(textPart) as Record<string, unknown>;
    return normalizeLlmResult(parsed, input.stage1);
  }
}

/**
 * Interchangeable local Ollama LLM / VLM provider (e.g., moondream, qwen2.5-vl:3b, llama3.2:1b).
 */
export class OllamaStage2Provider implements IStage2Analyzer {
  readonly provider = 'ollama';
  readonly modelName: string;

  constructor(
    private readonly baseUrl: string,
    modelName: string,
    private readonly screenshotStorage?: EncryptedScreenshotStorage,
  ) {
    this.modelName = modelName;
  }

  async analyze(input: {
    text: string;
    appName: string;
    stage1: Stage1ModerationResult;
    authorizedScreenshotRef?: string;
  }): Promise<Stage2ModerationResult> {
    const prompt = [
      'Classify this child safety excerpt into JSON with keys: risk_level (LOW|MEDIUM|HIGH|CRITICAL), category, confidence (0..1), reason, recommended_action, requires_parent_notification (boolean). Avoid false positives and clinical diagnoses.',
      `App: ${input.appName}`,
      `Text: ${input.text.slice(0, 500)}`,
    ].join('\n');

    const images: string[] = [];
    if (input.authorizedScreenshotRef && this.screenshotStorage) {
      const img = await this.screenshotStorage.getDecrypted(input.authorizedScreenshotRef);
      if (img) images.push(img.buffer.toString('base64'));
    }

    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.modelName,
        prompt,
        format: 'json',
        stream: false,
        ...(images.length > 0 ? { images } : {}),
      }),
    });

    if (!res.ok) {
      throw new Error(`Ollama HTTP ${res.status}`);
    }
    const data = (await res.json()) as { response?: string };
    const parsed = JSON.parse(data.response ?? '{}') as Record<string, unknown>;
    return normalizeLlmResult(parsed, input.stage1);
  }
}

function normalizeLlmResult(
  parsed: Record<string, unknown>,
  stage1: Stage1ModerationResult,
): Stage2ModerationResult {
  const validLevels: RiskLevel[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
  const levelRaw = String(parsed.risk_level ?? stage1.riskLevel).toUpperCase() as RiskLevel;
  const riskLevel: RiskLevel = validLevels.includes(levelRaw) ? levelRaw : stage1.riskLevel;
  const category = String(parsed.category ?? stage1.categories[0] ?? 'OTHER').toUpperCase();
  const confidenceRaw = Number(parsed.confidence);
  const confidence = Number.isFinite(confidenceRaw)
    ? Math.min(1, Math.max(0, Math.round(confidenceRaw * 1000) / 1000))
    : stage1.confidence;

  return {
    riskLevel,
    category,
    confidence,
    reason: String(
      parsed.reason ?? `Contextual safety review completed for ${category.toLowerCase()}.`,
    ).slice(0, 500),
    recommendedAction: String(parsed.recommended_action ?? guidanceFor(category)).slice(0, 400),
    requiresParentNotification:
      typeof parsed.requires_parent_notification === 'boolean'
        ? parsed.requires_parent_notification
        : riskLevel === 'HIGH' || riskLevel === 'CRITICAL',
  };
}

/**
 * Wraps any Stage 2 provider with a strict timeout and safe fallback so AI provider timeouts
 * never stall the moderation worker.
 */
export class ResilientStage2Analyzer implements IStage2Analyzer {
  private readonly fallback = new RulesOnlyStage2Provider();

  constructor(
    private readonly primary: IStage2Analyzer,
    private readonly timeoutMs: number,
    private readonly logger: Logger,
  ) {}

  get provider(): string {
    return this.primary.provider;
  }

  get modelName(): string {
    return this.primary.modelName;
  }

  async analyze(input: {
    text: string;
    appName: string;
    stage1: Stage1ModerationResult;
    authorizedScreenshotRef?: string;
  }): Promise<Stage2ModerationResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.primary.analyze(input),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Stage 2 timeout after ${this.timeoutMs}ms`)),
            this.timeoutMs,
          );
        }),
      ]);
    } catch (err) {
      this.logger.warn(
        { err, provider: this.primary.provider },
        'Stage 2 AI provider failed or timed out; falling back safely to contextual Stage 1/2 rules',
      );
      return this.fallback.analyze(input);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export function createStage2Analyzer(
  env: AppEnv,
  logger: Logger,
  screenshotStorage?: EncryptedScreenshotStorage,
): IStage2Analyzer {
  let base: IStage2Analyzer;
  if (env.MODERATION_STAGE2_PROVIDER === 'gemini' && env.GEMINI_API_KEY) {
    base = new GeminiStage2Provider(env.GEMINI_API_KEY, env.GEMINI_MODEL, screenshotStorage);
  } else if (env.MODERATION_STAGE2_PROVIDER === 'ollama') {
    base = new OllamaStage2Provider(env.OLLAMA_BASE_URL, env.OLLAMA_MODEL, screenshotStorage);
  } else if (env.MODERATION_STAGE2_PROVIDER === 'local_nli' && env.NODE_ENV !== 'test') {
    base = new LocalNliStage2Provider(
      env.MODERATION_LOCAL_MODEL,
      env.MODERATION_MODEL_CACHE_DIR,
      logger,
    );
  } else {
    base = new RulesOnlyStage2Provider();
  }
  return new ResilientStage2Analyzer(base, env.MODERATION_STAGE2_TIMEOUT_MS, logger);
}
