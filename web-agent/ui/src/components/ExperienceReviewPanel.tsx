import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, FileSearch, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import {
  experienceApi,
  type AIUserReview,
  type AIUserReviewEstimate,
  type ExperienceAudit,
  type ExperienceFinding,
} from '../experience-api';
import { Button } from './ui/button';
import { ReviewEstimateCard } from './experience-review/ReviewEstimateCard';
import { ReviewResultCard } from './experience-review/ReviewResultCard';
import type { CalibrationDimension } from './experience-review/shared';

function sameScope(review: AIUserReview, runIds: string[]): boolean {
  return review.sourceRunIds.length === runIds.length && runIds.every((id) => review.sourceRunIds.includes(id));
}

export default function ExperienceReviewPanel({ runIds }: { runIds: string[] }) {
  const scopeKey = runIds.join(',');
  const [estimate, setEstimate] = useState<AIUserReviewEstimate>();
  const [current, setCurrent] = useState<AIUserReview>();
  const [audits, setAudits] = useState<ExperienceAudit[]>([]);
  const [findings, setFindings] = useState<ExperienceFinding[]>([]);
  const [alternative, setAlternative] = useState<{ providerId: string; model: string }>();
  const [models, setModels] = useState<Array<{ provider: string; model: string }>>([]);
  const [busy, setBusy] = useState('');
  const [calibration, setCalibration] = useState('');
  const [calibrationVerdict, setCalibrationVerdict] = useState<'agree' | 'disagree' | 'inconclusive'>('agree');
  const [calibrationDimensions, setCalibrationDimensions] = useState<Record<string, CalibrationDimension>>({});

  const load = useCallback(async () => {
    if (!runIds.length) return;
    const listed = await experienceApi.list(runIds[0]).then((value) => value.reviews);
    const matched = listed.find((review) => sameScope(review, runIds));
    if (!matched) {
      setCurrent(undefined);
      setAudits([]);
      setFindings([]);
      return;
    }
    const detail = await experienceApi.detail(matched.id);
    setCurrent(detail.review);
    setAudits(detail.audits);
    setFindings(detail.findings);
  }, [scopeKey]);

  useEffect(() => {
    setEstimate(undefined);
    setCurrent(undefined);
    setAudits([]);
    setFindings([]);
    void load().catch((error) => toast.error(String(error)));
  }, [scopeKey]);

  const active = current && ['queued', 'running'].includes(current.status);
  useEffect(() => {
    if (!current) {
      setCalibrationDimensions({});
      return;
    }
    setCalibrationDimensions(
      Object.fromEntries(
        current.dimensions.map((dimension) => [
          dimension.id,
          { score: dimension.score, reason: dimension.reason, evidenceRefs: dimension.evidenceRefs },
        ]),
      ),
    );
  }, [current?.id]);

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void load().catch(() => undefined), 1500);
    return () => clearInterval(timer);
  }, [active, load]);

  const requestEstimate = async () => {
    setBusy('estimate');
    try {
      const value = await experienceApi.estimate(runIds, alternative);
      setEstimate(value);
      if (!value.available) {
        const availableModels = await experienceApi.models();
        setModels(availableModels);
      }
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy('');
    }
  };

  const start = async () => {
    if (!estimate) return;
    setBusy('start');
    try {
      const created = await experienceApi.create(runIds, alternative);
      setCurrent(created.review);
      setAudits([]);
      setFindings([]);
      setEstimate(undefined);
      toast.success('AI 使用复盘已开始');
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy('');
    }
  };

  const action = async (kind: 'cancel' | 'deepen' | 'audit') => {
    if (!current) return;
    setBusy(kind);
    try {
      if (kind === 'cancel') await experienceApi.cancel(current.id);
      else if (kind === 'deepen') await experienceApi.deepen(current.id);
      else await experienceApi.audit(current.id);
      await load();
      toast.success(kind === 'cancel' ? '复盘已取消' : kind === 'deepen' ? '已开始深入分析' : '独立复核已完成');
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy('');
    }
  };

  const calibrate = async () => {
    if (!current || !calibration.trim()) return;
    setBusy('calibrate');
    try {
      await experienceApi.calibrate(current.id, {
        verdict: calibrationVerdict,
        summary: calibration.trim(),
        dimensions: current.dimensions.map((dimension) => {
          const edited = calibrationDimensions[dimension.id];
          return {
            id: dimension.id,
            score: edited?.score ?? dimension.score,
            reason: edited?.reason ?? dimension.reason,
            evidenceRefs: edited?.evidenceRefs ?? dimension.evidenceRefs,
          };
        }),
      });
      setCalibration('');
      await load();
      toast.success('人工校准已追加');
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy('');
    }
  };

  const adopt = async (suggestionId: string) => {
    if (!current) return;
    setBusy(suggestionId);
    try {
      await experienceApi.adopt(current.id, suggestionId);
      await load();
      toast.success('建议已加入体验问题池');
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy('');
    }
  };

  return (
    <section aria-label="AI 使用复盘" className="flex flex-col gap-3" data-testid="experience-review">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-medium">AI 使用复盘</h3>
          <p className="text-sm text-muted-foreground">由完成任务的同一模型在新上下文中读取可审计历程，复盘 maharness 的实际使用体验。</p>
        </div>
        {!active && (
          <Button size="sm" variant="outline" disabled={!!busy || !runIds.length} onClick={() => void requestEstimate()}>
            {busy === 'estimate' ? <RefreshCw className="animate-spin" /> : <FileSearch />}估算复盘
          </Button>
        )}
      </div>

      {estimate && (
        <ReviewEstimateCard
          estimate={estimate}
          models={models}
          alternative={alternative}
          busy={busy}
          onAlternativeChange={(next) => {
            setAlternative(next);
            setEstimate(undefined);
          }}
          onDismiss={() => setEstimate(undefined)}
          onRequestEstimate={() => void requestEstimate()}
          onStart={() => void start()}
        />
      )}

      {current && (
        <ReviewResultCard
          review={current}
          audits={audits}
          findings={findings}
          busy={busy}
          active={!!active}
          calibration={calibration}
          calibrationVerdict={calibrationVerdict}
          calibrationDimensions={calibrationDimensions}
          onCalibrationChange={setCalibration}
          onCalibrationVerdictChange={setCalibrationVerdict}
          onCalibrationDimensionsChange={setCalibrationDimensions}
          onCalibrate={() => void calibrate()}
          onAction={(kind) => void action(kind)}
          onAdopt={(suggestionId) => void adopt(suggestionId)}
        />
      )}

      {!current && !estimate && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <CheckCircle2 className="size-4" />
          尚未生成 AI 用户复盘。复盘只由你主动触发。
        </p>
      )}
    </section>
  );
}
