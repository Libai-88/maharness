/**
 * RailBrand.tsx —— 目录脊的脊头
 *
 * 品牌笔画 + 手写 wordmark 保持原样，只把字号与字距收紧成「脊背」的比例，
 * 下方用一条发丝线收口，左端一枚苔绿短划是全栏的起点。
 */
import BrandStroke from '@/brand/BrandStroke';
import BrandWordmark from '@/brand/BrandWordmark';

export default function RailBrand() {
  return (
    <div className="ms-brand">
      <BrandStroke size={24} />
      <div className="ms-brand-copy">
        <BrandWordmark className="ms-brand-mark" />
        <span className="ms-brand-sub">Agent workspace</span>
      </div>
    </div>
  );
}
