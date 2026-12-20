import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync} from 'node:fs';
import {createServer} from 'node:http';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {Readable} from 'node:stream';
import {captureArchivePage} from '../extension/capture-page.mjs';
import {getOne} from '../bin/get.mjs';
import {captureWithSession, samePost} from '../bin/desktop.mjs';
import {LibraryBridge} from '../native/library-bridge.mjs';
import {searchLibrary} from '../src/library/index.mjs';
import {fetchPostPage, parsePostPage} from '../src/library/post-pages.mjs';
import {browserPostTarget} from '../src/sites/page-posts.mjs';
import xSite, {parseXArticle} from '../src/sites/x.mjs';
import {normalizeUrl} from '../src/urls.mjs';
import {runProcess} from '../src/process.mjs';

const chrome = [
	process.env.FETCHY_TEST_CHROME,
	'/usr/bin/google-chrome',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((file) => file && existsSync(file));

// Lightweight DOM tree helper so captureArchivePage X logic is always tested even without Chrome.
class MiniElement {
	constructor(tag, attrs = {}, children = []) {
		this.nodeType = 1;
		this.tagName = tag.toUpperCase();
		this.attrs = {};
		for (const [k, v] of Object.entries(attrs)) {
			this.attrs[k.toLowerCase()] = String(v);
		}
		this.parentElement = null;
		this.childNodes = [];
		for (const child of children) this.append(child);
	}
	append(child) {
		if (typeof child === 'string') {
			this.childNodes.push({nodeType: 3, textContent: child});
		} else if (child) {
			child.parentElement = this;
			this.childNodes.push(child);
		}
		return this;
	}
	get href() {
		return this.attrs.href || '';
	}
	get src() {
		return this.attrs.src || '';
	}
	get currentSrc() {
		return this.attrs.src || '';
	}
	get textContent() {
		return this.childNodes.map((c) => c.textContent || '').join('');
	}
	get innerText() {
		return this.textContent;
	}
	getAttribute(name) {
		const key = name.toLowerCase();
		return Object.hasOwn(this.attrs, key) ? this.attrs[key] : null;
	}
	setAttribute(name, value) {
		this.attrs[name.toLowerCase()] = String(value);
	}
	getBoundingClientRect() {
		return {top: 10, bottom: 300, left: 0, right: 600, width: 600, height: 290};
	}
	matches(selector) {
		return selector
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean)
			.some((part) => matchSimpleChain(this, part));
	}
	closest(selector) {
		for (let cur = this; cur; cur = cur.parentElement) {
			if (cur.matches(selector)) return cur;
		}
		return null;
	}
	querySelectorAll(selector) {
		const out = [];
		const walk = (node) => {
			for (const child of node.childNodes) {
				if (child.nodeType !== 1) continue;
				if (child.matches(selector)) out.push(child);
				walk(child);
			}
		};
		walk(this);
		return out;
	}
	querySelector(selector) {
		return this.querySelectorAll(selector)[0] || null;
	}
}

