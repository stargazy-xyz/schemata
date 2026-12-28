<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { getContext } from 'svelte';
	import { Moon, Sun } from '@lucide/svelte';

	interface ThemeContext {
		readonly isDark: boolean;
		toggle: () => void;
	}

	let { class: className = '' }: { class?: string } = $props();

	const theme = getContext<ThemeContext>('darkMode');
	let label = $derived(theme.isDark ? m.common_theme_to_light() : m.common_theme_to_dark());
</script>

<button
	type="button"
	class="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none {className}"
	onclick={theme.toggle}
	aria-label={label}
	title={label}
>
	{#if theme.isDark}
		<Sun class="size-4" />
	{:else}
		<Moon class="size-4" />
	{/if}
</button>
