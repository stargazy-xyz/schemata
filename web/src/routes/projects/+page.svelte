<script lang="ts">
	import { tick } from 'svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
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
	let deleteDialog = $state<HTMLDialogElement>();
	let deleting = $state(false);
	let deleteError = $state('');

	function openDelete(proj: { id: number; name: string }) {
		if (deleting) return;
		deleteError = '';
		deleteTarget = proj;
		deleteDialog?.showModal();
	}

	function closeDelete() {
		if (deleting) return;
		deleteDialog?.close();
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
			<Plus aria-hidden="true" />新規プロジェクト
		</Button>
	{/snippet}
	<PageHeader
		title="プロジェクト一覧"
		description="{data.user.name}さんのプロジェクト"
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
					<CardTitle class="text-base">新規プロジェクト</CardTitle>
					<CardDescription>プロジェクト名を入力して作成します。</CardDescription>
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
							<Label for="project-name">プロジェクト名</Label>
							<Input
								id="project-name"
								class="max-md:min-h-11 max-md:text-base"
								name="name"
								type="text"
								value={projectName}
								oninput={(e) => (projectName = (e.target as HTMLInputElement).value)}
								required
								placeholder="例: マイプロジェクト"
							/>
						</div>
						<div class="flex gap-2">
							<Button type="submit" class="max-md:min-h-11">作成</Button>
							<Button
								type="button"
								variant="outline"
								class="max-md:min-h-11"
								onclick={() => toggleCreation(false)}
							>
								キャンセル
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
				<h2 class="mt-4 text-sm font-semibold">プロジェクトがまだありません</h2>
				<p class="mt-1 text-sm text-muted-foreground">
					DBMLでスキーマを設計するプロジェクトを作成しましょう。
				</p>
				<Button
					id="create-project"
					class="mt-5 max-md:min-h-11"
					onclick={() => toggleCreation(true)}
				>
					<Plus aria-hidden="true" />最初のプロジェクトを作成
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
									作成日: {new Date(proj.createdAt).toLocaleDateString('ja-JP')}
								</span>
							</span>
						</a>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							class="absolute top-2 right-2 text-muted-foreground hover:text-destructive max-md:size-11"
							aria-label="{proj.name}を削除"
							onclick={() => openDelete(proj)}
						>
							<Trash2 aria-hidden="true" />
						</Button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</main>

<dialog
	bind:this={deleteDialog}
	oncancel={(e) => deleting && e.preventDefault()}
	aria-labelledby="delete-project-title"
	class="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-border bg-card p-6 text-card-foreground shadow-lg backdrop:bg-black/50"
>
	<form
		method="POST"
		action="?/delete"
		{@attach enhance(({ cancel }) => {
			if (deleting) {
				cancel();
				return;
			}
			deleting = true;
			return async ({ result, update }) => {
				try {
					if (result.type === 'failure') {
						deleteError = (result.data?.error as string | undefined) ?? '削除に失敗しました';
						if (result.status === 404) await invalidateAll();
					} else {
						await update();
					}
				} finally {
					deleting = false;
					deleteDialog?.close();
				}
			};
		})}
		class="space-y-4"
	>
		<input type="hidden" name="projectId" value={deleteTarget?.id ?? ''} />
		<h2 id="delete-project-title" class="text-base font-semibold">プロジェクトを削除</h2>
		<p class="text-sm text-muted-foreground">
			「<span class="font-medium break-all text-foreground">
				{deleteTarget?.name}
			</span>」を削除します。削除すると一覧から消え、開けなくなります。
		</p>
		<div class="flex justify-end gap-2">
			<Button type="button" variant="outline" class="max-md:min-h-11" onclick={closeDelete}>
				キャンセル
			</Button>
			<Button type="submit" variant="destructive" class="max-md:min-h-11" disabled={deleting}>
				削除する
			</Button>
		</div>
	</form>
</dialog>
