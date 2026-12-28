<script lang="ts">
	import { CircleHelp } from '@lucide/svelte';
	import { editorMessages, type EditorLocale } from './editor-messages';

	let { locale = 'ja' }: { locale?: EditorLocale } = $props();
	let text = $derived(editorMessages[locale]);
	let isOpen = $state(false);
	let rootElement: HTMLDivElement | undefined = $state();
	let triggerElement: HTMLButtonElement | undefined = $state();
	let panelElement: HTMLDivElement | undefined = $state();
	const panelId = 'editor-help-panel';

	let shortcuts = $derived([
		{ label: text.saveShortcut, keys: text.saveShortcutDescription },
		{ label: text.moveTable, keys: text.moveTableDescription },
		{ label: text.connectColumns, keys: text.connectColumnsDescription },
		{ label: text.moveCanvas, keys: text.moveCanvasDescription },
		{ label: text.zoom, keys: text.zoomDescription }
	]);

	$effect(() => {
		const panel = panelElement;
		if (!panel) return;
		const updateTabIndex = () => {
			if (panel.scrollHeight > panel.clientHeight) panel.tabIndex = 0;
			else panel.removeAttribute('tabindex');
		};
		updateTabIndex();
		const resizeObserver = new ResizeObserver(updateTabIndex);
		resizeObserver.observe(panel);
		for (const child of panel.children) resizeObserver.observe(child);
		return () => resizeObserver.disconnect();
	});

	$effect(() => {
		if (!isOpen) return;
		const closeOnOutsidePointer = (event: PointerEvent) => {
			if (rootElement && !rootElement.contains(event.target as Node)) isOpen = false;
		};
		const closeOnEscape = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') return;
			isOpen = false;
			triggerElement?.focus();
		};
		window.addEventListener('pointerdown', closeOnOutsidePointer, true);
		window.addEventListener('keydown', closeOnEscape);
		return () => {
			window.removeEventListener('pointerdown', closeOnOutsidePointer, true);
			window.removeEventListener('keydown', closeOnEscape);
		};
	});
</script>

<div class="sm:relative" bind:this={rootElement}>
	<button
		bind:this={triggerElement}
		type="button"
		class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-expanded:bg-accent aria-expanded:text-accent-foreground"
		aria-label={text.help}
		title={text.help}
		aria-expanded={isOpen}
		aria-controls={isOpen ? panelId : undefined}
		onclick={() => (isOpen = !isOpen)}
	>
		<CircleHelp class="size-4" />
	</button>

	{#if isOpen}
		<div
			id={panelId}
			role="region"
			aria-label={text.helpTitle}
			bind:this={panelElement}
			class="absolute top-full right-0 z-50 mt-2 max-h-[calc(100dvh-6rem)] w-80 overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden max-sm:right-2 max-sm:mt-1 max-sm:max-w-[calc(100%-1rem)]"
		>
			<h3 class="px-3 pt-2.5 pb-2 text-xs font-medium text-muted-foreground">{text.helpTitle}</h3>
			<dl class="text-sm">
				{#each shortcuts as shortcut (shortcut.label)}
					<div class="flex items-baseline justify-between gap-4 rounded-md px-3 py-2">
						<dt class="shrink-0 font-medium">{shortcut.label}</dt>
						<dd class="text-right text-xs text-muted-foreground">{shortcut.keys}</dd>
					</div>
				{/each}
			</dl>
		</div>
	{/if}
</div>
