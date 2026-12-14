import { useEffect, useState } from 'react';
import { applyFavicon } from '../brand/favicon';
import { type Brand, type Theme, readBrand, readTheme } from '../app-shell';

/** 主题与品牌色板：写 dataset、localStorage，并同步浏览器 chrome 与 favicon。 */
export function useBrandTheme() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [brand, setBrand] = useState<Brand>(readBrand);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.setAttribute('data-sonner-theme', theme);
    // 浏览器窗口 chrome（标题栏/状态栏）跟随明暗主题
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#161411' : '#fff8ed');
    applyFavicon();
    try {
      localStorage.setItem('maharness-theme', theme);
    } catch {
      /* 忽略 */
    }
  }, [theme]);

  // 品牌色板预设（与明暗正交）：写 dataset + localStorage，并让 favicon 取新主色
  useEffect(() => {
    document.documentElement.dataset.brand = brand;
    try {
      localStorage.setItem('maharness-brand', brand);
    } catch {
      /* 忽略 */
    }
    applyFavicon();
  }, [brand, theme]);

  return { theme, setTheme, brand, setBrand };
}
