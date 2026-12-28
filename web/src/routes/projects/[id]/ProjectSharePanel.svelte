<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '$app/forms';
	import { X } from '@lucide/svelte';
	import { Alert, AlertDescription } from '#lib/components/ui/alert/index.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';

	interface Share {
		id: number;
		permission: string;
		userName: string;
		userEmail: string;
	}

	let {
		shares,
		error = null,
		onclose
	}: { shares: Share[]; error?: string | null; onclose: () => void } = $props();

	const permissionLabels: Record<string, string> = { view: '閲覧のみ', edit: '編集可' };
	let dialog = $state<HTMLDialogElement>();
	let requestError = $state<string | null>(null);

	// A failed request must not replace the page with an error page: that would discard unsaved edits.
	const submit: SubmitFunction = () => {
		requestError = null;
		return async ({ result, update }) => {
			if (result.type === 'error') {
				requestError = '共有の更新に失敗しました。時間をおいて再度お試しください。';
				return;
			}
			await update();
		};
	};

	$effect(() => {
		if (dialog && !dialog.open) dialog.showModal();
	});
</script>

<dialog
	bind:this={dialog}
	aria-labelledby="share-title"
	class="m-auto w-full max-w-md rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-lg backdrop:bg-black/40"
	{onclose}
>
	<div class="flex items-center justify-between gap-2">
		<h2 id="share-title" class="text-base font-semibold">プロジェクトを共有</h2>
		<Button variant="ghost" size="icon" aria-label="閉じる" onclick={() => dialog?.close()}>
			<X />
		</Button>
	</div>
	<p class="mt-1 text-sm text-muted-foreground">同じ組織のメンバーとメールアドレスで共有します。</p>

	{#if requestError ?? error}
		<Alert variant="destructive" class="mt-3">
			<AlertDescription>{requestError ?? error}</AlertDescription>
		</Alert>
	{/if}

	<form method="POST" action="?/share" {@attach enhance(submit)} class="mt-4 space-y-3">
		<div class="space-y-1.5">
			<Label for="share-email">メールアドレス</Label>
			<Input id="share-email" name="email" type="email" required class="max-md:text-base" />
		</div>
		<div class="space-y-1.5">
			<Label for="share-permission">権限</Label>
			<select
				id="share-permission"
				name="permission"
				class="h-9 w-full rounded-md border border-input bg-background px-3 text-sm max-md:h-11 max-md:text-base"
			>
				<option value="view">閲覧のみ</option>
				<option value="edit">編集可</option>
			</select>
		</div>
		<Button type="submit" class="max-md:min-h-11">共有する</Button>
	</form>

	<h3 class="mt-6 text-sm font-medium">共有中のメンバー</h3>
	{#if shares.length === 0}
		<p class="mt-2 text-sm text-muted-foreground">まだ共有していません。</p>
	{:else}
		<ul class="mt-2 divide-y divide-border">
			{#each shares as share (share.id)}
				<li class="flex items-center justify-between gap-3 py-2 text-sm">
					<span class="min-w-0">
						<span class="block truncate font-medium">{share.userName}</span>
						<span class="block truncate text-xs text-muted-foreground">{share.userEmail}</span>
					</span>
					<span class="flex shrink-0 items-center gap-2">
						<span class="text-xs text-muted-foreground">
							{permissionLabels[share.permission] ?? share.permission}
						</span>
						<form method="POST" action="?/unshare" {@attach enhance(submit)}>
							<input type="hidden" name="shareId" value={share.id} />
							<Button type="submit" variant="outline" size="sm" class="max-md:min-h-11">
								解除
							</Button>
						</form>
					</span>
				</li>
			{/each}
		</ul>
	{/if}
</dialog>
