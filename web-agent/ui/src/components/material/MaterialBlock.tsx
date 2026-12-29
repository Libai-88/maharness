import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { blockKind, blockMark, type MaterialBlock as MaterialBlockData } from './material-utils';
import { BlockExtras } from './BlockExtras';

function BlockHead({ block }: { block: MaterialBlockData }) {
  return (
    <div className="mat-block-head flex flex-wrap gap-2">
      {block.anchor.page && <span>第 {block.anchor.page} 页</span>}
      {block.anchor.slide && <span>幻灯片 {block.anchor.slide}</span>}
      {block.anchor.sheet && (
        <span>
          {block.anchor.sheet} · {block.anchor.cell}
        </span>
      )}
      {block.type === 'listItem' && <span>列表项</span>}
      {!block.anchor.page && !block.anchor.slide && !block.anchor.sheet && block.type !== 'listItem' && (
        <span>{block.type === 'table' ? '表格' : '文档内容'}</span>
      )}
      <span className="mat-mark" aria-hidden="true">
        {blockMark(block)}
      </span>
    </div>
  );
}

/** 引文块：左缘类别墨条（CSS）+ 块头出处签 + 块符 + 正文 */
export function MaterialBlock({ block, continuation }: { block: MaterialBlockData; continuation: boolean }) {
  return (
    <section
      data-block={block.id}
      data-kind={blockKind(block)}
      data-cont={continuation ? '1' : undefined}
      className="mat-block flex flex-col gap-2"
    >
      <BlockHead block={block} />
      {block.type === 'heading' || block.headingLevel ? (
        (block.headingLevel ?? 2) <= 1 ? (
          <h2 className="mat-heading">{block.text}</h2>
        ) : (block.headingLevel ?? 2) >= 4 ? (
          <h4 className="mat-heading">{block.text}</h4>
        ) : (
          <h3 className="mat-heading">{block.text}</h3>
        )
      ) : (
        block.text && <p className="mat-text whitespace-pre-wrap break-words">{block.text}</p>
      )}
      <BlockExtras block={block} />
      {block.formula && <p className="mat-formula">公式：{block.formula} · 显示缓存值</p>}
      {block.rows && (
        <Table className="mat-table">
          <TableBody>
            {block.rows.map((row, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 表格行没有稳定主键，位置即身份
              <TableRow key={i} data-index={i}>
                {row.map((cell, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: 单元格同理，列位置即身份
                  <TableCell key={j}>{cell}</TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {block.image && (
        <div className="mat-figure">
          <img src={block.image} alt={`幻灯片 ${block.anchor.slide} 中的图片`} className="mat-image max-h-96 max-w-full" />
        </div>
      )}
    </section>
  );
}
