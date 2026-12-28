import { overwriteGetLocale } from '#lib/paraglide/runtime.js';

// ブラウザ言語に依存せず、画面のテストは日本語の文言で検証する。
overwriteGetLocale(() => 'ja');
