import type { RiskLevel } from '../../database/types.js';
import type {
  Stage1ModerationResult,
  Stage2ModerationResult,
} from './moderation.interface.js';

export interface ModerationDecision {
  finalRiskLevel: RiskLevel;
  primaryCategory: string;
  categories: string[];
  confidence: number;
  reason: string;
  recommendedAction: string;
  shouldNotifyParent: boolean;
  alertTitle: string;
}

const SEVERITY_RANK: Record<RiskLevel, number> = {
  LOW: 0,
  MEDIUM: 1,
  HIGH: 2,
  CRITICAL: 3,
};

function formatCategoryLabel(category: string): string {
  return category
    .toLowerCase()
    .split('_')
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
    .join(' ');
}

/**
 * Moderation decision engine that determines whether a parent alert and notification are justified.
 *
 * Principles:
 *  - Treat AI outputs as safety signals, never facts or clinical diagnoses.
 *  - Avoid false positives from low-confidence single signals.
 *  - Never take automated punitive actions.
 */
export class ModerationDecisionEngine {
  decide(input: {
    appName: string;
    stage1: Stage1ModerationResult;
    stage2: Stage2ModerationResult | null;
    hasAuthorizedScreenshot: boolean;
  }): ModerationDecision {
    const { appName, stage1, stage2, hasAuthorizedScreenshot } = input;

    const finalRiskLevel: RiskLevel = stage2 ? stage2.riskLevel : stage1.riskLevel;
    const primaryCategory =
      stage2?.category ?? stage1.categories[0] ?? 'OTHER';
    const categories = [
      ...new Set([primaryCategory, ...stage1.categories].filter((c) => c && c !== 'BENIGN')),
    ];
    const confidence = stage2 ? stage2.confidence : stage1.confidence;

    const reason =
      stage2?.reason ??
      `Potential ${formatCategoryLabel(primaryCategory).toLowerCase()} signal detected on ${appName}.`;

    const recommendedAction =
      stage2?.recommendedAction ??
      'Review this flagged context with your child calmly and discuss online safety together.';

    // Notify parents only for meaningful HIGH/CRITICAL safety signals
    const shouldNotifyParent =
      finalRiskLevel === 'CRITICAL' ||
      (finalRiskLevel === 'HIGH' && confidence >= 0.7) ||
      Boolean(stage2?.requiresParentNotification && SEVERITY_RANK[finalRiskLevel] >= SEVERITY_RANK.HIGH);

    const screenshotNote = hasAuthorizedScreenshot ? ' (Screenshot Attached)' : '';
    const alertTitle = `${finalRiskLevel} RISK ALERT — ${formatCategoryLabel(primaryCategory)} on ${appName}${screenshotNote}`;

    return {
      finalRiskLevel,
      primaryCategory,
      categories,
      confidence,
      reason,
      recommendedAction,
      shouldNotifyParent,
      alertTitle,
    };
  }
}
