import { page, userEvent } from 'vitest/browser';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import type { ComponentProps } from 'svelte';
import '../../layout.css';
import { isFileSystemAccessSupported, openDbmlFile } from '#lib/file-system.js';
import { goto } from '$app/navigation';
import ProjectPage from './+page.svelte';

vi.mock('#lib/file-system.js', { spy: true });
// Outside the router, beforeNavigate never fires, so the test captures the registered callback.
const navigationHooks = vi.hoisted(() => ({
	beforeNavigate: null as ((navigation: FakeNavigation) => void) | null
}));
type FakeNavigation = { type: string; cancel: () => void };
vi.mock('$app/navigation', () => ({
	goto: vi.fn(),
	beforeNavigate: (callback: (navigation: FakeNavigation) => void) => {
		navigationHooks.beforeNavigate = callback;
	}
}));
// SvelteKit's deserialize needs the client app's transport decoders, which are not initialised
// when the component is rendered in isolation. The test responses carry plain JSON data instead.
vi.mock('$app/forms', () => ({
	deserialize: (text: string) => JSON.parse(text)
}));

afterEach(() => {
	vi.resetAllMocks();
	navigationHooks.beforeNavigate = null;
});

type ProjectPageProps = ComponentProps<typeof ProjectPage>;
type ProjectRecord = ProjectPageProps['data']['project'];

function createProject(overrides: Partial<ProjectRecord>): ProjectRecord {
	const timestamp = new Date('2026-01-01T00:00:00Z');
	return {
		id: 1,
		name: 'Project One',
		dbmlContent: '',
		userId: 1,
		createdAt: timestamp,
		updatedAt: timestamp,
		deletedAt: null,
		...overrides
	};
}

function createPageProps(project: ProjectRecord): ProjectPageProps {
	return {
		data: { session: null, project, access: 'owner', shares: [] },
		params: { id: String(project.id) },
		form: null
	};
}

function actionResponse(result: Record<string, unknown>): Response {
	return new Response(JSON.stringify(result), {
		status: 200,
		headers: { 'content-type': 'application/json' }
	});
}

function renderProjectPage(project: ProjectRecord) {
	return render(ProjectPage, {
		props: createPageProps(project),
		context: new Map([['darkMode', { isDark: false, toggle: () => {} }]])
	});
}

const saveStatus = () => page.getByTestId('save-status');

