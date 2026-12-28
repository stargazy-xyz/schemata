export { default as DbmlCodeEditor } from './components/DbmlCodeEditor.svelte';
export { default as DbmlDiagram } from './components/DbmlDiagram.svelte';
export { default as EditorStatus } from './components/EditorStatus.svelte';
export { default as HelpTooltip } from './components/HelpTooltip.svelte';
export { default as SplitPane } from './components/SplitPane.svelte';
export {
	EDITOR_LOCALES,
	editorMessages,
	type EditorLocale,
	type EditorMessages
} from './components/editor-messages';
export { validateDbml, type ValidationResult } from './dbml-validator';
export {
	DEFAULT_SPLIT_RATIO,
	MAX_SPLIT_RATIO,
	MIN_SPLIT_RATIO,
	SPLIT_RATIO_KEYBOARD_STEP,
	SPLIT_RATIO_STORAGE_KEY,
	clampSplitRatio,
	isSaveShortcut,
	parseStoredSplitRatio,
	saveShortcutLabel,
	splitRatioFromPointer,
	stepSplitRatio
} from './editor-layout';
