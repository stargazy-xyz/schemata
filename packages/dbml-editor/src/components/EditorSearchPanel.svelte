<script lang="ts">
	import type { EditorView } from '@codemirror/view';
	import {
		closeSearchPanel,
		findNext,
		findPrevious,
		replaceAll,
		replaceNext,
		SearchQuery,
		selectMatches,
		setSearchQuery
	} from '@codemirror/search';
	import { ArrowDown, ArrowUp, ChevronDown, X } from '@lucide/svelte';
	import type { EditorMessages } from './editor-messages';

	let { editor, query, text }: { editor: EditorView; query: SearchQuery; text: EditorMessages } =
		$props();

	let expanded = $state(false);
	const options = ['caseSensitive', 'regexp', 'wholeWord'] as const;
	let active = $derived(options.filter((key) => query[key]).map((key) => text[key]));
	let invalid = $derived(Boolean(query.search) && !query.valid);

	function update(
		change: Partial<Pick<SearchQuery, 'search' | 'replace' | (typeof options)[number]>>
	) {
		const next = new SearchQuery({ ...query, ...change });
		editor.dispatch({ effects: setSearchQuery.of(next) });
	}

	function enter(event: KeyboardEvent, replace: boolean) {
		if (event.isComposing || event.key !== 'Enter') return;
		event.preventDefault();
		if (!query.valid) return;
		if (replace) replaceNext(editor);
		else if (event.shiftKey) findPrevious(editor);
		else findNext(editor);
	}
</script>

<div class="search-panel">
	<div class="actions">
		<input
			{...{ 'main-field': 'true' }}
			aria-label={text.find}
			aria-invalid={invalid}
			placeholder={text.find}
			value={query.search}
			oninput={(event) => update({ search: event.currentTarget.value })}
			onkeydown={(event) => enter(event, false)}
		/>
		<button
			type="button"
			aria-label={text.prev}
			title={text.prev}
			disabled={!query.valid}
			onclick={() => findPrevious(editor)}
		>
			<ArrowUp size={16} /><span>{text.prev}</span>
		</button>
		<button
			type="button"
			aria-label={text.next}
			title={text.next}
			disabled={!query.valid}
			onclick={() => findNext(editor)}
		>
			<ArrowDown size={16} /><span>{text.next}</span>
		</button>
		<button
			type="button"
			aria-label={text.close}
			title={text.close}
			onclick={() => closeSearchPanel(editor)}
		>
			<X size={16} />
		</button>
		<input
			aria-label={text.replaceWith}
			placeholder={text.replaceWith}
			value={query.replace}
			oninput={(event) => update({ replace: event.currentTarget.value })}
			onkeydown={(event) => enter(event, true)}
		/>
		<button type="button" disabled={!query.valid} onclick={() => replaceNext(editor)}>
			{text.replace}
		</button>
		<button type="button" disabled={!query.valid} onclick={() => replaceAll(editor)}>
			{text.replaceAll}
		</button>
		<button
			type="button"
			aria-label={text.details}
			title={text.details}
			aria-expanded={expanded}
			onclick={() => (expanded = !expanded)}
		>
			<span>{text.details}</span><ChevronDown size={16} />
		</button>
	</div>
	{#if invalid}
		<p role="alert" class="text-destructive">{text.invalid}</p>
	{/if}
	{#if expanded}
		<div class="options">
			{#each options as key (key)}
				<label>
					<input
						type="checkbox"
						checked={query[key]}
						onchange={(event) => update({ [key]: event.currentTarget.checked })}
					/>{text[key]}
				</label>
			{/each}
			<button type="button" disabled={!query.valid} onclick={() => selectMatches(editor)}>
				{text.selectAll}
			</button>
		</div>
	{:else if active.length}
		<p class="text-primary">{active.join(' · ')}</p>
	{/if}
</div>

<style>
	.search-panel {
		container-type: inline-size;
		padding: 8px;
		max-height: 45dvh;
		overflow: auto;
	}
	.actions {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto auto auto;
		gap: 6px;
	}
	.actions input,
	button {
		min-width: 0;
		min-height: 34px;
		padding: 4px 8px;
		color: var(--color-foreground);
		border: 1px solid var(--color-border);
		border-radius: 6px;
		background: var(--color-card);
	}
	button,
	label,
	.options {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	button {
		justify-content: center;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.55;
		cursor: default;
	}
	button:enabled:hover,
	button[aria-expanded='true'] {
		background: var(--color-accent);
	}
	button:focus-visible,
	input:focus-visible {
		outline: 2px solid var(--color-ring);
	}
	.options {
		flex-wrap: wrap;
		gap: 6px 12px;
	}
	.options,
	p {
		margin-top: 6px;
	}
	@container (max-width: 465px) {
		button span {
			display: none;
		}
	}
	@container (max-width: 365px) {
		.actions {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
		.actions input {
			grid-column: 1 / -1;
		}
		button {
			overflow-wrap: anywhere;
		}
	}
	@media (pointer: coarse) {
		.actions input,
		button,
		label {
			min-height: 44px;
		}
		button {
			min-width: 44px;
		}
		.actions input {
			font-size: 16px;
		}
	}
</style>
