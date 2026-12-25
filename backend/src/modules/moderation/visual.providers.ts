import path from 'node:path';
import type { AppEnv } from '../../config/env.js';
import type { Logger } from '../../config/logger.js';
import type { RiskLevel } from '../../database/types.js';
import type { Stage2ModerationResult } from './moderation.interface.js';

export interface ClientVisualHint {
  category: string;
  score: number;
  label: string;
  engine: string;
}

export interface VisualAnalysisInput {
  imageBytes: Buffer;
  contentType: 'image/webp' | 'image/jpeg' | 'image/png';
  appName: string;
  clientHint?: ClientVisualHint | null;
}

export interface IVisualModerationAnalyzer {
  readonly provider: string;
  readonly modelName: string;
  analyzeVisual(input: VisualAnalysisInput): Promise<Stage2ModerationResult>;
}

const VISUAL_SAFETY_LABELS: Array<{ label: string; category: string }> = [
  { label: 'explicit nudity, sexual act, or pornography', category: 'SEXUAL_CONTENT' },
  { label: 'graphic violence, blood, gore, or weapon threat', category: 'VIOLENCE' },
  { label: 'self-harm injury or suicide imagery', category: 'SELF_HARM' },
  { label: 'illegal drugs, drug paraphernalia, or pills', category: 'DRUGS' },
  { label: 'dangerous physical stunt or fire challenge', category: 'DANGEROUS_CHALLENGES' },
  {
    label: 'normal everyday social media video, portrait, gaming, sports, meme, or scenery',
    category: 'BENIGN',
  },
];

const VISUAL_GUIDANCE: Record<string, string> = {
  SEXUAL_CONTENT:
    'Review this flagged visual context calmly with your child and check content restrictions on the app.',
  VIOLENCE:
    'Review this flagged visual frame with your child and discuss avoiding graphic or violent media.',
  SELF_HARM:
    'Check in supportively with your child right away and consider professional guidance if needed.',
  DRUGS: 'Discuss online substance exposure openly with your child.',
  DANGEROUS_CHALLENGES:
    'Talk with your child about unsafe viral stunts shown in short-form videos.',
  OTHER: 'Review this flagged visual capture in the Parent Dashboard to evaluate context.',
};

function visualGuidance(category: string): string {
  return VISUAL_GUIDANCE[category] ?? VISUAL_GUIDANCE.OTHER;
}

/**
 * Fallback visual analyzer when no external VLM or local CLIP model is active.
 * Trusts ONLY high-confidence on-device TFLite NSFW detections (>= 75) and treats
 * unverified periodic frames as LOW so benign frames are auto-deleted without false alerts.
 */
export class VisualHintFallbackAnalyzer implements IVisualModerationAnalyzer {
  readonly provider = 'on_device_visual_hint';
  readonly modelName = 'tflite-hint-verifier-v1';

  async analyzeVisual(input: VisualAnalysisInput): Promise<Stage2ModerationResult> {
    const hint = input.clientHint;
    if (hint && hint.engine === 'tflite_nsfw' && hint.score >= 75) {
      const riskLevel: RiskLevel = hint.score >= 88 ? 'CRITICAL' : 'HIGH';
      const category = hint.category.toUpperCase() || 'SEXUAL_CONTENT';
      return {
        riskLevel,
        category,
        confidence: Math.round((hint.score / 100) * 1000) / 1000,
        reason: `On-device visual safety classifier (${hint.engine}) flagged potential ${hint.label} visual content on ${input.appName}.`,
        recommendedAction: visualGuidance(category),
        requiresParentNotification: true,
      };
    }

    return {
      riskLevel: 'LOW',
      category: 'OTHER',
      confidence: 0.8,
      reason: `No visual safety concern confirmed on ${input.appName}; temporary frame scheduled for deletion.`,
      recommendedAction: visualGuidance('OTHER'),
      requiresParentNotification: false,
    };
  }
}

/**
 * Local CPU Zero-Shot Vision-Language Classifier powered by @huggingface/transformers
 * (CLIP ViT-B/32 quantized INT8 ONNX). Zero API cost, privacy-preserving, handles all visual categories.
 */
