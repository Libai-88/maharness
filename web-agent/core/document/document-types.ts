/**
 * core/document/document-types.ts —— 办公深度读取的可选扩展字段。
 *
 * 采用纯本地结构接口（不依赖内核模块路径、不改 kernel 源码行数），
 * 读取侧通过 `DocumentBlock & BlockExtrasFields` 交叉类型承载，序列化输出后字段保持向后兼容。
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

export interface BlockExtrasFields {
  headingLevel?: number;
  links?: DocumentLink[];
  notes?: DocumentNote[];
  comments?: DocumentComment[];
  /** true 表示该块来自 PPTX 演讲者备注（只读展示）。 */
  speakerNotes?: boolean;
}

export interface ContentExtrasFields {
  /** 未能映射到具体段落的批注（如整页批注），单独列出以免丢失。 */
  annotations?: DocumentComment[];
}
