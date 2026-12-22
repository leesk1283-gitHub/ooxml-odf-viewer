import { ZipHandler, type ZipNode } from '../utils/zipHandler';
import { BaseEditor } from './baseEditor';
import * as monaco from 'monaco-editor';
import { getCommonEditorOptions } from '../lib/monaco';
import { FILE_EXTENSIONS } from '../const/constants';

const BASE_FONT_SIZE = 14;
const ZOOM_LEVELS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const ZOOM_STORAGE_KEY = 'ooxml-viewer-zoom';

/**
 * Editor for single file mode
 * Extends BaseEditor with single EditorView
 */
export class Editor extends BaseEditor {
    private contentArea: HTMLElement;
    private pathDisplay: HTMLElement;
    private saveBtn: HTMLButtonElement;
    private emptyState: HTMLElement;
    private editorContainer: HTMLElement;
    private zoomInBtn: HTMLButtonElement;
    private zoomOutBtn: HTMLButtonElement;
    private zoomResetBtn: HTMLButtonElement;

    private zoom = 1;
    private previewImage: HTMLImageElement | null = null;

    private currentNode: ZipNode | null = null;
    private editor: monaco.editor.IStandaloneCodeEditor | null = null;
    private hoverProvider: monaco.IDisposable | null = null;
    private changeListener: monaco.IDisposable | null = null;

    constructor(zipHandler: ZipHandler, onHoverTarget: (path: string | null) => void) {
        super(zipHandler, onHoverTarget);

        this.contentArea = document.getElementById('editor-content')!;
        this.pathDisplay = document.getElementById('current-path')!;
        this.saveBtn = document.getElementById('btn-save') as HTMLButtonElement;
        this.emptyState = document.getElementById('empty-state')!;
        this.editorContainer = document.getElementById('editor-container')!;

        this.zoomInBtn = document.getElementById('btn-zoom-in') as HTMLButtonElement;
        this.zoomOutBtn = document.getElementById('btn-zoom-out') as HTMLButtonElement;
        this.zoomResetBtn = document.getElementById('btn-zoom-reset') as HTMLButtonElement;

        this.zoom = this.loadZoom();

        this.saveBtn.addEventListener('click', () => this.save());
        this.zoomInBtn.addEventListener('click', () => this.stepZoom(1));
        this.zoomOutBtn.addEventListener('click', () => this.stepZoom(-1));
        this.zoomResetBtn.addEventListener('click', () => this.setZoom(1));

        this.updateToolbarState();
    }

    /**
     * Open Monaco's find widget (same as Ctrl/Cmd+F inside the editor).
     * Returns false when no text file is open.
     */
    openFind(): boolean {
        if (!this.editor) return false;
        this.editor.focus();
        this.editor.getAction('actions.find')?.run();
        return true;
    }

    private stepZoom(direction: 1 | -1) {
        const current = this.zoom;
        const next = direction > 0
            ? ZOOM_LEVELS.find(level => level > current + 0.001)
            : [...ZOOM_LEVELS].reverse().find(level => level < current - 0.001);
        if (next !== undefined) {
            this.setZoom(next);
        }
    }

    private setZoom(zoom: number) {
        const min = ZOOM_LEVELS[0];
        const max = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
        this.zoom = Math.min(max, Math.max(min, zoom));
        this.saveZoom();
        this.applyZoom();
        this.updateToolbarState();
    }

    private applyZoom() {
        if (this.editor) {
            this.editor.updateOptions({ fontSize: Math.round(BASE_FONT_SIZE * this.zoom) });
        }
        if (this.previewImage) {
            this.applyImageZoom(this.previewImage);
        }
    }

    private applyImageZoom(img: HTMLImageElement) {
        if (!img.naturalWidth) return;
        if (this.zoom === 1) {
            // Default: fit to the editor area
            img.style.width = '';
            img.style.maxWidth = '';
            img.style.maxHeight = '';
            return;
        }
        const area = this.contentArea.getBoundingClientRect();
        const fitScale = Math.min(
            1,
            (area.width - 32) / img.naturalWidth,
            (area.height - 32) / img.naturalHeight
        );
        const baseWidth = img.naturalWidth * Math.max(fitScale, 0.01);
        img.style.maxWidth = 'none';
        img.style.maxHeight = 'none';
        img.style.width = `${Math.round(baseWidth * this.zoom)}px`;
    }

    private updateToolbarState() {
        const hasContent = !!this.editor || !!this.previewImage;
        this.zoomInBtn.disabled = !hasContent || this.zoom >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
        this.zoomOutBtn.disabled = !hasContent || this.zoom <= ZOOM_LEVELS[0];
        this.zoomResetBtn.disabled = !hasContent;
        this.zoomResetBtn.textContent = `${Math.round(this.zoom * 100)}%`;
    }