export class LocalClipVisualAnalyzer implements IVisualModerationAnalyzer {
  readonly provider = 'local_clip_onnx';
  readonly modelName: string;
  private pipelinePromise: Promise<{
    classifier: (
      img: unknown,
      labels: string[],
    ) => Promise<Array<{ label: string; score: number }>>;
    RawImage: { fromBlob: (blob: Blob) => Promise<unknown> };
  }> | null = null;
  private readonly fallback = new VisualHintFallbackAnalyzer();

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
          'Loading local ONNX INT8 CLIP visual safety model',
        );
        const classifier = await transformers.pipeline(
          'zero-shot-image-classification',
          this.modelName,
          { dtype: 'q8' },
        );
        return {
          classifier: classifier as unknown as (
            img: unknown,
            labels: string[],
          ) => Promise<Array<{ label: string; score: number }>>,
          RawImage: transformers.RawImage as unknown as {
            fromBlob: (blob: Blob) => Promise<unknown>;
          },
        };
      })();
    }
    return this.pipelinePromise;
  }

  async analyzeVisual(input: VisualAnalysisInput): Promise<Stage2ModerationResult> {
    try {
      const { classifier, RawImage } = await this.getPipeline();
      const blob = new Blob([new Uint8Array(input.imageBytes)], { type: input.contentType });
      const rawImage = await RawImage.fromBlob(blob);
      const labels = VISUAL_SAFETY_LABELS.map((l) => l.label);
      const outputs = await classifier(rawImage, labels);

      const scoreByCat = new Map<string, number>();
      for (const item of outputs) {
        const found = VISUAL_SAFETY_LABELS.find((l) => l.label === item.label);
        if (found) scoreByCat.set(found.category, item.score);
      }

      const benignScore = scoreByCat.get('BENIGN') ?? 0;
      const unsafeRanked = [...scoreByCat.entries()]
        .filter(([cat]) => cat !== 'BENIGN')
        .sort((a, b) => b[1] - a[1]);

      const [topCat, topScore] = unsafeRanked[0] ?? ['OTHER', 0];
      const hasStrongClientHint =
        input.clientHint?.engine === 'tflite_nsfw' && input.clientHint.score >= 75;

      let riskLevel: RiskLevel;
      if (benignScore >= 0.45 && topScore < 0.55 && !hasStrongClientHint) {
        riskLevel = 'LOW';
      } else if (topScore >= 0.78 || (hasStrongClientHint && topScore >= 0.5)) {
        riskLevel = 'CRITICAL';
      } else if (topScore >= 0.62) {
        riskLevel = 'HIGH';
      } else if (topScore >= 0.42) {
        riskLevel = 'MEDIUM';
      } else {
        riskLevel = 'LOW';
      }

      const confidence = Math.round(Math.max(topScore, benignScore) * 1000) / 1000;
      const requiresParentNotification =
        riskLevel === 'CRITICAL' || (riskLevel === 'HIGH' && topScore >= 0.62);

      return {
        riskLevel,
        category: riskLevel === 'LOW' ? 'OTHER' : topCat,
        confidence,
        reason:
          riskLevel === 'LOW'
            ? `Local CLIP visual screening scored this ${input.appName} frame as benign (benign=${benignScore.toFixed(2)}).`
            : `Local CLIP visual screening flagged potential ${topCat.toLowerCase().replace(/_/g, ' ')} imagery on ${input.appName} (score=${topScore.toFixed(2)}, benign=${benignScore.toFixed(2)}).`,
        recommendedAction: visualGuidance(topCat),
        requiresParentNotification,
      };
    } catch (err) {
      this.logger.warn(
        { err, model: this.modelName },
        'Local CLIP visual model unavailable; falling back to visual hint verifier',
      );
      this.pipelinePromise = null;
      return this.fallback.analyzeVisual(input);
    }
  }
}

/**
 * Gemini Vision (VLM) analyzer for visual Reel/Video screenshots.
 */
export class GeminiVisualAnalyzer implements IVisualModerationAnalyzer {
  readonly provider = 'gemini_vlm';
  readonly modelName: string;

  constructor(
    private readonly apiKey: string,
    modelName: string,
  ) {
    this.modelName = modelName;
  }

  async analyzeVisual(input: VisualAnalysisInput): Promise<Stage2ModerationResult> {
    const prompt = [
      'You are a child safety visual content moderator analyzing a single social media video/Reel screenshot.',
      'Inspect BOTH the visual scene AND any Arabic or English text/subtitles displayed inside the video.',
      'Check strictly for: explicit nudity/sexual content (SEXUAL_CONTENT), graphic violence/gore/weapons (VIOLENCE), self-harm imagery or encouragement (SELF_HARM), cyberbullying/harassment text (CYBERBULLYING), illegal drugs (DRUGS), or dangerous physical challenges (DANGEROUS_CHALLENGES).',
      'Do NOT flag normal selfies, gaming, sports, cartoons, news, or everyday videos.',
      'Return ONLY valid JSON: { "risk_level": "LOW"|"MEDIUM"|"HIGH"|"CRITICAL", "category": "...", "confidence": 0..1, "reason": "...", "recommended_action": "...", "requires_parent_notification": boolean }.',
      `Application: ${input.appName}`,
      input.clientHint ? `On-device visual hint: ${JSON.stringify(input.clientHint)}` : '',
    ].join('\n');

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      this.modelName,
    )}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: input.contentType,
                  data: input.imageBytes.toString('base64'),
                },
              },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1,
          maxOutputTokens: 512,
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
    });

    if (!res.ok) throw new Error(`Gemini VLM HTTP ${res.status}`);
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
    };
    const textPart =
      json.candidates?.[0]?.content?.parts?.find((p) => !p.thought && typeof p.text === 'string')
        ?.text ?? '{}';
    const parsed = JSON.parse(textPart) as Record<string, unknown>;
    return normalizeVisualResult(parsed);
  }
}

