import type * as React from 'react';
import { cn } from 'cn';

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'h-10 w-full min-w-0 rounded-xl border border-input bg-background/70 px-3.5 py-1.5 text-base shadow-2xs transition-[color,background-color,border-color,box-shadow] outline-none file:mr-3 file:inline-flex file:h-7 file:cursor-pointer file:rounded-lg file:border file:border-border file:bg-secondary file:px-2.5 file:text-xs file:font-medium file:text-secondary-foreground hover:file:bg-secondary/80 placeholder:text-muted-foreground focus-visible:border-ring focus-visible:bg-background focus-visible:ring-3 focus-visible:ring-ring/25 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40',
        className,
      )}
      {...props}
    />
  );
}

export { Input };
