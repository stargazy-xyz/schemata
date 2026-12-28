<script lang="ts">
	import type { Snippet } from 'svelte';
	import { page } from '$app/state';
	import AppLogo from '#lib/components/AppLogo.svelte';
	import ThemeToggle from '#lib/components/ThemeToggle.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { ChevronDown } from '@lucide/svelte';
	import { DOC_PAGES, findDocPage } from '#lib/doc-navigation.js';

	let { children, data }: { children: Snippet; data: { session?: { uid?: string } | null } } =
		$props();

	let isSignedIn = $derived(Boolean(data.session?.uid));
	let current = $derived(findDocPage(page.url.pathname));
	let expanded = $state(false);
</script>

<div lang="ja" class="min-h-screen bg-background text-foreground">
	<header class="sticky top-0 z-40 border-b border-border bg-background/95 backdrop-blur">
		<div class="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
			<a
				href="/"
				class="flex items-center gap-2 rounded-md text-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
			>
				<AppLogo />
				DBML Editor
			</a>
			<div class="flex items-center gap-2">
				<ThemeToggle class="max-md:size-11" />
				{#if isSignedIn}
					<Button href="/projects" size="sm" class="max-md:min-h-11">プロジェクトへ</Button>
				{:else}
					<Button href="/login" size="sm" class="max-md:min-h-11">ログイン</Button>
				{/if}
			</div>
		</div>
	</header>

	<div
		class="mx-auto max-w-6xl gap-10 px-4 py-4 sm:px-6 md:grid md:grid-cols-[13rem_minmax(0,1fr)] md:py-8"
	>
		<nav
			class="mb-5 max-md:rounded-lg max-md:border max-md:border-border max-md:bg-card md:sticky md:top-20 md:mb-0 md:self-start"
			aria-label="ドキュメントの目次"
		>
			<button
				type="button"
				class="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:hidden [@media(scripting:none)]:hidden"
				aria-expanded={expanded}
				aria-controls="doc-chapters"
				onclick={() => (expanded = !expanded)}
			>
				目次 <span aria-hidden="true">/</span>
				{current?.href === '/doc' ? '概要' : current?.title}
				<ChevronDown
					class="ml-auto size-4 shrink-0 {expanded ? 'rotate-180' : ''}"
					aria-hidden="true"
				/>
			</button>
			<ul
				id="doc-chapters"
				class="flex-col gap-1 p-1 md:-mx-1 md:flex md:py-0 [@media(scripting:none)]:flex {expanded
					? 'flex'
					: 'hidden'}"
			>
				{#each DOC_PAGES as doc (doc.href)}
					<li>
						<a
							href={doc.href}
							aria-current={current === doc ? 'page' : undefined}
							onclick={() => (expanded = false)}
							class="flex items-center rounded-md px-3 py-2 text-sm leading-6 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-[current=page]:bg-accent aria-[current=page]:font-medium aria-[current=page]:text-accent-foreground max-md:min-h-11"
						>
							{doc.href === '/doc' ? '概要' : doc.title}
						</a>
					</li>
				{/each}
			</ul>
		</nav>
		<main>{@render children()}</main>
	</div>
</div>
