import type { RiskLevel } from '../../database/types.js';

export interface Stage1ModerationResult {
  riskLevel: RiskLevel;
  confidence: number;
  categories: string[];
  requiresStage2: boolean;
}

export interface Stage2ModerationResult {
  riskLevel: RiskLevel;
  category: string;
  confidence: number;
  reason: string;
  recommendedAction: string;
  requiresParentNotification: boolean;
}

/** Provider-agnostic Stage 1 fast classifier interface (implemented in Phase 4). */
export interface IStage1Classifier {
  readonly name: string;
  classify(text: string): Promise<Stage1ModerationResult>;
}

/** Provider-agnostic Stage 2 LLM/VLM analyzer interface (implemented in Phase 4/6). */
export interface IStage2Analyzer {
  readonly provider: string;
  readonly modelName: string;
  analyze(input: {
    text: string;
    appName: string;
    stage1: Stage1ModerationResult;
    authorizedScreenshotRef?: string;
  }): Promise<Stage2ModerationResult>;
}
