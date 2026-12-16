import { FileArchive, FileCode, FileIcon, FileImage, FileSpreadsheet, FileText } from 'lucide-react';
import { cn } from 'cn';
import { fileKind } from '../../files-view';

export default function FileGlyph({ path, className }: { path: string; className?: string }) {
  const classes = cn('size-3.5 shrink-0 text-muted-foreground', className);
  switch (fileKind(path)) {
    case 'code':
      return <FileCode className={classes} aria-hidden="true" />;
    case 'data':
      return <FileSpreadsheet className={classes} aria-hidden="true" />;
    case 'image':
      return <FileImage className={classes} aria-hidden="true" />;
    case 'archive':
      return <FileArchive className={classes} aria-hidden="true" />;
    case 'markdown':
    case 'text':
    case 'document':
      return <FileText className={classes} aria-hidden="true" />;
    default:
      return <FileIcon className={classes} aria-hidden="true" />;
  }
}
