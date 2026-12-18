import { useEffect, useRef, useState } from 'react';
import { skillsApi } from '../../api';
import type { SkillInfo } from '../../types';

export function useSkillGuide(workspaceId: string | undefined) {
  const [selected, setSelected] = useState<SkillInfo | null>(null);
  const [guide, setGuide] = useState<string | null>(null);
  const [guideError, setGuideError] = useState<string | null>(null);
  const request = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换工作区时关闭技能抽屉并作废旧指南请求
  useEffect(() => {
    setSelected(null);
    setGuide(null);
    setGuideError(null);
    request.current += 1;
  }, [workspaceId]);

  const dismissGuide = () => {
    request.current += 1;
    setSelected(null);
    setGuide(null);
  };

  const closeGuide = (open: boolean) => {
    if (!open) dismissGuide();
  };

  const dismissUninstalled = (name: string) => {
    if (selected?.name === name) dismissGuide();
  };

  const readGuide = async (skill: SkillInfo) => {
    const requestId = ++request.current;
    setSelected(skill);
    setGuide(null);
    setGuideError(null);
    try {
      const result = await skillsApi.read(skill.name, skill.source, workspaceId);
      if (requestId === request.current) setGuide(result.content);
    } catch (err) {
      if (requestId === request.current) setGuideError(err instanceof Error ? err.message : String(err));
    }
  };

  const reloadGuide = () => {
    if (selected) void readGuide(selected);
  };

  return { selected, guide, guideError, readGuide, reloadGuide, closeGuide, dismissUninstalled };
}
