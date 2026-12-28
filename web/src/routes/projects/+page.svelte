<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import ProjectDeleteDialog from '#lib/components/ProjectDeleteDialog.svelte';
	import { requestProjectDelete } from '#lib/project-delete.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		Card,
		CardContent,
		CardDescription,
		CardHeader,
		CardTitle
	} from '#lib/components/ui/card/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import { FileCode2, FolderOpen, Plus, Trash2 } from '@lucide/svelte';

	let { data, form } = $props();

	let showForm = $state(false);
	let projectName = $state('');
	let hasProjects = $derived(data.projects.length > 0);

	let deleteTarget = $state<{ id: number; name: string } | null>(null);
	let deleteError = $state('');

	async function deleteProject(target: { id: number }) {
		deleteError = '';
		const outcome = await requestProjectDelete(target.id);
		if (outcome.deleted || outcome.notFound) await invalidateAll();
		if (!outcome.deleted && outcome.notFound) deleteError = outcome.message;
		return outcome;
	}

	async function toggleCreation(open: boolean) {
		showForm = open;
		await tick();
		document.getElementById(open ? 'project-name' : 'create-project')?.focus();
	}
</script>

<main class="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
	{#snippet createAction()}
		<Button id="create-project" class="max-md:min-h-11" onclick={() => toggleCreation(true)}>
			<Plus aria-hidden="true" />{m.projects_new()}
		</Button>
	{/snippet}
	<PageHeader
		title={m.projects_title()}
		description={m.projects_description({ name: data.user.name })}
		actions={hasProjects && !showForm ? createAction : undefined}
	/>

	<div class="mt-8 space-y-6">
		{#if deleteError}
			<Alert variant="destructive">
				<AlertDescription>{deleteError}</AlertDescription>
			</Alert>
		{/if}
		{#if showForm}
			<Card>
				<CardHeader class="pb-4">
					<CardTitle class="text-base">{m.projects_new()}</CardTitle>
					<CardDescription>{m.projects_create_hint()}</CardDescription>
				</CardHeader>
				<CardContent class="pt-0">
					{#if form?.error}
						<Alert variant="destructive" class="mb-4">
							<AlertDescription>{form.error}</AlertDescription>
						</Alert>
					{/if}
					<form
						method="POST"
						action="?/create"
						{@attach enhance()}
						class="flex flex-col gap-3 sm:flex-row sm:items-end"
					>
						<div class="flex-1 space-y-1.5">
							<Label for="project-name">{m.projects_name_label()}</Label>
							<Input
								id="project-name"
								class="max-md:min-h-11 max-md:text-base"
								name="name"
								type="text"
								value={projectName}
								oninput={(e) => (projectName = (e.target as HTMLInputElement).value)}
								required
								placeholder={m.projects_name_placeholder()}
							/>
						</div>
						<div class="flex gap-2">
							<Button type="submit" class="max-md:min-h-11">{m.projects_create()}</Button>
							<Button
								type="button"
								variant="outline"
								class="max-md:min-h-11"
								onclick={() => toggleCreation(false)}
							>
								{m.common_cancel()}
							</Button>
						</div>
					</form>
				</CardContent>
			</Card>
		{/if}

		{#if !hasProjects && !showForm}
			<div
				class="flex flex-col items-center justify-center rounded-xl border border-dashed border-border px-6 py-16 text-center"
			>
				<span
					class="inline-flex size-9 items-center justify-center rounded-lg bg-accent text-accent-foreground"
				>
					<FolderOpen class="size-5" aria-hidden="true" />
				</span>
				<h2 class="mt-4 text-sm font-semibold">{m.projects_empty_title()}</h2>
				<p class="mt-1 text-sm text-muted-foreground">
					{m.projects_empty_description()}
				</p>
				<Button
					id="create-project"
					class="mt-5 max-md:min-h-11"
					onclick={() => toggleCreation(true)}
				>
					<Plus aria-hidden="true" />{m.projects_create_first()}
				</Button>
			</div>
		{:else if hasProjects}
			<ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
				{#each data.projects as proj (proj.id)}
					<li class="relative">
						<a
							href="/projects/{proj.id}"
							class="flex h-full items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-xs transition hover:border-primary/40 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
						>
							<span
								class="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground"
							>
								<FileCode2 class="size-4" aria-hidden="true" />
							</span>
							<span class="min-w-0 flex-1 pr-8">
								<span class="block truncate font-medium">{proj.name}</span>
								<span class="mt-1 block text-xs text-muted-foreground">
									{m.projects_created_on({
										date: new Date(proj.createdAt).toLocaleDateString(getLocale())
									})}
								</span>
							</span>
						</a>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							class="absolute top-2 right-2 text-muted-foreground hover:text-destructive max-md:size-11"
							aria-label={m.projects_delete_label({ name: proj.name })}
							onclick={() => ((deleteError = ''), (deleteTarget = proj))}
						>
							<Trash2 aria-hidden="true" />
						</Button>
					</li>
				{/each}
			</ul>
		{/if}

		{#if data.sharedProjects.length > 0}
			<section aria-labelledby="shared-projects-title" class="space-y-3">
				<h2 id="shared-projects-title" class="text-sm font-semibold">
					{m.projects_shared_title()}
				</h2>
				<ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
					{#each data.sharedProjects as shared (shared.id)}
						<li>
							<a
								href="/projects/{shared.id}"
								class="flex h-full items-start gap-3 rounded-xl border border-border bg-card p-4 shadow-xs transition hover:border-primary/40 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
							>
								<span
									class="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-foreground"
								>
									<FileCode2 class="size-4" aria-hidden="true" />
								</span>
								<span class="min-w-0 flex-1">
									<span class="block truncate font-medium">{shared.name}</span>
									<span class="mt-1 block text-xs text-muted-foreground">
										{shared.permission === 'edit'
											? m.projects_shared_by_edit({ owner: shared.ownerName })
											: m.projects_shared_by_view({ owner: shared.ownerName })}
									</span>
								</span>
							</a>
						</li>
					{/each}
				</ul>
			</section>
		{/if}
	</div>
</main>

<ProjectDeleteDialog bind:target={deleteTarget} onconfirm={deleteProject} />