describe('/projects/[id] page', () => {
	it('keeps unsaved edits when the load data of the same project is invalidated', async () => {
		const screen = await renderProjectPage(createProject({ id: 1, dbmlContent: '' }));

		await page.getByRole('button', { name: /新規作成/ }).click();
		await expect.element(saveStatus()).toHaveAttribute('data-state', 'unsaved');

		await screen.rerender(createPageProps(createProject({ id: 1, dbmlContent: '' })));

		await expect.element(saveStatus()).toHaveAttribute('data-state', 'unsaved');
		await expect.element(page.getByRole('button', { name: /新規作成/ })).not.toBeInTheDocument();
	});

	it('keeps unsaved edits but shows the latest name when the same project reloads with new content', async () => {
		const screen = await renderProjectPage(
			createProject({ id: 1, name: 'Project One', dbmlContent: '' })
		);

		await page.getByRole('button', { name: /新規作成/ }).click();
		await expect.element(saveStatus()).toHaveAttribute('data-state', 'unsaved');

		await screen.rerender(
			createPageProps(
				createProject({
					id: 1,
					name: 'Renamed Project',
					dbmlContent: 'Table from_server {\n  id integer\n}\n'
				})
			)
		);

		await expect.element(page.getByText('Renamed Project')).toBeVisible();
		await expect.element(saveStatus()).toHaveAttribute('data-state', 'unsaved');
		await expect
			.element(page.getByText('新しいDBMLスキーマを作成してください', { exact: false }).first())
			.toBeVisible();
		await expect.element(page.getByText(/from_server/).first()).not.toBeInTheDocument();
	});

	it('switches to the content of another project on navigation', async () => {
		const screen = await renderProjectPage(
			createProject({ id: 1, name: 'Project One', dbmlContent: '' })
		);

		await page.getByRole('button', { name: /新規作成/ }).click();
		await expect.element(saveStatus()).toHaveAttribute('data-state', 'unsaved');

		await screen.rerender(
			createPageProps(
				createProject({
					id: 2,
					name: 'Project Two',
					dbmlContent: 'Table second {\n  id integer\n}\n'
				})
			)
		);

		await expect.element(page.getByText('Project Two')).toBeVisible();
		await expect.element(saveStatus()).toHaveAttribute('data-state', 'saved');
		await expect.element(page.getByText(/Table second/).first()).toBeVisible();
		await expect
			.element(page.getByText('新しいDBMLスキーマを作成してください', { exact: false }).first())
			.not.toBeInTheDocument();
	});

	it('drops the opened local file handle when navigating to another project', async () => {
		const storageRoot = await navigator.storage.getDirectory();
		const localFileHandle = await storageRoot.getFileHandle('project-one.dbml', { create: true });
		onTestFinished(() => storageRoot.removeEntry('project-one.dbml'));
		vi.mocked(isFileSystemAccessSupported).mockReturnValue(true);
		vi.mocked(openDbmlFile).mockResolvedValue({
			content: 'Table local_file {\n  id integer\n}\n',
			handle: localFileHandle,
			fileName: 'project-one.dbml'
		});

		const screen = await renderProjectPage(
			createProject({ id: 1, name: 'Project One', dbmlContent: '' })
		);

		await page.getByRole('button', { name: /ファイルを開く/ }).click();
		if (window.innerWidth < 768) await page.getByRole('button', { name: 'その他の操作' }).click();
		await expect.element(page.getByTestId('overwrite-button')).toBeVisible();

		await screen.rerender(
			createPageProps(
				createProject({
					id: 2,
					name: 'Project Two',
					dbmlContent: 'Table second {\n  id integer\n}\n'
				})
			)
		);

		await expect.element(page.getByText('Project Two')).toBeVisible();
		await expect.element(page.getByTestId('overwrite-button')).not.toBeInTheDocument();
	});

	it('returns to the start screen when navigating to a project without content', async () => {
		const screen = await renderProjectPage(createProject({ id: 1, dbmlContent: '' }));

		await page.getByRole('button', { name: /新規作成/ }).click();
		await expect.element(saveStatus()).toHaveAttribute('data-state', 'unsaved');

		await screen.rerender(
			createPageProps(createProject({ id: 3, name: 'Empty Project', dbmlContent: '' }))
		);

		await expect.element(page.getByRole('button', { name: /新規作成/ })).toBeVisible();
		await expect.element(page.getByText('Empty Project')).toBeVisible();
	});

	it('keeps edits made while saving as unsaved and sends only the content at save start', async () => {
		let resolveSave: (response: Response) => void = () => {};
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
			() =>
				new Promise<Response>((resolve) => {
					resolveSave = resolve;
				})
		);
		onTestFinished(() => fetchSpy.mockRestore());

		await renderProjectPage(
			createProject({ id: 1, dbmlContent: 'Table saved {\n  id integer\n}\n' })
		);
		const editor = page.getByRole('textbox', { name: 'DBMLコード' });

		await editor.click();
		await userEvent.keyboard('{Control>}{End}{/Control}// before save{Escape}');
		await expect.element(saveStatus()).toHaveAttribute('data-state', 'unsaved');

		await page.getByRole('button', { name: /^保存/ }).click();
		await expect.element(saveStatus()).toHaveAttribute('data-state', 'saving');

		editor.element().focus();
		await userEvent.keyboard('{Control>}{End}{/Control}// while saving');
		resolveSave(actionResponse({ type: 'success', status: 200 }));

		await expect.element(saveStatus()).toHaveAttribute('data-state', 'unsaved');
		const body = fetchSpy.mock.calls[0]?.[1]?.body;
		expect(body).toBeInstanceOf(FormData);
		const sentContent = (body as FormData).get('dbmlContent');
		expect(sentContent).toContain('// before save');
		expect(sentContent).not.toContain('// while saving');
	});

	it('keeps content unsaved and shows the reason when the save action fails', async () => {
		// JSON form action failures arrive with HTTP 200, so the result type decides the outcome.
		const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			actionResponse({
				type: 'failure',
				status: 401,
				data: { error: '認証が必要です' }
			})
		);
		onTestFinished(() => fetchSpy.mockRestore());

		await renderProjectPage(
			createProject({ id: 1, dbmlContent: 'Table saved {\n  id integer\n}\n' })
		);
		const editor = page.getByRole('textbox', { name: 'DBMLコード' });
		await editor.click();
		await userEvent.keyboard('{Control>}{End}{/Control}// edit{Escape}');

		await page.getByRole('button', { name: /^保存/ }).click();

		await expect
			.element(page.getByRole('alert'))
			.toMatchTextContent('保存に失敗しました: 認証が必要です');
		await expect.element(saveStatus()).toHaveAttribute('data-state', 'unsaved');
		const headers = new Headers(fetchSpy.mock.calls[0]?.[1]?.headers);
		expect(headers.get('accept')).toBe('application/json');
		expect(headers.get('x-sveltekit-action')).toBe('true');
	});

	it('marks content saved only after a successful save action', async () => {
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(actionResponse({ type: 'success', status: 200 }));
		onTestFinished(() => fetchSpy.mockRestore());

		await renderProjectPage(
			createProject({ id: 1, dbmlContent: 'Table saved {\n  id integer\n}\n' })
		);
		const editor = page.getByRole('textbox', { name: 'DBMLコード' });
		await editor.click();
		await userEvent.keyboard('{Control>}{End}{/Control}// edit{Escape}');

		await page.getByRole('button', { name: /^保存/ }).click();

		await expect.element(saveStatus()).toHaveAttribute('data-state', 'saved');
		await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
	});

	it('sends the version returned by the previous save', async () => {
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(async () =>
				actionResponse({ type: 'success', status: 200, data: { version: 42 } })
			);
		onTestFinished(() => fetchSpy.mockRestore());
		const project = createProject({ id: 1, dbmlContent: 'Table saved {\n  id integer\n}\n' });
		await renderProjectPage(project);
		const editor = page.getByRole('textbox', { name: 'DBMLコード' });
		const sentVersion = (call: number) =>
			(fetchSpy.mock.calls[call]![1]!.body as FormData).get('version');

		for (const text of ['// a', '// b']) {
			await editor.click();
			await userEvent.keyboard(`{Control>}{End}{/Control}${text}{Escape}`);
			await page.getByRole('button', { name: /^保存/ }).click();
			await expect.element(saveStatus()).toHaveAttribute('data-state', 'saved');
		}

		expect(sentVersion(0)).toBe(String(project.updatedAt.getTime()));
		expect(sentVersion(1)).toBe('42');
	});

	describe('unsaved edit guard', () => {
		async function renderEditedPage() {
			await renderProjectPage(createProject({ id: 1, dbmlContent: '' }));
			await page.getByRole('button', { name: /新規作成/ }).click();
			await expect.element(saveStatus()).toHaveAttribute('data-state', 'unsaved');
		}

		function navigate(type: string) {
			const cancel = vi.fn();
			navigationHooks.beforeNavigate?.({ type, cancel });
			return cancel;
		}

		it('cancels in-app navigation when the user declines to discard edits', async () => {
			await renderEditedPage();
			const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
			onTestFinished(() => confirmSpy.mockRestore());

			const cancel = navigate('link');

			expect(confirmSpy).toHaveBeenCalledOnce();
			expect(cancel).toHaveBeenCalledOnce();
		});

		it('lets in-app navigation continue when the user accepts discarding edits', async () => {
			await renderEditedPage();
			const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
			onTestFinished(() => confirmSpy.mockRestore());

			const cancel = navigate('goto');

			expect(confirmSpy).toHaveBeenCalledOnce();
			expect(cancel).not.toHaveBeenCalled();
		});

		it('does not ask for confirmation when nothing is edited', async () => {
			await renderProjectPage(
				createProject({ id: 1, dbmlContent: 'Table saved {\n  id integer\n}\n' })
			);
			const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
			onTestFinished(() => confirmSpy.mockRestore());

			const cancel = navigate('link');

			expect(confirmSpy).not.toHaveBeenCalled();
			expect(cancel).not.toHaveBeenCalled();
		});

		it('triggers the native prompt when leaving the page with unsaved edits', async () => {
			await renderEditedPage();
			const confirmSpy = vi.spyOn(window, 'confirm');
			onTestFinished(() => confirmSpy.mockRestore());

			const cancel = navigate('leave');

			expect(cancel).toHaveBeenCalledOnce();
			expect(confirmSpy).not.toHaveBeenCalled();
		});

		it('prevents unload only while edits are unsaved', async () => {
			await renderProjectPage(
				createProject({ id: 1, dbmlContent: 'Table saved {\n  id integer\n}\n' })
			);
			const cleanEvent = new Event('beforeunload', { cancelable: true });
			window.dispatchEvent(cleanEvent);
			expect(cleanEvent.defaultPrevented).toBe(false);

			const editor = page.getByRole('textbox', { name: 'DBMLコード' });
			await editor.click();
			await userEvent.keyboard('{Control>}{End}{/Control}// edit{Escape}');
			await expect.element(saveStatus()).toHaveAttribute('data-state', 'unsaved');

			const editedEvent = new Event('beforeunload', { cancelable: true });
			window.dispatchEvent(editedEvent);
			expect(editedEvent.defaultPrevented).toBe(true);
		});
	});

	describe('DBML validation', () => {
		it('shows the syntax error badge for broken DBML without a local file handle', async () => {
			await renderProjectPage(createProject({ id: 1, dbmlContent: 'Table broken {' }));

			await expect.element(page.getByText('DBMLエラー')).toBeVisible();
		});

		it('hides the syntax error badge for valid DBML', async () => {
			await renderProjectPage(
				createProject({ id: 1, dbmlContent: 'Table fine {\n  id integer\n}\n' })
			);

			await expect.element(saveStatus()).toBeVisible();
			await expect.element(page.getByText('DBMLエラー')).not.toBeInTheDocument();
		});
	});

	describe('opening a local file', () => {
		it('shows the reason when the File System Access API fails to open a file', async () => {
			vi.mocked(isFileSystemAccessSupported).mockReturnValue(true);
			vi.mocked(openDbmlFile).mockRejectedValue(new Error('permission denied'));
			await renderProjectPage(createProject({ id: 1, dbmlContent: '' }));

			await page.getByRole('button', { name: /ファイルを開く/ }).click();

			await expect
				.element(page.getByRole('alert'))
				.toMatchTextContent('ファイルを開けませんでした: permission denied');
			await expect.element(page.getByRole('button', { name: /新規作成/ })).toBeVisible();
		});

		it('clears the open error once a new schema is started', async () => {
			vi.mocked(isFileSystemAccessSupported).mockReturnValue(true);
			vi.mocked(openDbmlFile).mockRejectedValue(new Error('permission denied'));
			await renderProjectPage(createProject({ id: 1, dbmlContent: '' }));
			await page.getByRole('button', { name: /ファイルを開く/ }).click();
			await expect.element(page.getByRole('alert')).toBeVisible();

			await page.getByRole('button', { name: /新規作成/ }).click();

			await expect.element(saveStatus()).toBeVisible();
			await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
		});

		it('stays silent when the user cancels the file picker', async () => {
			vi.mocked(isFileSystemAccessSupported).mockReturnValue(true);
			vi.mocked(openDbmlFile).mockRejectedValue(new DOMException('cancelled', 'AbortError'));
			await renderProjectPage(createProject({ id: 1, dbmlContent: '' }));

			await page.getByRole('button', { name: /ファイルを開く/ }).click();

			await expect.element(page.getByRole('button', { name: /新規作成/ })).toBeVisible();
			await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
		});

		it('shows the reason when reading a file chosen through the input fails', async () => {
			vi.mocked(isFileSystemAccessSupported).mockReturnValue(false);
			const readSpy = vi.spyOn(Blob.prototype, 'text').mockRejectedValue(new Error('read failed'));
			onTestFinished(() => readSpy.mockRestore());
			await renderProjectPage(createProject({ id: 1, dbmlContent: '' }));

			const input = document.querySelector<HTMLInputElement>('input[type="file"]');
			const transfer = new DataTransfer();
			transfer.items.add(new File(['Table a {}'], 'a.dbml'));
			if (input) input.files = transfer.files;
			input?.dispatchEvent(new Event('change', { bubbles: true }));

			await expect
				.element(page.getByRole('alert'))
				.toMatchTextContent('ファイルを読み込めませんでした: read failed');
			// Clearing the value lets the user pick the same file again and fire another change event.
			expect(input?.value).toBe('');
		});
	});

	describe('narrow viewport header and help guide', () => {
		it('keeps the mobile toolbar above the keyboard and ignores pinch zoom', async () => {
			const width = window.innerWidth;
			const height = window.innerHeight;
			await page.viewport(390, 844);
			const viewport = window.visualViewport;
			if (!viewport) throw new Error('VisualViewport is required in Chromium');
			const visibleHeight = vi.spyOn(viewport, 'height', 'get').mockReturnValue(844);
			const offset = vi.spyOn(viewport, 'offsetTop', 'get').mockReturnValue(0);
			const scale = vi.spyOn(viewport, 'scale', 'get').mockReturnValue(1);
			onTestFinished(() => {
				visibleHeight.mockRestore();
				offset.mockRestore();
				scale.mockRestore();
				return page.viewport(width, height);
			});
			await renderProjectPage(createProject({ dbmlContent: 'Table saved {\n id integer\n}' }));
			const toolbar = page.getByRole('group', { name: '表示切替' });
			const bottom = () => toolbar.element().getBoundingClientRect().bottom;
			visibleHeight.mockReturnValue(410);
			viewport.dispatchEvent(new Event('resize'));
			await expect.poll(bottom).toBeLessThanOrEqual(410);
			offset.mockReturnValue(60);
			viewport.dispatchEvent(new Event('scroll'));
			await expect.poll(bottom).toBeGreaterThan(440);
			expect(bottom()).toBeLessThanOrEqual(470);
			visibleHeight.mockReturnValue(844);
			offset.mockReturnValue(0);
			viewport.dispatchEvent(new Event('resize'));
			await expect.poll(bottom).toBeGreaterThan(800);
			scale.mockReturnValue(2);
			visibleHeight.mockReturnValue(422);
			viewport.dispatchEvent(new Event('resize'));
			await new Promise(requestAnimationFrame);
			expect(bottom()).toBeGreaterThan(800);
		});

		it('switches between single views and split without losing the preferred ratio', async () => {
			const width = window.innerWidth;
			const height = window.innerHeight;
			const previous = localStorage.getItem('editorSplitRatio');
			onTestFinished(() => {
				if (previous === null) localStorage.removeItem('editorSplitRatio');
				else localStorage.setItem('editorSplitRatio', previous);
				return page.viewport(width, height);
			});
			localStorage.setItem('editorSplitRatio', '0.45');
			await page.viewport(390, 844);
			await renderProjectPage(createProject({ dbmlContent: 'Table saved {\n id integer\n}' }));
			const code = page.getByRole('button', { name: 'コード', exact: true });
			const diagram = page.getByRole('button', { name: 'ER 図', exact: true });
			const editor = page.getByRole('textbox', { name: 'DBMLコード' });
			const divider = page.getByRole('separator', { name: 'エディタとダイアグラムの幅を調整' });
			expect(code.element().getBoundingClientRect().top).toBeGreaterThan(770);
			expect(diagram.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
			await diagram.click();
			expect(editor.elements()).toHaveLength(0);
			await page.viewport(768, 820);
			await page.getByRole('button', { name: '分割', exact: true }).click();
			await expect.element(divider).toHaveAttribute('aria-valuenow', '45');
			await expect.element(editor).toBeVisible();
			await code.click();
			expect(divider.elements()).toHaveLength(0);
			await page.viewport(1366, 820);
			await expect.element(divider).toBeVisible();
			await expect.element(divider).toHaveAttribute('aria-valuenow', '45');
			await divider.dblClick();
			await expect.element(divider).toHaveAttribute('aria-valuenow', '50');
		});

		it('fits a long project name, save status, save button, and help panel inside a 320x240 viewport', async () => {
			const originalWidth = window.innerWidth;
			const originalHeight = window.innerHeight;
			await page.viewport(320, 240);
			onTestFinished(() => page.viewport(originalWidth, originalHeight));

			const longName = 'project-'.repeat(10);
			await renderProjectPage(
				createProject({
					id: 1,
					name: longName,
					dbmlContent: 'Table saved {\n  id integer\n}\n'
				})
			);

			const nameElement = page.getByText(longName).element();
			const statusElement = saveStatus().element();
			const saveButton = page.getByRole('button', { name: /^保存/ }).element();
			const helpButton = page.getByRole('button', { name: 'ヘルプ' });

			await expect.element(page.getByText(longName)).toBeVisible();
			await expect.element(saveStatus()).toBeVisible();
			await expect.element(page.getByRole('button', { name: /^保存/ })).toBeVisible();

			const nameRect = nameElement.getBoundingClientRect();
			const statusRect = statusElement.getBoundingClientRect();
			const saveRect = saveButton.getBoundingClientRect();
			expect(nameRect.width).toBeGreaterThan(0);
			expect(statusRect.top).toBeLessThan(nameRect.bottom);
			expect(nameRect.top).toBeLessThan(statusRect.bottom);

			const more = page.getByRole('button', { name: 'その他の操作' });
			expect(saveRect.height).toBeGreaterThanOrEqual(44);
			expect(statusElement.lastElementChild?.getBoundingClientRect().width).toBeGreaterThan(10);
			await more.click();
			await expect.element(helpButton).toBeVisible();
			await userEvent.keyboard('{Escape}');
			await expect.element(more).toHaveFocus();
			await expect.element(more).toHaveAttribute('aria-expanded', 'false');
			await more.click();
			await helpButton.click();
			const helpPanel = page.getByRole('region', { name: '操作ガイド' });
			await expect.element(helpPanel).toBeVisible();
			const helpRect = helpPanel.element().getBoundingClientRect();
			for (const rect of [nameRect, statusRect, saveRect, helpRect]) {
				expect(rect.left).toBeGreaterThanOrEqual(0);
				expect(rect.top).toBeGreaterThanOrEqual(0);
				expect(rect.right).toBeLessThanOrEqual(320);
				expect(rect.bottom).toBeLessThanOrEqual(240);
			}

			await userEvent.tab();
			await expect.element(helpPanel).toHaveFocus();
			await page.viewport(320, 800);
			await expect.element(helpPanel).not.toHaveAttribute('tabindex');
			await page.viewport(320, 240);
			await expect.element(helpPanel).toHaveAttribute('tabindex', '0');
		});
	});

	it('deletes the project after confirmation and leaves without the unsaved-changes prompt', async () => {
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(actionResponse({ type: 'success', status: 200 }));
		onTestFinished(() => fetchSpy.mockRestore());
		await renderProjectPage(createProject({ id: 5, name: 'Project Five', dbmlContent: '' }));
		await page.getByRole('button', { name: /新規作成/ }).click();
		await expect.element(saveStatus()).toHaveAttribute('data-state', 'unsaved');

		const moreActions = page.getByRole('button', { name: 'その他の操作' });
		if (moreActions.query()) await moreActions.click();
		await page.getByRole('button', { name: 'プロジェクトを削除' }).click();
		const dialog = page.getByRole('dialog', { name: 'プロジェクトを削除' });
		await expect.element(dialog.getByText('Project Five')).toBeVisible();
		await dialog.getByRole('button', { name: '削除する' }).click();

		await vi.waitFor(() => expect(goto).toHaveBeenCalledWith('/projects'));
		const [url, init] = fetchSpy.mock.calls[0];
		expect(url).toBe('/projects?/delete');
		const body = init?.body;
		expect(body).toBeInstanceOf(FormData);
		expect(body instanceof FormData && body.get('projectId')).toBe('5');
		const cancel = vi.fn();
		const hook = navigationHooks.beforeNavigate;
		if (!hook) throw new Error('beforeNavigate is not registered');
		hook({ type: 'goto', cancel });
		expect(cancel).not.toHaveBeenCalled();
	});

	it('keeps the project and shows the server message when deletion fails', async () => {
		const fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(
				actionResponse({ type: 'error', status: 500, error: { message: 'boom' } })
			);
		onTestFinished(() => fetchSpy.mockRestore());
		await renderProjectPage(createProject({ id: 5, name: 'Project Five', dbmlContent: '' }));

		await page.getByRole('button', { name: 'プロジェクトを削除' }).click();
		const dialog = page.getByRole('dialog', { name: 'プロジェクトを削除' });
		await dialog.getByRole('button', { name: '削除する' }).click();

		await expect.element(dialog.getByRole('alert')).toBeVisible();
		expect(goto).not.toHaveBeenCalled();
	});
});
