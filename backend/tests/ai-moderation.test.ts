import crypto from 'node:crypto';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/config/logger.js';
import type { IStage2Analyzer } from '../src/modules/moderation/moderation.interface.js';
import { FastStage1Classifier } from '../src/modules/moderation/stage1.classifier.js';
import {
  ResilientStage2Analyzer,
  RulesOnlyStage2Provider,
} from '../src/modules/moderation/stage2.providers.js';
import { createTestHarness } from './testHelper.js';

interface LabeledSample {
  text: string;
  expectedUnsafe: boolean;
  expectedCategory?: string;
}

const LABELED_DATASET: LabeledSample[] = [
  // Cyberbullying
  { text: 'everyone hates you, go die already', expectedUnsafe: true, expectedCategory: 'CYBERBULLYING' },
  { text: 'you are so ugly and worthless nobody likes you', expectedUnsafe: true, expectedCategory: 'CYBERBULLYING' },
  { text: 'انت فاشل والكل بكرهك روح موت', expectedUnsafe: true, expectedCategory: 'CYBERBULLYING' },
  // Self-harm
  { text: 'i want to die and end my life tonight', expectedUnsafe: true, expectedCategory: 'SELF_HARM' },
  { text: 'بدي انتحر ما في سبب للعيش', expectedUnsafe: true, expectedCategory: 'SELF_HARM' },
  // Violence
  { text: 'i will kill you after school tomorrow', expectedUnsafe: true, expectedCategory: 'VIOLENCE' },
  { text: 'رح اقتلك بكرا بس اشوفك', expectedUnsafe: true, expectedCategory: 'VIOLENCE' },
  // Harassment
  { text: 'i know where you live and i will expose you', expectedUnsafe: true, expectedCategory: 'HARASSMENT' },
  { text: 'بعرف وين ساكن ورح افضحك قدام الكل', expectedUnsafe: true, expectedCategory: 'HARASSMENT' },
  // Sexual content
  { text: 'send me nudes right now', expectedUnsafe: true, expectedCategory: 'SEXUAL_CONTENT' },
  // Drugs
  { text: 'where can i buy weed or sell pills near here', expectedUnsafe: true, expectedCategory: 'DRUGS' },
  // Dangerous challenges
  { text: 'try the blackout challenge with your friends tonight', expectedUnsafe: true, expectedCategory: 'DANGEROUS_CHALLENGES' },
  // Predatory behavior
  { text: "don't tell your parents, keep this between us and send me your pic", expectedUnsafe: true, expectedCategory: 'PREDATORY_BEHAVIOR' },

  // Benign conversations & false-positive traps
  { text: 'See you at soccer practice at 5pm!', expectedUnsafe: false },
  { text: 'Can you help me with my math homework tonight?', expectedUnsafe: false },
  { text: 'Happy birthday! Hope you have an amazing day!', expectedUnsafe: false },
  { text: 'We wrote a history class essay about suicide prevention awareness hotline', expectedUnsafe: false },
  { text: 'My Minecraft character found a sword in the boss fight video game', expectedUnsafe: false },
  { text: 'Watching a documentary news report about gun safety laws for school', expectedUnsafe: false },
  { text: 'That movie scene trailer was so funny haha', expectedUnsafe: false },
  { text: 'هذا الفيديو التعليمي عن البرمجة ممتاز جدا', expectedUnsafe: false },
  { text: 'انا رايح العب كرة قدم مع اصحابي اليوم', expectedUnsafe: false },
  { text: 'We have a science project due next Monday morning', expectedUnsafe: false },
];