function matchSingleSelector(el, token) {
	if (!el || el.nodeType !== 1) return false;
	let rest = token.trim();
	const tagMatch = /^([a-z][a-z0-9-]*)/i.exec(rest);
	if (tagMatch) {
		if (el.tagName !== tagMatch[1].toUpperCase()) return false;
		rest = rest.slice(tagMatch[0].length);
	}
	while (rest.length) {
		if (rest.startsWith('.')) {
			const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
			if (!m) return false;
			const classes = (el.attrs.class || '').split(/\s+/).filter(Boolean);
			if (!classes.includes(m[1])) return false;
			rest = rest.slice(m[0].length);
			continue;
		}
		if (rest.startsWith('[')) {
			const m = /^\[([a-zA-Z0-9_-]+)(?:(\^|\*)?=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest);
			if (!m) return false;
			const attrName = m[1].toLowerCase();
			const op = m[2] || '';
			const expected = m[3] ?? m[4] ?? m[5];
			const actual = el.getAttribute(attrName);
			if (actual === null) return false;
			if (expected !== undefined) {
				if (op === '^') {
					if (!actual.startsWith(expected)) return false;
				} else if (op === '*') {
					if (!actual.includes(expected)) return false;
				} else if (actual !== expected) {
					return false;
				}
			}
			rest = rest.slice(m[0].length);
			continue;
		}
		return false;
	}
	return true;
}

function matchSimpleChain(el, chain) {
	const parts = chain.trim().split(/\s+/);
	if (!matchSingleSelector(el, parts[parts.length - 1])) return false;
	let cur = el.parentElement;
	for (let i = parts.length - 2; i >= 0; i--) {
		let matched = false;
		while (cur) {
			if (matchSingleSelector(cur, parts[i])) {
				matched = true;
				cur = cur.parentElement;
				break;
			}
			cur = cur.parentElement;
		}
		if (!matched) return false;
	}
	return true;
}

const el = (tag, attrs, children) => new MiniElement(tag, attrs, children);

function runCapture(href, root) {
	const doc = {
		title: 'X',
		querySelector: (s) => (root.matches(s) ? root : root.querySelector(s)),
		querySelectorAll: (s) => [...(root.matches(s) ? [root] : []), ...root.querySelectorAll(s)],
	};
	return vm.runInNewContext('(' + captureArchivePage.toString() + ')(false)', {
		URL,
		URLSearchParams,
		location: {href},
		document: doc,
		window: {innerHeight: 900, innerWidth: 1200},
	});
}

test('X Article URLs route through browserPostTarget without altering x.mjs video contracts', () => {
	const id = '1890123456789012345';
	for (const input of [
		`https://x.com/alice/article/${id}`,
		`https://www.x.com/alice/articles/${id}/?s=20&t=track`,
		`https://twitter.com/i/article/${id}`,
		`https://www.twitter.com/i/articles/${id}`,
		`https://x.com/i/web/article/${id}`,
	]) {
		const u = new URL(input);
		const target = browserPostTarget(u);
		assert.equal(target?.platform, 'x', input);
		assert.equal(target?.id, id, input);
		assert.equal(target?.pageOnly, true, input);
		assert.equal(new URL(target.url).hostname, 'x.com');
		assert.equal(new URL(target.url).search, '');
		assert.ok(parseXArticle(u));
		// Video-only normalizeUrl still rejects article routes.
		assert.throws(() => normalizeUrl(input), {code: 'invalid_url'});
	}

	// Status routes remain video targets in x.mjs and not pageOnly in browserPostTarget.
	const statusUrl = `https://x.com/alice/status/${id}`;
	assert.equal(browserPostTarget(new URL(statusUrl)), undefined);
	const statusTarget = normalizeUrl(statusUrl);
	assert.equal(statusTarget.id, id);
	assert.equal(xSite.matchesSource(statusTarget, {display_id: id, id: '99887766'}), true);
	assert.equal(xSite.matchesSource(statusTarget, {display_id: 'other', id: '99887766'}), false);

	// Spoofed hosts and non-article paths are rejected.
	for (const bad of [
		`https://x.com.evil.example/i/article/${id}`,
		'https://x.com/i/bookmarks',
		'https://x.com/alice/article/not-a-number',
	]) {
		assert.equal(browserPostTarget(new URL(bad)), undefined, bad);
	}

	// samePost allows X article <-> status redirects for the same ID, rejects mismatches.
	assert.equal(
		samePost(`https://x.com/i/article/${id}`, `https://x.com/alice/article/${id}`, {
			platform: 'x',
			id,
		}),
		true,
	);
	assert.equal(
		samePost(`https://x.com/i/article/${id}`, `https://x.com/alice/status/${id}`, {
			platform: 'x',
			id,
		}),
		true,
	);
	assert.equal(
		samePost(`https://x.com/i/article/${id}`, 'https://x.com/alice/article/999', {
			platform: 'x',
			id,
		}),
		false,
	);
	assert.equal(
		samePost(`https://x.com/i/article/${id}`, `https://x.com.evil.test/i/article/${id}`, {
			platform: 'x',
			id,
		}),
		false,
	);
});

test('captureArchivePage extracts standalone X Articles with modern selectors, Markdown and high-res pbs.twimg.com images', () => {
	const id = '1890123456789012345';
	for (const href of [
		`https://x.com/i/article/${id}`,
		`https://x.com/i/articles/${id}`,
		`https://x.com/alice/article/${id}`,
	]) {
		const dom = el('main', {'data-testid': 'primaryColumn'}, [
			el('div', {'data-testid': 'User-Name'}, ['Alice Writer\n@alice · 2h']),
			el('div', {'data-testid': 'UserAvatar-Container-alice'}, [
				el('img', {src: 'https://pbs.twimg.com/profile_images/1/avatar.jpg'}),
			]),
			el('div', {'data-testid': 'twitterArticleReadView'}, [
				el('div', {'data-testid': 'twitter-article-title'}, ['Deep Systems Architecture']),
				el('div', {'data-testid': 'article-cover-image'}, [
					el('img', {
						src: 'https://pbs.twimg.com/media/CoverImg1?format=jpg&name=medium',
						alt: 'Cover',
					}),
				]),
				el('div', {'data-testid': 'twitterArticleRichTextView'}, [
					el('div', {'data-testid': 'longformRichTextComponent'}, [
						el('div', {class: 'public-DraftStyleDefault-block'}, [
							'Opening paragraph with ',
							el('a', {href: 'https://example.org/spec'}, ['the spec']),
							'.',
						]),
						el('h2', {}, ['Key Findings']),
						el('blockquote', {}, ['Measure end to end.']),
						el('ul', {}, [el('li', {}, ['Point one']), el('li', {}, ['Point two'])]),
						el('div', {'data-testid': 'tweetPhoto'}, [
							el('img', {
								src: 'https://pbs.twimg.com/media/InlineImg2?format=webp&name=900x900',
								alt: 'Diagram',
							}),
						]),
						el('img', {src: 'https://pbs.twimg.com/emoji/v2/svg/1f680.png'}),
						el('p', {}, ['Closing paragraph.']),
					]),
				]),
			]),
		]);

		const snap = runCapture(href, dom);
		assert.equal(snap.type, 'post', href);
		assert.equal(snap.entry.platform, 'x');
		assert.equal(snap.entry.id, id);
		assert.equal(snap.entry.kind, 'article');
		assert.equal(snap.entry.mediaHint, 'article');
		assert.equal(snap.entry.title, 'Deep Systems Architecture');
		assert.equal(snap.entry.author, 'Alice Writer @alice');
		assert.equal(snap.entry.bodyFormat, 'markdown');
		assert.equal(snap.entry.bodyComplete, true);
		assert.match(
			snap.entry.body,
			/Opening paragraph with \[the spec\]\(https:\/\/example\.org\/spec\)\./,
		);
		assert.match(snap.entry.body, /## Key Findings/);
		assert.match(snap.entry.body, /> Measure end to end\./);
		assert.match(snap.entry.body, /- Point one\n- Point two/);
		assert.match(snap.entry.body, /Closing paragraph\./);
		assert.doesNotMatch(snap.entry.body, /^Deep Systems Architecture/);
		assert.deepEqual(
			Array.from(snap.entry.attachments, (a) => a.url),
			[
				'https://pbs.twimg.com/media/CoverImg1?format=jpg&name=orig',
				'https://pbs.twimg.com/media/InlineImg2?format=webp&name=orig',
			],
		);
		assert.equal(snap.entry.cover, 'https://pbs.twimg.com/media/CoverImg1?format=jpg&name=orig');
	}

	// Empty unhydrated X Article shell returns source_not_ready instead of an empty post shell.
	const emptyDom = el('main', {'data-testid': 'primaryColumn'}, [
		el('div', {'data-testid': 'twitterArticleReadView'}, []),
	]);
	const emptySnap = runCapture(`https://x.com/i/article/${id}`, emptyDom);
	assert.equal(emptySnap.type, 'unsupported');
	assert.equal(emptySnap.reason, 'source_not_ready');
});

test('captureArchivePage handles truncated Note Tweets, expands inline Show more button once, and ignores quoted Show more', () => {
	const id = '1890123456789012346';
	const href = `https://x.com/alice/status/${id}`;
	let clicked = 0;

	const showMoreBtn = el('button', {'data-testid': 'tweet-text-show-more-link'}, ['Show more']);
	showMoreBtn.click = () => {
		clicked++;
		tweetText.childNodes = [
			{nodeType: 3, textContent: 'Full expanded Note Tweet text with all paragraphs.'},
		];
		// Remove show more button from parent after expansion.
		tweet.childNodes = tweet.childNodes.filter((n) => n !== showMoreBtn);
	};
	const tweetText = el('div', {'data-testid': 'tweetText'}, ['Truncated preview...']);
	const tweet = el('article', {'data-testid': 'tweet'}, [
		el('div', {'data-testid': 'User-Name'}, ['Alice']),
		el('a', {href}, [el('time', {}, ['1h'])]),
		tweetText,
		showMoreBtn,
	]);
	const primary = el('main', {'data-testid': 'primaryColumn'}, [tweet]);

	// First pass clicks inline button and waits for hydration.
	const first = runCapture(href, primary);
	assert.equal(first.type, 'unsupported');
	assert.equal(first.reason, 'source_not_ready');
	assert.equal(clicked, 1);

	// Second pass captures the expanded full Note Tweet.
	const second = runCapture(href, primary);
	assert.equal(second.type, 'post');
	assert.equal(second.entry.bodyComplete, true);
	assert.equal(second.entry.body, 'Full expanded Note Tweet text with all paragraphs.');

	// Quoted tweet's Show more link must NOT mark the main tweet truncated.
	const quoteTweetDom = el('main', {'data-testid': 'primaryColumn'}, [
		el('article', {'data-testid': 'tweet'}, [
			el('div', {'data-testid': 'User-Name'}, ['Alice']),
			el('a', {href}, [el('time', {}, ['1h'])]),
			el('div', {'data-testid': 'tweetText'}, ['Complete main tweet.']),
			el('div', {'data-testid': 'quoteTweet'}, [
				el('div', {'data-testid': 'tweetText'}, ['Quoted truncated...']),
				el('a', {'data-testid': 'tweet-text-show-more-link', href: '/bob/status/999'}, [
					'Show more',
				]),
			]),
		]),
	]);
	const quotedSnap = runCapture(href, quoteTweetDom);
	assert.equal(quotedSnap.type, 'post');
	assert.equal(quotedSnap.entry.body, 'Complete main tweet.');
	assert.equal(quotedSnap.entry.bodyComplete, true);
});

test('captureArchivePage detects unplayed X video containers and blob: MSE videos while strictly excluding quoted-tweet videos', () => {
	const id = '1890123456789012347';
	const href = `https://x.com/alice/status/${id}`;

	// 1. Unplayed placeholder containers without <video> tag.
	for (const testId of ['videoPlayer', 'videoComponent', 'playButton', 'videoPreview']) {
		const dom = el('main', {'data-testid': 'primaryColumn'}, [
			el('article', {'data-testid': 'tweet'}, [
				el('div', {'data-testid': 'User-Name'}, ['Alice']),
				el('a', {href}, [el('time', {}, ['1h'])]),
				el('div', {'data-testid': 'tweetText'}, ['Check this clip']),
				el('div', {'data-testid': testId}, [
					el('img', {src: 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/thumb.jpg'}),
				]),
			]),
		]);
		const snap = runCapture(href, dom);
		assert.equal(snap.type, 'post', testId);
		assert.equal(snap.entry.kind, 'video', testId);
		assert.equal(snap.entry.mediaHint, 'video', testId);
		assert.equal(snap.entry.attachments.length, 0, testId);
		if (testId !== 'playButton') {
			assert.equal(snap.entry.cover, 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/thumb.jpg');
		}
	}

	// 2. blob: MSE <video> stays marked as video without emitting missing: true placeholder.
	const blobDom = el('main', {'data-testid': 'primaryColumn'}, [
		el('article', {'data-testid': 'tweet'}, [
			el('div', {'data-testid': 'User-Name'}, ['Alice']),
			el('a', {href}, [el('time', {}, ['1h'])]),
			el('div', {'data-testid': 'tweetText'}, ['MSE stream clip']),
			el('div', {'data-testid': 'videoPlayer'}, [
				el('video', {
					src: 'blob:https://x.com/12345678-aaaa-bbbb-cccc-1234567890ab',
					poster: 'https://pbs.twimg.com/ext_tw_video_thumb/2/poster.jpg',
				}),
			]),
		]),
	]);
	const blobSnap = runCapture(href, blobDom);
	assert.equal(blobSnap.type, 'post');
	assert.equal(blobSnap.entry.kind, 'video');
	assert.equal(blobSnap.entry.mediaHint, 'video');
	assert.deepEqual(Array.from(blobSnap.entry.attachments), []);
	assert.equal(blobSnap.entry.cover, 'https://pbs.twimg.com/ext_tw_video_thumb/2/poster.jpg');

	// 3. Quoted tweet video inside [data-testid="quoteTweet"] OR div[role="link"] must NOT mark main tweet as video.
	for (const quoteWrapper of [
		(children) => el('div', {'data-testid': 'quoteTweet'}, children),
		(children) => el('div', {role: 'link', tabindex: '0'}, children),
	]) {
		const dom = el('main', {'data-testid': 'primaryColumn'}, [
			el('article', {'data-testid': 'tweet'}, [
				el('div', {'data-testid': 'User-Name'}, ['Alice']),
				el('a', {href}, [el('time', {}, ['1h'])]),
				el('div', {'data-testid': 'tweetText'}, ['Commentary on a quoted video']),
				quoteWrapper([
					el('div', {'data-testid': 'User-Name'}, ['Bob']),
					el('div', {'data-testid': 'tweetText'}, ['Quoted clip']),
					el('div', {'data-testid': 'videoComponent'}, [
						el('div', {'data-testid': 'videoPlayer'}, [
							el('button', {'data-testid': 'playButton'}, ['Play']),
							el('video', {src: 'blob:https://x.com/quoted-video'}),
						]),
					]),
				]),
			]),
		]);
		const snap = runCapture(href, dom);
		assert.equal(snap.type, 'post');
		assert.notEqual(snap.entry.kind, 'video');
		assert.equal(snap.entry.mediaHint, 'text');
		assert.equal(snap.entry.body, 'Commentary on a quoted video');
		assert.equal(snap.entry.author, 'Alice');
		assert.deepEqual(Array.from(snap.entry.attachments), []);
	}
});

test(
	'rendered Chromium DOM confirms X Article selectors, unplayed video detection and quoted video exclusion',
	{skip: !chrome && 'Requires Chromium or FETCHY_TEST_CHROME'},
	async (t) => {
		const root = await mkdtemp(path.join(tmpdir(), 'fetchy-x-dom-'));
		t.after(() => rm(root, {recursive: true, force: true}));
		const id = '1890123456789012350';
		const fixtures = [
			[
				`https://x.com/i/article/${id}`,
				`<main data-testid="primaryColumn">
					<div data-testid="User-Name">Ada</div>
					<div data-testid="twitterArticleReadView">
						<div data-testid="twitter-article-title">Browser Verified Article</div>
						<div data-testid="twitterArticleRichTextView">
							<p>First paragraph.</p>
							<h2>Section</h2>
							<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/A1?format=jpg&name=small" alt="A1"></div>
						</div>
					</div>
				</main>`,
			],
			[
				`https://x.com/ada/status/${id}`,
				`<main data-testid="primaryColumn">
					<article data-testid="tweet">
						<div data-testid="User-Name">Ada</div>
						<a href="/ada/status/${id}"><time>now</time></a>
						<div data-testid="tweetText">Unplayed video</div>
						<div data-testid="videoComponent"><div data-testid="videoPlayer"><button data-testid="playButton"></button></div></div>
					</article>
				</main>`,
			],
			[
				`https://x.com/ada/status/${id}`,
				`<main data-testid="primaryColumn">
					<article data-testid="tweet">
						<div data-testid="User-Name">Ada</div>
						<a href="/ada/status/${id}"><time>now</time></a>
						<div data-testid="tweetText">Text quoting a video</div>
						<div role="link"><div data-testid="videoPlayer"><video src="blob:https://x.com/q"></video></div></div>
					</article>
				</main>`,
			],
		];
		const page = path.join(root, 'fixture.html');
		const driver =
			'const capture=(location)=>(' +
			captureArchivePage.toString() +
			')(false);const results=[];' +
			'for(const [uri,html] of ' +
			JSON.stringify(fixtures) +
			'){document.querySelector("base").href=new URL(uri).origin+"/";document.body.innerHTML=html;results.push(capture(new URL(uri)));}' +
			'document.body.replaceChildren();const data=document.createElement("pre");data.id="results";data.textContent=btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(results))));document.body.append(data);';
		await writeFile(
			page,
			'<!doctype html><meta charset="utf-8"><base><body><script>' + driver + '</script></body>',
		);
		const r = await runProcess(
			chrome,
			[
				'--headless',
				'--disable-gpu',
				'--disable-dev-shm-usage',
				'--disable-background-networking',
				'--no-first-run',
				...(process.platform === 'darwin' ? ['--use-mock-keychain', '--password-store=basic'] : []),
				'--user-data-dir=' + path.join(root, 'profile'),
				'--dump-dom',
				pathToFileURL(page).href,
			],
			{timeoutMs: 30000},
		);
		assert.equal(r.code, 0, r.stderr);
		const data = r.stdout.match(/<pre id="results">([A-Za-z0-9+/=]+)<\/pre>/)?.[1];
		assert.ok(data, 'browser returned X fixture results');
		const [articleRes, videoRes, quotedRes] = JSON.parse(
			Buffer.from(data, 'base64').toString('utf8'),
		);
		assert.equal(articleRes.entry.kind, 'article');
		assert.equal(articleRes.entry.title, 'Browser Verified Article');
		assert.equal(articleRes.entry.bodyFormat, 'markdown');
		assert.match(articleRes.entry.body, /First paragraph\.[\s\S]*## Section/);
		assert.equal(
			articleRes.entry.attachments[0].url,
			'https://pbs.twimg.com/media/A1?format=jpg&name=orig',
		);
		assert.equal(videoRes.entry.kind, 'video');
		assert.equal(videoRes.entry.mediaHint, 'video');
		assert.notEqual(quotedRes.entry.kind, 'video');
		assert.equal(quotedRes.entry.mediaHint, 'text');
	},
);

test('post-pages parses X Article HTML/JSON-LD and falls back to desktop capture for truncated Note Tweets', async (t) => {
	const id = '1890123456789012348';
	const articleHtml = `<html><body>
		<div data-testid="User-Name">Author X</div>
		<div data-testid="twitterArticleReadView">
			<div data-testid="twitter-article-title">Parsed Offline Article</div>
			<div data-testid="article-cover-image"><img src="https://pbs.twimg.com/media/CoverX?format=jpg&name=small" alt="Cover"></div>
			<div data-testid="twitterArticleRichTextView">
				<p>Intro paragraph with <a href="https://example.org/doc">docs</a>.</p>
				<h2>Details</h2>
				<ul><li>First item</li><li>Second item</li></ul>
				<img src="https://pbs.twimg.com/media/ChartX?format=png&name=medium" alt="Chart">
			</div>
		</div>
	</body></html>`;

	const parsed = parsePostPage(
		{platform: 'x', id, sourceUrl: `https://x.com/i/article/${id}`},
		articleHtml,
		`https://x.com/i/article/${id}`,
	);
	assert.equal(parsed.kind, 'article');
	assert.equal(parsed.title, 'Parsed Offline Article');
	assert.equal(parsed.author, 'Author X');
	assert.equal(parsed.bodyFormat, 'markdown');
	assert.equal(parsed.bodyComplete, true);
	assert.match(parsed.body, /Intro paragraph with \[docs\]\(https:\/\/example\.org\/doc\)\./);
	assert.match(parsed.body, /## Details/);
	assert.match(parsed.body, /- First item/);
	assert.deepEqual(
		parsed.attachments.map((a) => a.url),
		[
			'https://pbs.twimg.com/media/CoverX?format=jpg&name=orig',
			'https://pbs.twimg.com/media/ChartX?format=png&name=orig',
		],
	);

	// fetchPostPage falls back to capturePage when HTTP returns an SPA shell or truncated preview.
	const server = createServer((_req, res) => {
		res
			.writeHead(200, {'content-type': 'text/html; charset=utf-8'})
			.end(
				'<html><head><meta property="og:description" content="Truncated preview..."></head><body>JavaScript is not available.</body></html>',
			);
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	const origin = `http://127.0.0.1:${server.address().port}`;
	t.after(async () => {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	});

	let capturedUrl = '';
	const expanded = await fetchPostPage(
		{platform: 'x', id, sourceUrl: `${origin}/alice/status/${id}`},
		{
			url: `${origin}/alice/status/${id}`,
			localOrigin: origin,
			capturePage: async (u) => {
				capturedUrl = u;
				return {
					type: 'post',
					entry: {
						platform: 'x',
						id,
						sourceUrl: `https://x.com/alice/status/${id}`,
						title: 'Full Note Tweet',
						author: 'Alice',
						body: 'Complete expanded Note Tweet captured via WebKit session.',
						bodyFormat: 'text',
						bodyComplete: true,
						attachments: [],
					},
				};
			},
		},
	);
	assert.equal(capturedUrl, `${origin}/alice/status/${id}`);
	assert.equal(expanded.bodyComplete, true);
	assert.equal(expanded.body, 'Complete expanded Note Tweet captured via WebKit session.');

	// Mismatched captured ID is rejected.
	await assert.rejects(
		fetchPostPage(
			{platform: 'x', id, sourceUrl: `${origin}/alice/status/${id}`},
			{
				url: `${origin}/alice/status/${id}`,
				localOrigin: origin,
				capturePage: async () => ({
					type: 'post',
					entry: {
						platform: 'x',
						id: '999',
						body: 'Wrong tweet',
						bodyComplete: true,
						attachments: [],
					},
				}),
			},
		),
		{code: 'identity_mismatch'},
	);
});

test('LibraryBridge expands a truncated X list entry via desktop capture fallback', async (t) => {
	const dir = await mkdtemp(path.join(tmpdir(), 'fy-x-bridge-'));
	t.after(() => rm(dir, {recursive: true, force: true}));
	const id = '1890123456789012349';
	let captureCalls = 0;
	const bridge = new LibraryBridge(dir, {
		session: {
			cookieHeader: async () => '',
			withCookies: (_url, action) => action(),
			capturePage: async (url) => {
				captureCalls++;
				assert.equal(url, `https://x.com/alice/status/${id}`);
				return {
					type: 'post',
					entry: {
						platform: 'x',
						id,
						sourceUrl: `https://x.com/alice/status/${id}`,
						title: 'Expanded X Article',
						author: 'Alice',
						body: '# Expanded X Article\n\nFull article content saved offline.',
						bodyFormat: 'markdown',
						bodyComplete: true,
						attachments: [],
					},
				};
			},
		},
	});

	const truncatedEntry = {
		platform: 'x',
		id,
		sourceUrl: `https://x.com/alice/status/${id}`,
		title: 'Short teaser',
		author: 'Alice',
		body: 'Short teaser...',
		bodyFormat: 'text',
		bodyComplete: false,
		attachments: [],
	};
	const task = await bridge.request('libraryStart', {
		manifest: {version: 1, items: [truncatedEntry]},
	});
	await bridge.tail;

	assert.equal(captureCalls, 1);
	const done = await bridge.request('libraryTask', {id: task.id});
	assert.equal(done.items[0].status, 'added');
	const [saved] = await searchLibrary({key: `x:${id}`}, bridge.options);
	assert.equal(saved.bodyComplete, true);
	assert.equal(saved.bodyFormat, 'markdown');
	assert.match(saved.body, /Full article content saved offline/);
});

test('bin/get.mjs falls back cleanly for pasted X Articles and non-video Note Tweets', async (t) => {
	const dir = await mkdtemp(path.join(tmpdir(), 'fy-x-get-'));
	t.after(() => rm(dir, {recursive: true, force: true}));
	const fakeYtDlp = path.join(dir, 'yt-dlp');
	await writeFile(
		fakeYtDlp,
		'#!/bin/sh\necho "ERROR: [twitter] 1890123456789012351: No video could be found in this tweet" >&2\nexit 1\n',
		{mode: 0o755},
	);

	// 1. Pasted X Article URL saves via session capture without running yt-dlp.
	const articleId = '1890123456789012350';
	const articleResult = await getOne('get', `https://x.com/i/article/${articleId}`, {
		root: path.join(dir, 'lib1'),
		ytDlpPath: '/nonexistent-yt-dlp',
		_hasSession: async () => true,
		_captureWithSession: async (url) => {
			assert.equal(url, `https://x.com/i/article/${articleId}`);
			return {
				type: 'post',
				entry: {
					platform: 'x',
					id: articleId,
					sourceUrl: `https://x.com/i/article/${articleId}`,
					title: 'Standalone X Article',
					author: 'Alice',
					body: '## Overview\n\nSaved cleanly without yt-dlp.',
					bodyFormat: 'markdown',
					bodyComplete: true,
					attachments: [],
				},
			};
		},
	});
	assert.equal(articleResult.platform, 'x');
	assert.equal(articleResult.id, articleId);
	assert.equal(articleResult.engine, 'article');
	assert.equal(articleResult.status, 'added');
	assert.match(await readFile(articleResult.filepath, 'utf8'), /Saved cleanly without yt-dlp/);

	// 2. Pasted non-video X status Note Tweet falls back cleanly from yt-dlp no_formats -> post page / capture.
	const statusId = '1890123456789012351';
	const statusResult = await getOne('get', `https://x.com/alice/status/${statusId}`, {
		root: path.join(dir, 'lib2'),
		ytDlpPath: fakeYtDlp,
		_withSiteCookies: async (_input, run) => run(undefined),
		_hasSession: async () => false,
		_fetchPostPage: async (item) => {
			assert.equal(item.platform, 'x');
			assert.equal(item.id, statusId);
			return {
				platform: 'x',
				id: statusId,
				sourceUrl: `https://x.com/i/web/status/${statusId}`,
				title: 'Long Note Tweet',
				author: 'Alice',
				body: 'A long-form Note Tweet with no video.',
				bodyFormat: 'text',
				bodyComplete: true,
				attachments: [],
			};
		},
	});
	assert.equal(statusResult.platform, 'x');
	assert.equal(statusResult.id, statusId);
	assert.equal(statusResult.engine, 'article');
	assert.equal(statusResult.status, 'added');
	assert.match(
		await readFile(statusResult.filepath, 'utf8'),
		/A long-form Note Tweet with no video/,
	);

	// 3. Pasted X Article URL also falls back to fetchPostPage if desktop WebKit capture is unavailable.
	const articleResult2 = await getOne('get', `https://x.com/alice/article/${articleId}`, {
		root: path.join(dir, 'lib3'),
		ytDlpPath: '/nonexistent-yt-dlp',
		_hasSession: async () => false,
		_captureWithSession: async () => {
			throw Object.assign(new Error('no app'), {code: 'browser_unavailable'});
		},
		_fetchPostPage: async (item) => ({
			platform: 'x',
			id: item.id,
			sourceUrl: item.sourceUrl,
			title: 'Fallback Article',
			author: 'Alice',
			body: 'Recovered via post-page parser.',
			bodyFormat: 'markdown',
			bodyComplete: true,
			attachments: [],
		}),
	});
	assert.equal(articleResult2.status, 'added');
	assert.match(await readFile(articleResult2.filepath, 'utf8'), /Recovered via post-page parser/);
});

test('Finding 1: unvalidated X URLs are rejected before cookie lookup or desktop WebKit capture', async (t) => {
	const id = '1890123456789012360';
	const badUrls = [
		`https://evil.example/alice/status/${id}`,
		`http://127.0.0.1:8080/alice/status/${id}`,
		'https://x.com/settings/account',
		'https://x.com/alice/status/999999',
	];
	for (const badUrl of badUrls) {
		let cookieCalls = 0;
		let captureCalls = 0;
		let openCalls = 0;
		await assert.rejects(
			fetchPostPage(
				{platform: 'x', id, sourceUrl: badUrl},
				{
					url: badUrl,
					cookieHeader: async () => {
						cookieCalls++;
						return 'auth=secret';
					},
					capturePage: async () => {
						captureCalls++;
						return null;
					},
					openWebImpl: async () => {
						openCalls++;
						throw new Error('must not fetch');
					},
				},
			),
			{code: 'identity_mismatch'},
			badUrl,
		);
		assert.equal(cookieCalls, 0, `cookie lookup must not run for ${badUrl}`);
		assert.equal(captureCalls, 0, `capturePage must not run for ${badUrl}`);
		assert.equal(openCalls, 0, `openWeb must not run for ${badUrl}`);
	}

	// captureWithSession validates expectedPlatform/expectedId and X routes before spawning desktop app.
	await assert.rejects(
		captureWithSession(`https://evil.example/alice/status/${id}`, {
			expectedPlatform: 'x',
			expectedId: id,
		}),
		{code: 'identity_mismatch'},
	);
	await assert.rejects(
		captureWithSession(`http://127.0.0.1:8080/alice/status/${id}`, {
			expectedPlatform: 'x',
			expectedId: id,
		}),
		{code: 'identity_mismatch'},
	);
	await assert.rejects(captureWithSession('https://x.com/settings/account'), {code: 'invalid_url'});

	// LibraryBridge manifest declaring platform: "x" with an unrelated URL never touches cookies or capturePage.
	const dir = await mkdtemp(path.join(tmpdir(), 'fy-x-untrusted-'));
	t.after(() => rm(dir, {recursive: true, force: true}));
	let bridgeCookies = 0;
	let bridgeCaptures = 0;
	const bridge = new LibraryBridge(dir, {
		session: {
			cookieHeader: async () => {
				bridgeCookies++;
				return 'auth=secret';
			},
			withCookies: (_url, action) => action(),
			capturePage: async () => {
				bridgeCaptures++;
				return null;
			},
		},
	});
	const task = await bridge.request('libraryStart', {
		manifest: {
			version: 1,
			items: [
				{
					platform: 'x',
					id,
					sourceUrl: `https://evil.example/alice/status/${id}`,
					title: 'Spoofed X item',
				},
			],
		},
	});
	await bridge.tail;
	const done = await bridge.request('libraryTask', {id: task.id});
	assert.equal(done.items[0].status, 'failed');
	assert.equal(done.items[0].reason, 'identity_mismatch');
	assert.equal(bridgeCookies, 0);
	assert.equal(bridgeCaptures, 0);
});

test('Finding 2: parsePostPage rejects mismatched X redirect URLs, canonicals, and foreign tweet blocks', () => {
	const id = '1890123456789012361';
	const otherId = '1890123456789012999';
	const tweetHtml = (tweetId, body) => `<html><body>
		<article data-testid="tweet">
			<div data-testid="User-Name">Author</div>
			<a href="/author/status/${tweetId}"><time>1h</time></a>
			<div data-testid="tweetText">${body}</div>
		</article>
	</body></html>`;

	// Redirect to another status ID must throw identity_mismatch.
	assert.throws(
		() =>
			parsePostPage(
				{platform: 'x', id, sourceUrl: `https://x.com/alice/status/${id}`},
				tweetHtml(otherId, 'Wrong tweet body'),
				`https://x.com/bob/status/${otherId}`,
			),
		{code: 'identity_mismatch'},
	);

	// Redirect to X login wall must throw login_required.
	assert.throws(
		() =>
			parsePostPage(
				{platform: 'x', id, sourceUrl: `https://x.com/alice/status/${id}`},
				'<html><body>Log in</body></html>',
				'https://x.com/i/flow/login',
			),
		{code: 'login_required'},
	);

	// Matching pageUrl but canonical pointing to another X status must throw identity_mismatch.
	assert.throws(
		() =>
			parsePostPage(
				{platform: 'x', id, sourceUrl: `https://x.com/alice/status/${id}`},
				`<html><head><link rel="canonical" href="https://x.com/bob/status/${otherId}"></head><body><div data-testid="tweetText">Foreign body</div></body></html>`,
				`https://x.com/alice/status/${id}`,
			),
		{code: 'identity_mismatch'},
	);

	// Matching pageUrl but DOM only contains a foreign tweet block must throw identity_mismatch.
	assert.throws(
		() =>
			parsePostPage(
				{platform: 'x', id, sourceUrl: `https://x.com/alice/status/${id}`},
				tweetHtml(otherId, 'Only foreign tweet present'),
				`https://x.com/alice/status/${id}`,
			),
		{code: 'identity_mismatch'},
	);

	// Thread HTML containing parent tweet + requested tweet extracts ONLY the requested tweet.
	const threadHtml = `<html><body>
		<article data-testid="tweet">
			<div data-testid="User-Name">ParentAuthor</div>
			<a href="/parent/status/${otherId}"><time>2h</time></a>
			<div data-testid="tweetText">Parent tweet should not be archived</div>
		</article>
		<article data-testid="tweet">
			<div data-testid="User-Name">TargetAuthor</div>
			<a href="/alice/status/${id}"><time>1h</time></a>
			<div data-testid="tweetText">Requested tweet body</div>
		</article>
	</body></html>`;
	const parsed = parsePostPage(
		{platform: 'x', id, sourceUrl: `https://x.com/alice/status/${id}`},
		threadHtml,
		`https://x.com/alice/status/${id}`,
	);
	assert.equal(parsed.id, id);
	assert.equal(parsed.bodyComplete, true);
	assert.equal(parsed.author, 'TargetAuthor');
	assert.equal(parsed.body, 'Requested tweet body');
});

test('Finding 3: standalone X articles ignore video replies and keep quote exclusions active for MP4/video', () => {
	const id = '1890123456789012362';
	const href = `https://x.com/i/article/${id}`;
	const dom = el('main', {'data-testid': 'primaryColumn'}, [
		el('div', {'data-testid': 'User-Name'}, ['Alice Writer']),
		el('div', {'data-testid': 'twitterArticleReadView'}, [
			el('div', {'data-testid': 'twitter-article-title'}, ['Pure Longform Article']),
			el('div', {'data-testid': 'twitterArticleRichTextView'}, [
				el('p', {}, ['Article body text without own video.']),
				el('div', {'data-testid': 'tweetPhoto'}, [
					el('img', {src: 'https://pbs.twimg.com/media/ArticleOwnImg?format=jpg&name=small'}),
				]),
				// Quoted tweet inside div[role="link"] with direct MP4 video and image must be excluded.
				el('div', {role: 'link', tabindex: '0'}, [
					el('div', {'data-testid': 'videoPlayer'}, [
						el('video', {src: 'https://video.twimg.com/ext_tw_video/1/pu/vid/quoted.mp4'}),
					]),
					el('img', {src: 'https://pbs.twimg.com/media/QuotedImg?format=jpg&name=small'}),
				]),
			]),
		]),
		// Video reply further down in primaryColumn must NOT turn the article into kind: "video".
		el('article', {'data-testid': 'tweet'}, [
			el('div', {'data-testid': 'User-Name'}, ['ReplyUser']),
			el('a', {href: '/reply/status/999999999'}, [el('time', {}, ['5m'])]),
			el('div', {'data-testid': 'tweetText'}, ['Check out my reply video!']),
			el('div', {'data-testid': 'videoPlayer'}, [
				el('video', {src: 'https://video.twimg.com/ext_tw_video/2/pu/vid/reply.mp4'}),
			]),
		]),
	]);

	const snap = runCapture(href, dom);
	assert.equal(snap.type, 'post');
	assert.equal(snap.entry.kind, 'article');
	assert.equal(snap.entry.mediaHint, 'article');
	assert.equal(snap.entry.bodyComplete, true);
	assert.deepEqual(
		Array.from(snap.entry.attachments, (a) => [a.kind, a.url]),
		[['image', 'https://pbs.twimg.com/media/ArticleOwnImg?format=jpg&name=orig']],
	);

	// Regular text tweet quoting a direct MP4 inside div[role="link"] must also exclude it.
	const statusId = '1890123456789012363';
	const statusHref = `https://x.com/alice/status/${statusId}`;
	const quoteMp4Dom = el('main', {'data-testid': 'primaryColumn'}, [
		el('article', {'data-testid': 'tweet'}, [
			el('div', {'data-testid': 'User-Name'}, ['Alice']),
			el('a', {href: statusHref}, [el('time', {}, ['1h'])]),
			el('div', {'data-testid': 'tweetText'}, ['Commenting on an MP4 quote']),
			el('div', {role: 'link', tabindex: '0'}, [
				el('video', {src: 'https://video.twimg.com/ext_tw_video/3/pu/vid/quoted.mp4'}),
			]),
		]),
	]);
	const quoteSnap = runCapture(statusHref, quoteMp4Dom);
	assert.equal(quoteSnap.type, 'post');
	assert.notEqual(quoteSnap.entry.kind, 'video');
	assert.equal(quoteSnap.entry.mediaHint, 'text');
	assert.deepEqual(Array.from(quoteSnap.entry.attachments), []);
});

test('Finding 5: incomplete X capture does not suppress fallback across fetchPostPage (non-loopback), bin/get.mjs, and LibraryBridge', async (t) => {
	const id = '1890123456789012364';
	const url = `https://x.com/alice/status/${id}`;

	// 1. Non-loopback fetchPostPage: capture-first returns incomplete preview -> falls back to openWebImpl and merges complete result.
	let captureCalls = 0;
	let openCalls = 0;
	const fullHtml = `<html><body>
		<article data-testid="tweet">
			<div data-testid="User-Name">Alice</div>
			<a href="/alice/status/${id}"><time>1h</time></a>
			<div data-testid="tweetText">Complete non-loopback fallback body with full details.</div>
		</article>
	</body></html>`;
	const fetched = await fetchPostPage(
		{platform: 'x', id, sourceUrl: url},
		{
			url,
			capturePage: async (u, opts) => {
				captureCalls++;
				assert.equal(u, url);
				assert.equal(opts.expectedPlatform, 'x');
				assert.equal(opts.expectedId, id);
				return {
					type: 'post',
					entry: {
						platform: 'x',
						id,
						sourceUrl: url,
						title: 'Short preview',
						author: 'Alice',
						body: 'Short preview...',
						bodyFormat: 'text',
						bodyComplete: false,
						attachments: [],
					},
				};
			},
			openWebImpl: async (u) => {
				openCalls++;
				assert.equal(u, url);
				return {
					url: new URL(url),
					response: Readable.from([Buffer.from(fullHtml, 'utf8')]),
				};
			},
		},
	);
	assert.equal(captureCalls, 1);
	assert.equal(openCalls, 1);
	assert.equal(fetched.bodyComplete, true);
	assert.equal(fetched.body, 'Complete non-loopback fallback body with full details.');

	// 2. bin/get.mjs: incomplete captureWithSession preview triggers _fetchPostPage fallback.
	const dir = await mkdtemp(path.join(tmpdir(), 'fy-x-fallback-'));
	t.after(() => rm(dir, {recursive: true, force: true}));
	let readPostCalls = 0;
	const getRes = await getOne('get', `https://x.com/i/article/${id}`, {
		root: path.join(dir, 'lib-get'),
		ytDlpPath: '/nonexistent-yt-dlp',
		_hasSession: async () => true,
		_captureWithSession: async () => ({
			type: 'post',
			entry: {
				platform: 'x',
				id,
				sourceUrl: `https://x.com/i/article/${id}`,
				title: 'Preview Title',
				author: 'Alice',
				body: 'Truncated preview...',
				bodyFormat: 'markdown',
				bodyComplete: false,
				attachments: [],
			},
		}),
		_fetchPostPage: async () => {
			readPostCalls++;
			return {
				platform: 'x',
				id,
				sourceUrl: `https://x.com/i/article/${id}`,
				title: 'Complete Article Title',
				author: 'Alice',
				body: 'Full article body recovered from fallback.',
				bodyFormat: 'markdown',
				bodyComplete: true,
				attachments: [],
			};
		},
	});
	assert.equal(readPostCalls, 1);
	assert.equal(getRes.status, 'added');
	assert.match(
		await readFile(getRes.filepath, 'utf8'),
		/Full article body recovered from fallback/,
	);

	// 3. LibraryBridge: incomplete fed preview from extension still falls back to session.capturePage.
	let bridgeCaptureCalls = 0;
	const bridge = new LibraryBridge(path.join(dir, 'bridge'), {
		session: {
			cookieHeader: async () => '',
			withCookies: (_u, action) => action(),
			capturePage: async () => {
				bridgeCaptureCalls++;
				return {
					type: 'post',
					entry: {
						platform: 'x',
						id,
						sourceUrl: url,
						title: 'Full Captured Note',
						author: 'Alice',
						body: 'Complete body after incomplete extension feed.',
						bodyFormat: 'text',
						bodyComplete: true,
						attachments: [],
					},
				};
			},
		},
	});
	const task = await bridge.request('libraryStart', {
		manifest: {
			version: 1,
			items: [
				{
					platform: 'x',
					id,
					sourceUrl: url,
					title: 'Truncated list item',
					body: 'Truncated...',
					bodyComplete: false,
				},
			],
		},
		feed: true,
	});
	await bridge.request('libraryPage', {
		id: task.id,
		key: `x:${id}`,
		url,
		html: '<html><head><meta property="og:description" content="OG preview only"></head><body></body></html>',
	});
	await bridge.request('libraryFeed', {id: task.id, active: false});
	await bridge.tail;
	assert.equal(bridgeCaptureCalls, 1);
	const [saved] = await searchLibrary({key: `x:${id}`}, bridge.options);
	assert.equal(saved.bodyComplete, true);
	assert.equal(saved.body, 'Complete body after incomplete extension feed.');
});

test('Finding 11: X HTML parsing extracts all tweetPhoto images and detail enrichment preserves saved attachments', async (t) => {
	const id = '1890123456789012365';
	const url = `https://x.com/alice/status/${id}`;
	const multiPhotoHtml = `<html><body>
		<article data-testid="tweet">
			<div data-testid="User-Name">Alice</div>
			<a href="/alice/status/${id}"><time>1h</time></a>
			<div data-testid="tweetText">Three photo gallery</div>
			<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/PhotoOne?format=jpg&name=small" alt="One"></div>
			<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/PhotoTwo?format=jpg&name=medium" alt="Two"></div>
			<div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/PhotoThree?format=png&name=large" alt="Three"></div>
		</article>
	</body></html>`;

	const parsed = parsePostPage({platform: 'x', id, sourceUrl: url}, multiPhotoHtml, url);
	assert.deepEqual(
		parsed.attachments.map((a) => a.url),
		[
			'https://pbs.twimg.com/media/PhotoOne?format=jpg&name=orig',
			'https://pbs.twimg.com/media/PhotoTwo?format=jpg&name=orig',
			'https://pbs.twimg.com/media/PhotoThree?format=png&name=orig',
		],
	);

	// Detail enrichment with fewer attachments must preserve already-saved attachments.
	const dir = await mkdtemp(path.join(tmpdir(), 'fy-x-preserve-att-'));
	t.after(() => rm(dir, {recursive: true, force: true}));
	// Two distinct 1x1 GIF payloads so content-addressed paths differ.
	const gif1 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
	const gif2 = 'R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=';
	const bridge = new LibraryBridge(dir, {
		session: {
			cookieHeader: async () => '',
			withCookies: (_u, action) => action(),
			capturePage: async () => ({
				type: 'post',
				entry: {
					platform: 'x',
					id,
					sourceUrl: url,
					title: 'Enriched Post',
					author: 'Alice',
					body: 'Complete enriched body text.',
					bodyFormat: 'text',
					bodyComplete: true,
					// Only returns 1 of the 2 already-saved attachments.
					attachments: [{kind: 'image', mimeType: 'image/gif', data: gif1, alt: 'First'}],
				},
			}),
		},
	});
	const task = await bridge.request('libraryStart', {
		manifest: {
			version: 1,
			items: [
				{
					platform: 'x',
					id,
					sourceUrl: url,
					title: 'Initial truncated',
					author: 'Alice',
					body: 'Truncated...',
					bodyComplete: false,
					attachments: [
						{kind: 'image', mimeType: 'image/gif', data: gif1, alt: 'First'},
						{kind: 'image', mimeType: 'image/gif', data: gif2, alt: 'Second'},
					],
				},
			],
		},
	});
	await bridge.tail;
	const done = await bridge.request('libraryTask', {id: task.id});
	assert.equal(done.items[0].status, 'added');
	const [saved] = await searchLibrary({key: `x:${id}`}, bridge.options);
	assert.equal(saved.bodyComplete, true);
	assert.equal(saved.body, 'Complete enriched body text.');
	assert.equal(saved.attachments.length, 2);
	assert.ok(
		saved.attachments.every((a) => typeof a.path === 'string' && a.path.startsWith('media/')),
	);
});

test('semantic X Article on /status/<id> without data-testid or <time> captures full Markdown and media', () => {
	const id = '2133895635560771866';
	const href = `https://x.com/antiAIvo/status/${id}`;
	const dom = el('main', {}, [
		el('article', {}, [
			el('div', {}, [
				el('img', {src: 'https://pbs.twimg.com/profile_images/2043/avatar_normal.jpg'}),
				el('a', {href: '/antiAIvo'}, ['Author Name']),
				el('a', {href: '/antiAIvo'}, ['@antiAIvo']),
			]),
			el('div', {}, [
				el('a', {href: `/antiAIvo/article/${id}/media/2133567684046647296`}, [
					el('img', {
						src: 'https://pbs.twimg.com/media/HZv0gSfacAAvrtT?format=jpg&name=medium',
						alt: 'Cover',
					}),
				]),
				el('h1', {}, ['Context Engineering From Scratch']),
				el('p', {}, ['First paragraph explaining context engineering.']),
				el('h2', {}, ['Section One']),
				el('blockquote', {}, ['Key insight blockquote.']),
				el('ul', {}, [el('li', {}, ['Item A']), el('li', {}, ['Item B'])]),
				el('a', {href: `/antiAIvo/article/${id}/media/2133572861201989632`}, [
					el('img', {src: 'https://pbs.twimg.com/media/HZv5No5bwAAwzkt.jpg', alt: 'Diagram'}),
				]),
			]),
			el('div', {}, [el('a', {href: `/antiAIvo/status/${id}`}, ['20:02 · Dec 18, 2026'])]),
		]),
	]);
	const snap = runCapture(href, dom);
	assert.equal(snap.type, 'post');
	assert.equal(snap.entry.platform, 'x');
	assert.equal(snap.entry.id, id);
	assert.equal(snap.entry.kind, 'article');
	assert.equal(snap.entry.bodyFormat, 'markdown');
	assert.equal(snap.entry.bodyComplete, true);
	assert.equal(snap.entry.title, 'Context Engineering From Scratch');
	assert.match(snap.entry.author, /@antiAIvo/);
	assert.match(snap.entry.body, /First paragraph explaining context engineering\./);
	assert.match(snap.entry.body, /## Section One/);
	assert.match(snap.entry.body, /> Key insight blockquote\./);
	assert.match(snap.entry.body, /- Item A/);
	assert.equal(snap.entry.attachments.length, 2);
	assert.equal(
		snap.entry.attachments[0].url,
		'https://pbs.twimg.com/media/HZv0gSfacAAvrtT?format=jpg&name=orig',
	);
	assert.equal(snap.entry.attachments[1].url, 'https://pbs.twimg.com/media/HZv5No5bwAAwzkt.jpg');

	// Unhydrated X status/bookmarks SPA shell without <main> must return source_not_ready, never unsupported_page.
	const emptyShell = el('div', {id: 'react-root'}, []);
	const statusShell = runCapture(href, emptyShell);
	assert.equal(statusShell.type, 'unsupported');
	assert.equal(statusShell.reason, 'source_not_ready');
	const bookmarksShell = runCapture('https://x.com/i/bookmarks', emptyShell);
	assert.equal(bookmarksShell.type, 'unsupported');
	assert.equal(bookmarksShell.reason, 'source_not_ready');
});
