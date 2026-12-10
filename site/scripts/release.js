import {t} from './i18n.js';

const REPO = '0xFANGO/fetchy';
const API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;
const ALLOWED_DOWNLOAD_RE =
	/^https:\/\/github\.com\/0xFANGO\/fetchy\/releases\/download\/[^/\s]+\/[^/\s]+$/;
const ALLOWED_RELEASE_PAGE_RE = /^https:\/\/github\.com\/0xFANGO\/fetchy\/releases\/tag\/[^/\s]+$/;

const CACHE_KEY = 'fetchy-release-cache-v2';
const CACHE_TTL_MS = 15 * 60 * 1000;

let latestRelease = null;

function safeDownloadUrl(url) {
	return typeof url === 'string' && ALLOWED_DOWNLOAD_RE.test(url) ? url : null;
}

function safeReleasePageUrl(url) {
	return typeof url === 'string' && ALLOWED_RELEASE_PAGE_RE.test(url) ? url : RELEASES_URL;
}

function formatBytes(bytes) {
	if (!Number.isFinite(bytes) || bytes <= 0) return '';
	const mb = bytes / (1024 * 1024);
	if (mb >= 1) return `${mb.toFixed(1)} MB`;
	return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function matchDmgAsset(assets) {
	return (
		assets.find((a) => /^(fetchy|Fetchy).*arm64.*\.dmg$/i.test(a.name)) ||
		assets.find((a) => /^(fetchy|Fetchy).*\.dmg$/i.test(a.name)) ||
		assets.find((a) => /^fetchy-macos-arm64-.*\.zip$/i.test(a.name)) ||
		null
	);
}

function matchExtAsset(assets) {
	return assets.find((a) => /^fetchy-extension-.*\.zip$/i.test(a.name)) || null;
}

function readCache({allowStale = false} = {}) {
	try {
		const raw = window.localStorage.getItem(CACHE_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed.ts !== 'number' || !parsed.data) return null;
		if (!allowStale && Date.now() - parsed.ts > CACHE_TTL_MS) return null;
		return parsed.data;
	} catch {
		return null;
	}
}

function writeCache(data) {
	try {
		window.localStorage.setItem(CACHE_KEY, JSON.stringify({ts: Date.now(), data}));
	} catch {
		// Ignore quota or private browsing errors
	}
}

async function fetchLatestRelease() {
	const cached = readCache();
	if (cached) return cached;

	try {
		const response = await fetch(API_URL, {
			headers: {Accept: 'application/vnd.github+json'},
		});
		if (!response.ok) {
			throw new Error(`GitHub API HTTP ${response.status}`);
		}
		const data = await response.json();
		writeCache(data);
		return data;
	} catch (err) {
		const stale = readCache({allowStale: true});
		if (stale) return stale;
		throw err;
	}
}

function renderRelease() {
	const macBtn = document.getElementById('cta-mac');
	const macLabel = document.getElementById('cta-mac-label');
	const macMeta = document.getElementById('cta-mac-meta');
	const extLink = document.getElementById('ext-download-link');

	if (!macBtn || !macLabel || !macMeta) return;
	macLabel.textContent = t('ctaMac');

	if (!latestRelease) {
		macBtn.setAttribute('href', RELEASES_URL);
		macBtn.removeAttribute('download');
		macMeta.hidden = true;
		if (extLink) {
			extLink.setAttribute('href', RELEASES_URL);
			extLink.removeAttribute('download');
		}
		return;
	}

	const tag = typeof latestRelease.tag_name === 'string' ? latestRelease.tag_name.trim() : '';
	const assets = Array.isArray(latestRelease.assets) ? latestRelease.assets : [];
	const macAsset = matchDmgAsset(assets);
	const macUrl = macAsset ? safeDownloadUrl(macAsset.browser_download_url) : null;

	if (macAsset && macUrl) {
		macBtn.setAttribute('href', macUrl);
		macBtn.setAttribute('download', macAsset.name);
		const sizeText = formatBytes(macAsset.size);
		const parts = [tag, sizeText].filter(Boolean);
		if (parts.length) {
			macMeta.textContent = parts.join(' · ');
			macMeta.hidden = false;
		} else {
			macMeta.hidden = true;
		}
	} else {
		macBtn.setAttribute('href', safeReleasePageUrl(latestRelease.html_url));
		macBtn.removeAttribute('download');
		macMeta.hidden = true;
	}

	if (extLink) {
		const extAsset = matchExtAsset(assets);
		const extUrl = extAsset ? safeDownloadUrl(extAsset.browser_download_url) : null;
		if (extAsset && extUrl) {
			extLink.setAttribute('href', extUrl);
			extLink.setAttribute('download', extAsset.name);
		} else {
			extLink.setAttribute('href', safeReleasePageUrl(latestRelease.html_url));
			extLink.removeAttribute('download');
		}
	}
}

export function initRelease() {
	renderRelease();
	window.addEventListener('fetchy:langchange', renderRelease);

	fetchLatestRelease()
		.then((release) => {
			latestRelease = release;
			renderRelease();
		})
		.catch(() => {
			latestRelease = null;
			renderRelease();
		});
}
