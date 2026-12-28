<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { getContext, onMount, untrack } from 'svelte';
	import { deserialize } from '$app/forms';
	import { beforeNavigate, goto } from '$app/navigation';
	import {
		ArrowLeft,
		ChevronRight,
		Download,
		Ellipsis,
		FilePlus2,
		FolderOpen,
		HardDriveUpload,
		Share2,
		Trash2,
		X
	} from '@lucide/svelte';
	import { getLocale } from '#lib/paraglide/runtime.js';
	import ProjectDeleteDialog from '#lib/components/ProjectDeleteDialog.svelte';
	import ThemeToggle from '#lib/components/ThemeToggle.svelte';
	import {
		DEFAULT_SPLIT_RATIO,
		DbmlCodeEditor,
		DbmlDiagram,
		EditorStatus,
		editorMessages,
		HelpTooltip,
		SPLIT_RATIO_STORAGE_KEY,
		SplitPane,
		isSaveShortcut,
		parseStoredSplitRatio,
		saveShortcutLabel,
		validateDbml,
		type ValidationResult
	} from '@schemata/dbml-editor';
	import {
		isFileSystemAccessSupported,
		openDbmlFile,
		writeToFileHandle
	} from '#lib/file-system.js';
	import { requestProjectDelete } from '#lib/project-delete.js';
	import { saveFailedMessage, interpretSaveResult, type SaveOutcome } from '#lib/project-save.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import ProjectSharePanel from './ProjectSharePanel.svelte';
	import type { PageData } from './$types';

	let {
		project,
		access = 'owner',
		shares = [],
		shareError = null
	}: {
		project: PageData['project'];
		access?: PageData['access'];
		shares?: PageData['shares'];
		shareError?: string | null;
	} = $props();

	const readOnly = $derived(access === 'view');
	const canShare = $derived(access === 'owner');
	const canDelete = $derived(access === 'owner');
	let shareOpen = $state(false);

	const theme = getContext<{ readonly isDark: boolean }>('darkMode');

	// The parent remounts this component per project id via {#key}, so the editor state
	// starts from the loaded content once and is not overwritten when load data is invalidated.
	const initialContent = untrack(() => project.dbmlContent);
	let content = $state(initialContent);
	let savedContent = $state(initialContent);
	// The stored version the editor is based on. Invalidated load data must not advance it.
	let savedVersion = untrack(() => project.updatedAt.getTime());
	let isEdited = $derived(content !== savedContent);
	let isSaving = $state(false);
	let saveError = $state<string | null>(null);
	let hasStarted = $state(!!initialContent || untrack(() => access === 'view'));
	let activePanel = $state<'editor' | 'diagram'>('editor');
	let visibleArea = $state<{ height: number; top: number }>();
	let tabletSplit = $state(false);
	let toolsOpen = $state(false);
	let toolsElement = $state<HTMLDivElement>();
	let toolsButton = $state<HTMLButtonElement>();
	const toolsId = $props.id();
	const locale = getLocale();
	const panels = [
		{ panel: 'editor', label: () => m.editor_panel_code() },
		{ panel: 'diagram', label: () => m.editor_panel_diagram() }
	] as const;

	function closeOutsideTools(event: Event) {
		if (toolsOpen && event.target instanceof Node && !toolsElement?.contains(event.target)) {
			toolsOpen = false;
		}
	}

	function closeTools() {
		if (!toolsOpen) return;
		toolsOpen = false;
		toolsButton?.focus();
	}

	let fileInput = $state<HTMLInputElement>();
	let fileHandle = $state<FileSystemFileHandle | null>(null);
	let splitRatio = $state(DEFAULT_SPLIT_RATIO);
	let shortcutLabel = $state('Ctrl+S');

	let isOverwriting = $state(false);
	let overwriteError = $state<string | null>(null);
	let openError = $state<string | null>(null);

	let validation = $derived<ValidationResult>(validateDbml(content, m.projects_error_dbml_empty()));

	let deleteTarget = $state<{ id: number; name: string } | null>(null);
	let isDeleted = false;

	async function deleteProject(target: { id: number }) {
		const outcome = await requestProjectDelete(target.id);
		if (outcome.deleted || outcome.notFound) {
			// 削除済み、または対象が見つからない場合は、未保存の編集を破棄して一覧へ戻る。離脱確認は出さない
			isDeleted = true;
			await goto('/projects');
		}
		return outcome;
	}

	// A "leave" navigation (tab close, reload, external URL) can only be held by the browser's native prompt.
	beforeNavigate((navigation) => {
		if (isDeleted || !isEdited) return;
		if (navigation.type === 'leave' || !confirm(m.editor_discard_confirm())) navigation.cancel();
	});

	function handleBeforeUnload(event: BeforeUnloadEvent) {
		if (isEdited && !isDeleted) event.preventDefault();
	}

	function describeFailure(prefix: string, error: unknown): string {
		return `${prefix}: ${error instanceof Error ? error.message : m.editor_unknown_error()}`;
	}

	onMount(() => {
		const narrowScreen = window.matchMedia('(width < 48rem)');
		const viewport = window.visualViewport;
		function fitVisibleArea() {
			// キーボード表示で可視領域だけが縮む場合に追従する。ページ拡大はブラウザに任せる。
			visibleArea =
				narrowScreen.matches &&
				viewport &&
				viewport.scale === 1 &&
				viewport.height < window.innerHeight
					? { height: viewport.height, top: viewport.offsetTop }
					: undefined;
		}
		fitVisibleArea();
		viewport?.addEventListener('resize', fitVisibleArea);
		viewport?.addEventListener('scroll', fitVisibleArea);
		function resetLayout() {
			fitVisibleArea();
			toolsOpen = false;
			if (narrowScreen.matches) tabletSplit = false;
		}
		narrowScreen.addEventListener('change', resetLayout);
		shortcutLabel = saveShortcutLabel(navigator.platform);
		try {
			splitRatio = parseStoredSplitRatio(localStorage.getItem(SPLIT_RATIO_STORAGE_KEY));
		} catch {
			splitRatio = DEFAULT_SPLIT_RATIO;
		}
		return () => {
			narrowScreen.removeEventListener('change', resetLayout);
			viewport?.removeEventListener('resize', fitVisibleArea);
			viewport?.removeEventListener('scroll', fitVisibleArea);
		};
	});

	function changeSplitRatio(ratio: number) {
		splitRatio = ratio;
		try {
			localStorage.setItem(SPLIT_RATIO_STORAGE_KEY, String(ratio));
		} catch {
			// Storage can be unavailable (private mode); the ratio still applies to this visit.
		}
	}

	function handleWindowKeydown(event: KeyboardEvent) {
		if (
			event.key === 'Escape' &&
			toolsOpen &&
			!toolsElement?.querySelector(
				`[aria-expanded="true"][aria-label="${editorMessages[locale].help}"]`
			)
		) {
			closeTools();
			return;
		}
		if (!hasStarted || !isSaveShortcut(event)) return;
		event.preventDefault();
		if (!readOnly && isEdited && !isSaving) save();
	}

	async function handleFileSelect(event: Event) {
		const input = event.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		openError = null;

		try {
			const text = await file.text();
			content = text;
			savedContent = project.dbmlContent;
			hasStarted = true;
		} catch (error) {
			openError = describeFailure(m.editor_file_read_failed(), error);
		} finally {
			// Without this, choosing the same file again fires no change event and a retry is ignored.
			input.value = '';
		}
	}

	async function handleFileSelectWithApi() {
		openError = null;
		try {
			const result = await openDbmlFile();
			content = result.content;
			fileHandle = result.handle;
			savedContent = project.dbmlContent;
			hasStarted = true;
		} catch (e) {
			if (e instanceof DOMException && e.name === 'AbortError') return;
			openError = describeFailure(m.editor_file_open_failed(), e);
		}
	}

	function startNew() {
		openError = null;
		content = `// ${project.name}\n// ${m.editor_template_comment()}\n\nTable example {\n  id integer [primary key]\n  name varchar\n  created_at timestamp\n}\n`;
		savedContent = project.dbmlContent;
		hasStarted = true;
	}

	function selectFile() {
		if (isFileSystemAccessSupported()) {
			handleFileSelectWithApi();
		} else {
			fileInput?.click();
		}
	}

	async function save() {
		isSaving = true;
		saveError = null;
		// Edits made while the request is in flight are not part of it and must stay unsaved.
		const savingContent = content;
		try {
			const formData = new FormData();
			formData.set('dbmlContent', savingContent);
			formData.set('version', String(savedVersion));

			const response = await fetch(`/projects/${project.id}?/save`, {
				method: 'POST',
				body: formData,
				headers: { accept: 'application/json', 'x-sveltekit-action': 'true' }
			});
			const responseText = await response.text();

			let outcome: SaveOutcome;
			try {
				outcome = interpretSaveResult(deserialize(responseText));
			} catch {
				outcome = { saved: false, message: saveFailedMessage() };
			}
			if (outcome.saved) {
				savedContent = savingContent;
				savedVersion = outcome.version ?? savedVersion;
			} else {
				saveError = outcome.message;
			}
		} catch {
			saveError = m.editor_save_failed_network();
		} finally {
			isSaving = false;
		}
	}

	async function overwriteLocalFile() {
		if (!fileHandle || !validation.valid) return;
		closeTools();
		isOverwriting = true;
		overwriteError = null;
		try {
			await writeToFileHandle(fileHandle, content);
		} catch (e) {
			overwriteError = describeFailure(m.editor_file_overwrite_failed(), e);
		} finally {
			isOverwriting = false;
		}
	}

	function download() {
		closeTools();
		const blob = new Blob([content], { type: 'text/plain' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `${project.name}.dbml`;
		a.click();
		URL.revokeObjectURL(url);
	}

	let errorMessage = $derived(saveError ?? overwriteError ?? openError);

	function dismissError() {
		saveError = null;
		overwriteError = null;
		openError = null;
	}
</script>

<svelte:window
	onpointerdown={closeOutsideTools}
	onfocusin={closeOutsideTools}
	onkeydown={handleWindowKeydown}
	onbeforeunload={handleBeforeUnload}
/>
<svelte:head><title>{project.name} — DBML Editor</title></svelte:head>

{#snippet errorBanner()}
	{#if errorMessage}
		<div
			class="flex items-center justify-between gap-4 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive"
			role="alert"
		>
			<span>{errorMessage}</span>
			<button
				type="button"
				onclick={dismissError}
				class="rounded p-1 transition-colors hover:bg-destructive/15 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
				aria-label={m.editor_dismiss_error()}
			>
				<X class="size-4" />
			</button>
		</div>
	{/if}
{/snippet}

{#if !hasStarted}
	<div class="flex min-h-screen flex-col bg-background">
		<header class="flex h-12 items-center gap-2 border-b border-border px-3">
			<Button
				href="/projects"
				variant="ghost"
				size="icon"
				class="shrink-0 max-lg:size-11"
				aria-label={m.editor_back_to_projects()}
			>
				<ArrowLeft />
			</Button>
			<span class="truncate text-sm font-medium">{project.name}</span>
			{#if canDelete}
				<Button
					variant="ghost"
					size="sm"
					class="ml-auto text-muted-foreground hover:text-destructive max-lg:min-h-11"
					onclick={() => (deleteTarget = { id: project.id, name: project.name })}
					aria-label={m.editor_delete_project()}
				>
					<Trash2 />
					<span class="hidden sm:inline">{m.editor_delete()}</span>
				</Button>
			{/if}
			<ThemeToggle />
		</header>

		{@render errorBanner()}

		<main class="flex flex-1 items-center justify-center px-4 py-12">
			<div class="w-full max-w-xl">
				<h1 class="text-xl font-semibold tracking-tight">{m.editor_empty_title()}</h1>
				<p class="mt-1.5 text-sm text-muted-foreground">
					{m.editor_empty_description()}
				</p>

				<div class="mt-6 grid gap-3 sm:grid-cols-2">
					<button
						type="button"
						onclick={startNew}
						class="group flex flex-col items-start rounded-xl border border-border bg-card p-5 text-left shadow-xs transition hover:border-primary/50 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
					>
						<span
							class="mb-4 inline-flex size-9 items-center justify-center rounded-lg bg-accent text-accent-foreground"
						>
							<FilePlus2 class="size-4.5" />
						</span>
						<span class="font-medium">{m.editor_new()}</span>
						<span class="mt-1 text-sm text-muted-foreground">
							{m.editor_new_description()}
						</span>
					</button>

					<button
						type="button"
						onclick={selectFile}
						class="group flex flex-col items-start rounded-xl border border-border bg-card p-5 text-left shadow-xs transition hover:border-primary/50 hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
					>
						<span
							class="mb-4 inline-flex size-9 items-center justify-center rounded-lg bg-accent text-accent-foreground"
						>
							<FolderOpen class="size-4.5" />
						</span>
						<span class="font-medium">{m.editor_open_file()}</span>
						<span class="mt-1 text-sm text-muted-foreground">
							{m.editor_open_file_description()}
						</span>
					</button>
				</div>
				<input
					bind:this={fileInput}
					type="file"
					accept=".dbml"
					class="hidden"
					onchange={handleFileSelect}
				/>
			</div>
		</main>
	</div>
{:else}
	<div
		class="flex h-dvh flex-col bg-background {visibleArea ? 'fixed inset-x-0' : ''}"
		style:height={visibleArea ? `${visibleArea.height}px` : undefined}
		style:top={visibleArea ? `${visibleArea.top}px` : undefined}
	>
		<header
			class="relative flex h-14 shrink-0 items-center gap-1 border-b border-border px-1 md:gap-2 md:px-3 lg:h-12"
		>
			<Button
				href="/projects"
				variant="ghost"
				size="icon"
				class="shrink-0 max-lg:size-11"
				aria-label={m.editor_back_to_projects()}
			>
				<ArrowLeft />
			</Button>
			<nav
				aria-label={m.editor_breadcrumb()}
				class="flex min-w-0 items-center gap-1.5 text-sm max-md:flex-1"
			>
				<a
					href="/projects"
					class="hidden shrink-0 rounded text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:inline"
				>
					{m.editor_breadcrumb_projects()}
				</a>
				<ChevronRight
					class="hidden size-3.5 shrink-0 text-muted-foreground md:block"
					aria-hidden="true"
				/>
				<span class="truncate font-medium" aria-current="page">{project.name}</span>
			</nav>
			{#if readOnly}
				<span class="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
					{m.editor_read_only()}
				</span>
			{/if}
			<EditorStatus
				state={isSaving ? 'saving' : isEdited ? 'unsaved' : 'saved'}
				hasError={!validation.valid}
				errorLabel={m.editor_dbml_error()}
				labels={{
					saved: m.editor_status_saved(),
					unsaved: m.editor_status_unsaved(),
					saving: m.editor_status_saving()
				}}
				errorClass="max-md:sr-only"
			/>

			<div class="ml-auto flex shrink-0 items-center gap-1">
				<div bind:this={toolsElement} class="max-md:order-last">
					<button
						bind:this={toolsButton}
						type="button"
						class="flex size-11 items-center justify-center rounded-md hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-accent md:hidden"
						aria-label={m.editor_more_actions()}
						aria-expanded={toolsOpen}
						aria-controls={toolsId}
						onclick={() => (toolsOpen = !toolsOpen)}
					>
						<Ellipsis class="size-5" />
					</button>
					<div
						id={toolsId}
						class="items-center gap-1 max-md:absolute max-md:inset-x-1 max-md:top-full max-md:z-40 max-md:justify-end max-md:rounded-lg max-md:border max-md:border-border max-md:bg-popover max-md:p-1 max-md:shadow-md max-md:[&_[role=region]]:max-h-[calc(100dvh-8rem)] max-lg:[&_button]:min-h-11 max-lg:[&_button]:min-w-11 {toolsOpen
							? 'flex'
							: 'hidden md:flex'}"
					>
						{#if fileHandle}
							<Button
								variant="ghost"
								size="sm"
								onclick={overwriteLocalFile}
								disabled={!validation.valid || isOverwriting}
								title={validation.error
									? m.editor_overwrite_title_error({ reason: validation.error })
									: m.editor_overwrite_local()}
								aria-label={validation.error
									? m.editor_overwrite_aria_error({ reason: validation.error })
									: m.editor_overwrite_local()}
								data-testid="overwrite-button"
							>
								<HardDriveUpload />
								<span class="hidden lg:inline">
									{isOverwriting ? m.editor_overwriting() : m.editor_overwrite()}
								</span>
							</Button>
						{/if}
						{#if canShare}
							<Button
								variant="ghost"
								size="sm"
								onclick={() => (shareOpen = true)}
								aria-label={m.editor_share()}
							>
								<Share2 />
								<span class="hidden lg:inline">{m.editor_share()}</span>
							</Button>
						{/if}
						<Button
							variant="ghost"
							size="sm"
							onclick={download}
							aria-label={m.editor_download_aria()}
						>
							<Download />
							<span class="hidden lg:inline">{m.editor_download()}</span>
						</Button>
						{#if canDelete}
							<Button
								variant="ghost"
								size="sm"
								class="text-muted-foreground hover:text-destructive"
								onclick={() => {
									closeTools();
									deleteTarget = { id: project.id, name: project.name };
								}}
								aria-label={m.editor_delete_project()}
							>
								<Trash2 />
								<span class="hidden lg:inline">{m.editor_delete()}</span>
							</Button>
						{/if}
						<HelpTooltip {locale} />
						<ThemeToggle />
					</div>
				</div>
				<Button
					size="sm"
					class="ml-1 max-lg:h-11 max-lg:min-w-14"
					onclick={save}
					disabled={readOnly || !isEdited || isSaving}
					aria-keyshortcuts="Meta+S Control+S"
				>
					{isSaving ? m.editor_saving() : m.editor_save()}
					<kbd
						class="hidden rounded border border-primary-foreground/25 px-1 font-sans text-[10px] leading-4 opacity-80 md:inline"
					>
						{shortcutLabel}
					</kbd>
				</Button>
			</div>
		</header>

		{@render errorBanner()}

		<div
			class="shrink-0 border-border p-1.5 max-md:order-last max-md:border-t max-md:pb-[max(0.375rem,env(safe-area-inset-bottom))] md:border-b lg:hidden"
		>
			<div
				class="mx-auto grid max-w-md grid-cols-2 gap-1 rounded-lg bg-muted p-1 md:grid-cols-3"
				role="group"
				aria-label={m.editor_panel_switch()}
			>
				{#each panels as option (option.panel)}
					<button
						type="button"
						aria-pressed={activePanel === option.panel && !tabletSplit}
						onclick={() => {
							activePanel = option.panel;
							tabletSplit = false;
						}}
						class="h-11 rounded-md px-3 py-1.5 text-sm text-muted-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-xs"
					>
						{option.label()}
					</button>
				{/each}
				<button
					type="button"
					aria-pressed={tabletSplit}
					onclick={() => (tabletSplit = true)}
					class="hidden h-11 rounded-md px-3 text-sm text-muted-foreground transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-xs md:block"
				>
					{m.editor_panel_split()}
				</button>
			</div>
		</div>

		<SplitPane
			{tabletSplit}
			ratio={splitRatio}
			onratiochange={changeSplitRatio}
			separatorLabel={m.editor_split_label()}
			mobilePane={activePanel === 'editor' ? 'start' : 'end'}
		>
			{#snippet start()}
				<DbmlCodeEditor
					{validation}
					value={content}
					onchange={readOnly ? undefined : (v) => (content = v)}
					{readOnly}
					label={m.editor_code_label()}
					{locale}
				/>
			{/snippet}
			{#snippet end()}
				<DbmlDiagram
					dbml={content}
					onchange={readOnly ? undefined : (v) => (content = v)}
					darkMode={theme.isDark}
					{locale}
				/>
			{/snippet}
		</SplitPane>
	</div>
{/if}

{#if shareOpen && canShare}
	<ProjectSharePanel {shares} error={shareError} onclose={() => (shareOpen = false)} />
{/if}
<ProjectDeleteDialog bind:target={deleteTarget} onconfirm={deleteProject} />
