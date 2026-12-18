/**
 * ui/src/components/SkillImportButton.tsx —— 技能文件夹导入入口
 *
 * 从 SkillsView 拆出：按钮 + FolderPicker 的开关状态独立，避免 SkillsView 主函数
 * 因为多一个条件分支而超出复杂度预算。
 */
import { useState } from 'react';
import { Button } from './ui/button';
import FolderPicker from './FolderPicker';

export default function SkillImportButton({
  disabled,
  onImport,
  className,
}: {
  disabled: boolean;
  onImport: (path: string) => void;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" className={className} disabled={disabled} onClick={() => setOpen(true)}>
        导入技能文件夹
      </Button>
      {open && (
        <FolderPicker
          allowAnyFolder
          showHidden
          onClose={() => setOpen(false)}
          onSelect={(path) => {
            setOpen(false);
            onImport(path);
          }}
        />
      )}
    </>
  );
}