    private loadZoom(): number {
        try {
            const stored = Number(localStorage.getItem(ZOOM_STORAGE_KEY));
            if (stored && ZOOM_LEVELS.includes(stored)) return stored;
        } catch {
            // localStorage may be unavailable
        }
        return 1;
    }

    private saveZoom() {
        try {
            localStorage.setItem(ZOOM_STORAGE_KEY, String(this.zoom));
        } catch {
            // ignore
        }
    }

    async loadFile(node: ZipNode) {
        this.currentNode = node;
        this.pathDisplay.textContent = node.path;
        this.emptyState.classList.add('hidden');
        this.editorContainer.classList.remove('hidden');
        this.contentArea.innerHTML = '<div style="color: #9ca3af; text-align: center; margin-top: 20px;">Loading...</div>';
        this.saveBtn.disabled = true;

        if (this.editor) {
            this.editor.dispose();
            this.editor = null;
        }
        if (this.hoverProvider) {
            this.hoverProvider.dispose();
            this.hoverProvider = null;
        }
        if (this.changeListener) {
            this.changeListener.dispose();
            this.changeListener = null;
        }
        this.previewImage = null;
        this.updateToolbarState();

        try {
            const isXmlFile = FILE_EXTENSIONS.XML.some(ext => node.name.endsWith(ext));

            // Load relationships if it's an XML file
            if (isXmlFile) {
                await this.loadRelsFile(node.path);
            }

            const data = await this.zipHandler.getFileContent(node.path);
            this.contentArea.innerHTML = '';

            if (typeof data === 'string') {
                await this.loadTextFile(data, isXmlFile);
            } else {
                this.loadImageFile(data);
            }
        } catch (error) {
            console.error(error);
            this.contentArea.innerHTML = '<div style="color: red; text-align: center; margin-top: 20px;">Error loading file</div>';
        }
    }

    private async loadTextFile(content: string, isXmlFile: boolean) {
        let displayContent = content;

        // Format XML
        if (isXmlFile) {
            displayContent = this.formatXml(content);
        }

        // Create a fresh wrapper div to prevent event listener accumulation on contentArea.
        // Monaco internally adds keyboard/mouse listeners to the container element,
        // and dispose() may not fully remove them. By using a disposable wrapper,
        // innerHTML='' on contentArea will destroy the wrapper along with all its listeners.
        const wrapper = document.createElement('div');
        wrapper.style.width = '100%';
        wrapper.style.height = '100%';
        this.contentArea.appendChild(wrapper);

        this.editor = monaco.editor.create(wrapper, {
            value: displayContent,
            ...getCommonEditorOptions(),
            fontSize: Math.round(BASE_FONT_SIZE * this.zoom)
        });
        this.updateToolbarState();

        // Register rId hover tooltip
        this.hoverProvider = this.createHoverProvider(this.editor, this.relsMap);

        // Enable save button on edit
        this.changeListener = this.editor.onDidChangeModelContent(() => {
            this.saveBtn.disabled = false;
        });

        // Ctrl/Cmd+S to save
        this.editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
            this.save();
        });

        // Move focus into the editor so Ctrl/Cmd+F opens Monaco's find widget
        // instead of the browser's page search
        this.editor.focus();
    }

    private loadImageFile(data: Blob) {
        const url = URL.createObjectURL(data);
        const img = document.createElement('img');
        img.src = url;
        img.className = 'preview-image';
        img.addEventListener('load', () => this.applyImageZoom(img));

        // Scrollable wrapper so zoomed-in images can be panned
        const wrapper = document.createElement('div');
        wrapper.className = 'preview-image-wrapper';
        wrapper.appendChild(img);
        this.contentArea.appendChild(wrapper);

        this.previewImage = img;
        this.updateToolbarState();
    }

    async save() {
        if (!this.currentNode || !this.editor) return;

        const contentToSave = this.editor.getValue();

        try {
            await this.zipHandler.updateFile(this.currentNode.path, contentToSave);
            this.saveBtn.disabled = true;
            alert('Saved internally!');
        } catch (error) {
            console.error(error);
            alert('Failed to save');
        }
    }

    reset() {
        this.currentNode = null;
        if (this.editor) {
            this.editor.dispose();
            this.editor = null;
        }
        if (this.hoverProvider) {
            this.hoverProvider.dispose();
            this.hoverProvider = null;
        }
        if (this.changeListener) {
            this.changeListener.dispose();
            this.changeListener = null;
        }
        this.previewImage = null;
        this.updateToolbarState();
        this.emptyState.classList.remove('hidden');
        this.editorContainer.classList.add('hidden');
    }

    getCurrentFilePath(): string | null {
        return this.currentNode ? this.currentNode.path : null;
    }
}
