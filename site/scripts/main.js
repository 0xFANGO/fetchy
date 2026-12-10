import {initI18n, t} from './i18n.js';
import {initRelease} from './release.js';

function initShowcaseTabs() {
	const tabs = Array.from(document.querySelectorAll('.showcase-tab[data-tab]'));
	const panels = Array.from(document.querySelectorAll('.showcase-panel[data-panel]'));
	if (!tabs.length || !panels.length) return;

	function activate(tabId, {focus = false} = {}) {
		for (const tab of tabs) {
			const selected = tab.getAttribute('data-tab') === tabId;
			tab.setAttribute('aria-selected', selected ? 'true' : 'false');
			tab.tabIndex = selected ? 0 : -1;
			if (selected && focus) tab.focus();
		}
		for (const panel of panels) {
			panel.hidden = panel.getAttribute('data-panel') !== tabId;
		}
	}

	for (const [index, tab] of tabs.entries()) {
		tab.addEventListener('click', () => {
			const id = tab.getAttribute('data-tab');
			if (id) activate(id);
		});

		tab.addEventListener('keydown', (event) => {
			let nextIndex = -1;
			if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
			else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
			else if (event.key === 'Home') nextIndex = 0;
			else if (event.key === 'End') nextIndex = tabs.length - 1;

			if (nextIndex >= 0) {
				event.preventDefault();
				const nextId = tabs[nextIndex].getAttribute('data-tab');
				if (nextId) activate(nextId, {focus: true});
			}
		});
	}

	for (const img of document.querySelectorAll('.showcase-shot')) {
		const fallback = img.nextElementSibling;
		const showFallback = () => {
			img.hidden = true;
			if (fallback) fallback.hidden = false;
		};
		const showImage = () => {
			img.hidden = false;
			if (fallback) fallback.hidden = true;
		};

		img.addEventListener('error', showFallback);
		img.addEventListener('load', () => {
			if (img.naturalWidth > 0) showImage();
		});

		if (img.dataset.failed === '1' || (img.complete && img.naturalWidth === 0)) {
			showFallback();
		}
	}
}

async function copyText(text) {
	if (navigator.clipboard && window.isSecureContext) {
		await navigator.clipboard.writeText(text);
		return;
	}
	const textarea = document.createElement('textarea');
	textarea.value = text;
	textarea.style.position = 'fixed';
	textarea.style.opacity = '0';
	document.body.append(textarea);
	textarea.select();
	document.execCommand('copy');
	textarea.remove();
}

function initCopyButtons() {
	for (const btn of document.querySelectorAll('[data-copy-target]')) {
		btn.addEventListener('click', async () => {
			const id = btn.getAttribute('data-copy-target');
			const target = id ? document.getElementById(id) : null;
			if (!target) return;
			try {
				await copyText(target.textContent.trim());
				btn.textContent = t('copiedLabel');
				window.setTimeout(() => {
					btn.textContent = t('copyLabel');
				}, 1600);
			} catch {
				// Ignore clipboard errors
			}
		});
	}
}

initI18n();
initShowcaseTabs();
initCopyButtons();
initRelease();
