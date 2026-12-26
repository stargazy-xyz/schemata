import type { Locale } from '#lib/i18n.js';

const ja = {
	find: '検索する文字列',
	replaceWith: '置換後の文字列',
	prev: '前へ',
	next: '次へ',
	close: '閉じる',
	replace: '置換',
	replaceAll: 'すべて置換',
	selectAll: 'すべて選択',
	details: '詳細',
	caseSensitive: '大文字と小文字を区別',
	regexp: '正規表現',
	wholeWord: '単語単位',
	invalid: '正規表現を確認してください',
	line: (line: number, column: number) => `${line} 行目・${column} 列目`,
	missingBrace: '閉じ波括弧「}」が必要です'
};

export type EditorMessages = typeof ja;

export const editorMessages = {
	ja,
	en: {
		find: 'Find',
		replaceWith: 'Replace with',
		prev: 'Previous',
		next: 'Next',
		close: 'Close',
		replace: 'Replace',
		replaceAll: 'Replace all',
		selectAll: 'Select all',
		details: 'Options',
		caseSensitive: 'Match case',
		regexp: 'Regular expression',
		wholeWord: 'Whole words',
		invalid: 'Invalid regular expression',
		line: (line: number, column: number) => `Line ${line}, column ${column}`,
		missingBrace: "Expected a closing brace '}'"
	},
	es: {
		find: 'Buscar',
		replaceWith: 'Reemplazar por',
		prev: 'Anterior',
		next: 'Siguiente',
		close: 'Cerrar',
		replace: 'Reemplazar',
		replaceAll: 'Reemplazar todo',
		selectAll: 'Seleccionar todo',
		details: 'Opciones',
		caseSensitive: 'Distinguir mayúsculas',
		regexp: 'Expresión regular',
		wholeWord: 'Palabras completas',
		invalid: 'Expresión regular no válida',
		line: (line: number, column: number) => `Línea ${line}, columna ${column}`,
		missingBrace: "Se esperaba una llave de cierre '}'"
	}
} satisfies Record<Locale, typeof ja>;