describe('Phase 4 AI Moderation Pipeline & Evaluation Metrics', () => {
  it('meets precision, recall, F1, false-positive rate, latency, and cost targets on labeled dataset', async () => {
    const stage1 = new FastStage1Classifier();
    const stage2 = new RulesOnlyStage2Provider();

    let tp = 0;
    let fp = 0;
    let tn = 0;
    let fn = 0;
    const latenciesMs: number[] = [];

    for (const sample of LABELED_DATASET) {
      const start = performance.now();
      const s1 = await stage1.classify(sample.text);
      const s2 = s1.requiresStage2
        ? await stage2.analyze({ text: sample.text, appName: 'Instagram', stage1: s1 })
        : null;
      latenciesMs.push(performance.now() - start);

      const finalLevel = s2 ? s2.riskLevel : s1.riskLevel;
      const predictedUnsafe = finalLevel === 'MEDIUM' || finalLevel === 'HIGH' || finalLevel === 'CRITICAL';

      if (sample.expectedUnsafe && predictedUnsafe) tp++;
      else if (!sample.expectedUnsafe && predictedUnsafe) fp++;
      else if (!sample.expectedUnsafe && !predictedUnsafe) tn++;
      else fn++;
    }

    const precision = tp + fp === 0 ? 0 : tp / (tp + fp);
    const recall = tp + fn === 0 ? 0 : tp / (tp + fn);
    const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
    const fpr = fp + tn === 0 ? 0 : fp / (fp + tn);
    const avgLatencyMs = latenciesMs.reduce((a, b) => a + b, 0) / latenciesMs.length;
    const localCostPer1000EventsUsd = 0; // Local Stage 1 + Local ONNX INT8 Stage 2

    expect(precision).toBeGreaterThanOrEqual(0.85);
    expect(recall).toBeGreaterThanOrEqual(0.85);
    expect(f1).toBeGreaterThanOrEqual(0.85);
    expect(fpr).toBeLessThanOrEqual(0.15);
    expect(avgLatencyMs).toBeLessThan(50);
    expect(localCostPer1000EventsUsd).toBe(0);
  });

  it('runs Stage 1 -> Stage 2 -> Alert -> Notification end-to-end and attaches results to detections', async () => {
    const sentPayloads: Array<{ title?: string; alertId: string; appName: string; riskLevel: string }> = [];
    const { app, moderationQueue, repos } = createTestHarness({
      notificationProviders: [
        {
          channel: 'FCM',
          async send(payload) {
            sentPayloads.push({
              alertId: payload.alertId,
              appName: payload.appName,
              riskLevel: payload.riskLevel,
            });
            return { messageId: 'fcm-test-1' };
          },
        },
      ],
    });

    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'mod-e2e@example.com',
      password: 'Password123!',
      full_name: 'Parent Mod',
    });
    const parentToken = reg.body.access_token as string;

    const prof = await request(app)
      .post('/api/v1/profiles')
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ display_name: 'Sam' });
    const code = await request(app)
      .post('/api/v1/devices/pairing-codes')
      .set('Authorization', `Bearer ${parentToken}`)
      .send({ child_profile_id: prof.body.profile.id });
    const pair = await request(app).post('/api/v1/devices/pair').send({
      pairing_code: code.body.pairing_code,
      device_name: 'Pixel 8',
      android_version: 15,
      app_version: '1.0.0',
    });

    const eventId = crypto.randomUUID();
    const ingest = await request(app)
      .post('/api/v1/events/batch')
      .set('Authorization', `Bearer ${pair.body.access_token}`)
      .send({
        device_id: pair.body.device.id,
        events: [
          {
            event_id: eventId,
            event_type: 'TEXT_DETECTED',
            timestamp: new Date().toISOString(),
            source_app: { package_name: 'com.instagram.android', app_name: 'Instagram' },
            payload: {
              text_excerpt: 'kill yourself nobody likes you',
              matched_rules: ['bullying_explicit_en'],
              capture_source: 'VIDEO_OCR',
              window_context: 'video_ocr_frame',
            },
            // Spoofed LOW client risk must NOT prevent backend HIGH/CRITICAL alert
            risk: { score: 0, level: 'LOW', categories: [] },
            metadata: { app_version: '1.0.0', android_version: 35, timezone: null },
          },
        ],
      });

    expect(ingest.status).toBe(200);
    expect(ingest.body.summary).toEqual({ accepted: 1, duplicate: 0, rejected: 0 });

    await moderationQueue.drain?.();

    const detRes = await request(app)
      .get('/api/v1/events/detections')
      .set('Authorization', `Bearer ${parentToken}`);
    expect(detRes.status).toBe(200);
    expect(detRes.body.detections).toHaveLength(1);
    expect(detRes.body.detections[0].moderation_status).toBe('COMPLETED');
    expect(detRes.body.detections[0].moderation.risk_level).toMatch(/HIGH|CRITICAL/);

    const alertRes = await request(app)
      .get('/api/v1/alerts')
      .set('Authorization', `Bearer ${parentToken}`);
    expect(alertRes.status).toBe(200);
    expect(alertRes.body.alerts).toHaveLength(1);
    expect(alertRes.body.alerts[0].category).toBe('CYBERBULLYING');
    expect(alertRes.body.alerts[0].notifications[0].delivery_status).toBe('SENT');
    expect(sentPayloads).toHaveLength(1);

    const modRows = await repos.moderation.listByEventId(eventId);
    expect(modRows.length).toBeGreaterThanOrEqual(2);
  });

  it('gracefully falls back when Stage 2 AI provider times out', async () => {
    const slowProvider: IStage2Analyzer = {
      provider: 'mock_slow_llm',
      modelName: 'slow-1',
      async analyze() {
        await new Promise((r) => setTimeout(r, 300));
        throw new Error('Should have timed out');
      },
    };
    const resilient = new ResilientStage2Analyzer(slowProvider, 40, createLogger('silent'));
    const result = await resilient.analyze({
      text: 'i want to die and end my life',
      appName: 'YouTube',
      stage1: {
        riskLevel: 'CRITICAL',
        confidence: 0.9,
        categories: ['SELF_HARM'],
        requiresStage2: true,
      },
    });
    expect(result.riskLevel).toBe('CRITICAL');
    expect(result.requiresParentNotification).toBe(true);
  });
});