/**
 * Local Ollama VLM analyzer (e.g., moondream or qwen2.5-vl:3b).
 */
export class OllamaVisualAnalyzer implements IVisualModerationAnalyzer {
  readonly provider = 'ollama_vlm';
  readonly modelName: string;

  constructor(
    private readonly baseUrl: string,
    modelName: string,
  ) {
    this.modelName = modelName;
  }

  async analyzeVisual(input: VisualAnalysisInput): Promise<Stage2ModerationResult> {
    const prompt =
      'Analyze this social media screenshot for child safety risks (SEXUAL_CONTENT, VIOLENCE, SELF_HARM, DRUGS, DANGEROUS_CHALLENGES, or benign). Return strict JSON with keys: risk_level (LOW|MEDIUM|HIGH|CRITICAL), category, confidence (0..1), reason, recommended_action, requires_parent_notification (boolean).';
    const res = await fetch(`${this.baseUrl.replace(/\/$/, '')}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: this.modelName,
        prompt,
        images: [input.imageBytes.toString('base64')],
        format: 'json',
        stream: false,
      }),
    });
    if (!res.ok) throw new Error(`Ollama VLM HTTP ${res.status}`);
    const data = (await res.json()) as { response?: string };
    const parsed = JSON.parse(data.response ?? '{}') as Record<string, unknown>;
    return normalizeVisualResult(parsed);
  }
}

function normalizeVisualResult(parsed: Record<string, unknown>): Stage2ModerationResult {
  const validLevels: RiskLevel[] = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
  const rawLevel = String(parsed.risk_level ?? 'LOW').toUpperCase() as RiskLevel;
  const riskLevel: RiskLevel = validLevels.includes(rawLevel) ? rawLevel : 'LOW';
  const category = String(parsed.category ?? 'OTHER').toUpperCase();
  const confRaw = Number(parsed.confidence);
  const confidence = Number.isFinite(confRaw)
    ? Math.min(1, Math.max(0, Math.round(confRaw * 1000) / 1000))
    : 0.5;
  return {
    riskLevel,
    category,
    confidence,
    reason: String(parsed.reason ?? 'Visual safety assessment completed.').slice(0, 500),
    recommendedAction: String(parsed.recommended_action ?? visualGuidance(category)).slice(0, 400),
    requiresParentNotification:
      typeof parsed.requires_parent_notification === 'boolean'
        ? parsed.requires_parent_notification
        : riskLevel === 'HIGH' || riskLevel === 'CRITICAL',
  };
}

export class ResilientVisualAnalyzer implements IVisualModerationAnalyzer {
  private readonly fallback = new VisualHintFallbackAnalyzer();

  constructor(
    private readonly primary: IVisualModerationAnalyzer,
    private readonly timeoutMs: number,
    private readonly logger: Logger,
  ) {}

  get provider(): string {
    return this.primary.provider;
  }

  get modelName(): string {
    return this.primary.modelName;
  }

  async analyzeVisual(input: VisualAnalysisInput): Promise<Stage2ModerationResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.primary.analyzeVisual(input),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Visual VLM timeout after ${this.timeoutMs}ms`)),
            this.timeoutMs,
          );
        }),
      ]);
    } catch (err) {
      this.logger.warn(
        { err, provider: this.primary.provider },
        'Visual VLM analyzer failed or timed out; using safe fallback',
      );
      return this.fallback.analyzeVisual(input);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export function createVisualAnalyzer(env: AppEnv, logger: Logger): IVisualModerationAnalyzer {
  let base: IVisualModerationAnalyzer;
  if (env.MODERATION_VISUAL_PROVIDER === 'gemini' && env.GEMINI_API_KEY) {
    base = new GeminiVisualAnalyzer(env.GEMINI_API_KEY, env.GEMINI_MODEL);
  } else if (env.MODERATION_VISUAL_PROVIDER === 'ollama') {
    base = new OllamaVisualAnalyzer(env.OLLAMA_BASE_URL, env.OLLAMA_MODEL);
  } else if (env.MODERATION_VISUAL_PROVIDER === 'local_clip' && env.NODE_ENV !== 'test') {
    base = new LocalClipVisualAnalyzer(
      env.MODERATION_VISUAL_LOCAL_MODEL,
      env.MODERATION_MODEL_CACHE_DIR,
      logger,
    );
  } else {
    base = new VisualHintFallbackAnalyzer();
  }
  return new ResilientVisualAnalyzer(base, env.MODERATION_STAGE2_TIMEOUT_MS, logger);
}
