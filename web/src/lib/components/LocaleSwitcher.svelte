<script lang="ts">
	import { getLocale, locales, setLocale } from '#lib/paraglide/runtime.js';
	import { m } from '#lib/paraglide/messages.js';

	const LOCALE_NAMES: Record<string, string> = {
		ja: '日本語',
		en: 'English',
		es: 'Español'
	};

	function changeLocale(event: Event & { currentTarget: HTMLSelectElement }) {
		const selected = locales.find((locale) => locale === event.currentTarget.value);
		if (selected) void setLocale(selected);
	}
</script>

<select
	class="h-8 rounded-md border border-transparent bg-transparent px-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
	aria-label={m.common_language()}
	value={getLocale()}
	onchange={changeLocale}
>
	{#each locales as locale (locale)}
		<option value={locale}>{LOCALE_NAMES[locale] ?? locale}</option>
	{/each}
</select>
