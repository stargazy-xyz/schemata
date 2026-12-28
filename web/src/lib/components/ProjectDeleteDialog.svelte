<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.js';
	import type { DeleteOutcome } from '#lib/project-delete.js';

	type Target = { id: number; name: string };

	let {
		target = $bindable(null),
		onconfirm
	}: {
		target: Target | null;
		onconfirm: (target: Target) => Promise<DeleteOutcome>;
	} = $props();

	let dialog = $state<HTMLDialogElement>();
	let deleting = $state(false);
	let error = $state('');
	// 閉じるアニメーション等で名前が消えないよう、最後に開いた対象を保持する
	let shown = $state<Target | null>(null);

	$effect(() => {
		if (target && dialog && !dialog.open) {
			shown = target;
			error = '';
			dialog.showModal();
		}
	});

	function close() {
		if (deleting) return;
		dialog?.close();
	}

	async function confirm() {
		if (deleting || !shown) return;
		deleting = true;
		try {
			const outcome = await onconfirm(shown);
			if (outcome.deleted || outcome.notFound) {
				dialog?.close();
			} else {
				error = outcome.message;
			}
		} finally {
			deleting = false;
		}
	}
</script>

<dialog
	bind:this={dialog}
	onclose={() => {
		if (deleting) dialog?.showModal();
		else target = null;
	}}
	oncancel={(e) => deleting && e.preventDefault()}
	aria-labelledby="delete-project-title"
	class="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-border bg-card p-6 text-card-foreground shadow-lg backdrop:bg-black/50"
>
	<div class="space-y-4">
		<h2 id="delete-project-title" class="text-base font-semibold">プロジェクトを削除</h2>
		<p class="text-sm text-muted-foreground">
			「<span class="font-medium break-all text-foreground">
				{shown?.name}
			</span>」を削除します。削除すると一覧から消え、開けなくなります。
		</p>
		{#if error}
			<p role="alert" class="text-sm text-destructive">{error}</p>
		{/if}
		<div class="flex justify-end gap-2">
			<Button type="button" variant="outline" class="max-md:min-h-11" onclick={close}>
				キャンセル
			</Button>
			<Button
				type="button"
				variant="destructive"
				class="max-md:min-h-11"
				disabled={deleting}
				onclick={confirm}
			>
				{deleting ? '削除中…' : '削除する'}
			</Button>
		</div>
	</div>
</dialog>
