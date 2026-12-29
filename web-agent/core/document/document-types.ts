/**
 * core/document/document-types.ts —— 办公深度读取的可选扩展字段。
 *
 * 通过 TypeScript 模块增强挂到既有 DocumentBlock / DocumentContent 上（全部是可选字段），
 * 不修改 kernel 源码行数，也不改变既有块 ID、修改定位与安全契约。
 */
export interface DocumentLink {
  text: string;
  href: string;
}

export interface DocumentNote {
  kind: 'footnote' | 'endnote';
  id: string;
  text: string;
}

export interface DocumentComment {
  id: string;
  author?: string;
  date?: string;
  text: string;
  /** 线程回复的父批注 ID（来自 OOXML commentsExtended 的 paraIdParent）。 */
  parentId?: string;
  /** 锚定到的正文块 ID（word/document.xml#序号）；未找到锚点的批注放 content.annotations。 */
  blockId?: string;
}

declare module '../../kernel/material' {
  interface DocumentBlock {
    headingLevel?: number;
    links?: DocumentLink[];
    notes?: DocumentNote[];
    comments?: DocumentComment[];
    /** true 表示该块来自 PPTX 演讲者备注（只读展示）。 */
    speakerNotes?: boolean;
  }
  interface DocumentContent {
    /** 未能映射到具体段落的批注（如整页批注），单独列出以免丢失。 */
    annotations?: DocumentComment[];
  }
}
