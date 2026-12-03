import type { Locale } from '@shared/types';
import { zhCN, type TranslationDict } from './zh-CN';
import { enUS } from './en-US';

export function getDict(locale: Locale): TranslationDict {
  return locale === 'en-US' ? enUS : zhCN;
}
