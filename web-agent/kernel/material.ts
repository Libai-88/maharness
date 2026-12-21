/**
 * kernel/material.ts —— 版本化文件引用与文档块契约。
 *
 * ADR 0006 归属：第 1 类「契约」。run、automations、materials 路由、todo 与
 * document 插件都通过这些类型交换数据；它们是跨插件/宿主共享的数据形状，
 * 不包含读取文件、注册材料或渲染文档的业务实现，因此保留在内核。
 */

/** Generic versioned file references shared by runs and capability providers. */
export interface MaterialRef {
  id: string;
  version: string;
}
export interface Material extends MaterialRef {
  tenantId: string;
  workspace: string;
  path: string;
  name: string;
  format: string;
  size: number;
  createdAt: number;
}
export interface SourceAnchor {
  version: string;
  blockId: string;
  page?: number;
  sheet?: string;
  cell?: string;
  slide?: number;
}
export interface DocumentBlock {
  id: string;
  type: 'paragraph' | 'heading' | 'listItem' | 'table' | 'cell' | 'image' | 'page';
  text: string;
  anchor: SourceAnchor;
  rows?: string[][];
  image?: string;
  formula?: string;
  editBlockReason?: string;
}
export interface DocumentContent {
  format: string;
  version: string;
  blocks: DocumentBlock[];
  total: number;
  nextOffset?: number;
  warnings: string[];
  editable: boolean;
}
