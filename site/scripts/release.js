import {getLang, t} from './i18n.js';

const REPO = '0xFANGO/fetchy';
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const ALLOWED_DOWNLOAD_RE =
	/^https:\/\/github\.com\/0xFANGO\/fetchy\/releases\/download\/[^/\s]+\/[^/\s]+$/;
const ALLOWED_RELEASE_PAGE_RE = /^https:\/\/github\.com\/0xFANGO\/fetchy\/releases\/tag\/[^/\s]+$/;

function safeDownloadUrl(url) {
	return typeof url === 'string' && ALLOWED_DOWNLOAD_RE.test(url) ? url : null;
}

function safeReleasePageUrl(url) {
	return typeof url === 'string' && ALLOWED_RELEASE_PAGE_RE.test(url) ? url : RELEASES_URL;
}

const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;
const CACHE_KEY = 'fetchy-release-cache-v1';
const CACHE_TTL_MS = 15 * 60 * 1000;

let latestState = {mode: 'loading', release: null};

function formatBytes(bytes) {
	if (!Number.isFinite(bytes) || bytes <= 0) return '';
	const mb = bytes / (1024 * 1024);
	if (mb >= 1) return `${mb.toFixed(1)} MB`;
	return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function formatDate(iso) {
	if (!iso) return '';
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return '';
	return date.toLocaleDateString(getLang() === 'zh' ? 'zh-CN' : 'en-US', {
		year: 'numeric',
		month: 'short',
		day: 'numeric',
	});
}

function matchMacAsset(assets) {
	return (
		assets.find((a) => /^(fetchy|Fetchy).*macos.*arm64.*\.dmg$/i.test(a.name)) ||
		assets.find((a) => /^(fetchy|Fetchy).*\.dmg$/i.test(a.name)) ||
		assets.find((a) => /^fetchy-macos-arm64-.*\.zip$/i.test(a.name)) ||
		null
	);
}

function matchExtAsset(assets) {
	return assets.find((a) => /^fetchy-extension-.*\.zip$/i.test(a.name)) || null;
}

function extractSha256(asset, releaseBody) {
	if (!asset) return null;
	if (typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')) {
		const hex = asset.digest.slice('sha256:'.length).trim();
		if (/^[0-9a-f]{64}$/i.test(hex)) return hex.toLowerCase();
	}
	if (typeof releaseBody !== 'string' || !releaseBody) return null;
	const escapedName = asset.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const re = new RegExp(`([0-9a-f]{64})\\s+\\*?${escapedName}\\b`, 'i');
	const match = releaseBody.match(re);
	return match ? match[1].toLowerCase() : null;
}

function readCache() {
	try {
		const raw = window.localStorage.getItem(CACHE_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed.ts !== 'number' || !parsed.data) return null;
		if (Date.now() - parsed.ts > CACHE_TTL_MS) return null;
		return parsed.data;
	} catch {
		return null;
	}
}

function writeCache(data) {
	try {
		window.localStorage.setItem(CACHE_KEY, JSON.stringify({ts: Date.now(), data}));
	} catch {
		// Ignore storage quota / private mode failures
	}
}

async function fetchLatestRelease() {
	const cached = readCache();
	if (cached) return cached;

	const response = await fetch(API_URL, {
		headers: {Accept: 'application/vnd.github+json'},
	});
	if (!response.ok) {
		throw new Error(`GitHub API HTTP ${response.status}`);
	}
	const data = await response.json();
	writeCache(data);
	return data;
}

function renderRelease() {
	const pillEl = document.getElementById('release-pill-text');
	const macBtn = document.getElementById('cta-mac');
	const macLabel = document.getElementById('cta-mac-label');
	const macMeta = document.getElementById('cta-mac-meta');
	const extBtn = document.getElementById('cta-ext');
	const extLabel = document.getElementById('cta-ext-label');
	const extMeta = document.getElementById('cta-ext-meta');
	const noticeEl = document.getElementById('release-notice');
	const shaChip = document.getElementById('sha-chip');
	const shaText = document.getElementById('sha-chip-text');
	const notesBox = document.getElementById('release-notes-box');
	const notesBody = document.getElementById('release-notes-body');
	const verifyCmd = document.getElementById('gk-verify-cmd');

	if (!pillEl || !macBtn || !extBtn) return;

	if (latestState.mode === 'loading') {
		pillEl.textContent = t('pillLoading');
		return;
	}

	if (latestState.mode === 'offline' || !latestState.release) {
		pillEl.textContent = t('pillFallback');
		macBtn.setAttribute('href', RELEASES_URL);
		macBtn.removeAttribute('download');
		macLabel.textContent = t('ctaMacFallback');
		macMeta.textContent = 'GitHub';
		macMeta.hidden = false;

		extBtn.setAttribute('href', RELEASES_URL);
		extBtn.removeAttribute('download');
		extLabel.textContent = t('ctaExtFallback');
		extMeta.hidden = true;

		noticeEl.textContent = t('noticeOffline');
		noticeEl.hidden = false;
		shaChip.hidden = true;
		notesBox.hidden = true;
		return;
	}

	const release = latestState.release;
	const tag = release.tag_name || 'latest';
	const dateText = formatDate(release.published_at);
	const assets = Array.isArray(release.assets) ? release.assets : [];
	const macAsset = matchMacAsset(assets);
	const extAsset = matchExtAsset(assets);
	const primaryAsset = macAsset || extAsset;
	const sha256 = extractSha256(primaryAsset, release.body || '');

	pillEl.innerHTML = '';
	const tagSpan = document.createElement('span');
	tagSpan.className = 'mono';
	tagSpan.textContent = tag;
	pillEl.append(tagSpan);
	if (dateText) {
		pillEl.append(` · ${t('pillReleased')} ${dateText}`);
	}

	const macDownloadUrl = macAsset ? safeDownloadUrl(macAsset.browser_download_url) : null;
	const extDownloadUrl = extAsset ? safeDownloadUrl(extAsset.browser_download_url) : null;

	if (macAsset && macDownloadUrl) {
		// State 1: Dual-asset release (v0.4.0+ with macOS DMG/ZIP)
		macBtn.setAttribute('href', macDownloadUrl);
		macBtn.setAttribute('download', macAsset.name);
		macLabel.textContent = t('ctaMacDownload');
		const sizeText = formatBytes(macAsset.size);
		const extTag = macAsset.name.toLowerCase().endsWith('.dmg') ? 'DMG' : 'ZIP';
		macMeta.textContent = sizeText ? `${extTag} · ${sizeText}` : extTag;
		macMeta.hidden = false;
		noticeEl.hidden = true;
	} else {
		// State 2: Pre-desktop release (e.g. v0.3.1 extension-only)
		macBtn.setAttribute('href', '#install');
		macBtn.removeAttribute('download');
		macLabel.textContent = t('ctaMacBuild');
		macMeta.textContent = 'Source';
		macMeta.hidden = false;
		noticeEl.textContent = t('noticePreDesktop', {version: tag});
		noticeEl.hidden = false;
	}

	if (extAsset && extDownloadUrl) {
		extBtn.setAttribute('href', extDownloadUrl);
		extBtn.setAttribute('download', extAsset.name);
		extLabel.textContent = t('ctaExtDownload');
		const extSize = formatBytes(extAsset.size);
		extMeta.textContent = extSize ? `ZIP · ${extSize}` : 'ZIP';
		extMeta.hidden = false;
	} else {
		extBtn.setAttribute('href', safeReleasePageUrl(release.html_url));
		extBtn.removeAttribute('download');
		extLabel.textContent = t('ctaExtFallback');
		extMeta.hidden = true;
	}

	if (sha256 && primaryAsset) {
		shaChip.hidden = false;
		shaChip.dataset.sha = sha256;
		shaText.textContent = `${t('shaCopy')}: ${sha256.slice(0, 12)}…`;
	} else {
		shaChip.hidden = true;
	}

	if (verifyCmd) {
		const macSha = extractSha256(macAsset, release.body || '');
		const safeName =
			macAsset && /^[A-Za-z0-9._-]+$/.test(macAsset.name)
				? macAsset.name
				: `Fetchy-${tag.replace(/[^0-9A-Za-z.-]/g, '').replace(/^v/, '') || '0.4.0'}-arm64.dmg`;
		if (macAsset && macDownloadUrl && macSha) {
			verifyCmd.textContent = `printf '%s  %s\n' '${macSha}' '${safeName}' | shasum -a 256 -c - && xattr -dr com.apple.quarantine /Applications/Fetchy.app`;
		} else {
			verifyCmd.textContent = `shasum -a 256 ${safeName}\n# Compare the digest with SHA256SUMS.txt on GitHub Releases before clearing quarantine`;
		}
	}

	const cleanNotes = (release.body || '').trim();
	if (cleanNotes) {
		notesBody.textContent = cleanNotes;
		notesBox.hidden = false;
	} else {
		notesBox.hidden = true;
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

function wireCopyControls() {
	const shaChip = document.getElementById('sha-chip');
	const shaText = document.getElementById('sha-chip-text');
	if (shaChip && shaText) {
		shaChip.addEventListener('click', async () => {
			const sha = shaChip.dataset.sha;
			if (!sha) return;
			try {
				await copyText(sha);
				shaText.textContent = t('shaCopied');
				window.setTimeout(() => {
					shaText.textContent = `${t('shaCopy')}: ${sha.slice(0, 12)}…`;
				}, 1800);
			} catch {
				// Ignore clipboard failure
			}
		});
	}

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
				// Ignore clipboard failure
			}
		});
	}
}

export function initRelease() {
	wireCopyControls();
	renderRelease();

	window.addEventListener('fetchy:langchange', () => {
		renderRelease();
		for (const btn of document.querySelectorAll('[data-copy-target]')) {
			btn.textContent = t('copyLabel');
		}
	});

	fetchLatestRelease()
		.then((release) => {
			latestState = {mode: 'live', release};
			renderRelease();
		})
		.catch(() => {
			latestState = {mode: 'offline', release: null};
			renderRelease();
		});
}
