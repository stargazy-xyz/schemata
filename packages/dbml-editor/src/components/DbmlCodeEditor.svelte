<script lang="ts">
	import { mount, onMount, unmount } from 'svelte';
	import type { ValidationResult } from '../dbml-validator';
	import { editorMessages, type EditorLocale } from './editor-messages';
	import EditorSearchPanel from './EditorSearchPanel.svelte';
	import {
		Decoration,
		runScopeHandlers,
		type Panel,
		EditorView,
		keymap,
		lineNumbers,
		highlightActiveLineGutter,
		highlightActiveLine,
		drawSelection,
		rectangularSelection
	} from '@codemirror/view';
	import { Compartment, EditorState } from '@codemirror/state';
	import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
	import { sql } from '@codemirror/lang-sql';
	import {
		bracketMatching,
		foldGutter,
		indentOnInput,
		syntaxHighlighting,
		defaultHighlightStyle
	} from '@codemirror/language';
	import {
		getSearchQuery,
		search,
		searchKeymap,
		highlightSelectionMatches
	} from '@codemirror/search';
	import { autocompletion, completionKeymap } from '@codemirror/autocomplete';
	import { codeEditorTheme } from './code-editor-theme';

	interface Props {
		value: string;
		onchange?: (value: string) => void;
		label?: string;
		validation?: ValidationResult;
		locale?: EditorLocale;
		readOnly?: boolean;
	}

	let {
		value,
		onchange,
		label = 'DBML',
		validation,
		locale = 'ja',
		readOnly = false
	}: Props = $props();
	let text = $derived(editorMessages[locale]);
	const errorHighlight = new Compartment();
	const readOnlyMode = new Compartment();
	// Completion applies its own edits, so it is left out entirely while the editor is read-only.
	const readOnlyExtensions = (readOnly: boolean) =>
		readOnly ? [EditorState.readOnly.of(true)] : [EditorState.readOnly.of(false), autocompletion()];
	let position = $derived(validation?.position);
	let errorMessage = $derived(
		validation?.error === "Expect a closing brace '}'" ? text.missingBrace : validation?.error
	);

	function createPanel(editor: EditorView): Panel {
		const dom = document.createElement('div');
		dom.className = 'cm-search';
		let query = $state.raw(getSearchQuery(editor.state));
		dom.onkeydown = (event) => {
			if (!event.isComposing && runScopeHandlers(editor, event, 'search-panel'))
				event.preventDefault();
		};
		const panel = mount(EditorSearchPanel, {
			target: dom,
			props: {
				editor,
				get query() {
					return query;
				},
				get text() {
					return text;
				}
			}
		});
		return {
			dom,
			mount() {
				dom.querySelector<HTMLInputElement>('[main-field]')?.select();
			},
			update(update) {
				query = getSearchQuery(update.state);
			},
			destroy() {
				void unmount(panel);
			}
		};
	}

	let editorContainer: HTMLDivElement | undefined = $state();
	let view: EditorView | undefined = $state();
	let isInternalUpdate = false;

	onMount(() => {
		if (!editorContainer) return;

		const updateListener = EditorView.updateListener.of((update) => {
			if (update.docChanged) {
				isInternalUpdate = true;
				const newValue = update.state.doc.toString();
				onchange?.(newValue);
				isInternalUpdate = false;
			}
		});

		const state = EditorState.create({
			doc: value,
			extensions: [
				lineNumbers(),
				highlightActiveLineGutter(),
				highlightActiveLine(),
				drawSelection(),
				rectangularSelection(),
				indentOnInput(),
				bracketMatching(),
				foldGutter(),
				history(),
				errorHighlight.of([]),
				readOnlyMode.of(readOnlyExtensions(readOnly)),
				search({ createPanel }),
				highlightSelectionMatches(),
				sql(),
				codeEditorTheme,
				syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
				keymap.of([
					...defaultKeymap,
					...historyKeymap,
					...searchKeymap,
					...completionKeymap,
					indentWithTab
				]),
				updateListener,
				EditorView.contentAttributes.of({ 'aria-label': label })
			]
		});

		view = new EditorView({
			state,
			parent: editorContainer
		});

		return () => {
			view?.destroy();
		};
	});

	$effect(() => {
		if (view && !isInternalUpdate) {
			const currentContent = view.state.doc.toString();
			if (value !== currentContent) {
				view.dispatch({
					changes: {
						from: 0,
						to: currentContent.length,
						insert: value
					}
				});
			}
		}
	});
	$effect(() => {
		view?.dispatch({ effects: readOnlyMode.reconfigure(readOnlyExtensions(readOnly)) });
	});
	$effect(() => {
		if (!view) return;
		const doc = view.state.doc;
		const decorations =
			position && position.line <= doc.lines
				? Decoration.set([
						Decoration.line({ class: 'cm-dbml-error' }).range(doc.line(position.line).from)
					])
				: Decoration.none;
		view.dispatch({ effects: errorHighlight.reconfigure(EditorView.decorations.of(decorations)) });
	});

	function jumpToError() {
		if (!view || !position || position.line > view.state.doc.lines) return;
		const line = view.state.doc.line(position.line);
		const anchor = Math.min(line.to, line.from + position.column - 1);
		view.dispatch({ selection: { anchor }, scrollIntoView: true });
		view.focus();
	}
</script>

<div class="flex h-full w-full flex-col overflow-hidden">
	{#if errorMessage}
		<div
			aria-live="polite"
			class="max-h-[25%] shrink-0 overflow-auto border-b border-destructive/30 bg-destructive/10 text-sm wrap-anywhere text-destructive"
		>
			{#if position}
				<button
					type="button"
					class="min-h-11 w-full px-4 py-2 text-left focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
					onclick={jumpToError}
				>
					<strong class="underline">
						{text.line(position.line, position.column)}
					</strong>　{errorMessage}
				</button>
			{:else}
				<p class="px-4 py-2">{errorMessage}</p>
			{/if}
		</div>
	{/if}
	<div bind:this={editorContainer} class="min-h-0 flex-1 overflow-hidden"></div>
</div>
